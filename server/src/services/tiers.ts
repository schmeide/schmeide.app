// Database storage, lazy evaluation, recomputation, and admin override for project tiers (#263, #264).
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { builds, planItems, projectTiers, projects, type ProjectTierRow } from "../db/schema.ts";
import type { AuditTarget } from "./audit.ts";
import { NotFoundError } from "./errors.ts";
import { recordFlaggedRequest, recordTierChange } from "./review.ts";
import {
  BEHAVIOR_RULES,
  DATA_RULES,
  DRIFT_RULES,
  PROJECT_TIERS,
  TIER_RULE_VERSION,
  classifyCombinedApp,
  classifyProjectTier,
  formatChangeDriftRefusalMessage,
  higherTier,
  type CombinedAppClassificationInput,
  type CompoundDriftRule,
  type ProjectTier,
  type TierCause,
  type TierCauseCategory,
  type TierCauseSource,
  type TierClassificationInput,
  type TierClassificationResult,
  type TierExtraTextInput,
  type TierPlanItemInput,
  type TierRule,
} from "./tierRules.ts";
import { changesOnBranch } from "./versionBranch.ts";

export {
  BEHAVIOR_RULES,
  DATA_RULES,
  DRIFT_RULES,
  PROJECT_TIERS,
  TIER_RULE_VERSION,
  classifyCombinedApp,
  classifyProjectTier,
  formatChangeDriftRefusalMessage,
  higherTier,
  type CombinedAppClassificationInput,
  type CompoundDriftRule,
  type ProjectTier,
  type TierCause,
  type TierCauseCategory,
  type TierCauseSource,
  type TierClassificationInput,
  type TierClassificationResult,
  type TierExtraTextInput,
  type TierPlanItemInput,
  type TierRule,
};

export type ProjectTierInfo = {
  readonly projectId: number;
  readonly tier: ProjectTier;
  readonly ruleVersion: string;
  readonly causes: readonly TierCause[];
  readonly overriddenBy: string | null;
  readonly overrideReason: string | null;
  readonly updatedAt: Date;
};

export type RecomputeTierOptions = {
  readonly dataDir?: string;
  readonly tenantId?: number;
  readonly spreadsheetColumns?: readonly string[];
  readonly spreadsheetFile?: { readonly fileId: number; readonly columns: readonly string[] };
  readonly removedFileId?: number;
  readonly extraTexts?: readonly TierExtraTextInput[];
  readonly priorChanges?: readonly string[];
};

export type RecomputeTierWithBuildsOptions = RecomputeTierOptions & {
  readonly scope?: "staging" | "production";
};

export type ChangeDriftEvaluation = {
  readonly currentTier: ProjectTier;
  readonly projectedTier: ProjectTier;
  readonly causes: readonly TierCause[];
  readonly refusalMessage?: string;
  readonly contributingChanges: readonly string[];
};

type Audit = (target: AuditTarget) => void;

const toInfo = (row: ProjectTierRow): ProjectTierInfo => ({
  projectId: row.projectId,
  tier: row.tier,
  ruleVersion: row.ruleVersion,
  causes: row.causes,
  overriddenBy: row.overriddenBy,
  overrideReason: row.overrideReason,
  updatedAt: row.updatedAt,
});

const summarizeCauses = (causes: readonly TierCause[], tier: ProjectTier): string => {
  const matching = causes.filter((cause) => cause.tier === tier);
  const relevant = matching.length > 0 ? matching : causes;
  if (relevant.length === 0) return `Classified as ${tier}`;
  const labels = [...new Set(relevant.map((cause) => cause.label))];
  return labels.join("; ").slice(0, 1000);
};

const summarizeMatchedText = (causes: readonly TierCause[], fallback: string): string => {
  const texts = [...new Set(causes.map((cause) => cause.matchedText).filter(Boolean))];
  return (texts.join(" | ") || fallback).slice(0, 3500);
};

// Plain-language refusal message used when approveSpec refuses a cant_build or needs_review app.
export const formatTierRefusalMessage = (
  info: Pick<ProjectTierInfo, "tier" | "causes">
): string => {
  if (info.tier === "needs_review") {
    return "Schmeide couldn't finish checking this plan automatically. It needs a quick review before it can be built.";
  }
  const blocking = info.causes.filter((cause) => cause.tier === "cant_build");
  const reasons = [...new Set(blocking.map((cause) => cause.label))];
  const alternatives = [
    ...new Set(
      blocking.map((cause) => cause.alternative).filter((value): value is string => Boolean(value))
    ),
  ];
  const why =
    reasons.length > 0
      ? `Schmeide cannot build this app as planned because it includes: ${reasons.join("; ")}.`
      : "Schmeide cannot build this app as planned.";
  const instead =
    alternatives.length > 0 ? ` What you could build instead: ${alternatives[0]}` : "";
  return `${why}${instead} Edit your plan to remove those items and try again.`;
};

