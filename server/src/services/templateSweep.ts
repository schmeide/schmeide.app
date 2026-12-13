// Admin template sweep: listing built apps behind schmeide/template and queuing upgrades (#206).
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { builds, projects, tenants, type Project, type TENANT_STATES } from "../db/schema.ts";
import { BUILDS_OFF, BusinessSuspendedError, ConflictError } from "./errors.ts";
import { updateProjectTemplate, type Deps } from "./projects.ts";
import { isTemplateBehind, isValidSha } from "./templateUpdate.ts";

// Statuses of apps that have (or had) a workspace. Unbuilt draft/spec projects are excluded.
export const BUILT_PROJECT_STATUSES: readonly Project["status"][] = [
  "building",
  "live",
  "failed",
  "stopped",
] as const;

const BUILT_STATUS_SET: ReadonlySet<Project["status"]> = new Set(BUILT_PROJECT_STATUSES);

export const isBuiltProjectStatus = (status: Project["status"]): boolean =>
  BUILT_STATUS_SET.has(status);

export type TemplateSweepCandidate = {
  readonly id: number;
  readonly name: string;
  readonly slug: string;
  readonly tenantId: number;
  readonly tenantName: string;
  readonly tenantState: (typeof TENANT_STATES)[number];
  readonly status: Project["status"];
  readonly templateSha: string | null;
  readonly hasRunningInitialBuild?: boolean;
  readonly pendingTemplateBuildId: number | null;
  readonly lastFailedTemplateError: string | null;
  readonly lastFailedTemplateAt: Date | null;
};

export type BehindTemplateProject = {
  readonly id: number;
  readonly name: string;
  readonly slug: string;
  readonly tenantId: number;
  readonly tenantName: string;
  readonly tenantState: (typeof TENANT_STATES)[number];
  readonly status: Project["status"];
  readonly templateSha: string | null;
  readonly pendingTemplateBuildId: number | null;
  readonly lastFailedTemplateError: string | null;
  readonly lastFailedTemplateAt: Date | null;
};

export type ProjectsBehindTemplate = {
  readonly latestTemplateSha: string | null;
  readonly behind: readonly BehindTemplateProject[];
};

export type SweepResult = {
  readonly latestTemplateSha: string;
  readonly queued: number;
  readonly skipped: number;
  readonly projectIds: readonly number[];
};

export type QueueTemplateUpgrade = (input: {
  readonly id: number;
  readonly byUserId?: string;
  readonly latestTemplateSha: string;
}) => Promise<unknown>;

// Filters candidate rows down to built apps behind `latestSha`.
export const selectProjectsBehindTemplate = (
  candidates: readonly TemplateSweepCandidate[],
  latestSha: string | null
): ProjectsBehindTemplate => {
  if (!isValidSha(latestSha)) {
    return { latestTemplateSha: null, behind: [] };
  }
  const behind: readonly BehindTemplateProject[] = candidates
    .filter(
      (candidate) =>
        isBuiltProjectStatus(candidate.status) &&
        !(candidate.status === "building" && candidate.hasRunningInitialBuild) &&
        isTemplateBehind(candidate.templateSha, latestSha)
    )
    .map(
      ({
        id,
        name,
        slug,
        tenantId,
        tenantName,
        tenantState,
        status,
        templateSha,
        pendingTemplateBuildId,
        lastFailedTemplateError,
        lastFailedTemplateAt,
      }) => ({
        id,
        name,
        slug,
        tenantId,
        tenantName,
        tenantState,
        status,
        templateSha,
        pendingTemplateBuildId,
        lastFailedTemplateError,
        lastFailedTemplateAt,
      })
    );
  return { latestTemplateSha: latestSha, behind };
};

// Splits behind apps into those eligible for queuing now vs. those skipped because a template
// upgrade is already running/queued or their business is suspended.
export const partitionEligibleForSweep = (
  behind: readonly BehindTemplateProject[]
): {
  readonly eligible: readonly BehindTemplateProject[];
  readonly skipped: readonly BehindTemplateProject[];
} => {
  const eligible: BehindTemplateProject[] = [];
  const skipped: BehindTemplateProject[] = [];
  for (const project of behind) {
    if (project.pendingTemplateBuildId === null && project.tenantState === "active") {
      eligible.push(project);
    } else {
      skipped.push(project);
    }
  }
  return { eligible, skipped };
};

// Queues a template upgrade on every eligible behind project, skipping projects that already have
// a pending template upgrade, belong to a suspended business, or hit a concurrent conflict.
export const sweepProjectsBehindTemplate = async (
  behind: readonly BehindTemplateProject[],
  options: {
    readonly latestSha: string;
    readonly actorUserId?: string;
    readonly queueUpgrade: QueueTemplateUpgrade;
  }
): Promise<SweepResult> => {
  const { eligible, skipped: initiallySkipped } = partitionEligibleForSweep(behind);
  const queuedIds: number[] = [];
  let skipped = initiallySkipped.length;

  for (const project of eligible) {
    try {
      await options.queueUpgrade({
        id: project.id,
        byUserId: options.actorUserId,
        latestTemplateSha: options.latestSha,
      });
      queuedIds.push(project.id);
    } catch (error) {
      if (error instanceof ConflictError || error instanceof BusinessSuspendedError) {
        skipped += 1;
        continue;
      }
      throw error;
    }
  }

  return {
    latestTemplateSha: options.latestSha,
    queued: queuedIds.length,
    skipped,
    projectIds: queuedIds,
  };
};

