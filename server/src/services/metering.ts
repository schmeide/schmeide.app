// Dollar-only cost metering, monthly building allowance, spending limits, and usage alerts (#83).
//
// Pricing rule: customer price is derived from recorded customer-billable model usage (which
// excludes Schmeide's own `"summary"` and `"ask"` runs) multiplied by CUSTOMER_PRICE_MULTIPLIER.
// Changing CUSTOMER_PRICE_MULTIPLIER only affects future builds: each finished build freezes
// `builds.charged` and `builds.charged_usd` when it finishes, so historical bills never drift.
//
// Charging rule:
// - Passed and customer-canceled builds are charged (`charged = true`).
// - Failed builds (checks failing after fix rounds, deploy failures, server crash) are NOT
//   charged (`charged = false, chargedUsd = 0`).
import { and, desc, eq, gte, inArray, isNotNull, lt, ne, notInArray, or, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Db } from "../db/client.ts";
import {
  builds,
  projects,
  setSpendingLimitsSchema,
  tenantSpending,
  usage,
  type Build,
  type Project,
  type RunKind,
} from "../db/schema.ts";
import type { PlatformEmailService, SendPlatformEmailResult } from "./email.ts";
import { BadInputError } from "./errors.ts";

// Pass-through at cost today; parameterized so margin can change later without rewriting history.
export const CUSTOMER_PRICE_MULTIPLIER = 1;
export const DEFAULT_ALLOWANCE_USD = 25;
export const DEFAULT_HOSTING_USD_PER_APP = 5;

export const USAGE_ALERT_THRESHOLDS = [50, 80, 100] as const;
export type UsageAlertThreshold = (typeof USAGE_ALERT_THRESHOLDS)[number];

export const SPENDING_LIMIT_ERROR_TYPE = "SpendingLimitReached";

// `summary` (build updates) and `ask` ("Ask about your app", #339) are Schmeide's own costs:
// they are left out of every sum the customer sees or is counted against.
export const SCHMEIDE_OWN_KINDS: readonly RunKind[] = ["summary", "ask"];
export const customerUsage = notInArray(usage.runKind, [...SCHMEIDE_OWN_KINDS]);

const EPSILON = 1e-9;
const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;
const RESET_DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "long",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

const sanitizeUsd = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);

// Rounds to micro-dollars so floating-point sums (like 0.1 + 0.2) stay exact while preserving
// sub-cent SDK usage accuracy.
export const roundUsd = (usd: number): number => {
  const safe = sanitizeUsd(usd);
  const rounded = Math.round(safe * 1_000_000) / 1_000_000;
  return rounded === 0 ? 0 : rounded;
};

export const liveCustomerCost = (
  rawCostUsd: number,
  multiplier: number = CUSTOMER_PRICE_MULTIPLIER
): number => roundUsd(sanitizeUsd(rawCostUsd) * sanitizeUsd(multiplier));

export type CustomerBuildPrice = {
  readonly charged: boolean;
  readonly chargedUsd: number;
};

// Freezes the customer's charge for a build based on its final status.
export const customerPriceFor = (
  rawCostUsd: number,
  status: Build["status"],
  multiplier: number = CUSTOMER_PRICE_MULTIPLIER
): CustomerBuildPrice => {
  if (status === "passed" || status === "canceled") {
    return {
      charged: true,
      chargedUsd: liveCustomerCost(rawCostUsd, multiplier),
    };
  }
  return { charged: false, chargedUsd: 0 };
};

export const alertCapUsd = (settings: {
  readonly allowanceUsd: number;
  readonly monthlyLimitUsd: number | null;
}): number =>
  settings.monthlyLimitUsd !== null ? settings.monthlyLimitUsd : settings.allowanceUsd;

