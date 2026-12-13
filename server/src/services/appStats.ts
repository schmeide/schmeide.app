// Daily aggregate user stats collected from each live app's /api/_schmeide/stats endpoint (#350).
// Kept with the project in `app_stats` (deleted with the project), with per-project credentials
// and refresh throttling tracked in `project_stats_state`.
import { randomBytes } from "node:crypto";
import { ScheduleAlreadyRunning } from "@temporalio/client";
import { and, asc, eq, gte, inArray, isNotNull, lte, or } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.ts";
import {
  appStats,
  appTrafficDaily,
  projects,
  projectStatsState,
  type AppStatsStatus,
  type Project,
} from "../db/schema.ts";
import { copyServiceUrl } from "../kube/apps.ts";
import { BadInputError, NotFoundError } from "./errors.ts";

const DAY_MS = 86_400_000;

export const APP_STATS_ENDPOINT = "/api/_schmeide/stats";
export const APP_STATS_UNSUPPORTED_MESSAGE =
  "Not available for this app yet. It will be after its next change.";
export const APP_STATS_REFRESH_COOLDOWN_MS = 60 * 60 * 1000;
export const APP_STATS_DEFAULT_DAYS = 30;
export const APP_STATS_FETCH_TIMEOUT_MS = 10_000;
export const APP_STATS_SCHEDULE_ID = "schmeide-collect-app-stats";
export const APP_STATS_CONCURRENCY = 4;

const nonNegInt = z.number().int().min(0);
const isoDaySchema = z.iso.date();

export const appStatsUsersSchema = z.object({
  total: nonNegInt,
  active: nonNegInt,
  new: nonNegInt,
  returning: nonNegInt,
});

export const appStatsFunnelStepSchema = z.object({
  label: z.string().trim().min(1).max(200),
  count: nonNegInt,
});

export const appStatsCohortSchema = z.object({
  week: z.string().trim().min(1).max(32),
  joined: nonNegInt,
  returned: nonNegInt,
});

export const appStatsVisitsSchema = z.object({
  total: nonNegInt,
  mobile: nonNegInt,
  desktop: nonNegInt,
});

export const appStatsDayDataSchema = z.object({
  users: appStatsUsersSchema.optional(),
  events: z.record(z.string().min(1).max(120), nonNegInt).optional(),
  funnel: z.array(appStatsFunnelStepSchema).max(50).optional(),
  cohorts: z.array(appStatsCohortSchema).max(104).optional(),
  visits: appStatsVisitsSchema.optional(),
  hasAccounts: z.boolean().optional(),
  raw: z.record(z.string(), z.unknown()).optional(),
});
export type AppStatsDayData = z.infer<typeof appStatsDayDataSchema>;

export const appStatsDayEntrySchema = appStatsDayDataSchema.extend({
  day: isoDaySchema,
});
export type AppStatsDayEntry = z.infer<typeof appStatsDayEntrySchema>;

const multiDayPayloadSchema = z.object({
  days: z.array(appStatsDayEntrySchema).max(366),
  hasAccounts: z.boolean().optional(),
});

const singleDayPayloadSchema = appStatsDayDataSchema.extend({
  day: isoDaySchema.optional(),
});

export type AppStatsPayload =
  z.infer<typeof multiDayPayloadSchema> | z.infer<typeof singleDayPayloadSchema>;

// Accepts either a multi-day `{ days: [...] }` payload, a single-day `{ day, ... }` payload, or a
// current-day summary payload without `day`. Rejects malformed fields or unrecognized objects.
export const appStatsPayloadSchema: z.ZodType<AppStatsPayload> = z
  .record(z.string(), z.unknown())
  .superRefine((value, ctx) => {
    if ("days" in value) {
      const parsed = multiDayPayloadSchema.safeParse(value);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) ctx.addIssue({ ...issue });
      }
      return;
    }
    const parsed = singleDayPayloadSchema.safeParse(value);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) ctx.addIssue({ ...issue });
      return;
    }
    const hasKnownField =
      parsed.data.day !== undefined ||
      parsed.data.users !== undefined ||
      parsed.data.events !== undefined ||
      parsed.data.funnel !== undefined ||
      parsed.data.cohorts !== undefined ||
      parsed.data.visits !== undefined ||
      parsed.data.hasAccounts !== undefined ||
      parsed.data.raw !== undefined;
    if (!hasKnownField && Object.keys(value).length > 0) {
      ctx.addIssue({
        code: "custom",
        message: "Stats payload does not contain any recognized stats fields",
      });
    }
  })
  .transform((value): AppStatsPayload => {
    if ("days" in value) return multiDayPayloadSchema.parse(value);
    return singleDayPayloadSchema.parse(value);
  });