const toDate = (value: Date | string | null | undefined): Date | null => {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value : new Date(value);
};

// Lists every built app whose templateSha is behind `latestSha`, along with any queued/running
// template upgrade and the reason from its latest finished template upgrade if that one failed.
export const listProjectsBehindTemplate = async (
  db: Db,
  latestSha: string | null
): Promise<ProjectsBehindTemplate> => {
  if (!isValidSha(latestSha)) {
    return { latestTemplateSha: null, behind: [] };
  }

  const pendingTemplate = db
    .selectDistinctOn([builds.projectId], {
      projectId: builds.projectId,
      id: builds.id,
    })
    .from(builds)
    .where(and(eq(builds.kind, "template"), inArray(builds.status, ["queued", "running"])))
    .orderBy(builds.projectId, asc(builds.id))
    .as("pending_template");

  const lastFinishedTemplate = db
    .selectDistinctOn([builds.projectId], {
      projectId: builds.projectId,
      status: builds.status,
      error: builds.error,
      finishedAt: builds.finishedAt,
      startedAt: builds.startedAt,
    })
    .from(builds)
    .where(and(eq(builds.kind, "template"), inArray(builds.status, ["passed", "failed"])))
    .orderBy(builds.projectId, desc(builds.id))
    .as("last_finished_template");

  const rows = await db
    .select({
      id: projects.id,
      name: projects.name,
      slug: projects.slug,
      tenantId: tenants.id,
      tenantName: tenants.name,
      tenantState: tenants.state,
      status: projects.status,
      templateSha: projects.templateSha,
      hasRunningInitialBuild: sql<boolean>`exists(select 1 from ${builds} b where b.project_id = ${projects.id} and b.kind = 'initial' and b.status = 'running')`,
      pendingTemplateBuildId: pendingTemplate.id,
      lastTemplateStatus: lastFinishedTemplate.status,
      lastTemplateError: lastFinishedTemplate.error,
      lastTemplateFinishedAt: lastFinishedTemplate.finishedAt,
      lastTemplateStartedAt: lastFinishedTemplate.startedAt,
    })
    .from(projects)
    .innerJoin(tenants, eq(tenants.id, projects.tenantId))
    .leftJoin(pendingTemplate, eq(pendingTemplate.projectId, projects.id))
    .leftJoin(lastFinishedTemplate, eq(lastFinishedTemplate.projectId, projects.id))
    .where(
      and(
        inArray(projects.status, [...BUILT_PROJECT_STATUSES]),
        or(isNull(projects.templateSha), ne(projects.templateSha, latestSha))
      )
    )
    .orderBy(desc(projects.id));

  const candidates: readonly TemplateSweepCandidate[] = rows.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    tenantId: row.tenantId,
    tenantName: row.tenantName,
    tenantState: row.tenantState,
    status: row.status,
    templateSha: row.templateSha,
    hasRunningInitialBuild: Boolean(row.hasRunningInitialBuild),
    pendingTemplateBuildId: row.pendingTemplateBuildId ?? null,
    lastFailedTemplateError: row.lastTemplateStatus === "failed" ? row.lastTemplateError : null,
    lastFailedTemplateAt:
      row.lastTemplateStatus === "failed"
        ? toDate(row.lastTemplateFinishedAt ?? row.lastTemplateStartedAt)
        : null,
  }));

  return selectProjectsBehindTemplate(candidates, latestSha);
};

// Queues a `template` build on every eligible built project behind `latestSha` through the
// project's standard change queue, never touching production directly.
export const upgradeAllBehindTemplate = async (
  deps: Deps,
  options: {
    readonly latestSha: string | null;
    readonly actorUserId?: string;
    readonly queueUpgrade?: QueueTemplateUpgrade;
  }
): Promise<SweepResult> => {
  if (deps.buildsOff) throw new ConflictError(BUILDS_OFF);
  if (!isValidSha(options.latestSha)) {
    throw new ConflictError(
      "The latest project template could not be checked right now. Try again shortly."
    );
  }
  const { behind } = await listProjectsBehindTemplate(deps.db, options.latestSha);
  const queueUpgrade: QueueTemplateUpgrade =
    options.queueUpgrade ?? ((input) => updateProjectTemplate(deps, input));
  return sweepProjectsBehindTemplate(behind, {
    latestSha: options.latestSha,
    actorUserId: options.actorUserId,
    queueUpgrade,
  });
};