const mergeSpreadsheetColumns = (
  existing: Readonly<Record<string, readonly string[]>>,
  options?: RecomputeTierOptions
): Readonly<Record<string, readonly string[]>> => {
  const next: Record<string, readonly string[]> = { ...existing };
  if (options?.removedFileId !== undefined) {
    delete next[String(options.removedFileId)];
  }
  if (options?.spreadsheetFile) {
    next[String(options.spreadsheetFile.fileId)] = [...options.spreadsheetFile.columns];
  } else if (options?.spreadsheetColumns) {
    next.latest = [...options.spreadsheetColumns];
  }
  return next;
};

// Recomputes and stores a project's tier from its current plan items, features, spec, and
// spreadsheet columns. Respects an explicit admin override unless the plan later rises to
// cant_build (or needs_review). Records tier changes and flagged requests in review.ts.
export const recomputeProjectTier = async (
  db: Db,
  projectId: number,
  options?: RecomputeTierOptions
): Promise<ProjectTierInfo> => {
  const [project] = await db
    .select({
      id: projects.id,
      tenantId: projects.tenantId,
      name: projects.name,
      need: projects.need,
      features: projects.features,
      spec: projects.spec,
    })
    .from(projects)
    .where(eq(projects.id, projectId));
  if (!project) throw new NotFoundError(`Project ${projectId} not found`);

  const [items, existingRows] = await Promise.all([
    db
      .select({ id: planItems.id, section: planItems.section, text: planItems.text })
      .from(planItems)
      .where(eq(planItems.projectId, projectId))
      .orderBy(asc(planItems.id)),
    db.select().from(projectTiers).where(eq(projectTiers.projectId, projectId)),
  ]);
  const existing = existingRows[0];
  const nextColumnsMap = mergeSpreadsheetColumns(existing?.spreadsheetColumns ?? {}, options);
  const allColumns = Object.values(nextColumnsMap).flat();

  const extraTexts: TierExtraTextInput[] = [...(options?.extraTexts ?? [])];
  if (project.features.trim()) {
    extraTexts.push({ text: project.features, source: "request" });
  }
  // Classify the initial prompt before plan items/features/spec exist; once a plan or spec exists,
  // it is the authoritative description so removing an item returns the project to the lower tier.
  if (items.length === 0 && !project.features.trim() && !project.spec && project.need.trim()) {
    extraTexts.push({ text: project.need, source: "request" });
  }

  const auto = classifyCombinedApp({
    planItems: items,
    specText: project.spec,
    priorChanges: options?.priorChanges,
    spreadsheetColumns: allColumns,
    extraTexts,
  });

  const keepOverride =
    existing?.overriddenBy !== null &&
    existing?.overriddenBy !== undefined &&
    auto.tier !== "cant_build" &&
    auto.tier !== "needs_review";

  const overrideCause = existing?.causes.find((cause) => cause.source === "admin_override");
  const nextTier: ProjectTier = keepOverride ? existing.tier : auto.tier;
  const nextCauses: readonly TierCause[] =
    keepOverride && overrideCause ? [...auto.causes, overrideCause] : auto.causes;
  const nextOverriddenBy = keepOverride ? existing.overriddenBy : null;
  const nextOverrideReason = keepOverride ? existing.overrideReason : null;
  const now = new Date();

  const [saved] = await db
    .insert(projectTiers)
    .values({
      projectId,
      tier: nextTier,
      ruleVersion: auto.ruleVersion,
      causes: nextCauses,
      spreadsheetColumns: nextColumnsMap,
      overriddenBy: nextOverriddenBy,
      overrideReason: nextOverrideReason,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: projectTiers.projectId,
      set: {
        tier: nextTier,
        ruleVersion: auto.ruleVersion,
        causes: nextCauses,
        spreadsheetColumns: nextColumnsMap,
        overriddenBy: nextOverriddenBy,
        overrideReason: nextOverrideReason,
        updatedAt: now,
      },
    })
    .returning();

  const dataDir = options?.dataDir;
  const tenantId = options?.tenantId ?? project.tenantId;
  if (dataDir) {
    if (existing && existing.tier !== saved.tier) {
      await recordTierChange(
        dataDir,
        {
          tenantId,
          projectId,
          fromTier: existing.tier,
          toTier: saved.tier,
          cause: summarizeCauses(saved.causes, saved.tier),
        },
        now
      );
    }
    if (
      (saved.tier === "cant_build" || saved.tier === "needs_review") &&
      existing?.tier !== saved.tier
    ) {
      const topCause = saved.causes.find((cause) => cause.tier === saved.tier);
      await recordFlaggedRequest(
        dataDir,
        {
          tenantId,
          projectId,
          requestText: summarizeMatchedText(saved.causes, project.name),
          rule: topCause?.ruleId ?? null,
          outcome: saved.tier === "cant_build" ? "refused" : "unclassified",
        },
        now
      );
    }
  }

  return toInfo(saved);
};