export const statsQuerySchema = z
  .object({
    id: z.number().int().positive(),
    from: isoDaySchema.optional(),
    to: isoDaySchema.optional(),
    refresh: z.boolean().optional(),
  })
  .refine(({ from, to }) => from === undefined || to === undefined || from <= to, {
    message: "The period ends before it starts",
    path: ["to"],
  });
export type StatsQueryInput = z.infer<typeof statsQuerySchema>;

export const utcDay = (date: Date): string => date.toISOString().slice(0, 10);

export const normalizeStatsPayload = (
  payload: AppStatsPayload,
  now: Date = new Date()
): readonly AppStatsDayEntry[] => {
  if ("days" in payload) {
    const byDay = new Map<string, AppStatsDayEntry>();
    for (const entry of payload.days) {
      const normalized: AppStatsDayEntry =
        entry.hasAccounts === undefined && payload.hasAccounts !== undefined
          ? { ...entry, hasAccounts: payload.hasAccounts }
          : entry;
      byDay.set(normalized.day, normalized);
    }
    return [...byDay.values()].sort((left, right) => left.day.localeCompare(right.day));
  }
  const { day, ...data } = payload;
  return [{ day: day ?? utcDay(now), ...data }];
};

export const generateStatsSecret = (): string => randomBytes(32).toString("hex");

export const ensureProjectStatsSecret = async (db: Db, projectId: number): Promise<string> => {
  const candidate = generateStatsSecret();
  await db
    .insert(projectStatsState)
    .values({ projectId, statsSecret: candidate, status: "unknown" })
    .onConflictDoNothing({ target: projectStatsState.projectId });
  const [row] = await db
    .select({ statsSecret: projectStatsState.statsSecret })
    .from(projectStatsState)
    .where(eq(projectStatsState.projectId, projectId));
  if (!row) throw new Error(`Could not load stats secret for project ${projectId}`);
  return row.statsSecret;
};

export const rotateProjectStatsSecret = async (db: Db, projectId: number): Promise<string> => {
  const next = generateStatsSecret();
  const now = new Date();
  await db
    .insert(projectStatsState)
    .values({ projectId, statsSecret: next, status: "unknown", updatedAt: now })
    .onConflictDoUpdate({
      target: projectStatsState.projectId,
      set: { statsSecret: next, updatedAt: now },
    });
  return next;
};

export type AppStatsProjectRecord = Pick<
  Project,
  "id" | "tenantId" | "status" | "previewUrl" | "productionCommit"
>;

export type AppStatsStateRecord = {
  readonly projectId: number;
  readonly statsSecret: string;
  readonly status: AppStatsStatus;
  readonly lastRefreshedAt: Date | null;
  readonly lastError: string | null;
  readonly updatedAt: Date;
};

export type StoredAppStatsRow = {
  readonly projectId: number;
  readonly day: string;
  readonly data: AppStatsDayData;
  readonly fetchedAt: Date;
};

export type AppTrafficDayRecord = {
  readonly day: string;
  readonly requests: number;
  readonly updatedAt: Date;
};

export type AppStatsStore = {
  readonly findProject: (projectId: number) => Promise<AppStatsProjectRecord | null>;
  readonly listLiveProjects: () => Promise<readonly AppStatsProjectRecord[]>;
  readonly getState: (projectId: number) => Promise<AppStatsStateRecord | null>;
  readonly ensureSecret: (projectId: number) => Promise<string>;
  readonly saveState: (
    projectId: number,
    patch: {
      readonly status: AppStatsStatus;
      readonly lastRefreshedAt: Date;
      readonly lastError: string | null;
      readonly updatedAt: Date;
    }
  ) => Promise<AppStatsStateRecord>;
  readonly upsertDays: (
    projectId: number,
    entries: readonly AppStatsDayEntry[],
    fetchedAt: Date
  ) => Promise<void>;
  readonly listDays: (
    projectId: number,
    from: string,
    to: string
  ) => Promise<readonly StoredAppStatsRow[]>;
  // Production ingress traffic from app_traffic_daily (#334), joined when a day has no visits.
  readonly listProductionTraffic?: (
    projectId: number,
    from: string,
    to: string
  ) => Promise<readonly AppTrafficDayRecord[]>;
};

