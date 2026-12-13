import { desc, eq, ne } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { builds, projectDomains, projects, type Build, type Project } from "../db/schema.ts";
import type { DomainState } from "./domains.ts";
import { getProjectHeadsUps } from "./headsUps.ts";
import {
  alertCapUsd,
  currentMonthBuildingSpend,
  getTenantSpending,
  isAtLimit,
  roundUsd,
} from "./metering.ts";

const WARNING_RATIO = 0.8;
const EPSILON = 1e-9;

// Extensible discriminated union of items requiring attention across a business (#89).
export type AttentionItem =
  | {
      readonly kind: "failed_build";
      readonly projectId: number;
      readonly projectName: string;
      readonly projectPageTitle: string | null;
      readonly projectSlug: string;
      readonly failedAt: Date | null;
    }
  | {
      readonly kind: "checks_waiting";
      readonly projectId: number;
      readonly projectName: string;
      readonly projectPageTitle: string | null;
      readonly projectSlug: string;
      readonly count: number;
    }
  | {
      readonly kind: "domain_needs_attention";
      readonly projectId: number;
      readonly projectName: string;
      readonly projectPageTitle: string | null;
      readonly projectSlug: string;
      readonly domain: string;
      readonly domainState: "records_wrong" | "stopped_working";
      readonly lastError: string | null;
    }
  | {
      readonly kind: "spending_limit" | "spending_warning";
      readonly monthCostUsd: number;
      readonly effectiveLimitUsd: number;
      readonly remainingUsd: number;
      readonly hasHardLimit: boolean;
    };

export type AttentionProjectSnapshot = {
  readonly id: number;
  readonly name: string;
  readonly pageTitle: string | null;
  readonly slug: string;
  readonly status: Project["status"];
  readonly latestBuildStatus: Build["status"] | null;
  readonly failedAt: Date | null;
  readonly unconfirmedChecksCount?: number;
  readonly domain?: {
    readonly domain: string;
    readonly state: DomainState;
    readonly lastError: string | null;
  } | null;
};

export type NeedsAttentionInput = {
  readonly projects: readonly AttentionProjectSnapshot[];
  readonly monthCostUsd: number;
  readonly allowanceUsd: number;
  readonly monthlyLimitUsd: number | null;
};

export const buildNeedsAttention = (input: NeedsAttentionInput): readonly AttentionItem[] => {
  const items: AttentionItem[] = [];
  const monthCostUsd = roundUsd(input.monthCostUsd);
  const hasHardLimit = input.monthlyLimitUsd !== null;
  const effectiveLimitUsd = roundUsd(
    alertCapUsd({
      allowanceUsd: input.allowanceUsd,
      monthlyLimitUsd: input.monthlyLimitUsd,
    })
  );

  if (hasHardLimit) {
    if (isAtLimit(monthCostUsd, input.monthlyLimitUsd)) {
      items.push({
        kind: "spending_limit",
        monthCostUsd,
        effectiveLimitUsd,
        remainingUsd: 0,
        hasHardLimit: true,
      });
    } else if (
      effectiveLimitUsd > 0 &&
      monthCostUsd + EPSILON >= effectiveLimitUsd * WARNING_RATIO
    ) {
      items.push({
        kind: "spending_warning",
        monthCostUsd,
        effectiveLimitUsd,
        remainingUsd: roundUsd(Math.max(0, effectiveLimitUsd - monthCostUsd)),
        hasHardLimit: true,
      });
    }
  } else if (effectiveLimitUsd > 0) {
    if (monthCostUsd + EPSILON >= effectiveLimitUsd) {
      items.push({
        kind: "spending_limit",
        monthCostUsd,
        effectiveLimitUsd,
        remainingUsd: 0,
        hasHardLimit: false,
      });
    } else if (monthCostUsd + EPSILON >= effectiveLimitUsd * WARNING_RATIO) {
      items.push({
        kind: "spending_warning",
        monthCostUsd,
        effectiveLimitUsd,
        remainingUsd: roundUsd(Math.max(0, effectiveLimitUsd - monthCostUsd)),
        hasHardLimit: false,
      });
    }
  }

  for (const project of input.projects) {
    if (project.status === "failed" && project.latestBuildStatus !== "canceled") {
      items.push({
        kind: "failed_build",
        projectId: project.id,
        projectName: project.name,
        projectPageTitle: project.pageTitle,
        projectSlug: project.slug,
        failedAt: project.failedAt,
      });
    } else if (project.status === "spec_ready" && (project.unconfirmedChecksCount ?? 0) > 0) {
      items.push({
        kind: "checks_waiting",
        projectId: project.id,
        projectName: project.name,
        projectPageTitle: project.pageTitle,
        projectSlug: project.slug,
        count: project.unconfirmedChecksCount ?? 0,
      });
    }
    if (
      project.domain &&
      (project.domain.state === "records_wrong" || project.domain.state === "stopped_working")
    ) {
      items.push({
        kind: "domain_needs_attention",
        projectId: project.id,
        projectName: project.name,
        projectPageTitle: project.pageTitle,
        projectSlug: project.slug,
        domain: project.domain.domain,
        domainState: project.domain.state,
        lastError: project.domain.lastError,
      });
    }
  }

  return items;
};