// Returns which of [50, 80, 100] percent thresholds `usedUsd` has reached against a positive cap.
export const alertThresholdsCrossed = (
  usedUsd: number,
  capUsd: number
): readonly UsageAlertThreshold[] => {
  const used = sanitizeUsd(usedUsd);
  const cap = sanitizeUsd(capUsd);
  if (cap <= 0 || used <= 0) return [];
  return USAGE_ALERT_THRESHOLDS.filter((threshold) => used * 100 + EPSILON >= cap * threshold);
};

export const usageAlertEmailId = (
  threshold: UsageAlertThreshold
): "usage50" | "usage80" | "usage100" => {
  switch (threshold) {
    case 50:
      return "usage50";
    case 80:
      return "usage80";
    case 100:
      return "usage100";
  }
};

export const usageAlertEventKey = (
  tenantId: number,
  month: string,
  threshold: UsageAlertThreshold,
  userId: string
): string => `usage-alert:${tenantId}:${month}:${threshold}:${userId}`;

// Remaining dollars before hitting the monthly hard spending limit, or null when unlimited.
// Ready to pass as `maxBudgetUsd` when agent-level budget caps (#196) are wired in.
export const remainingBudgetUsd = (
  usedUsd: number,
  monthlyLimitUsd: number | null
): number | null => {
  if (monthlyLimitUsd === null) return null;
  const limit = sanitizeUsd(monthlyLimitUsd);
  const used = sanitizeUsd(usedUsd);
  return roundUsd(Math.max(0, limit - used));
};

// Maximum raw model USD an agent run may spend before reaching the business's monthly hard
// spending limit (#196), or undefined when no monthly spending limit is configured.
export const agentBudgetUsd = (
  usedUsd: number,
  monthlyLimitUsd: number | null,
  multiplier: number = CUSTOMER_PRICE_MULTIPLIER
): number | undefined => {
  const remaining = remainingBudgetUsd(usedUsd, monthlyLimitUsd);
  if (remaining === null) return undefined;
  const safeMultiplier = sanitizeUsd(multiplier);
  if (safeMultiplier <= 0) return 0;
  return roundUsd(remaining / safeMultiplier);
};

export const isAtLimit = (usedUsd: number, monthlyLimitUsd: number | null): boolean => {
  if (monthlyLimitUsd === null) return false;
  return sanitizeUsd(usedUsd) + EPSILON >= sanitizeUsd(monthlyLimitUsd);
};

export const wouldExceedLimit = (
  usedUsd: number,
  estimateHighUsd: number,
  monthlyLimitUsd: number | null
): boolean => {
  if (monthlyLimitUsd === null) return false;
  if (isAtLimit(usedUsd, monthlyLimitUsd)) return true;
  return (
    sanitizeUsd(usedUsd) + sanitizeUsd(estimateHighUsd) > sanitizeUsd(monthlyLimitUsd) + EPSILON
  );
};

export const hostingCostForApps = (
  liveAppCount: number,
  hostingUsdPerApp: number = DEFAULT_HOSTING_USD_PER_APP
): number => {
  const apps = Number.isFinite(liveAppCount) && liveAppCount > 0 ? Math.floor(liveAppCount) : 0;
  return roundUsd(apps * sanitizeUsd(hostingUsdPerApp));
};

export const formatMonthUtc = (date: Date): string => {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
};

export type MonthBounds = {
  readonly month: string;
  readonly start: Date;
  readonly end: Date;
  readonly resetDateLabel: string;
};