const loadBuiltChangeRequests = async (
  db: Db,
  projectId: number,
  headCommit: string | null,
  scope: "staging" | "production"
): Promise<readonly string[]> => {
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
        eq(builds.status, "passed")
      )
    )
    .orderBy(asc(builds.id));

  if (
    scope === "production" &&
    (headCommit === null || !rows.some((row) => row.commit === headCommit))
  ) {
    return rows
      .filter((row) => row.kind === "change" && row.release === "promoted")
      .map((row) => row.request);
  }

  return changesOnBranch(rows, headCommit).map((change) => change.request);
};

const loadPendingChangeRequests = async (
  db: Db,
  projectId: number,
  excludeBuildId?: number
): Promise<readonly string[]> => {
  const rows = await db
    .select({ id: builds.id, request: builds.request })
    .from(builds)
    .where(
      and(
        eq(builds.projectId, projectId),
        eq(builds.kind, "change"),
        inArray(builds.status, ["running", "queued"]),
        excludeBuildId === undefined ? undefined : ne(builds.id, excludeBuildId)
      )
    )
    .orderBy(asc(builds.id));
  return rows.map((row) => row.request);
};

// Recomputes and stores a project's tier including built change requests on staging (default) or
// production (when staging is discarded). Records tier changes in review.ts (#264).
export const recomputeProjectTierWithBuilds = async (
  db: Db,
  projectId: number,
  options?: RecomputeTierWithBuildsOptions
): Promise<ProjectTierInfo> => {
  const scope = options?.scope ?? "staging";
  const [project] = await db
    .select({
      id: projects.id,
      stagingCommit: projects.stagingCommit,
      productionCommit: projects.productionCommit,
    })
    .from(projects)
    .where(eq(projects.id, projectId));
  if (!project) throw new NotFoundError(`Project ${projectId} not found`);

  const headCommit = scope === "production" ? project.productionCommit : project.stagingCommit;
  const builtReqs = await loadBuiltChangeRequests(db, projectId, headCommit, scope);
  return recomputeProjectTier(db, projectId, {
    ...options,
    priorChanges: builtReqs,
  });
};

// Evaluates a candidate change request or queued edit against the whole app (spec, plan items,
// spreadsheet columns, built staging changes, and running/queued changes) WITHOUT mutating
// project_tiers (#264).
export const evaluateChangeDrift = async (
  db: Db,
  projectId: number,
  candidateRequest: string,
  options?: {
    readonly excludeBuildId?: number;
    readonly dataDir?: string;
    readonly tenantId?: number;
  }
): Promise<ChangeDriftEvaluation> => {
  const [project] = await db
    .select({
      id: projects.id,
      tenantId: projects.tenantId,
      name: projects.name,
      need: projects.need,
      features: projects.features,
      spec: projects.spec,
      stagingCommit: projects.stagingCommit,
    })
    .from(projects)
    .where(eq(projects.id, projectId));
  if (!project) throw new NotFoundError(`Project ${projectId} not found`);

  const [items, existingRows, builtReqs, pendingReqs] = await Promise.all([
    db
      .select({ id: planItems.id, section: planItems.section, text: planItems.text })
      .from(planItems)
      .where(eq(planItems.projectId, projectId))
      .orderBy(asc(planItems.id)),
    db.select().from(projectTiers).where(eq(projectTiers.projectId, projectId)),
    loadBuiltChangeRequests(db, projectId, project.stagingCommit, "staging"),
    loadPendingChangeRequests(db, projectId, options?.excludeBuildId),
  ]);

  const existing = existingRows[0];
  const allColumns = Object.values(existing?.spreadsheetColumns ?? {}).flat();
  const extraTexts: TierExtraTextInput[] = [];
  if (project.features.trim()) {
    extraTexts.push({ text: project.features, source: "request" });
  }
  if (items.length === 0 && !project.features.trim() && !project.spec && project.need.trim()) {
    extraTexts.push({ text: project.need, source: "request" });
  }

  const priorChanges = [...builtReqs, ...pendingReqs];
  const currentTier: ProjectTier =
    existing?.tier ??
    classifyCombinedApp({
      planItems: items,
      specText: project.spec,
      priorChanges: builtReqs,
      spreadsheetColumns: allColumns,
      extraTexts,
    }).tier;

  const classification = classifyCombinedApp({
    planItems: items,
    specText: project.spec,
    priorChanges,
    newRequest: candidateRequest,
    spreadsheetColumns: allColumns,
    extraTexts,
  });

  const relevantCauses = classification.causes.filter(
    (cause) => cause.tier === classification.tier
  );
  const contributingChanges = [
    ...new Set(relevantCauses.map((cause) => cause.matchedText).filter(Boolean)),
  ];

  const blocked = classification.tier === "cant_build" || classification.tier === "needs_review";
  return {
    currentTier,
    projectedTier: classification.tier,
    causes: classification.causes,
    ...(blocked
      ? {
          refusalMessage: formatChangeDriftRefusalMessage(classification, contributingChanges),
        }
      : {}),
    contributingChanges,
  };
};