export const appStatsBaseUrl = (
  project: Pick<AppStatsProjectRecord, "id" | "tenantId" | "previewUrl">,
  options: { readonly kubernetes?: boolean } = {}
): string | null => {
  if (options.kubernetes) {
    return copyServiceUrl(project.tenantId, project.id, "production");
  }
  const url = project.previewUrl?.trim();
  return url ? url.replace(/\/+$/, "") : null;
};

export type FetchAppStatsInput = {
  readonly url: string;
  readonly secret: string;
  readonly from?: string;
  readonly to?: string;
  readonly fetchFn?: typeof fetch;
  readonly timeoutMs?: number;
  readonly now?: Date;
};

export type FetchAppStatsResult =
  | { readonly kind: "ok"; readonly days: readonly AppStatsDayEntry[] }
  | { readonly kind: "unsupported" }
  | { readonly kind: "error"; readonly message: string };

const buildStatsUrl = (baseUrl: string, from?: string, to?: string): string => {
  const target = new URL(APP_STATS_ENDPOINT, `${baseUrl.replace(/\/+$/, "")}/`);
  if (from) target.searchParams.set("from", from);
  if (to) target.searchParams.set("to", to);
  return target.toString();
};

const attemptFetchStats = async (
  targetUrl: string,
  secret: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
  now: Date
): Promise<{ readonly result: FetchAppStatsResult; readonly retryable: boolean }> => {
  let response: Response;
  try {
    response = await fetchFn(targetUrl, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${secret}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return {
      result: { kind: "error", message: error instanceof Error ? error.message : String(error) },
      retryable: true,
    };
  }

  if (response.status === 404 || response.status === 501) {
    return { result: { kind: "unsupported" }, retryable: false };
  }
  if (response.status === 401 || response.status === 403) {
    return {
      result: {
        kind: "error",
        message: `Stats endpoint rejected credentials (HTTP ${response.status})`,
      },
      retryable: false,
    };
  }
  if (response.status >= 500) {
    return {
      result: { kind: "error", message: `Stats endpoint returned HTTP ${response.status}` },
      retryable: true,
    };
  }
  if (!response.ok) {
    return {
      result: { kind: "error", message: `Stats endpoint returned HTTP ${response.status}` },
      retryable: false,
    };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return {
      result: { kind: "error", message: "Stats endpoint returned invalid JSON" },
      retryable: false,
    };
  }

  const parsed = appStatsPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return {
      result: {
        kind: "error",
        message: `Invalid stats payload: ${parsed.error.issues[0]?.message ?? "schema mismatch"}`,
      },
      retryable: false,
    };
  }

  return {
    result: { kind: "ok", days: normalizeStatsPayload(parsed.data, now) },
    retryable: false,
  };
};

// Calls a live app's /api/_schmeide/stats endpoint with Bearer auth and a timeout.
// Retries once on transient network or 5xx errors and never throws.
export const fetchAppStats = async (input: FetchAppStatsInput): Promise<FetchAppStatsResult> => {
  const fetchFn = input.fetchFn ?? fetch;
  const timeoutMs = input.timeoutMs ?? APP_STATS_FETCH_TIMEOUT_MS;
  const now = input.now ?? new Date();
  let targetUrl: string;
  try {
    targetUrl = buildStatsUrl(input.url, input.from, input.to);
  } catch (error) {
    return { kind: "error", message: error instanceof Error ? error.message : String(error) };
  }

  const first = await attemptFetchStats(targetUrl, input.secret, fetchFn, timeoutMs, now);
  if (!first.retryable) return first.result;
  const second = await attemptFetchStats(targetUrl, input.secret, fetchFn, timeoutMs, now);
  return second.result;
};

export type CollectProjectStatsOptions = {
  readonly fetchFn?: typeof fetch;
  readonly now?: Date;
  readonly kubernetes?: boolean;
  readonly from?: string;
  readonly to?: string;
  readonly timeoutMs?: number;
};

export type CollectProjectStatsResult = {
  readonly projectId: number;
  readonly status: "available" | "unsupported" | "error";
  readonly daysStored: number;
  readonly error?: string;
};