export const parseMonthBounds = (month?: string, now: Date = new Date()): MonthBounds => {
  const resolved = month ?? formatMonthUtc(now);
  const match = MONTH_PATTERN.exec(resolved);
  if (!match) {
    throw new BadInputError(`Invalid month "${resolved}". Expected YYYY-MM.`);
  }
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const start = new Date(Date.UTC(year, monthIndex, 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(year, monthIndex + 1, 1, 0, 0, 0, 0));
  return {
    month: resolved,
    start,
    end,
    resetDateLabel: RESET_DATE_FORMAT.format(end),
  };
};

export const isLiveProject = (project: Pick<Project, "status" | "previewUrl">): boolean =>
  project.previewUrl !== null || project.status === "live";

const formatDollars = (usd: number): string => `$${roundUsd(usd).toFixed(2)}`;

export const spendingLimitMessage = (input: {
  readonly monthlyLimitUsd: number;
  readonly usedUsd: number;
  readonly estimateHighUsd?: number;
}): string => {
  const limit = formatDollars(input.monthlyLimitUsd);
  const used = formatDollars(input.usedUsd);
  if (isAtLimit(input.usedUsd, input.monthlyLimitUsd)) {
    return `Your monthly spending limit of ${limit} has been reached (${used} used this month). Raise your monthly spending limit on the Usage page or wait until next month to build.`;
  }
  const estimate = formatDollars(input.estimateHighUsd ?? 0);
  return `This change is estimated up to ${estimate}, which would exceed your monthly spending limit of ${limit} (${used} used this month). Raise your monthly spending limit on the Usage page or wait until next month to build.`;
};

export const budgetExhaustedMessage = (monthlyLimitUsd?: number | null): string =>
  monthlyLimitUsd !== undefined && monthlyLimitUsd !== null
    ? `Reached your monthly spending limit (${formatDollars(monthlyLimitUsd)}); stopping this run cleanly. Raise your monthly spending limit on the Usage page or wait until next month to build.`
    : "Reached the spending limit for this run; stopping this run cleanly.";

export type TenantSpendingSettings = {
  readonly allowanceUsd: number;
  readonly monthlyLimitUsd: number | null;
  readonly confirmAboveUsd: number | null;
  readonly hostingUsdPerApp: number;
};

export type SetSpendingLimitsInput = z.infer<typeof setSpendingLimitsSchema>;

export const getTenantSpending = async (
  db: Db,
  tenantId: number
): Promise<TenantSpendingSettings> => {
  const [row] = await db.select().from(tenantSpending).where(eq(tenantSpending.tenantId, tenantId));
  return {
    allowanceUsd: row?.allowanceUsd ?? DEFAULT_ALLOWANCE_USD,
    monthlyLimitUsd: row?.monthlyLimitUsd ?? null,
    confirmAboveUsd: row?.confirmAboveUsd ?? null,
    hostingUsdPerApp: row?.hostingUsdPerApp ?? DEFAULT_HOSTING_USD_PER_APP,
  };
};

export const setTenantSpendingLimits = async (
  db: Db,
  tenantId: number,
  input: SetSpendingLimitsInput
): Promise<TenantSpendingSettings> => {
  const parsed = setSpendingLimitsSchema.safeParse(input);
  if (!parsed.success) {
    throw new BadInputError(
      parsed.error.issues[0]?.message ?? "Spending limits must be zero or positive dollar amounts."
    );
  }
  const current = await getTenantSpending(db, tenantId);
  const nextMonthlyLimit =
    parsed.data.monthlyLimitUsd !== undefined
      ? parsed.data.monthlyLimitUsd === null
        ? null
        : roundUsd(parsed.data.monthlyLimitUsd)
      : current.monthlyLimitUsd;
  const nextConfirmAbove =
    parsed.data.confirmAboveUsd !== undefined
      ? parsed.data.confirmAboveUsd === null
        ? null
        : roundUsd(parsed.data.confirmAboveUsd)
      : current.confirmAboveUsd;

  const [saved] = await db
    .insert(tenantSpending)
    .values({
      tenantId,
      allowanceUsd: current.allowanceUsd,
      monthlyLimitUsd: nextMonthlyLimit,
      confirmAboveUsd: nextConfirmAbove,
      hostingUsdPerApp: current.hostingUsdPerApp,
    })
    .onConflictDoUpdate({
      target: tenantSpending.tenantId,
      set: {
        monthlyLimitUsd: nextMonthlyLimit,
        confirmAboveUsd: nextConfirmAbove,
        updatedAt: new Date(),
      },
    })
    .returning();

  // If the owner removed or raised the monthly limit, clear stale limit reasons on queued changes.
  if (
    nextMonthlyLimit === null ||
    (current.monthlyLimitUsd !== null && nextMonthlyLimit > current.monthlyLimitUsd)
  ) {
    const tenantProjects = await db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.tenantId, tenantId));
    if (tenantProjects.length > 0) {
      await db
        .update(builds)
        .set({ limitReason: null })
        .where(
          and(
            inArray(
              builds.projectId,
              tenantProjects.map((project) => project.id)
            ),
            eq(builds.status, "queued"),
            isNotNull(builds.limitReason)
          )
        );
    }
  }

  return {
    allowanceUsd: saved.allowanceUsd,
    monthlyLimitUsd: saved.monthlyLimitUsd,
    confirmAboveUsd: saved.confirmAboveUsd,
    hostingUsdPerApp: saved.hostingUsdPerApp,
  };
};