export const getNeedsAttention = async (
  db: Db,
  tenantId: number,
  now: Date = new Date()
): Promise<readonly AttentionItem[]> => {
  const last = db
    .selectDistinctOn([builds.projectId], {
      projectId: builds.projectId,
      status: builds.status,
      startedAt: builds.startedAt,
      finishedAt: builds.finishedAt,
    })
    .from(builds)
    .where(ne(builds.status, "queued"))
    .orderBy(builds.projectId, desc(builds.id))
    .as("last_attention_build");

  const [rows, settings, monthCostUsd] = await Promise.all([
    db
      .select({
        id: projects.id,
        name: projects.name,
        pageTitle: projects.pageTitle,
        slug: projects.slug,
        status: projects.status,
        latestBuildStatus: last.status,
        latestStartedAt: last.startedAt,
        latestFinishedAt: last.finishedAt,
        domainName: projectDomains.domain,
        domainState: projectDomains.state,
        domainLastError: projectDomains.lastError,
      })
      .from(projects)
      .leftJoin(last, eq(last.projectId, projects.id))
      .leftJoin(projectDomains, eq(projectDomains.projectId, projects.id))
      .where(eq(projects.tenantId, tenantId))
      .orderBy(desc(projects.id)),
    getTenantSpending(db, tenantId),
    currentMonthBuildingSpend(db, tenantId, undefined, now),
  ]);

  const specReadyIds = rows.filter((row) => row.status === "spec_ready").map((row) => row.id);
  const unconfirmedCounts = new Map<number, number>(
    await Promise.all(
      specReadyIds.map(async (projectId): Promise<readonly [number, number]> => {
        const headsUps = await getProjectHeadsUps(db, projectId);
        return [projectId, headsUps.unconfirmedChecks.length];
      })
    )
  );

  return buildNeedsAttention({
    projects: rows.map((row) => ({
      id: row.id,
      name: row.name,
      pageTitle: row.pageTitle,
      slug: row.slug,
      status: row.status,
      latestBuildStatus: row.latestBuildStatus,
      failedAt: row.latestFinishedAt ?? row.latestStartedAt ?? null,
      unconfirmedChecksCount: unconfirmedCounts.get(row.id) ?? 0,
      domain:
        row.domainName && row.domainState
          ? {
              domain: row.domainName,
              state: row.domainState,
              lastError: row.domainLastError ?? null,
            }
          : null,
    })),
    monthCostUsd,
    allowanceUsd: settings.allowanceUsd,
    monthlyLimitUsd: settings.monthlyLimitUsd,
  });
};