export const collectStatsForProjectWithStore = async (
  store: AppStatsStore,
  project: AppStatsProjectRecord,
  options: CollectProjectStatsOptions = {}
): Promise<CollectProjectStatsResult> => {
  const now = options.now ?? new Date();
  const baseUrl = appStatsBaseUrl(project, { kubernetes: options.kubernetes });
  if (!baseUrl) {
    return {
      projectId: project.id,
      status: "error",
      daysStored: 0,
      error: "Project has no live URL",
    };
  }

  const secret = await store.ensureSecret(project.id);
  const fetched = await fetchAppStats({
    url: baseUrl,
    secret,
    from: options.from,
    to: options.to,
    fetchFn: options.fetchFn,
    timeoutMs: options.timeoutMs,
    now,
  });

  if (fetched.kind === "ok") {
    await store.upsertDays(project.id, fetched.days, now);
    await store.saveState(project.id, {
      status: "available",
      lastRefreshedAt: now,
      lastError: null,
      updatedAt: now,
    });
    return { projectId: project.id, status: "available", daysStored: fetched.days.length };
  }

  if (fetched.kind === "unsupported") {
    await store.saveState(project.id, {
      status: "unsupported",
      lastRefreshedAt: now,
      lastError: null,
      updatedAt: now,
    });
    return { projectId: project.id, status: "unsupported", daysStored: 0 };
  }

  await store.saveState(project.id, {
    status: "error",
    lastRefreshedAt: now,
    lastError: fetched.message,
    updatedAt: now,
  });
  return {
    projectId: project.id,
    status: "error",
    daysStored: 0,
    error: fetched.message,
  };
};

export type CollectAllStatsOptions = {
  readonly fetchFn?: typeof fetch;
  readonly now?: Date;
  readonly kubernetes?: boolean;
  readonly timeoutMs?: number;
  readonly concurrency?: number;
};

export type CollectAllStatsResult = {
  readonly total: number;
  readonly collected: number;
  readonly unsupported: number;
  readonly failed: number;
  readonly errors: readonly { readonly projectId: number; readonly message: string }[];
};

export const collectAllLiveAppStatsWithStore = async (
  store: AppStatsStore,
  options: CollectAllStatsOptions = {}
): Promise<CollectAllStatsResult> => {
  const liveProjects = (await store.listLiveProjects()).filter(
    (project) => appStatsBaseUrl(project, { kubernetes: options.kubernetes }) !== null
  );
  if (liveProjects.length === 0) {
    return { total: 0, collected: 0, unsupported: 0, failed: 0, errors: [] };
  }

  const concurrency = Math.max(1, options.concurrency ?? APP_STATS_CONCURRENCY);
  const queue = [...liveProjects];
  const results: CollectProjectStatsResult[] = [];

  const worker = async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      try {
        results.push(await collectStatsForProjectWithStore(store, next, options));
      } catch (error) {
        results.push({
          projectId: next.id,
          status: "error",
          daysStored: 0,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, liveProjects.length) }, worker));

  const collected = results.filter((entry) => entry.status === "available").length;
  const unsupported = results.filter((entry) => entry.status === "unsupported").length;
  const failedEntries = results.filter((entry) => entry.status === "error");
  const errors = failedEntries
    .map((entry) => ({
      projectId: entry.projectId,
      message: entry.error ?? "Unknown error",
    }))
    .sort((left, right) => left.projectId - right.projectId);

  return {
    total: liveProjects.length,
    collected,
    unsupported,
    failed: failedEntries.length,
    errors,
  };
};

export type AppStatsDayRow = {
  readonly day: string;
  readonly data: AppStatsDayData;
  readonly fetchedAt: Date;
};

export type ProjectStatsResponse = {
  readonly status: "available" | "unsupported" | "unavailable" | "no_data";
  readonly message?: string;
  readonly lastRefreshedAt: Date | null;
  readonly canRefresh: boolean;
  readonly days: readonly AppStatsDayRow[];
};

export type GetProjectStatsInput = {
  readonly from?: string;
  readonly to?: string;
  readonly refresh?: boolean;
};

export type GetProjectStatsOptions = {
  readonly fetchFn?: typeof fetch;
  readonly now?: Date;
  readonly kubernetes?: boolean;
  readonly timeoutMs?: number;
};

const resolveDateWindow = (
  input: Pick<GetProjectStatsInput, "from" | "to">,
  now: Date
): { readonly from: string; readonly to: string } => {
  const to = input.to ?? utcDay(now);
  const toMs = Date.parse(`${to}T00:00:00Z`);
  const from = input.from ?? utcDay(new Date(toMs - (APP_STATS_DEFAULT_DAYS - 1) * DAY_MS));
  if (from > to) throw new BadInputError("The period ends before it starts");
  return { from, to };
};