// Live dollar cost of a build so far, from customer-billable usage rows.
export const runningBuildCost = async (db: Db, buildId: number): Promise<number> => {
  const [row] = await db
    .select({
      rawCostUsd: sql<number>`coalesce(sum(${usage.costUsd}::numeric), 0)`.mapWith(Number),
    })
    .from(usage)
    .where(and(eq(usage.buildId, buildId), customerUsage));
  return liveCustomerCost(row?.rawCostUsd ?? 0);
};

export type BuildUsageSummary = {
  readonly buildId: number;
  readonly kind: Build["kind"];
  readonly request: string;
  readonly status: Build["status"];
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly charged: boolean | null;
  readonly chargedUsd: number | null;
  readonly runningCostUsd: number;
};

export type ProjectUsageSummary = {
  readonly projectId: number;
  readonly name: string;
  readonly live: boolean;
  readonly hostingUsd: number;
  readonly buildingUsd: number;
  readonly builds: readonly BuildUsageSummary[];
};

export type TenantUsageSummary = {
  readonly month: string;
  readonly allowanceUsd: number;
  readonly monthlyLimitUsd: number | null;
  readonly confirmAboveUsd: number | null;
  readonly hostingUsdPerApp: number;
  readonly buildingUsedUsd: number;
  readonly allowanceRemainingUsd: number;
  readonly overAllowanceUsd: number;
  readonly limitRemainingUsd: number | null;
  readonly atLimit: boolean;
  readonly hostingTotalUsd: number;
  // Monthly total outside the base plan: live-app hosting plus building spend beyond the allowance.
  readonly totalUsd: number;
  readonly byProject: readonly ProjectUsageSummary[];
  readonly availableMonths: readonly string[];
};

type MonthBuildRow = {
  readonly id: number;
  readonly projectId: number;
  readonly kind: Build["kind"];
  readonly request: string;
  readonly status: Build["status"];
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly charged: boolean | null;
  readonly chargedUsd: number | null;
  readonly rawCostUsd: number;
};

const summarizeBuildRow = (row: MonthBuildRow): BuildUsageSummary => {
  if (row.status === "running") {
    return {
      buildId: row.id,
      kind: row.kind,
      request: row.request,
      status: row.status,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
      charged: null,
      chargedUsd: null,
      runningCostUsd: liveCustomerCost(row.rawCostUsd),
    };
  }
  const resolved =
    row.charged !== null && row.chargedUsd !== null
      ? { charged: row.charged, chargedUsd: roundUsd(row.chargedUsd) }
      : customerPriceFor(row.rawCostUsd, row.status);
  return {
    buildId: row.id,
    kind: row.kind,
    request: row.request,
    status: row.status,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    charged: resolved.charged,
    chargedUsd: resolved.chargedUsd,
    runningCostUsd: 0,
  };
};

