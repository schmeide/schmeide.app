import type { query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { and, asc, desc, eq, gt, isNotNull, lt, ne, notInArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { Db } from "../db/client.ts";
import {
  agentRuns,
  buildDependencies,
  buildEvents,
  buildSchemas,
  builds,
  projects,
  usage,
  users,
  type Build,
  type BuildEvent,
  type BuildEventKind,
  type NewAgentRun,
  type NewUsage,
  type RunKind,
  projectIdSchema,
} from "../db/schema.ts";
import type { BuildSchemaTable } from "./schemaCheck.ts";
import { NotFoundError } from "./errors.ts";
import { isValidSha } from "./templateUpdate.ts";
import {
  SCHMEIDE_OWN_KINDS,
  customerPriceFor,
  customerUsage,
  liveCustomerCost,
  roundUsd,
} from "./metering.ts";

export { customerUsage };

const EVENTS_PAGE = 500;

// What a passed build ships (#270); a later round of the same build replaces it.
export const recordDependencies = (
  db: Db,
  buildId: number,
  dependencies: readonly { dir: string; name: string; version: string; license: string | null }[]
): Promise<void> =>
  db.transaction(async (tx) => {
    await tx.delete(buildDependencies).where(eq(buildDependencies.buildId, buildId));
    if (dependencies.length > 0)
      await tx
        .insert(buildDependencies)
        .values(dependencies.map((dependency) => ({ buildId, ...dependency })));
  });

// The database tables and columns a passed build's migrations define (#265); a later round
// of the same build replaces it.
export const recordBuildSchema = async (
  db: Db,
  buildId: number,
  tables: readonly BuildSchemaTable[]
): Promise<void> => {
  const now = new Date();
  await db
    .insert(buildSchemas)
    .values({ buildId, tables, recordedAt: now })
    .onConflictDoUpdate({
      target: buildSchemas.buildId,
      set: { tables, recordedAt: now },
    });
};

export const appendEvent = async (
  db: Db,
  buildId: number,
  kind: BuildEventKind,
  message: string
): Promise<BuildEvent> => {
  const [event] = await db.insert(buildEvents).values({ buildId, kind, message }).returning();
  return event;
};

// Pages forward from afterId, so a poller passes the last id it saw.
export const listEvents = (
  db: Db,
  buildId: number,
  afterId: number
): Promise<readonly BuildEvent[]> =>
  db
    .select()
    .from(buildEvents)
    .where(and(eq(buildEvents.buildId, buildId), gt(buildEvents.id, afterId)))
    .orderBy(asc(buildEvents.id))
    .limit(EVENTS_PAGE);

export const getBuild = async (db: Db, buildId: number): Promise<Build> => {
  const [build] = await db.select().from(builds).where(eq(builds.id, buildId));
  if (!build) throw new NotFoundError(`Build ${buildId} not found`);
  return build;
};

// A page of a project's history, newest first. `cursor` is the id of the last build already shown.
export const buildListSchema = projectIdSchema.extend({
  cursor: z.number().int().positive().nullish(),
  limit: z.number().int().min(1).max(100).default(20),
});

export type ListedBuild = Pick<
  Build,
  "id" | "kind" | "request" | "status" | "error" | "startedAt" | "finishedAt"
> & {
  readonly costUsd: number;
  readonly charged: boolean | null;
  readonly chargedUsd: number | null;
  readonly runningCostUsd: number;
  readonly version: number | null;
  // The version whose commit this build was built on (#231); null for the first version or releases.
  readonly parentVersion: number | null;
  // The version whose commit this build ran: a promote's, roll back's, or branch's target.
  readonly movedTo: number | null;
  // Who asked for it, when a person did and is still known.
  readonly by: string | null;
};

const numbered = alias(builds, "numbered");
const parent = alias(builds, "parent");

// Every build that has started, with what it cost the customer; waiting changes are not history yet.
export const listBuilds = async (
  db: Db,
  { id, cursor, limit }: z.infer<typeof buildListSchema>
): Promise<{ readonly builds: readonly ListedBuild[]; readonly nextCursor: number | null }> => {
  const rows = await db
    .select({
      id: builds.id,
      kind: builds.kind,
      request: builds.request,
      status: builds.status,
      error: builds.error,
      startedAt: builds.startedAt,
      finishedAt: builds.finishedAt,
      costUsd: sql<number>`coalesce(sum(${usage.costUsd}::numeric), 0)`.mapWith(Number),
      charged: builds.charged,
      chargedUsd: builds.chargedUsd,
      version: builds.version,
      parentVersion: sql<
        number | null
      >`(select ${parent.version} from ${builds} as "parent" where ${parent.projectId} = ${builds.projectId} and ${parent.commit} = ${builds.baseCommit} and ${parent.version} is not null order by ${parent.version} asc limit 1)`,
      movedTo: sql<
        number | null
      >`(select ${numbered.version} from ${builds} as "numbered" where ${numbered.projectId} = ${builds.projectId} and ${numbered.commit} = ${builds.commit} and ${numbered.version} is not null limit 1)`,
      by: users.name,
    })
    .from(builds)
    .leftJoin(usage, and(eq(usage.buildId, builds.id), customerUsage))
    .leftJoin(users, eq(users.id, builds.byUserId))
    .where(
      and(
        eq(builds.projectId, id),
        ne(builds.status, "queued"),
        cursor ? lt(builds.id, cursor) : undefined
      )
    )
    .groupBy(builds.id, users.name)
    .orderBy(desc(builds.id))
    .limit(limit + 1);
  const page: readonly ListedBuild[] = rows.slice(0, limit).map((row) => {
    if (row.status === "running") {
      return {
        ...row,
        charged: null,
        chargedUsd: null,
        runningCostUsd: liveCustomerCost(row.costUsd),
      };
    }
    const resolved =
      row.charged !== null && row.chargedUsd !== null
        ? { charged: row.charged, chargedUsd: roundUsd(row.chargedUsd) }
        : customerPriceFor(row.costUsd, row.status);
    return {
      ...row,
      charged: resolved.charged,
      chargedUsd: resolved.chargedUsd,
      runningCostUsd: 0,
    };
  });
  return { builds: page, nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
};

// `canceled` records that the person stopped the build. It stores no error: nothing went wrong.
// Freezes `charged` and `chargedUsd` once so later pricing changes never rewrite history (#83).
export const finishBuild = async (
  db: Db,
  buildId: number,
  error?: string,
  outcome: "failed" | "canceled" = "failed"
): Promise<Build> => {
  const canceled = outcome === "canceled";
  const status: Build["status"] = canceled ? "canceled" : error ? "failed" : "passed";
  const [usageRow] = await db
    .select({
      rawCostUsd: sql<number>`coalesce(sum(${usage.costUsd}::numeric), 0)`.mapWith(Number),
    })
    .from(usage)
    .where(and(eq(usage.buildId, buildId), customerUsage));
  const price = customerPriceFor(usageRow?.rawCostUsd ?? 0, status);
  const [build] = await db
    .update(builds)
    .set({
      status,
      error: canceled ? null : (error ?? null),
      finishedAt: new Date(),
      charged: sql`coalesce(${builds.charged}, ${price.charged})`,
      chargedUsd: sql`coalesce(${builds.chargedUsd}, ${price.chargedUsd})`,
    })
    .where(eq(builds.id, buildId))
    .returning();
  if (status === "passed" && build.kind === "template" && isValidSha(build.templateSha)) {
    await db
      .update(projects)
      .set({ templateSha: build.templateSha })
      .where(eq(projects.id, build.projectId));
  }
  return build;
};

// Building time is each finished build's start to finish: what a person waited, checks and publishing
// included. A queued change's start is set when it actually starts (startNextChange), so its wait
// is not counted. Failed builds, canceled ones among them, are summed apart as well. Every kind
// counts: a `promote` or `discard` runs no builder, but a person waits for it like any build.
const buildMs = sql`extract(epoch from ${builds.finishedAt} - ${builds.startedAt}) * 1000`;
export const buildingTime = {
  buildingMs: sql<number>`coalesce(round(sum(${buildMs})), 0)`.mapWith(Number),
  failedBuildingMs:
    sql<number>`coalesce(round(sum(${buildMs}) filter (where ${builds.status} in ('failed', 'canceled'))), 0)`.mapWith(
      Number
    ),
};
export const finishedBuild = isNotNull(builds.finishedAt);

export const builderRun = notInArray(agentRuns.runKind, [...SCHMEIDE_OWN_KINDS]);

// Builder time is how long the model itself ran, over every recorded run but summaries.
export const builderTime = {
  builderMs: sql<number>`coalesce(sum(${agentRuns.durationMs}), 0)`.mapWith(Number),
};

// One agent run as its SDK result reports it: the run with its time, and one usage row per model.
export type RunUsage = { readonly run: NewAgentRun; readonly models: readonly NewUsage[] };

// null when nothing ran: a fake agent command stands in for the model.
export const recordUsage = async (db: Db, used: RunUsage | null): Promise<void> => {
  if (!used) return;
  await db.transaction(async (tx) => {
    const [run] = await tx.insert(agentRuns).values(used.run).returning({ id: agentRuns.id });
    if (used.models.length > 0)
      await tx.insert(usage).values(used.models.map((row) => ({ ...row, runId: run.id })));
  });
};

// The Claude Agent SDK entry point; tests pass a stand-in.
export type Query = typeof query;

// buildId is null for model calls made outside a build: writing a spec, asking an interview question.
export const runUsage = (
  message: Extract<SDKMessage, { type: "result" }>,
  projectId: number,
  buildId: number | null,
  runKind: RunKind
): RunUsage => ({
  run: { projectId, buildId, runKind, durationMs: Math.round(message.duration_ms) },
  models: Object.entries(message.modelUsage).map(([model, used]) => ({
    projectId,
    buildId,
    runKind,
    model,
    inputTokens: used.inputTokens,
    outputTokens: used.outputTokens,
    cacheReadTokens: used.cacheReadInputTokens,
    cacheCreationTokens: used.cacheCreationInputTokens,
    costUsd: used.costUSD,
  })),
});