const isRefreshAllowed = (
  project: AppStatsProjectRecord,
  state: AppStatsStateRecord | null,
  now: Date,
  options: { readonly kubernetes?: boolean }
): boolean => {
  if (project.status !== "live") return false;
  if (appStatsBaseUrl(project, options) === null) return false;
  if (!state?.lastRefreshedAt) return true;
  return now.getTime() - state.lastRefreshedAt.getTime() >= APP_STATS_REFRESH_COOLDOWN_MS;
};

export const getProjectStatsWithStore = async (
  store: AppStatsStore,
  projectId: number,
  input: GetProjectStatsInput = {},
  options: GetProjectStatsOptions = {}
): Promise<ProjectStatsResponse> => {
  const project = await store.findProject(projectId);
  if (!project) throw new NotFoundError(`Project ${projectId} not found`);

  const now = options.now ?? new Date();
  const { from, to } = resolveDateWindow(input, now);

  let state = await store.getState(projectId);
  if (input.refresh && isRefreshAllowed(project, state, now, options)) {
    try {
      await collectStatsForProjectWithStore(store, project, {
        fetchFn: options.fetchFn,
        now,
        kubernetes: options.kubernetes,
        from,
        to,
        timeoutMs: options.timeoutMs,
      });
    } catch {
      // Swallow transient refresh errors so stored days still return cleanly.
    }
    state = await store.getState(projectId);
  }

  const [rows, trafficRows] = await Promise.all([
    store.listDays(projectId, from, to),
    store.listProductionTraffic
      ? store.listProductionTraffic(projectId, from, to)
      : Promise.resolve([] as readonly AppTrafficDayRecord[]),
  ]);
  const trafficByDay = new Map(trafficRows.map((entry) => [entry.day, entry]));
  const existingDays = new Set(rows.map((row) => row.day));
  const mergedDays: AppStatsDayRow[] = rows.map((row) => {
    const traffic = trafficByDay.get(row.day);
    const data: AppStatsDayData =
      row.data.visits === undefined && traffic !== undefined
        ? { ...row.data, visits: { total: traffic.requests, mobile: 0, desktop: 0 } }
        : row.data;
    return {
      day: row.day,
      data,
      fetchedAt: row.fetchedAt,
    };
  });
  for (const traffic of trafficRows) {
    if (existingDays.has(traffic.day) || traffic.requests === 0) continue;
    mergedDays.push({
      day: traffic.day,
      data: { visits: { total: traffic.requests, mobile: 0, desktop: 0 } },
      fetchedAt: traffic.updatedAt,
    });
  }
  const days: readonly AppStatsDayRow[] = mergedDays.sort((left, right) =>
    left.day.localeCompare(right.day)
  );

  const canRefresh = isRefreshAllowed(project, state, now, options);
  const lastRefreshedAt = state?.lastRefreshedAt ?? null;

  if (state?.status === "unsupported") {
    return {
      status: "unsupported",
      message: APP_STATS_UNSUPPORTED_MESSAGE,
      lastRefreshedAt,
      canRefresh,
      days,
    };
  }
  if (days.length > 0) {
    return {
      status: "available",
      lastRefreshedAt,
      canRefresh,
      days,
    };
  }
  if (project.status !== "live") {
    return {
      status: "unavailable",
      message: "Stats are only collected once the app is live.",
      lastRefreshedAt,
      canRefresh,
      days: [],
    };
  }
  if (state?.status === "error") {
    return {
      status: "unavailable",
      message: "Stats could not be reached right now. Try refreshing again later.",
      lastRefreshedAt,
      canRefresh,
      days: [],
    };
  }
  return {
    status: "no_data",
    lastRefreshedAt,
    canRefresh,
    days: [],
  };
};