const fetchMonthBuilds = async (
  db: Db,
  tenantId: number,
  bounds: MonthBounds,
  isCurrentMonth: boolean
): Promise<readonly MonthBuildRow[]> =>
  db
    .select({
      id: builds.id,
      projectId: builds.projectId,
      kind: builds.kind,
      request: builds.request,
      status: builds.status,
      startedAt: builds.startedAt,
      finishedAt: builds.finishedAt,
      charged: builds.charged,
      chargedUsd: builds.chargedUsd,
      rawCostUsd: sql<number>`coalesce(sum(${usage.costUsd}::numeric), 0)`.mapWith(Number),
    })
    .from(builds)
    .innerJoin(projects, eq(projects.id, builds.projectId))
    .leftJoin(usage, and(eq(usage.buildId, builds.id), customerUsage))
    .where(
      and(
        eq(projects.tenantId, tenantId),
        ne(builds.status, "queued"),
        or(
          and(
            isNotNull(builds.finishedAt),
            gte(builds.finishedAt, bounds.start),
            lt(builds.finishedAt, bounds.end)
          ),
          isCurrentMonth
            ? eq(builds.status, "running")
            : and(
                eq(builds.status, "running"),
                gte(builds.startedAt, bounds.start),
                lt(builds.startedAt, bounds.end)
              )
        )
      )
    )
    .groupBy(builds.id)
    .orderBy(desc(builds.id));

const buildEffectiveCost = (build: BuildUsageSummary): number =>
  build.status === "running" ? build.runningCostUsd : (build.chargedUsd ?? 0);

// Total customer-billable building spend in the billing month: frozen charged finished builds plus
// live spend of currently running builds.
export const currentMonthBuildingSpend = async (
  db: Db,
  tenantId: number,
  month?: string,
  now: Date = new Date()
): Promise<number> => {
  const bounds = parseMonthBounds(month, now);
  const isCurrentMonth = bounds.month === formatMonthUtc(now);
  const rows = await fetchMonthBuilds(db, tenantId, bounds, isCurrentMonth);
  const total = rows.reduce((sum, row) => sum + buildEffectiveCost(summarizeBuildRow(row)), 0);
  return roundUsd(total);
};

export type SpendingLimitCheck = {
  readonly blocked: boolean;
  readonly limitReason: string | null;
  readonly usedUsd: number;
  readonly monthlyLimitUsd: number | null;
  readonly remainingUsd: number | null;
};

export const checkSpendingLimitForBuild = async (
  db: Db,
  tenantId: number,
  options: {
    readonly estimateHighUsd?: number;
    readonly checkEstimate?: boolean;
    readonly now?: Date;
  } = {}
): Promise<SpendingLimitCheck> => {
  const settings = await getTenantSpending(db, tenantId);
  if (settings.monthlyLimitUsd === null) {
    return {
      blocked: false,
      limitReason: null,
      usedUsd: 0,
      monthlyLimitUsd: null,
      remainingUsd: null,
    };
  }
  const usedUsd = await currentMonthBuildingSpend(db, tenantId, undefined, options.now);
  const estimateHighUsd = options.estimateHighUsd ?? 0;
  const blocked = options.checkEstimate
    ? wouldExceedLimit(usedUsd, estimateHighUsd, settings.monthlyLimitUsd)
    : isAtLimit(usedUsd, settings.monthlyLimitUsd);
  return {
    blocked,
    limitReason: blocked
      ? spendingLimitMessage({
          monthlyLimitUsd: settings.monthlyLimitUsd,
          usedUsd,
          estimateHighUsd: options.checkEstimate ? estimateHighUsd : undefined,
        })
      : null,
    usedUsd,
    monthlyLimitUsd: settings.monthlyLimitUsd,
    remainingUsd: remainingBudgetUsd(usedUsd, settings.monthlyLimitUsd),
  };
};

