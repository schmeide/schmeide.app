import { chmod, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { WorkflowExecutionAlreadyStartedError, type WorkflowClient } from "@temporalio/client";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  ne,
  notLike,
  or,
  sql,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { Db } from "../db/client.ts";
import {
  agentRuns,
  appDataImports,
  appInvites,
  appStats,
  appTakedowns,
  appTrafficDaily,
  buildEvents,
  buildFiles,
  builds,
  buildSummaries,
  databaseCopies,
  files,
  interviewQuestions,
  interviews,
  planItems,
  readBacks,
  projectAcceptance,
  projectAccess,
  projectConfirmations,
  projectDesigns,
  projectDomains,
  projectIcons,
  projectLifecycle,
  projectMockups,
  projectMovingOver,
  projectQuestions,
  projects,
  projectStatsState,
  projectTiers,
  usage,
  users,
  type Build,
  type DatabaseCopy,
  type Project,
  type ProjectOfflineReason,
  type Today,
} from "../db/schema.ts";
import type {
  buildWorkflow,
  deleteWorkflow,
  specWorkflow,
  restartWorkflow,
  stopWorkflow,
} from "../temporal/workflows.ts";
import { getProjectTrafficSummary } from "./activity.ts";
import { getProjectAccess, setProjectAccessMode } from "./appAccess.ts";
import {
  appendEvent,
  builderRun,
  builderTime,
  buildingTime,
  customerUsage,
  finishBuild,
  finishedBuild,
  getBuild,
} from "./builds.ts";
import { assertActive, businessSuspended } from "./businesses.ts";
import {
  BUILDS_OFF,
  BadInputError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UploadRefusedError,
} from "./errors.ts";
import { estimateChangeRequest, estimateInitialBuild, type BuildEstimate } from "./estimate.ts";
import { acceptUpload, passingScanner, type FileScanner } from "./fileScan.ts";
import type { FileStore } from "./fileStore.ts";
import {
  assertTextHeadsUpsAllowed,
  formatCantBuildHeadsUpMessage,
  formatUnconfirmedChecksMessage,
  getProjectHeadsUps,
} from "./headsUps.ts";
import {
  checkSpendingLimitForBuild,
  customerPriceFor,
  projectMonthCosts,
  runningBuildCost,
} from "./metering.ts";
import { listMovingOverSummaries, type MovingOverSummary } from "./movingOver.ts";
import { copyOf } from "./resources.ts";
import { recordFlaggedRequest } from "./review.ts";
import {
  LOGO_FILE_PREFIX,
  LOGO_MIME,
  isLogoType,
  logoFileName,
  primaryBrandColor,
  updateBrandColors,
  validateAndStripLogo,
} from "./site.ts";
import { parseSpecSections, type SpecSections } from "./spec.ts";
import { isTemplateBehind, isValidSha } from "./templateUpdate.ts";
import {
  evaluateChangeDrift,
  formatTierRefusalMessage,
  getProjectTier,
  recomputeProjectTier,
  recomputeProjectTierWithBuilds,
  type ChangeDriftEvaluation,
  type ProjectTierInfo,
} from "./tiers.ts";
import {
  changesOnBranch,
  commitLineOf,
  leftOutByPromote,
  validateBringBack,
  validateWorkFrom,
  type LeftOutVersion,
} from "./versionBranch.ts";

export const FIRST_WEB_PORT = 8100;
export const FIRST_TEST_DB_PORT = 5600;

export type Deps = {
  readonly db: Db;
  readonly workflows: Pick<WorkflowClient, "start" | "getHandle">;
  readonly taskQueue: string;
  // SCHMEIDE_BUILDS=off: nothing builds, deploys, or stops (assertBuildsOn).
  readonly buildsOff?: boolean;
  // Review queue directory for recording tier changes and flagged requests (#263).
  readonly dataDir?: string;
};

const assertBuildsOn = ({ buildsOff }: Pick<Deps, "buildsOff">): void => {
  if (buildsOff) throw new ConflictError(BUILDS_OFF);
};

type Status = Project["status"];

export const TAKEN_OFFLINE_ERROR =
  "This app was taken offline by Schmeide and cannot be changed or put live.";

const assertNotTakenOffline = (project: Pick<Project, "status">): void => {
  if (project.status === "taken_offline") throw new ForbiddenError(TAKEN_OFFLINE_ERROR);
};

// A status as the page names it (`copy.status[status].label` in data/copy.ts; keep the two the
// same), quoted, so an error never shows the enum value.
export const statusWord = (status: Status): string =>
  `“${
    {
      draft: "Describing",
      spec_generating: "Writing the spec",
      spec_ready: "Spec ready to review",
      building: "Building",
      live: "Live",
      failed: "Build failed",
      stopped: "Offline",
      taken_offline: "Taken offline",
    }[status]
  }”`;

// "A, B or C".
const either = (words: readonly string[]): string =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`;

export const slugify = (name: string): string =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "") || "project";

// Port n for the stack, test database port n for its throwaway Postgres.
export const testDbPort = (project: Pick<Project, "webPort">): number =>
  FIRST_TEST_DB_PORT + project.webPort - FIRST_WEB_PORT;

const uniqueSlug = async (db: Db, base: string): Promise<string> => {
  const taken = new Set(
    (
      await db
        .select({ slug: projects.slug })
        .from(projects)
        .where(like(projects.slug, `${base}%`))
    ).map((row) => row.slug)
  );
  const candidates = [base, ...Array.from({ length: taken.size }, (_, i) => `${base}-${i + 2}`)];
  return candidates.find((slug) => !taken.has(slug)) ?? `${base}-${taken.size + 2}`;
};

const NAME_MAX = 40;
const OPENERS = [
  /^(i|we)\s+(need|want|would like|'d like)\s+/i,
  /^(a way to|an app (for|to|that)|something (to|for|that)|an?|to)\s+/i,
] as const;

const withoutOpeners = (text: string): string => {
  const shorter = OPENERS.reduce((rest, opener) => rest.replace(opener, ""), text);
  return shorter === text ? text : withoutOpeners(shorter);
};

const fitWords = (words: readonly string[]): readonly string[] =>
  words.reduce<{ readonly kept: readonly string[]; readonly full: boolean }>(
    (state, word) => {
      if (state.full) return state;
      const next = [...state.kept, word];
      return state.kept.length === 0 || next.join(" ").length <= NAME_MAX
        ? { kept: next, full: false }
        : { ...state, full: true };
    },
    { kept: [], full: false }
  ).kept;

export const suggestName = (need: string): string => {
  const [sentence = ""] = need.trim().split(/[.!?\n]/);
  const [first = ""] = withoutOpeners(sentence.trim()).split(/\s+and\s+/i);
  const name = fitWords(first.split(/\s+/).filter(Boolean)).join(" ").slice(0, NAME_MAX);
  return name ? name[0].toUpperCase() + name.slice(1) : "My app";
};

export const todayAnswer = (today: Today): string =>
  [
    "They already have something that does this job today. They want it kept, improved, or replaced without losing anything.",
    `What they use today: ${today.uses.join("; ")}`,
    ...(today.keep
      ? [`What works well and must not change: ${today.keep}`]
      : today.keepDecided
        ? ["What must not change: left for you to decide"]
        : []),
    `What gets in their way today: ${today.fix}`,
  ].join("\n");

export type NewProject = {
  readonly tenantId: number;
  readonly name?: string;
  readonly need?: string;
  readonly today?: Today;
  readonly dataDir?: string;
};

// Slug and port are picked by read-then-insert; a concurrent create can take them first, so a
// unique violation (Postgres 23505) retries with fresh picks.
export const createProject = async (db: Db, input: NewProject, attempts = 5): Promise<Project> => {
  const { today } = input;
  const need = [input.need, today && todayAnswer(today)].filter(Boolean).join("\n\n");
  const name = input.name ?? suggestName(input.need ?? today?.fix ?? "");
  try {
    return await db.transaction(async (transaction) => {
      const tx = transaction as unknown as Db;
      const slug = await uniqueSlug(tx, slugify(name));
      const [project] = await tx
        .insert(projects)
        .values({
          tenantId: input.tenantId,
          slug,
          name,
          need,
          webPort: sql`(select coalesce(max(${projects.webPort}) + 1, ${FIRST_WEB_PORT}) from ${projects})`,
        })
        .returning();
      if (today) {
        await tx.insert(planItems).values(
          today.uses.map((text) => ({
            projectId: project.id,
            section: "replaces" as const,
            text,
          }))
        );
      }
      await recomputeProjectTier(tx, project.id, {
        dataDir: input.dataDir,
        tenantId: project.tenantId,
      });
      return project;
    });
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code !== "23505" || attempts <= 1) throw error;
    return createProject(db, input, attempts - 1);
  }
};

export type ListedProject = Project & {
  // The latest build that ran, so a canceled one is not shown as a failure. Null before any build.
  readonly latestBuildStatus: Build["status"] | null;
  // The latest build that changed the app (`change`, `initial`, or `site`), for the dashboard card.
  // For an `initial` build, `lastChangeRequest` is null because the stored request is the full spec.
  readonly lastChangeRequest: string | null;
  readonly lastChangeAt: Date | null;
  // This UTC month's customer cost for this app: building spend plus hosting when live.
  readonly monthCostUsd: number;
  // Moving-over checklist summary for built apps (#73); null until the first build finishes.
  readonly movingOver: MovingOverSummary | null;
};

export const listProjects = async (db: Db, tenantId: number): Promise<readonly ListedProject[]> => {
  // A waiting change has not run, so it does not decide what the list says about the project.
  const last = db
    .selectDistinctOn([builds.projectId], {
      projectId: builds.projectId,
      status: builds.status,
    })
    .from(builds)
    .where(ne(builds.status, "queued"))
    .orderBy(builds.projectId, desc(builds.id))
    .as("last_build");
  const lastChange = db
    .selectDistinctOn([builds.projectId], {
      projectId: builds.projectId,
      kind: builds.kind,
      request: builds.request,
      startedAt: builds.startedAt,
      finishedAt: builds.finishedAt,
    })
    .from(builds)
    .where(and(ne(builds.status, "queued"), inArray(builds.kind, ["initial", "change", "site"])))
    .orderBy(builds.projectId, desc(builds.id))
    .as("last_change");
  const rows = await db
    .select({
      project: projects,
      latestBuildStatus: last.status,
      lastChangeKind: lastChange.kind,
      lastChangeRequest: lastChange.request,
      lastChangeStartedAt: lastChange.startedAt,
      lastChangeFinishedAt: lastChange.finishedAt,
    })
    .from(projects)
    .leftJoin(last, eq(last.projectId, projects.id))
    .leftJoin(lastChange, eq(lastChange.projectId, projects.id))
    .where(eq(projects.tenantId, tenantId))
    .orderBy(desc(projects.id));
  if (rows.length === 0) return [];
  const listed = rows.map(({ project }) => project);
  const projectIds = listed.map(({ id }) => id);
  const [monthCosts, passedRows] = await Promise.all([
    projectMonthCosts(db, tenantId, listed),
    db
      .selectDistinct({ projectId: builds.projectId })
      .from(builds)
      .where(and(inArray(builds.projectId, projectIds), eq(builds.status, "passed"))),
  ]);
  const passedIds = new Set(passedRows.map((row) => row.projectId));
  const builtIds = listed
    .filter(
      (project) =>
        passedIds.has(project.id) || project.status === "live" || project.status === "stopped"
    )
    .map(({ id }) => id);
  const movingOverByProject = await listMovingOverSummaries(db, builtIds);
  return rows.map(
    ({
      project,
      latestBuildStatus,
      lastChangeKind,
      lastChangeRequest,
      lastChangeStartedAt,
      lastChangeFinishedAt,
    }) => ({
      ...project,
      latestBuildStatus,
      lastChangeRequest:
        lastChangeKind === null || lastChangeKind === "initial" ? null : lastChangeRequest,
      lastChangeAt: lastChangeFinishedAt ?? lastChangeStartedAt ?? null,
      monthCostUsd: monthCosts.get(project.id) ?? 0,
      movingOver: movingOverByProject.get(project.id) ?? null,
    })
  );
};

export const findProject = async (db: Db, id: number): Promise<Project> => {
  const [project] = await db.select().from(projects).where(eq(projects.id, id));
  if (!project) throw new NotFoundError(`Project ${id} not found`);
  return project;
};

const total = (column: AnyPgColumn) => sql`coalesce(sum(${column}), 0)`.mapWith(Number);

export type UsageTotals = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
  readonly costUsd: number;
};

export type TimeTotals = {
  // Finished builds only; the page adds the running one's time as it runs.
  readonly buildingMs: number;
  readonly failedBuildingMs: number;
  readonly builderMs: number;
  // Some model runs were recorded before their time was, so builderMs leaves them out.
  readonly builderUnrecorded: boolean;
};

export type BuiltChange = Pick<Build, "id" | "request" | "finishedAt">;

// What a promote or a discard does to the passed builds staging holds: marks them put live, or
// thrown away. Builds of what staging holds are exactly the passed ones not yet marked.
const onStagingOnly = (projectId: number) =>
  and(
    eq(builds.projectId, projectId),
    eq(builds.status, "passed"),
    isNull(builds.release),
    inArray(builds.kind, ["initial", "change", "site", "template"])
  );

export const markReleased = async (
  db: Db,
  projectId: number,
  release: NonNullable<Build["release"]>
): Promise<void> => {
  await db.update(builds).set({ release }).where(onStagingOnly(projectId));
};

type NumberedVersion = Pick<
  Build,
  "version" | "commit" | "baseCommit" | "additive" | "kind" | "request"
>;

const numberedVersions = (db: Db, projectId: number): Promise<readonly NumberedVersion[]> =>
  db
    .select({
      version: builds.version,
      commit: builds.commit,
      baseCommit: builds.baseCommit,
      additive: builds.additive,
      kind: builds.kind,
      request: builds.request,
    })
    .from(builds)
    .where(and(eq(builds.projectId, projectId), isNotNull(builds.version)))
    .orderBy(asc(builds.version));

const lineOf = (versions: readonly NumberedVersion[], commit: string | null): Set<string> =>
  commitLineOf(versions, commit);

// How many versions staging has that production does not: those on staging's line that are not
// on production's. Live is production's commit, not the `release` flags, which a roll back leaves
// as history. Staging on a commit with no number (an app from before versions) counts the flags.
const unreleasedCount = async (
  db: Db,
  projectId: number,
  versions?: readonly NumberedVersion[],
  project?: Pick<Project, "stagingCommit" | "productionCommit">
): Promise<number> => {
  const { stagingCommit, productionCommit } = project ?? (await findProject(db, projectId));
  const list = versions ?? (await numberedVersions(db, projectId));
  if (!list.some(({ commit }) => commit === stagingCommit))
    return (await db.select({ count: count() }).from(builds).where(onStagingOnly(projectId)))[0]
      .count;
  const live = lineOf(list, productionCommit);
  const ahead = [...lineOf(list, stagingCommit)].filter((commit) => !live.has(commit));
  return list.filter(({ commit }) => commit !== null && ahead.includes(commit)).length;
};

// Changes built on the branch ending at `baseCommit` (defaults to staging's commit), oldest first.
// Walks `base_commit` ancestors so changes on other branches are omitted (#231), with a legacy
// fallback when commits are absent.
export const builtChanges = async (
  db: Db,
  projectId: number,
  options?: number | { readonly beforeBuildId?: number; readonly baseCommit?: string | null }
): Promise<readonly BuiltChange[]> => {
  const beforeBuildId = typeof options === "number" ? options : options?.beforeBuildId;
  const headCommit =
    typeof options === "object" && options.baseCommit !== undefined
      ? options.baseCommit
      : (await findProject(db, projectId)).stagingCommit;
  const rows = await db
    .select({
      id: builds.id,
      kind: builds.kind,
      request: builds.request,
      finishedAt: builds.finishedAt,
      commit: builds.commit,
      baseCommit: builds.baseCommit,
      release: builds.release,
    })
    .from(builds)
    .where(
      and(
        eq(builds.projectId, projectId),
        inArray(builds.kind, ["initial", "change", "site", "template"]),
        eq(builds.status, "passed"),
        beforeBuildId === undefined ? undefined : lt(builds.id, beforeBuildId)
      )
    )
    .orderBy(asc(builds.id));
  return changesOnBranch(rows, headCommit, beforeBuildId);
};

// The version number of `commit` in the project, or null when it has none (an app live before
// versions existed).
export const versionOfCommit = async (
  db: Db,
  projectId: number,
  commit: string | null
): Promise<number | null> => {
  if (commit === null) return null;
  const [row] = await db
    .select({ version: builds.version })
    .from(builds)
    .where(
      and(eq(builds.projectId, projectId), eq(builds.commit, commit), isNotNull(builds.version))
    )
    .orderBy(asc(builds.version))
    .limit(1);
  return row?.version ?? null;
};

export const getProject = async (
  db: Db,
  id: number,
  options?: {
    readonly latestTemplateSha?: string | null;
    readonly canUpdateTemplate?: boolean;
  }
): Promise<{
  project: Project;
  latestBuild: Build | null;
  // Who asked for the latest build, when a person did: a promote or a discard.
  latestBuildBy: string | null;
  // Dollar cost of the latest build: live running cost while building, frozen chargedUsd once finished (#83).
  latestBuildCostUsd: number;
  queued: readonly Build[];
  changes: readonly BuiltChange[];
  hasIcon: boolean;
  // A build of this project has passed, so the app has been live at least once.
  hasBeenLive: boolean;
  // Changes on staging that production does not have yet.
  unreleased: number;
  usage: UsageTotals;
  time: TimeTotals;
  // The version number of production's commit, and of staging's. Null when that commit was never
  // numbered (an app live before versions existed).
  liveVersion: number | null;
  workingVersion: number | null;
  // Live versions that putting the version being worked on live would leave out (#231).
  leftOut: readonly LeftOutVersion[];
  // Structured spec sections matching the plan, each line linked to its plan item (#81).
  specSections: SpecSections | null;
  // Why the last spec run failed (#37, #81); mirrors `project.specError`.
  specError: Project["specError"];
  // Cost and time estimate for the next initial build while the spec is ready to review (#81).
  estimate: BuildEstimate | null;
  // Latest known schmeide/template commit SHA, and whether an update is offered to this caller (#213).
  latestTemplateSha: string | null;
  templateUpdateAvailable: boolean;
  // Production ingress traffic summary from app_traffic_daily (#334).
  lastVisitAt: Date | null;
  visitsLast30Days: number;
  // Project classification tier and causes (#263).
  tier: ProjectTierInfo;
  // Daily lifecycle state (#335): why and when the app was taken offline by the sweeper.
  lifecycle: {
    readonly offlineReason: ProjectOfflineReason | null;
    readonly offlineSince: Date | null;
  } | null;
}> => {
  const project = await findProject(db, id);
  const [latestBuild] = await db
    .select()
    .from(builds)
    .where(and(eq(builds.projectId, id), ne(builds.status, "queued")))
    .orderBy(desc(builds.id))
    .limit(1);
  const queued = await db
    .select()
    .from(builds)
    .where(and(eq(builds.projectId, id), eq(builds.status, "queued")))
    .orderBy(asc(builds.id));
  const [totals] = await db
    .select({
      inputTokens: total(usage.inputTokens),
      outputTokens: total(usage.outputTokens),
      cacheReadTokens: total(usage.cacheReadTokens),
      cacheCreationTokens: total(usage.cacheCreationTokens),
      costUsd: total(usage.costUsd),
    })
    .from(usage)
    .where(and(eq(usage.projectId, id), customerUsage));
  const [building] = await db
    .select(buildingTime)
    .from(builds)
    .where(and(eq(builds.projectId, id), finishedBuild));
  const [builder] = await db
    .select(builderTime)
    .from(agentRuns)
    .where(and(eq(agentRuns.projectId, id), builderRun));
  const [unrecorded] = await db
    .select({ id: usage.id })
    .from(usage)
    .where(and(eq(usage.projectId, id), isNull(usage.runId)))
    .limit(1);
  const [icon] = await db
    .select({ projectId: projectIcons.projectId })
    .from(projectIcons)
    .where(eq(projectIcons.projectId, id));
  const [passed] = await db
    .select({ id: builds.id })
    .from(builds)
    .where(and(eq(builds.projectId, id), eq(builds.status, "passed")))
    .limit(1);
  const [by] = latestBuild?.byUserId
    ? await db.select({ name: users.name }).from(users).where(eq(users.id, latestBuild.byUserId))
    : [];
  const versions = await numberedVersions(db, id);
  const versionOf = (commit: string | null) =>
    commit === null ? null : (versions.find((row) => row.commit === commit)?.version ?? null);
  const specSections =
    project.specSections ??
    (project.spec !== null
      ? parseSpecSections(
          project.spec,
          await db
            .select()
            .from(planItems)
            .where(eq(planItems.projectId, id))
            .orderBy(asc(planItems.id))
        )
      : null);
  const estimate =
    project.status === "spec_ready"
      ? await estimateInitialBuild(db, project.spec, specSections)
      : null;
  const latestBuildCostUsd = !latestBuild
    ? 0
    : latestBuild.status === "running"
      ? await runningBuildCost(db, latestBuild.id)
      : latestBuild.chargedUsd !== null
        ? latestBuild.chargedUsd
        : customerPriceFor(await runningBuildCost(db, latestBuild.id), latestBuild.status)
            .chargedUsd;
  const latestTemplateSha = isValidSha(options?.latestTemplateSha)
    ? options.latestTemplateSha
    : null;
  const hasApp =
    Boolean(passed) ||
    project.status === "live" ||
    project.status === "stopped" ||
    project.status === "failed";
  const templateUpdateAvailable =
    (options?.canUpdateTemplate ?? true) &&
    hasApp &&
    project.status !== "taken_offline" &&
    isTemplateBehind(project.templateSha, latestTemplateSha);
  const [traffic, tier, lifecycleRows] = await Promise.all([
    getProjectTrafficSummary(db, id),
    getProjectTier(db, id),
    db
      .select({
        offlineReason: projectLifecycle.offlineReason,
        offlineSince: projectLifecycle.offlineSince,
      })
      .from(projectLifecycle)
      .where(eq(projectLifecycle.projectId, id)),
  ]);
  const [lifecycleRow] = lifecycleRows;
  return {
    project,
    latestBuild: latestBuild ?? null,
    latestBuildBy: by?.name ?? null,
    latestBuildCostUsd,
    queued,
    changes: await builtChanges(db, id, { baseCommit: project.stagingCommit }),
    hasIcon: Boolean(icon),
    hasBeenLive: Boolean(passed),
    unreleased: await unreleasedCount(db, id, versions, project),
    usage: totals,
    time: { ...building, ...builder, builderUnrecorded: Boolean(unrecorded) },
    liveVersion: versionOf(project.productionCommit),
    workingVersion: versionOf(project.stagingCommit),
    leftOut: leftOutByPromote(versions, project.productionCommit, project.stagingCommit),
    specSections,
    specError: project.specError,
    estimate,
    latestTemplateSha,
    templateUpdateAvailable,
    lastVisitAt: traffic.lastVisitAt,
    visitsLast30Days: traffic.visitsLast30Days,
    tier,
    lifecycle: lifecycleRow
      ? {
          offlineReason: lifecycleRow.offlineReason ?? null,
          offlineSince: lifecycleRow.offlineSince ?? null,
        }
      : null,
  };
};

// Moves a project between statuses only if it is in one of `from`; this is the state machine.
export const transition = async (
  db: Db,
  id: number,
  from: readonly Status[],
  set: Partial<Project> & { readonly status: Status }
): Promise<Project> => {
  const [project] = await db
    .update(projects)
    .set(set)
    .where(and(eq(projects.id, id), inArray(projects.status, [...from])))
    .returning();
  if (project) return project;
  const current = await findProject(db, id);
  // The page that asked showed an older status; the client refetches it on a conflict.
  throw new ConflictError(
    `This page was out of date: the app is ${statusWord(current.status)} now, and this needs it to be ${either(from.map(statusWord))}.`
  );
};

export const setFeatures = async (
  db: Db,
  input: { readonly id: number; readonly features: string },
  options?: { readonly dataDir?: string }
): Promise<Project> => {
  const project = await transition(db, input.id, ["draft", "spec_ready"], {
    status: "draft",
    features: input.features,
    spec: null,
    specSections: null,
  });
  await recomputeProjectTier(db, project.id, {
    dataDir: options?.dataDir,
    tenantId: project.tenantId,
  });
  return project;
};

export const generateSpec = async (
  { db, workflows, taskQueue, dataDir }: Deps,
  id: number
): Promise<Project> => {
  const current = await findProject(db, id);
  await assertActive(db, current.tenantId);
  // A project is described by typed requests, by the interview's plan, or by both.
  const [planned] = await db
    .select({ id: planItems.id })
    .from(planItems)
    .where(and(eq(planItems.projectId, id), ne(planItems.section, "replaces")))
    .limit(1);
  if (!current.features.trim() && !planned) {
    throw new ConflictError("Add at least one feature first");
  }
  return db.transaction(async (tx) => {
    const project = await transition(tx as unknown as Db, id, ["draft", "spec_ready"], {
      status: "spec_generating",
      specError: null,
    });
    await recomputeProjectTier(tx as unknown as Db, id, {
      dataDir,
      tenantId: project.tenantId,
    });
    await workflows.start<typeof specWorkflow>("specWorkflow", {
      taskQueue,
      workflowId: `spec-${id}-${Date.now()}`,
      args: [id],
    });
    return project;
  });
};

// Every decision about which of a project's builds runs (start now or queue, the queue moving on,
// editing or removing a queued change) takes this lock first, so two of them never interleave.
// It is also what keeps a project to one running build: its builds share the workspace.
const lockProject = async (tx: Db, id: number): Promise<Project> => {
  const [project] = await tx.select().from(projects).where(eq(projects.id, id)).for("update");
  if (!project) throw new NotFoundError(`Project ${id} not found`);
  return project;
};

const hasRunningBuild = async (tx: Db, projectId: number): Promise<boolean> =>
  (
    await tx
      .select({ id: builds.id })
      .from(builds)
      .where(and(eq(builds.projectId, projectId), eq(builds.status, "running")))
      .limit(1)
  ).length > 0;

// Called inside the transaction that marks the build running, so a failed start rolls it back. A
// repeated start (an activity retried after its first start went through) leaves the run alone.
// Every build starts here, so a suspended business's never does, whoever asked, and none does with
// builds off.
const startWorkflow = async (
  { workflows, taskQueue, buildsOff }: Deps,
  tx: Db,
  project: Pick<Project, "tenantId">,
  build: Build
): Promise<void> => {
  assertBuildsOn({ buildsOff });
  await assertActive(tx, project.tenantId);
  try {
    await workflows.start<typeof buildWorkflow>("buildWorkflow", {
      taskQueue,
      workflowId: `build-${build.id}`,
      args: [build.projectId, build.id, build.kind],
    });
  } catch (error) {
    if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
  }
};

const startBuild = async (
  deps: Deps,
  tx: Db,
  id: number,
  from: readonly Status[],
  kind: Build["kind"],
  request: (project: Project) => string,
  values: Pick<
    typeof builds.$inferInsert,
    "commit" | "byUserId" | "fromCopyId" | "fromVersion" | "templateSha" | "estimate"
  > = {}
): Promise<{ project: Project; build: Build }> => {
  // ponytail: builds of different projects run side by side on one worker; a task queue per tenant in production
  const project = await transition(tx, id, from, { status: "building" });
  const estimate =
    values.estimate !== undefined
      ? values.estimate
      : kind === "initial"
        ? await estimateInitialBuild(tx, project.spec, project.specSections)
        : null;
  const [build] = await tx
    .insert(builds)
    .values({ projectId: id, kind, request: request(project), ...values, estimate })
    .returning();
  await startWorkflow(deps, tx, project, build);
  return { project, build };
};

export const approveSpec = (deps: Deps, id: number, byUserId?: string) =>
  deps.db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const project = await lockProject(tx, id);
    if (project.status === "spec_ready") {
      const tierInfo = await recomputeProjectTier(tx, id, {
        dataDir: deps.dataDir,
        tenantId: project.tenantId,
      });
      if (tierInfo.tier === "cant_build" || tierInfo.tier === "needs_review") {
        throw new ForbiddenError(formatTierRefusalMessage(tierInfo));
      }
      const headsUps = await getProjectHeadsUps(tx, id);
      const cantBuild = headsUps.headsUps.filter((item) => item.level === "cant_build");
      if (cantBuild.length > 0) {
        throw new ForbiddenError(formatCantBuildHeadsUpMessage(cantBuild));
      }
      if (headsUps.unconfirmedChecks.length > 0) {
        throw new ForbiddenError(formatUnconfirmedChecksMessage(headsUps.unconfirmedChecks));
      }
    }
    const limit = await checkSpendingLimitForBuild(tx, project.tenantId);
    if (limit.blocked && limit.limitReason) {
      throw new ConflictError(limit.limitReason);
    }
    return startBuild(
      deps,
      tx,
      id,
      ["spec_ready"],
      "initial",
      (current) => current.spec ?? "",
      byUserId ? { byUserId } : {}
    );
  });

// Starts the build now, or queues it behind the project's running build (or when the business's
// monthly spending limit would be exceeded, leaving live apps untouched). Neither with builds off:
// with builds for admins only, another's build can be running (router.ts).
const startOrQueue = async (
  deps: Deps,
  tx: Db,
  project: Project,
  kind: Build["kind"],
  request: string,
  byUserId: string | null = null,
  fromVersion: number | null = null,
  estimate: BuildEstimate | null = null,
  templateSha: string | null = null
): Promise<{ project: Project; build: Build }> => {
  assertBuildsOn(deps);
  const limitCheck =
    kind === "change" || kind === "template"
      ? await checkSpendingLimitForBuild(tx, project.tenantId, {
          estimateHighUsd: estimate?.costHighUsd,
          checkEstimate: true,
        })
      : { blocked: false, limitReason: null };
  if (
    project.status === "building" ||
    (await hasRunningBuild(tx, project.id)) ||
    limitCheck.blocked
  ) {
    const [build] = await tx
      .insert(builds)
      .values({
        projectId: project.id,
        kind,
        request,
        status: "queued",
        limitReason: limitCheck.limitReason,
        byUserId,
        fromVersion,
        templateSha,
        estimate,
      })
      .returning();
    return { project, build };
  }
  return startBuild(deps, tx, project.id, ["live", "failed", "stopped"], kind, () => request, {
    byUserId,
    fromVersion,
    templateSha,
    estimate,
  });
};

const assertChangeDriftAllowed = async (
  tx: Db,
  project: Pick<Project, "id" | "tenantId">,
  request: string,
  options?: { readonly excludeBuildId?: number; readonly dataDir?: string }
): Promise<ChangeDriftEvaluation> => {
  const drift = await evaluateChangeDrift(tx, project.id, request, {
    excludeBuildId: options?.excludeBuildId,
    dataDir: options?.dataDir,
    tenantId: project.tenantId,
  });
  if (drift.projectedTier === "cant_build" || drift.projectedTier === "needs_review") {
    if (options?.dataDir) {
      const topCause = drift.causes.find((cause) => cause.tier === drift.projectedTier);
      await recordFlaggedRequest(options.dataDir, {
        tenantId: project.tenantId,
        projectId: project.id,
        requestText: request.slice(0, 4000),
        rule: topCause?.ruleId ?? null,
        outcome: drift.projectedTier === "cant_build" ? "refused" : "unclassified",
      });
    }
    throw new ForbiddenError(
      drift.refusalMessage ??
        formatTierRefusalMessage({ tier: drift.projectedTier, causes: drift.causes })
    );
  }
  return drift;
};

// On a failed or offline project a change starts now even with changes queued: it is the retry,
// and the queue follows it.
export const requestChange = (
  deps: Deps,
  input: {
    readonly id: number;
    readonly request: string;
    readonly fileIds?: readonly number[];
    // Who asked, for the versions list (#230).
    readonly byUserId?: string;
  }
): Promise<{ project: Project; build: Build; guardrailsNotice?: string }> =>
  deps.db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const project = await lockProject(tx, input.id);
    assertNotTakenOffline(project);
    const fileIds = [...new Set(input.fileIds ?? [])];
    const attached = fileIds.length
      ? await tx
          .select({ id: files.id })
          .from(files)
          .where(
            and(
              eq(files.projectId, input.id),
              inArray(files.id, fileIds),
              notLike(files.originalName, `${LOGO_FILE_PREFIX}%`)
            )
          )
      : [];
    const unknown = fileIds.find((fileId) => !attached.some(({ id }) => id === fileId));
    if (unknown !== undefined) throw new NotFoundError(`File ${unknown} not found`);
    // Check incoming change request for cant_build legal/compliance heads-ups before queueing (#80).
    await assertTextHeadsUpsAllowed(
      deps.dataDir,
      { tenantId: project.tenantId, projectId: project.id },
      { text: input.request, source: "change" }
    );
    // Check the whole app with this change before touching the queue or starting a build (#264).
    // Do not mutate project_tiers here: stored tier updates only when the change is built.
    const drift = await assertChangeDriftAllowed(tx, project, input.request, {
      dataDir: deps.dataDir,
    });
    let guardrailsNotice: string | undefined;
    if (drift.currentTier === "build" && drift.projectedTier === "guardrails") {
      const [access] = await tx
        .select({ mode: projectAccess.mode })
        .from(projectAccess)
        .where(eq(projectAccess.projectId, project.id));
      guardrailsNotice =
        access?.mode === "anyone"
          ? "This change will raise the app to Guardrails when built: a privacy notice will be added, and this app is currently open to anyone so switch access to require sign-in before putting it live."
          : "This change will raise the app to Guardrails when built: a privacy notice will be added and sign-in protection will apply.";
    }
    const estimate = await estimateChangeRequest(tx, input.request);
    const started = await startOrQueue(
      deps,
      tx,
      project,
      "change",
      input.request,
      input.byUserId,
      null,
      estimate
    );
    if (attached.length) {
      await tx
        .insert(buildFiles)
        .values(attached.map(({ id }) => ({ buildId: started.build.id, fileId: id })));
    }
    return guardrailsNotice ? { ...started, guardrailsNotice } : started;
  });

export const SITE_REQUEST = "Apply the page title and icon";
export const LOOK_REQUEST = "Apply the app color and logo";
export const TEMPLATE_UPDATE_REQUEST = "Update to the latest app template";

// Queues or starts a `template` build to update one app to the latest schmeide/template commit (#213).
// `projects.templateSha` moves only when the build passes (services/builds.ts).
export const updateProjectTemplate = (
  deps: Deps,
  input: {
    readonly id: number;
    readonly byUserId?: string;
    readonly latestTemplateSha: string | null;
  }
): Promise<{ project: Project; build: Build }> =>
  deps.db.transaction(async (raw) => {
    assertBuildsOn(deps);
    const tx = raw as unknown as Db;
    const project = await lockProject(tx, input.id);
    assertNotTakenOffline(project);
    await assertActive(tx, project.tenantId);
    const latestSha = input.latestTemplateSha;
    if (!isValidSha(latestSha)) {
      throw new ConflictError(
        "The latest project template could not be checked right now. Try again shortly."
      );
    }
    if (!isTemplateBehind(project.templateSha, latestSha)) {
      throw new ConflictError("This app is already on the latest template.");
    }
    const [existing] = await tx
      .select({ id: builds.id, status: builds.status })
      .from(builds)
      .where(
        and(
          eq(builds.projectId, project.id),
          eq(builds.kind, "template"),
          inArray(builds.status, ["queued", "running"])
        )
      )
      .limit(1);
    if (existing) {
      throw new ConflictError(
        existing.status === "running"
          ? "A template update is already running for this app."
          : "A template update is already queued for this app."
      );
    }
    return startOrQueue(
      deps,
      tx,
      project,
      "template",
      TEMPLATE_UPDATE_REQUEST,
      input.byUserId ?? null,
      null,
      null,
      latestSha
    );
  });

// Stores the page title and icon (null removes it, undefined keeps it). A live or building app gets
// them through a `site` build, which redeploys without the agent; otherwise they are only stored,
// since every deploy applies them.
export const setSite = (
  deps: Deps,
  input: { readonly id: number; readonly title: string; readonly icon?: string | null }
): Promise<Project> =>
  deps.db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const current = await lockProject(tx, input.id);
    assertNotTakenOffline(current);
    const [project] = await tx
      .update(projects)
      .set({ pageTitle: input.title || null })
      .where(eq(projects.id, input.id))
      .returning();
    if (input.icon === null) {
      await tx.delete(projectIcons).where(eq(projectIcons.projectId, input.id));
    } else if (input.icon !== undefined) {
      await tx
        .insert(projectIcons)
        .values({ projectId: input.id, data: input.icon })
        .onConflictDoUpdate({ target: projectIcons.projectId, set: { data: input.icon } });
    }
    if (current.status !== "live" && current.status !== "building") return project;
    // One waiting site build applies whatever is stored when it runs, so a second is not needed.
    const [waiting] = await tx
      .select({ id: builds.id })
      .from(builds)
      .where(
        and(eq(builds.projectId, input.id), eq(builds.status, "queued"), eq(builds.kind, "site"))
      );
    if (waiting) return project;
    return (await startOrQueue(deps, tx, project, "site", SITE_REQUEST)).project;
  });

export type ProjectLook = {
  readonly brandColor: string | null;
  readonly hasLogo: boolean;
  readonly logoMime: string | null;
  readonly logoDataUrl: string | null;
};

const logoRowsOf = (db: Db, projectId: number) =>
  db
    .select()
    .from(files)
    .where(and(eq(files.projectId, projectId), like(files.originalName, `${LOGO_FILE_PREFIX}%`)))
    .orderBy(desc(files.id));

const toLogoDataUrl = (mime: string, bytes: unknown): string | null =>
  Buffer.isBuffer(bytes) ? `data:${mime};base64,${bytes.toString("base64")}` : null;

export const getProjectLook = async (
  db: Db,
  store: FileStore,
  id: number
): Promise<ProjectLook> => {
  const project = await findProject(db, id);
  const [logoRow] = await logoRowsOf(db, id);
  const brandColor = primaryBrandColor(project.brandColors);
  if (!logoRow || !isLogoType(logoRow.type)) {
    return { brandColor, hasLogo: false, logoMime: null, logoDataUrl: null };
  }
  const logoMime = LOGO_MIME[logoRow.type];
  const bytes = await store
    .get({ tenantId: project.tenantId, projectId: project.id, fileId: logoRow.id })
    .catch(() => null);
  return {
    brandColor,
    hasLogo: true,
    logoMime,
    logoDataUrl: toLogoDataUrl(logoMime, bytes),
  };
};

// Stores the project's main brand color and logo (null clears, undefined keeps). Applies on live
// or building apps through a deterministic `site` build without spending agent tokens (#89).
export const setProjectLook = async (
  deps: Deps & { readonly files: FileStore; readonly scanner?: FileScanner },
  input: {
    readonly id: number;
    readonly brandColor?: string | null;
    readonly logo?: string | null;
    readonly uploadedBy?: string | null;
  }
): Promise<ProjectLook> => {
  let preparedLogo: { readonly type: "png" | "jpeg" | "webp"; readonly bytes: Buffer } | null =
    null;
  if (typeof input.logo === "string") {
    const stripped = validateAndStripLogo(input.logo);
    try {
      const accepted = await acceptUpload({
        type: stripped.type,
        bytes: stripped.bytes,
        owner: "mine",
        purpose: "in_app",
        scanner: deps.scanner ?? passingScanner,
      });
      preparedLogo = { type: stripped.type, bytes: accepted };
    } catch (error) {
      if (error instanceof UploadRefusedError) {
        throw new BadInputError(error.message);
      }
      throw error;
    }
  }

  const removedKeys: {
    readonly tenantId: number;
    readonly projectId: number;
    readonly fileId: number;
  }[] = [];

  const result = await deps.db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const current = await lockProject(tx, input.id);
    assertNotTakenOffline(current);
    const nextBrandColors = updateBrandColors(current.brandColors, input.brandColor);
    const [project] =
      input.brandColor !== undefined
        ? await tx
            .update(projects)
            .set({ brandColors: nextBrandColors })
            .where(eq(projects.id, input.id))
            .returning()
        : [current];

    let logoRow: { readonly id: number; readonly type: string } | undefined;
    if (input.logo === null || preparedLogo !== null) {
      const existing = await logoRowsOf(tx, input.id);
      if (existing.length > 0) {
        await tx.delete(files).where(
          and(
            eq(files.projectId, input.id),
            inArray(
              files.id,
              existing.map((row) => row.id)
            )
          )
        );
        for (const row of existing) {
          removedKeys.push({ tenantId: current.tenantId, projectId: current.id, fileId: row.id });
        }
      }
      if (preparedLogo !== null) {
        const name = logoFileName(preparedLogo.type);
        const [inserted] = await tx
          .insert(files)
          .values({
            projectId: current.id,
            uploadedBy: input.uploadedBy ?? null,
            owner: "mine",
            purpose: "in_app",
            type: preparedLogo.type,
            size: preparedLogo.bytes.length,
            originalName: name,
            displayName: name,
          })
          .returning();
        await deps.files.put(
          { tenantId: current.tenantId, projectId: current.id, fileId: inserted.id },
          preparedLogo.bytes
        );
        logoRow = inserted;
      }
    } else {
      const [existing] = await logoRowsOf(tx, input.id);
      logoRow = existing;
    }

    if (current.status === "live" || current.status === "building") {
      const [waiting] = await tx
        .select({ id: builds.id })
        .from(builds)
        .where(
          and(eq(builds.projectId, input.id), eq(builds.status, "queued"), eq(builds.kind, "site"))
        );
      if (!waiting) {
        await startOrQueue(deps, tx, project, "site", LOOK_REQUEST);
      }
    }

    return { project, logoRow };
  });

  for (const key of removedKeys) {
    await deps.files.remove(key).catch(() => undefined);
  }

  const brandColor = primaryBrandColor(result.project.brandColors);
  if (preparedLogo !== null) {
    const logoMime = LOGO_MIME[preparedLogo.type];
    return {
      brandColor,
      hasLogo: true,
      logoMime,
      logoDataUrl: toLogoDataUrl(logoMime, preparedLogo.bytes),
    };
  }
  if (!result.logoRow || !isLogoType(result.logoRow.type)) {
    return { brandColor, hasLogo: false, logoMime: null, logoDataUrl: null };
  }
  const logoMime = LOGO_MIME[result.logoRow.type];
  const bytes = await deps.files
    .get({
      tenantId: result.project.tenantId,
      projectId: result.project.id,
      fileId: result.logoRow.id,
    })
    .catch(() => null);
  return {
    brandColor,
    hasLogo: true,
    logoMime,
    logoDataUrl: toLogoDataUrl(logoMime, bytes),
  };
};

export const PROMOTE_REQUEST = "Put the version being worked on live";
export const DISCARD_REQUEST = "Throw away the changes your customers do not see yet";

// The checks a promote and a discard share, under the project's lock: never with builds off (each
// runs make up or docker), never while a build runs, and never for a suspended business.
const startRelease = <Extra extends Readonly<Record<string, unknown>> = Record<never, never>>(
  deps: Deps,
  input: { readonly id: number; readonly byUserId: string },
  kind: "promote" | "discard",
  commitOf: (project: Project, unreleased: number) => string,
  hooks?: {
    readonly beforeStart?: (tx: Db, project: Project) => Promise<Extra>;
    readonly afterStart?: (tx: Db, project: Project) => Promise<void>;
  }
): Promise<{ project: Project; build: Build } & Extra> =>
  deps.db.transaction(async (raw) => {
    assertBuildsOn(deps);
    const tx = raw as unknown as Db;
    const project = await lockProject(tx, input.id);
    assertNotTakenOffline(project);
    await assertActive(tx, project.tenantId);
    if (project.status === "building" || (await hasRunningBuild(tx, project.id)))
      throw new ConflictError(
        "A change is being built. Try again once it has finished; this page updates by itself."
      );
    const commit = commitOf(project, await unreleasedCount(tx, project.id));
    const extra = hooks?.beforeStart ? await hooks.beforeStart(tx, project) : ({} as Extra);
    const started = await startBuild(
      deps,
      tx,
      project.id,
      ["live", "failed", "stopped"],
      kind,
      () => (kind === "promote" ? PROMOTE_REQUEST : DISCARD_REQUEST),
      { commit, byUserId: input.byUserId }
    );
    if (hooks?.afterStart) await hooks.afterStart(tx, started.project);
    return { ...started, ...extra };
  });

// Makes production run what staging runs, without the builder. Also brings an offline app back.
// If an open app now holds personal information (`guardrails`), switches it back to `"invited"`
// before putting it live (#266).
export const promoteStaging = (
  deps: Deps,
  input: { readonly id: number; readonly byUserId: string }
) =>
  startRelease(
    deps,
    input,
    "promote",
    (project, unreleased) => {
      const offline = project.previewUrl === null;
      if (!project.stagingCommit || (unreleased === 0 && !offline))
        throw new ConflictError(
          "Nothing to put live: your customers already see the version being worked on."
        );
      return project.stagingCommit;
    },
    {
      beforeStart: async (tx, project): Promise<{ readonly lockedToInvited?: boolean }> => {
        const access = await getProjectAccess(tx, project.id);
        if (!access.openNeedsLockOnPromote) return {};
        await setProjectAccessMode(tx, project.id, "invited", input.byUserId);
        return { lockedToInvited: true };
      },
    }
  );

// Returns staging to what production runs, with an empty database of its own.
// A discarded staging change takes its tier with it: recompute project_tiers from production only (#264).
export const discardStaging = (
  deps: Deps,
  input: { readonly id: number; readonly byUserId: string }
) =>
  startRelease(
    deps,
    input,
    "discard",
    (project, unreleased) => {
      if (unreleased === 0)
        throw new ConflictError(
          "Nothing to throw away: the version being worked on is what your customers see."
        );
      if (!project.productionCommit)
        throw new ConflictError(
          "Your app went live before Schmeide recorded versions, so there is no recorded version to go back to. Put the version being worked on live once, and from then on its changes can be thrown away."
        );
      return project.productionCommit;
    },
    {
      afterStart: async (tx, project) => {
        await recomputeProjectTierWithBuilds(tx, project.id, {
          dataDir: deps.dataDir,
          tenantId: project.tenantId,
          scope: "production",
        });
      },
    }
  );

// A copy of the live app's information a roll back may go back with (#227).
export type CopyOffer = Pick<DatabaseCopy, "id" | "version" | "takenAt">;

// A roll back that cannot keep today's information. `copies` are the ones it can go back with
// instead, newest first, for the confirmation (#230) to offer.
// `reason` is the message's first sentence, why, which the confirmation shows above its offers.
export class RollBackRefusedError extends ConflictError {
  readonly copies: readonly CopyOffer[];
  readonly reason: string;
  constructor(message: string, copies: readonly CopyOffer[], reason: string) {
    super(message);
    this.copies = copies;
    this.reason = reason;
  }
}

export const rollBackSchema = z.object({
  id: z.number().int().positive(),
  version: z.number().int().positive(),
  withInformationFrom: z.number().int().positive().optional(),
});

export const rollBackRequest = (version: number): string => `Put version ${version} live`;

const MONTHS = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" });
// "12 November, 14:02 UTC".
// ponytail: UTC for everyone; the person's own time zone once the confirmation (#230) shows it.
const when = (at: Date): string =>
  `${at.getUTCDate()} ${MONTHS.format(at)}, ${at.toISOString().slice(11, 16)} UTC`;

// Puts an earlier version, `version`, live on production (#228), without the builder; staging,
// the version being worked on, stays where it is. By default the old code runs against today's
// database, which is allowed only if every version whose migrations have run on it since, and
// that `version` does not hold, only added to it (builds.additive, schmeide/template#25).
// Otherwise the person goes back `withInformationFrom` a copy taken while that version or an
// earlier one was live, and loses what was entered since.
export const rollBackProduction = (
  deps: Deps,
  input: {
    readonly id: number;
    readonly version: number;
    readonly withInformationFrom?: number;
    readonly byUserId: string;
  }
): Promise<{ project: Project; build: Build }> =>
  deps.db.transaction(async (raw) => {
    assertBuildsOn(deps);
    const tx = raw as unknown as Db;
    const project = await lockProject(tx, input.id);
    assertNotTakenOffline(project);
    await assertActive(tx, project.tenantId);
    if (project.status === "building" || (await hasRunningBuild(tx, project.id)))
      throw new ConflictError(
        "A change is being built. Try again once it has finished; this page updates by itself."
      );
    const versions = await numberedVersions(tx, project.id);
    const target = versions.find(({ version }) => version === input.version);
    if (!target?.commit)
      throw new ConflictError(
        `Version ${input.version} is not a version of this app that was built, so it cannot go live.`
      );
    if (!versions.some(({ commit }) => commit === project.productionCommit))
      throw new ConflictError(
        "Your app went live before Schmeide recorded versions, so there is no recorded version to go back from. Put the version being worked on live once, and from then on you can go back."
      );
    if (target.commit === project.productionCommit)
      throw new ConflictError(`Version ${input.version} is already live.`);
    const held = lineOf(versions, target.commit);
    const copies = (
      await tx
        .select({
          id: databaseCopies.id,
          version: databaseCopies.version,
          takenAt: databaseCopies.takenAt,
        })
        .from(databaseCopies)
        .where(eq(databaseCopies.projectId, project.id))
        .orderBy(desc(databaseCopies.takenAt), desc(databaseCopies.id))
    ).filter(({ version }) =>
      versions.some((known) => known.version === version && known.commit && held.has(known.commit))
    );
    if (input.withInformationFrom !== undefined) {
      if (!copies.some(({ id }) => id === input.withInformationFrom))
        throw new ConflictError(
          `That copy of your information was not taken while version ${input.version} or an earlier one was live, so the app cannot go back with it.`
        );
    } else {
      // Every commit production has run, or tried to: what is live, every promote and roll back,
      // and what was promoted (the first build goes live without a promote).
      const ran = await tx
        .select({ commit: builds.commit })
        .from(builds)
        .where(
          and(
            eq(builds.projectId, project.id),
            or(
              eq(builds.release, "promoted"),
              and(inArray(builds.kind, ["promote", "rollback"]), ne(builds.status, "queued"))
            )
          )
        );
      const migrated = new Set(
        [project.productionCommit, ...ran.map(({ commit }) => commit)].flatMap((commit) => [
          ...lineOf(versions, commit),
        ])
      );
      // A site build only writes the page title and icon.
      const changed = versions.find(
        ({ commit, additive, kind }) =>
          commit !== null &&
          migrated.has(commit) &&
          !held.has(commit) &&
          additive !== true &&
          kind !== "site"
      );
      if (changed) {
        const may = changed.additive === null;
        const reason = `Version ${changed.version} ${may ? "may have changed" : "changed"} how your app stores its information, so version ${input.version} ${may ? "may not" : "cannot"} read it.`;
        throw new RollBackRefusedError(
          `${reason} ` +
            (copies.length > 0
              ? `You can go back to version ${input.version} with the information from ${when(copies[0].takenAt)}.`
              : "No copy of the information from then was kept."),
          copies,
          reason
        );
      }
    }
    return startBuild(
      deps,
      tx,
      project.id,
      ["live", "failed", "stopped"],
      "rollback",
      () => rollBackRequest(input.version),
      {
        commit: target.commit,
        byUserId: input.byUserId,
        fromCopyId: input.withInformationFrom ?? null,
      }
    );
  });

export const versionTargetSchema = z.object({
  id: z.number().int().positive(),
  version: z.number().int().positive(),
});

export const workFromRequest = (version: number): string => `Work from version ${version}`;

// Switches staging to start from any earlier version, with an empty database (#231). Production
// does not change, and versions on the old line stay pinned by their refs.
export const workFromVersion = (
  deps: Deps,
  input: { readonly id: number; readonly version: number; readonly byUserId: string }
): Promise<{ project: Project; build: Build }> =>
  deps.db.transaction(async (raw) => {
    assertBuildsOn(deps);
    const tx = raw as unknown as Db;
    const project = await lockProject(tx, input.id);
    assertNotTakenOffline(project);
    await assertActive(tx, project.tenantId);
    const isBuilding = project.status === "building" || (await hasRunningBuild(tx, project.id));
    const hasQueued =
      (
        await tx
          .select({ id: builds.id })
          .from(builds)
          .where(and(eq(builds.projectId, project.id), eq(builds.status, "queued")))
          .limit(1)
      ).length > 0;
    const versions = await numberedVersions(tx, project.id);
    const { commit } = validateWorkFrom({
      versions,
      version: input.version,
      stagingCommit: project.stagingCommit,
      isBuilding,
      hasQueued,
    });
    return startBuild(
      deps,
      tx,
      project.id,
      ["live", "failed", "stopped"],
      "branch",
      () => workFromRequest(input.version),
      { commit, byUserId: input.byUserId }
    );
  });

// Queues an ordinary change build from a version not on the current branch (#231). The builder
// receives that version's request plus a read-only copy of its diff against its own parent.
export const bringBackVersion = (
  deps: Deps,
  input: { readonly id: number; readonly version: number; readonly byUserId: string }
): Promise<{ project: Project; build: Build }> =>
  deps.db.transaction(async (raw) => {
    assertBuildsOn(deps);
    const tx = raw as unknown as Db;
    const project = await lockProject(tx, input.id);
    assertNotTakenOffline(project);
    await assertActive(tx, project.tenantId);
    const versions = await numberedVersions(tx, project.id);
    const { request } = validateBringBack({
      versions,
      version: input.version,
      stagingCommit: project.stagingCommit,
    });
    await assertChangeDriftAllowed(tx, project, request, { dataDir: deps.dataDir });
    return startOrQueue(deps, tx, project, "change", request, input.byUserId, input.version);
  });

// Starts the project's oldest queued change, moving the project out of one of `from`.
// Holds model-running changes in the queue when the business's monthly spending limit is reached.
const startOldestQueued = async (
  deps: Deps,
  tx: Db,
  project: Project,
  from: readonly Status[],
  onLimitBlocked: "hold" | "throw" = "hold"
): Promise<Build | undefined> => {
  const [next] = await tx
    .select()
    .from(builds)
    .where(and(eq(builds.projectId, project.id), eq(builds.status, "queued")))
    .orderBy(asc(builds.id))
    .limit(1);
  if (!next) return undefined;
  if (next.kind === "change" || next.kind === "initial" || next.kind === "template") {
    const limit = await checkSpendingLimitForBuild(tx, project.tenantId, {
      estimateHighUsd: next.estimate?.costHighUsd,
      checkEstimate: true,
    });
    if (limit.blocked && limit.limitReason) {
      await tx.update(builds).set({ limitReason: limit.limitReason }).where(eq(builds.id, next.id));
      if (onLimitBlocked === "throw") {
        throw new ConflictError(limit.limitReason);
      }
      return undefined;
    }
  }
  await transition(tx, project.id, from, { status: "building" });
  const [build] = await tx
    .update(builds)
    .set({ status: "running", startedAt: new Date(), limitReason: null })
    .where(eq(builds.id, next.id))
    .returning();
  await startWorkflow(deps, tx, project, build);
  return build;
};

// When a build passes: starts the project's oldest queued change. Safe to repeat (an activity retry,
// or a restart replaying it): it does nothing while a build runs or the project is not live, so a
// failed or canceled build leaves the queue waiting until a later build passes or the person asks
// for it (buildWaitingChanges). Nor while its business is suspended or at its spending limit: the
// queue waits, and live apps are untouched.
export const startNextChange = (deps: Deps, projectId: number): Promise<Build | undefined> =>
  deps.db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const project = await lockProject(tx, projectId);
    if (project.status !== "live" || (await hasRunningBuild(tx, projectId))) return undefined;
    if (await businessSuspended(tx, project.tenantId)) return undefined;
    return startOldestQueued(deps, tx, project, ["live"], "hold");
  });

// After a failed, canceled, or spending-limit-held build: starts the oldest waiting change, which
// the queue then follows.
export const buildWaitingChanges = (deps: Deps, projectId: number): Promise<Build> =>
  deps.db.transaction(async (raw) => {
    assertBuildsOn(deps);
    const tx = raw as unknown as Db;
    const project = await lockProject(tx, projectId);
    assertNotTakenOffline(project);
    if (project.status === "building" || (await hasRunningBuild(tx, projectId)))
      throw new ConflictError(
        "A change is being built, and the waiting changes follow it by themselves. This page updates as they start."
      );
    const build = await startOldestQueued(
      deps,
      tx,
      project,
      ["live", "failed", "stopped"],
      "throw"
    );
    if (!build)
      throw new ConflictError(
        "There are no waiting changes left to build. Request a change to build the app again."
      );
    return build;
  });

// Changes a queued change's request or removes it; refused once it has started.
const changeQueued = async (
  db: Db,
  buildId: number,
  apply: (tx: Db) => Promise<readonly Build[]>
): Promise<Build> => {
  const { projectId } = await getBuild(db, buildId);
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    await lockProject(tx, projectId);
    const [build] = await apply(tx);
    if (!build)
      throw new ConflictError("This change has already started, so it can no longer be changed");
    return build;
  });
};

export const editQueuedChange = (
  db: Db,
  input: { readonly buildId: number; readonly request: string },
  options?: { readonly dataDir?: string; readonly tenantId?: number }
): Promise<Build> =>
  changeQueued(db, input.buildId, async (tx) => {
    const [existing] = await tx
      .select({
        id: builds.id,
        projectId: builds.projectId,
        status: builds.status,
        kind: builds.kind,
      })
      .from(builds)
      .where(eq(builds.id, input.buildId));
    if (!existing || existing.status !== "queued" || existing.kind !== "change") {
      return [];
    }
    const [project] = await tx
      .select({ id: projects.id, tenantId: projects.tenantId })
      .from(projects)
      .where(eq(projects.id, existing.projectId));
    if (project) {
      const tenantId = options?.tenantId ?? project.tenantId;
      await assertTextHeadsUpsAllowed(
        options?.dataDir,
        { tenantId, projectId: project.id },
        { text: input.request, source: "change" }
      );
      await assertChangeDriftAllowed(tx, { id: project.id, tenantId }, input.request, {
        excludeBuildId: existing.id,
        dataDir: options?.dataDir,
      });
    }
    return tx
      .update(builds)
      .set({ request: input.request })
      .where(
        and(eq(builds.id, input.buildId), eq(builds.status, "queued"), eq(builds.kind, "change"))
      )
      .returning();
  });

export const removeQueuedChange = (db: Db, buildId: number): Promise<Build> =>
  changeQueued(db, buildId, (tx) =>
    tx
      .delete(builds)
      .where(and(eq(builds.id, buildId), eq(builds.status, "queued")))
      .returning()
  );

// A running build is canceled; otherwise the deployment is taken down.
export const stopProject = async (
  { db, workflows, taskQueue, buildsOff }: Deps,
  id: number
): Promise<Project> => {
  assertBuildsOn({ buildsOff });
  const project = await findProject(db, id);
  assertNotTakenOffline(project);
  if (project.status === "building") {
    const [build] = await db
      .select()
      .from(builds)
      .where(and(eq(builds.projectId, id), eq(builds.status, "running")))
      .limit(1);
    if (build) await workflows.getHandle(`build-${build.id}`).cancel();
    return project;
  }
  if (!["live", "failed", "stopped"].includes(project.status)) {
    throw new ConflictError(
      `There is nothing to take offline: the app is ${statusWord(project.status)} now.`
    );
  }
  await workflows.start<typeof stopWorkflow>("stopWorkflow", {
    taskQueue,
    workflowId: `stop-${id}-${Date.now()}`,
    args: [id],
  });
  return project;
};

// Brings an app taken offline back as it was: its copies start on the versions they ran, with no
// build. Waits for them to answer.
export const startProject = async (
  { db, workflows, taskQueue, buildsOff }: Deps,
  id: number
): Promise<Project> => {
  assertBuildsOn({ buildsOff });
  const project = await findProject(db, id);
  assertNotTakenOffline(project);
  if (project.status !== "stopped")
    throw new ConflictError(
      `There is nothing to put back online: the app is ${statusWord(project.status)} now.`
    );
  const [passed] = await db
    .select({ id: builds.id })
    .from(builds)
    .where(and(eq(builds.projectId, id), eq(builds.status, "passed")))
    .limit(1);
  if (!passed)
    throw new ConflictError(
      "This app has never been live, so there is nothing to put back online. Request a change to build it."
    );
  const handle = await workflows.start<typeof restartWorkflow>("restartWorkflow", {
    taskQueue,
    workflowId: `start-${id}-${Date.now()}`,
    args: [id],
  });
  await handle.result();
  await db
    .update(projectLifecycle)
    .set({
      state: "active",
      offlineReason: null,
      offlineSince: null,
      offlineWarnedAt: null,
      deleteWarnedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(projectLifecycle.projectId, id));
  return findProject(db, id);
};

// A new name for the app. Its slug, and so its address, stays the one it was made with (#89).
export const renameProject = async (
  db: Db,
  input: { readonly id: number; readonly name: string }
): Promise<Project> => {
  const [project] = await db
    .update(projects)
    .set({ name: input.name })
    .where(eq(projects.id, input.id))
    .returning();
  if (!project) throw new NotFoundError(`Project ${input.id} not found`);
  return project;
};

// Removes the deployment, its volumes, the workspace, and every row of the project. Waits for it.
export const deleteProject = async (
  { db, workflows, taskQueue }: Deps,
  id: number
): Promise<void> => {
  const project = await findProject(db, id);
  if (project.status === "building" || project.status === "spec_generating") {
    throw new ConflictError(
      `The app cannot be deleted while it is ${statusWord(project.status)}. ${
        project.status === "building"
          ? "Stop the build first, then delete it."
          : "Wait until the spec is written, then delete it."
      }`
    );
  }
  const handle = await workflows.start<typeof deleteWorkflow>("deleteWorkflow", {
    taskQueue,
    workflowId: `delete-${id}-${Date.now()}`,
    args: [id],
  });
  await handle.result();
};

export const deleteProjectRows = (db: Db, id: number): Promise<void> =>
  db.transaction(async (tx) => {
    const ids = tx.select({ id: builds.id }).from(builds).where(eq(builds.projectId, id));
    await tx.delete(usage).where(eq(usage.projectId, id));
    await tx.delete(agentRuns).where(eq(agentRuns.projectId, id));
    await tx.delete(projectIcons).where(eq(projectIcons.projectId, id));
    await tx.delete(projectDesigns).where(eq(projectDesigns.projectId, id));
    await tx.delete(projectMockups).where(eq(projectMockups.projectId, id));
    await tx.delete(projectAcceptance).where(eq(projectAcceptance.projectId, id));
    await tx.delete(projectMovingOver).where(eq(projectMovingOver.projectId, id));
    await tx.delete(projectQuestions).where(eq(projectQuestions.projectId, id));
    await tx.delete(appTakedowns).where(eq(appTakedowns.projectId, id));
    await tx.delete(appDataImports).where(eq(appDataImports.projectId, id));
    await tx.delete(appInvites).where(eq(appInvites.projectId, id));
    await tx.delete(projectAccess).where(eq(projectAccess.projectId, id));
    await tx.delete(appStats).where(eq(appStats.projectId, id));
    await tx.delete(appTrafficDaily).where(eq(appTrafficDaily.projectId, id));
    await tx.delete(projectStatsState).where(eq(projectStatsState.projectId, id));
    await tx.delete(projectTiers).where(eq(projectTiers.projectId, id));
    await tx.delete(projectConfirmations).where(eq(projectConfirmations.projectId, id));
    await tx.delete(projectDomains).where(eq(projectDomains.projectId, id));
    await tx.delete(projectLifecycle).where(eq(projectLifecycle.projectId, id));
    await tx.delete(planItems).where(eq(planItems.projectId, id));
    await tx.delete(interviewQuestions).where(eq(interviewQuestions.projectId, id));
    await tx.delete(interviews).where(eq(interviews.projectId, id));
    await tx.delete(readBacks).where(eq(readBacks.projectId, id));
    await tx.delete(databaseCopies).where(eq(databaseCopies.projectId, id));
    await tx.delete(buildEvents).where(inArray(buildEvents.buildId, ids));
    await tx.delete(buildSummaries).where(inArray(buildSummaries.buildId, ids));
    await tx.delete(buildFiles).where(inArray(buildFiles.buildId, ids));
    await tx.delete(files).where(eq(files.projectId, id));
    await tx.delete(builds).where(eq(builds.projectId, id));
    await tx.delete(projects).where(eq(projects.id, id));
  });

// Where the builder's Claude Code keeps its session transcripts, as it runs on this machine.
export const claudeDir = (): string => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");

// The transcripts of agent runs in `cwd`: Claude Code names the folder after the path, with every
// character but a letter or digit a dash.
export const transcriptsDir = (claude: string, cwd: string): string =>
  join(claude, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));

// Where a project's database copies (#227) are kept. The slug is checked as copyOf checks it.
export const backupsDir = (dataDir: string, slug: string): string => {
  copyOf(dataDir, slug, "production");
  return join(dataDir, "backups", slug);
};

// A build's raw log and its staged attachments in the data dir (temporal/activities.ts).
export const buildFilesOf = (dataDir: string, buildId: number): readonly string[] => [
  join(dataDir, "logs", `build-${Math.trunc(buildId)}.log`),
  join(dataDir, "attachments", `build-${Math.trunc(buildId)}`),
];

// Removes a path whatever it is; staged attachments are read-only folders.
export const removePath = async (path: string): Promise<void> => {
  await chmod(path, 0o700).catch(() => undefined);
  await rm(path, { recursive: true, force: true });
};

// What a project left on the worker's disk beside its app: every build's log (each request, upload
// text, and agent message) and attachments, and the agent's transcripts. Before its rows go, as
// it reads the build ids from them.
export const removeProjectFiles = async (
  db: Db,
  dataDir: string,
  project: Pick<Project, "id" | "slug">,
  claude: string = claudeDir()
): Promise<void> => {
  const ids = await db
    .select({ id: builds.id })
    .from(builds)
    .where(eq(builds.projectId, project.id));
  await Promise.all(
    [
      ...ids.flatMap(({ id }) => buildFilesOf(dataDir, id)),
      transcriptsDir(claude, copyOf(dataDir, project.slug, "staging").dir),
      backupsDir(dataDir, project.slug),
    ].map(removePath)
  );
};

export const ORPHANED_BUILD =
  "The Schmeide server stopped while this build ran, and the build could not be resumed. Request a change to try again.";

// At startup: a build still marked running whose workflow is gone (Temporal restarted) or ended
// without recording it would hold its project at one running build forever, queuing every change. A workflow still running resumes on its own.
export const failOrphanedBuilds = async ({ db, workflows }: Deps): Promise<void> => {
  const running = await db.select().from(builds).where(eq(builds.status, "running"));
  for (const build of running) {
    const status = await workflows
      .getHandle(`build-${build.id}`)
      .describe()
      .then(
        (description) => description.status.name,
        () => undefined
      );
    if (status === "RUNNING") continue;
    await finishBuild(db, build.id, ORPHANED_BUILD);
    await appendEvent(db, build.id, "error", ORPHANED_BUILD);
    await db
      .update(projects)
      .set({ status: "failed" })
      .where(and(eq(projects.id, build.projectId), eq(projects.status, "building")));
  }
};