const createDbAppStatsStore = (db: Db): AppStatsStore => ({
  findProject: async (projectId) => {
    const [row] = await db
      .select({
        id: projects.id,
        tenantId: projects.tenantId,
        status: projects.status,
        previewUrl: projects.previewUrl,
        productionCommit: projects.productionCommit,
      })
      .from(projects)
      .where(eq(projects.id, projectId));
    return row ?? null;
  },
  listLiveProjects: () =>
    db
      .select({
        id: projects.id,
        tenantId: projects.tenantId,
        status: projects.status,
        previewUrl: projects.previewUrl,
        productionCommit: projects.productionCommit,
      })
      .from(projects)
      .where(
        and(
          eq(projects.status, "live"),
          or(isNotNull(projects.previewUrl), isNotNull(projects.productionCommit))
        )
      ),
  getState: async (projectId) => {
    const [row] = await db
      .select()
      .from(projectStatsState)
      .where(eq(projectStatsState.projectId, projectId));
    return row ?? null;
  },
  ensureSecret: (projectId) => ensureProjectStatsSecret(db, projectId),
  saveState: async (projectId, patch) => {
    const secret = await ensureProjectStatsSecret(db, projectId);
    const [updated] = await db
      .insert(projectStatsState)
      .values({
        projectId,
        statsSecret: secret,
        status: patch.status,
        lastRefreshedAt: patch.lastRefreshedAt,
        lastError: patch.lastError,
        updatedAt: patch.updatedAt,
      })
      .onConflictDoUpdate({
        target: projectStatsState.projectId,
        set: {
          status: patch.status,
          lastRefreshedAt: patch.lastRefreshedAt,
          lastError: patch.lastError,
          updatedAt: patch.updatedAt,
        },
      })
      .returning();
    return updated;
  },
  upsertDays: async (projectId, entries, fetchedAt) => {
    if (entries.length === 0) return;
    const days = entries.map((entry) => entry.day);
    const existingRows = await db
      .select({ day: appStats.day, data: appStats.data })
      .from(appStats)
      .where(and(eq(appStats.projectId, projectId), inArray(appStats.day, days)));
    const existingByDay = new Map(existingRows.map((row) => [row.day, row.data]));

    for (const { day, ...incoming } of entries) {
      const existing = existingByDay.get(day);
      const data: AppStatsDayData =
        incoming.visits === undefined && existing?.visits !== undefined
          ? { ...incoming, visits: existing.visits }
          : incoming;
      await db
        .insert(appStats)
        .values({ projectId, day, data, fetchedAt })
        .onConflictDoUpdate({
          target: [appStats.projectId, appStats.day],
          set: { data, fetchedAt },
        });
    }
  },
  listDays: (projectId, from, to) =>
    db
      .select()
      .from(appStats)
      .where(and(eq(appStats.projectId, projectId), gte(appStats.day, from), lte(appStats.day, to)))
      .orderBy(asc(appStats.day)),
  listProductionTraffic: (projectId, from, to) =>
    db
      .select({
        day: appTrafficDaily.day,
        requests: appTrafficDaily.requests,
        updatedAt: appTrafficDaily.updatedAt,
      })
      .from(appTrafficDaily)
      .where(
        and(
          eq(appTrafficDaily.projectId, projectId),
          eq(appTrafficDaily.copy, "production"),
          gte(appTrafficDaily.day, from),
          lte(appTrafficDaily.day, to)
        )
      )
      .orderBy(asc(appTrafficDaily.day)),
});

export const collectStatsForProject = (
  db: Db,
  project: AppStatsProjectRecord,
  options: CollectProjectStatsOptions = {}
): Promise<CollectProjectStatsResult> =>
  collectStatsForProjectWithStore(createDbAppStatsStore(db), project, options);

export const collectAllLiveAppStats = (
  db: Db,
  options: CollectAllStatsOptions = {}
): Promise<CollectAllStatsResult> =>
  collectAllLiveAppStatsWithStore(createDbAppStatsStore(db), options);

export const getProjectStats = (
  db: Db,
  projectId: number,
  input: GetProjectStatsInput = {},
  options: GetProjectStatsOptions = {}
): Promise<ProjectStatsResponse> =>
  getProjectStatsWithStore(createDbAppStatsStore(db), projectId, input, options);

export type AppStatsScheduleCreator = {
  readonly create: (options: {
    scheduleId: string;
    spec: { intervals: { every: "24 hours" }[] };
    action: {
      type: "startWorkflow";
      workflowType: "collectAppStatsWorkflow";
      taskQueue: string;
    };
  }) => Promise<unknown>;
};

export const ensureAppStatsSchedule = async (
  schedules: AppStatsScheduleCreator,
  taskQueue: string
): Promise<"created" | "exists"> => {
  try {
    await schedules.create({
      scheduleId: APP_STATS_SCHEDULE_ID,
      spec: { intervals: [{ every: "24 hours" }] },
      action: {
        type: "startWorkflow",
        workflowType: "collectAppStatsWorkflow",
        taskQueue,
      },
    });
    return "created";
  } catch (error) {
    if (error instanceof ScheduleAlreadyRunning) return "exists";
    throw error;
  }
};