// This UTC month's customer cost per project: building spend plus live-app hosting, matching
// `getTenantUsageSummary`. Used by the apps dashboard (`listProjects`) so each card's figure
// agrees with the Usage page.
export const projectMonthCosts = async (
  db: Db,
  tenantId: number,
  tenantProjects: readonly Pick<Project, "id" | "status" | "previewUrl" | "createdAt">[],
  now: Date = new Date()
): Promise<ReadonlyMap<number, number>> => {
  if (tenantProjects.length === 0) return new Map();
  const bounds = parseMonthBounds(undefined, now);
  const [settings, monthBuildRows] = await Promise.all([
    getTenantSpending(db, tenantId),
    fetchMonthBuilds(db, tenantId, bounds, true),
  ]);

  const buildingByProject = new Map<number, number>();
  for (const row of monthBuildRows) {
    const cost = buildEffectiveCost(summarizeBuildRow(row));
    buildingByProject.set(
      row.projectId,
      roundUsd((buildingByProject.get(row.projectId) ?? 0) + cost)
    );
  }

  const costs = new Map<number, number>();
  for (const project of tenantProjects) {
    const live = isLiveProject(project) && project.createdAt < bounds.end;
    const hostingUsd = live ? roundUsd(settings.hostingUsdPerApp) : 0;
    const buildingUsd = buildingByProject.get(project.id) ?? 0;
    costs.set(project.id, roundUsd(buildingUsd + hostingUsd));
  }
  return costs;
};

export const getTenantUsageSummary = async (
  db: Db,
  tenantId: number,
  month?: string,
  now: Date = new Date()
): Promise<TenantUsageSummary> => {
  const currentMonth = formatMonthUtc(now);
  const bounds = parseMonthBounds(month, now);
  const isCurrentMonth = bounds.month === currentMonth;

  const [settings, tenantProjects, monthBuildRows, distinctMonthRows] = await Promise.all([
    getTenantSpending(db, tenantId),
    db
      .select({
        id: projects.id,
        name: projects.name,
        status: projects.status,
        previewUrl: projects.previewUrl,
        createdAt: projects.createdAt,
      })
      .from(projects)
      .where(eq(projects.tenantId, tenantId)),
    fetchMonthBuilds(db, tenantId, bounds, isCurrentMonth),
    db
      .selectDistinct({
        month: sql<string>`to_char(coalesce(${builds.finishedAt}, ${builds.startedAt}) AT TIME ZONE 'UTC', 'YYYY-MM')`,
      })
      .from(builds)
      .innerJoin(projects, eq(projects.id, builds.projectId))
      .where(and(eq(projects.tenantId, tenantId), ne(builds.status, "queued"))),
  ]);

  const buildsByProject = new Map<number, BuildUsageSummary[]>();
  for (const row of monthBuildRows) {
    const summary = summarizeBuildRow(row);
    const list = buildsByProject.get(row.projectId);
    if (list) list.push(summary);
    else buildsByProject.set(row.projectId, [summary]);
  }

  const byProject: ProjectUsageSummary[] = [];
  let liveAppCount = 0;
  let buildingUsedUsd = 0;

  for (const project of tenantProjects) {
    const projectBuilds = buildsByProject.get(project.id) ?? [];
    const live = isLiveProject(project) && project.createdAt < bounds.end;
    if (live) liveAppCount += 1;
    const buildingUsd = roundUsd(
      projectBuilds.reduce((sum, build) => sum + buildEffectiveCost(build), 0)
    );
    buildingUsedUsd = roundUsd(buildingUsedUsd + buildingUsd);
    if (live || projectBuilds.length > 0) {
      byProject.push({
        projectId: project.id,
        name: project.name,
        live,
        hostingUsd: live ? roundUsd(settings.hostingUsdPerApp) : 0,
        buildingUsd,
        builds: projectBuilds,
      });
    }
  }

  byProject.sort(
    (a, b) =>
      b.buildingUsd + b.hostingUsd - (a.buildingUsd + a.hostingUsd) || a.projectId - b.projectId
  );

  const allowanceRemainingUsd = roundUsd(Math.max(0, settings.allowanceUsd - buildingUsedUsd));
  const overAllowanceUsd = roundUsd(Math.max(0, buildingUsedUsd - settings.allowanceUsd));
  const limitRemainingUsd = remainingBudgetUsd(buildingUsedUsd, settings.monthlyLimitUsd);
  const atLimit = isAtLimit(buildingUsedUsd, settings.monthlyLimitUsd);
  const hostingTotalUsd = hostingCostForApps(liveAppCount, settings.hostingUsdPerApp);
  const totalUsd = roundUsd(hostingTotalUsd + overAllowanceUsd);

  const monthSet = new Set<string>([currentMonth, bounds.month]);
  for (const row of distinctMonthRows) {
    if (MONTH_PATTERN.test(row.month)) monthSet.add(row.month);
  }
  const availableMonths = [...monthSet].sort((a, b) => b.localeCompare(a));

  return {
    month: bounds.month,
    allowanceUsd: settings.allowanceUsd,
    monthlyLimitUsd: settings.monthlyLimitUsd,
    confirmAboveUsd: settings.confirmAboveUsd,
    hostingUsdPerApp: settings.hostingUsdPerApp,
    buildingUsedUsd,
    allowanceRemainingUsd,
    overAllowanceUsd,
    limitRemainingUsd,
    atLimit,
    hostingTotalUsd,
    totalUsd,
    byProject,
    availableMonths,
  };
};