// Returns the stored tier for a project, computing and storing it lazily if absent or stale.
export const getProjectTier = async (
  db: Db,
  projectId: number,
  options?: Pick<RecomputeTierOptions, "dataDir" | "tenantId">
): Promise<ProjectTierInfo> => {
  const [existing] = await db
    .select()
    .from(projectTiers)
    .where(eq(projectTiers.projectId, projectId));
  if (existing && (existing.ruleVersion === TIER_RULE_VERSION || existing.overriddenBy !== null)) {
    return toInfo(existing);
  }
  return recomputeProjectTierWithBuilds(db, projectId, options);
};

// Lets a platform admin raise or lower a project's tier with a required reason, writes an audit
// entry through `audit`, records a tier change in review.ts, and updates project_tiers.
export const setProjectTierByAdmin = async (
  db: Db,
  audit: Audit,
  dataDir: string | undefined,
  input: {
    readonly projectId: number;
    readonly tier: ProjectTier;
    readonly reason: string;
    readonly adminId: string;
  }
): Promise<ProjectTierInfo> => {
  const [project] = await db
    .select({ id: projects.id, tenantId: projects.tenantId })
    .from(projects)
    .where(eq(projects.id, input.projectId));
  if (!project) throw new NotFoundError(`Project ${input.projectId} not found`);

  const previous = await getProjectTier(db, input.projectId);
  const [existingRow] = await db
    .select({ spreadsheetColumns: projectTiers.spreadsheetColumns })
    .from(projectTiers)
    .where(eq(projectTiers.projectId, input.projectId));

  const nonOverrideCauses = previous.causes.filter((cause) => cause.source !== "admin_override");
  const overrideCause: TierCause = {
    ruleId: "admin.override",
    tier: input.tier,
    category: "override",
    label: "Set by Schmeide admin",
    explanation: input.reason,
    matchedText: input.reason,
    source: "admin_override",
    planItemId: null,
  };
  const now = new Date();
  const [saved] = await db
    .insert(projectTiers)
    .values({
      projectId: input.projectId,
      tier: input.tier,
      ruleVersion: TIER_RULE_VERSION,
      causes: [...nonOverrideCauses, overrideCause],
      spreadsheetColumns: existingRow?.spreadsheetColumns ?? {},
      overriddenBy: input.adminId,
      overrideReason: input.reason,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: projectTiers.projectId,
      set: {
        tier: input.tier,
        ruleVersion: TIER_RULE_VERSION,
        causes: [...nonOverrideCauses, overrideCause],
        overriddenBy: input.adminId,
        overrideReason: input.reason,
        updatedAt: now,
      },
    })
    .returning();

  audit({
    targetTenantId: project.tenantId,
    detail: `project #${project.id}: ${previous.tier} -> ${input.tier}: ${input.reason}`,
  });

  if (dataDir && previous.tier !== input.tier) {
    await recordTierChange(
      dataDir,
      {
        tenantId: project.tenantId,
        projectId: project.id,
        fromTier: previous.tier,
        toTier: input.tier,
        cause: `Admin override: ${input.reason}`,
      },
      now
    );
  }

  return toInfo(saved);
};