export type UsageAlertDelivery = {
  readonly threshold: UsageAlertThreshold;
  readonly recipient: string;
  readonly result: SendPlatformEmailResult;
};

export const checkAndSendUsageAlerts = async (
  db: Db,
  tenantId: number,
  month: string | undefined,
  emailService: Pick<PlatformEmailService, "store" | "send" | "billingRecipients">,
  publicUrl: string,
  now: Date = new Date()
): Promise<readonly UsageAlertDelivery[]> => {
  const bounds = parseMonthBounds(month, now);
  const [settings, usedUsd] = await Promise.all([
    getTenantSpending(db, tenantId),
    currentMonthBuildingSpend(db, tenantId, bounds.month, now),
  ]);
  const cap = alertCapUsd(settings);
  const crossed = alertThresholdsCrossed(usedUsd, cap);
  if (crossed.length === 0) return [];

  const [owners, rawTenantName] = await Promise.all([
    emailService.billingRecipients(tenantId),
    emailService.store.findTenantName(tenantId),
  ]);
  if (owners.length === 0) return [];

  const businessName = rawTenantName?.trim() || "Your business";
  const usageUrl = `${publicUrl.replace(/\/+$/, "")}/usage`;
  const deliveries: UsageAlertDelivery[] = [];

  for (const threshold of crossed) {
    const emailId = usageAlertEmailId(threshold);
    for (const owner of owners) {
      const result = await emailService.send({
        eventKey: usageAlertEventKey(tenantId, bounds.month, threshold, owner.userId),
        emailId,
        to: owner.email,
        userId: owner.userId,
        params: {
          businessName,
          resetDate: bounds.resetDateLabel,
          usageUrl,
        },
      });
      deliveries.push({ threshold, recipient: owner.email, result });
    }
  }
  return deliveries;
};

export type UsageAlertChecker = (tenantId: number) => Promise<void>;

// Best-effort wrapper for activities: logs any delivery error and never crashes a build.
export const createUsageAlertChecker = (
  db: Db,
  emailService: Pick<PlatformEmailService, "store" | "send" | "billingRecipients">,
  publicUrl: string,
  onError: (error: unknown, tenantId: number) => void = (error, tenantId) => {
    console.error(`Failed to check or send usage alerts for tenant ${tenantId}:`, error);
  }
): UsageAlertChecker => {
  return async (tenantId: number) => {
    try {
      await checkAndSendUsageAlerts(db, tenantId, undefined, emailService, publicUrl);
    } catch (error: unknown) {
      onError(error, tenantId);
    }
  };
};
