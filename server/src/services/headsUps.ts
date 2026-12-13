// Server-side legal and compliance heads-ups evaluation and immutable Check confirmations (#80).
import { asc, eq } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import {
  files,
  planItems,
  projectConfirmations,
  projects,
  type ProjectConfirmationRow,
} from "../db/schema.ts";
import { BadInputError, ForbiddenError, NotFoundError } from "./errors.ts";
import {
  HEADS_UP_LEVELS,
  HEADS_UP_RULES,
  HEADS_UP_RULE_VERSION,
  HEADS_UP_SOURCES,
  checkHeadsUps,
  findHeadsUpRule,
  formatCantBuildHeadsUpMessage,
  formatNeedsReviewHeadsUpMessage,
  formatUnconfirmedChecksMessage,
  type HeadsUpCheckInput,
  type HeadsUpCheckResult,
  type HeadsUpLevel,
  type HeadsUpMatch,
  type HeadsUpRule,
  type HeadsUpRuleId,
  type HeadsUpSource,
} from "./headsUpRules.ts";
import { recordFlaggedRequest } from "./review.ts";

export {
  HEADS_UP_LEVELS,
  HEADS_UP_RULES,
  HEADS_UP_RULE_VERSION,
  HEADS_UP_SOURCES,
  checkHeadsUps,
  findHeadsUpRule,
  formatCantBuildHeadsUpMessage,
  formatNeedsReviewHeadsUpMessage,
  formatUnconfirmedChecksMessage,
  type HeadsUpCheckInput,
  type HeadsUpCheckResult,
  type HeadsUpLevel,
  type HeadsUpMatch,
  type HeadsUpRule,
  type HeadsUpRuleId,
  type HeadsUpSource,
};

export type ProjectConfirmation = {
  readonly id: number;
  readonly ruleId: string;
  readonly ruleVersion: string;
  readonly wording: string;
  readonly confirmedBy: string;
  readonly confirmedAt: Date;
};

export type HeadsUpItem = HeadsUpMatch & {
  readonly confirmed: boolean;
  readonly confirmedAt: Date | null;
  readonly confirmedBy: string | null;
};

export type ProjectHeadsUps = {
  readonly ruleVersion: string;
  readonly headsUps: readonly HeadsUpItem[];
  readonly unconfirmedChecks: readonly HeadsUpItem[];
  readonly confirmations: readonly ProjectConfirmation[];
  readonly canApprove: boolean;
};

export type HeadsUpReviewContext = {
  readonly tenantId: number | null;
  readonly projectId: number | null;
};

const toConfirmation = (row: ProjectConfirmationRow): ProjectConfirmation => ({
  id: row.id,
  ruleId: row.ruleId,
  ruleVersion: row.ruleVersion,
  wording: row.wording,
  confirmedBy: row.confirmedBy,
  confirmedAt: row.confirmedAt,
});

// Runs the pure heads-up checker on incoming text/metadata and records any cant_build refusal or
// needs_review fallback in the operator review queue (#80, #277).
export const evaluateTextHeadsUps = async (
  dataDir: string | undefined,
  ctx: HeadsUpReviewContext,
  input: HeadsUpCheckInput
): Promise<HeadsUpCheckResult> => {
  const result = checkHeadsUps(input);
  const cantBuild = result.headsUps.filter((item) => item.level === "cant_build");

  if (dataDir && (result.status === "needs_review" || cantBuild.length > 0)) {
    const topMatch = cantBuild[0];
    const requestText = (input.text?.trim() || topMatch?.matchedText || `(${input.source})`).slice(
      0,
      4000
    );
    await recordFlaggedRequest(dataDir, {
      tenantId: ctx.tenantId,
      projectId: ctx.projectId,
      requestText,
      rule: result.status === "needs_review" ? "heads_up.check_error" : (topMatch?.ruleId ?? null),
      outcome: result.status === "needs_review" ? "unclassified" : "refused",
    });
  }

  return result;
};

// Evaluates incoming text/metadata and throws ForbiddenError (with constructive alternatives)
// when any cant_build rule triggers or the check falls back to needs_review.
export const assertTextHeadsUpsAllowed = async (
  dataDir: string | undefined,
  ctx: HeadsUpReviewContext,
  input: HeadsUpCheckInput
): Promise<HeadsUpCheckResult> => {
  const result = await evaluateTextHeadsUps(dataDir, ctx, input);
  if (result.status === "needs_review") {
    throw new ForbiddenError(formatNeedsReviewHeadsUpMessage());
  }
  const cantBuild = result.headsUps.filter((item) => item.level === "cant_build");
  if (cantBuild.length > 0) {
    throw new ForbiddenError(formatCantBuildHeadsUpMessage(cantBuild));
  }
  return result;
};

// Evaluates the entire project (plan items, features, initial prompt when no plan/spec exists,
// spec lines, and uploaded files) and joins against immutable project_confirmations.
export const getProjectHeadsUps = async (db: Db, projectId: number): Promise<ProjectHeadsUps> => {
  const [projectRows, items, projectFiles, confirmationRows] = await Promise.all([
    db
      .select({
        id: projects.id,
        name: projects.name,
        need: projects.need,
        features: projects.features,
        spec: projects.spec,
      })
      .from(projects)
      .where(eq(projects.id, projectId)),
    db
      .select({ id: planItems.id, text: planItems.text })
      .from(planItems)
      .where(eq(planItems.projectId, projectId))
      .orderBy(asc(planItems.id)),
    db
      .select({
        id: files.id,
        owner: files.owner,
        purpose: files.purpose,
        displayName: files.displayName,
      })
      .from(files)
      .where(eq(files.projectId, projectId))
      .orderBy(asc(files.id)),
    db
      .select()
      .from(projectConfirmations)
      .where(eq(projectConfirmations.projectId, projectId))
      .orderBy(asc(projectConfirmations.confirmedAt), asc(projectConfirmations.id)),
  ]);

  const [project] = projectRows;
  if (!project) throw new NotFoundError(`Project ${projectId} not found`);

  const inputs: HeadsUpCheckInput[] = [];

  for (const item of items) {
    inputs.push({ text: item.text, source: "plan", planItemId: item.id });
  }
  if (project.name.trim()) {
    inputs.push({ text: project.name, source: "plan" });
  }
  if (project.features.trim()) {
    inputs.push({ text: project.features, source: "plan" });
  }
  if (items.length === 0 && !project.features.trim() && !project.spec && project.need.trim()) {
    inputs.push({ text: project.need, source: "interview" });
  }
  if (project.spec) {
    const lines = project.spec
      .split(/\r?\n/)
      .map((line) => line.replace(/^[-*#\s]+/, "").trim())
      .filter(Boolean);
    for (const line of lines) {
      inputs.push({ text: line, source: "spec" });
    }
  }
  for (const file of projectFiles) {
    inputs.push({
      text: file.displayName,
      source: "upload",
      owner: file.owner,
      purpose: file.purpose,
    });
  }

  const matchedByRule = new Map<string, HeadsUpMatch>();
  for (const checkInput of inputs) {
    const result = checkHeadsUps(checkInput);
    for (const match of result.headsUps) {
      if (!matchedByRule.has(match.ruleId)) {
        matchedByRule.set(match.ruleId, match);
      }
    }
  }

  const confirmations = confirmationRows.map(toConfirmation);
  const confirmationByKey = new Map<string, ProjectConfirmation>(
    confirmations.map((row) => [`${row.ruleId}:${row.ruleVersion}`, row])
  );

  const headsUps: readonly HeadsUpItem[] = [...matchedByRule.values()].map((match) => {
    const confirmation = confirmationByKey.get(`${match.ruleId}:${match.ruleVersion}`);
    return {
      ...match,
      confirmed: Boolean(confirmation),
      confirmedAt: confirmation?.confirmedAt ?? null,
      confirmedBy: confirmation?.confirmedBy ?? null,
    };
  });

  const unconfirmedChecks = headsUps.filter((item) => item.level === "check" && !item.confirmed);
  const cantBuild = headsUps.filter((item) => item.level === "cant_build");

  return {
    ruleVersion: HEADS_UP_RULE_VERSION,
    headsUps,
    unconfirmedChecks,
    confirmations,
    canApprove: unconfirmedChecks.length === 0 && cantBuild.length === 0,
  };
};

// Appends an immutable confirmation for a Check rule on a project (#80).
// Idempotent: repeating confirmation keeps the original who/when/wording untouched.
export const confirmProjectCheck = async (
  db: Db,
  input: {
    readonly projectId: number;
    readonly ruleId: string;
    readonly userId: string;
  }
): Promise<ProjectHeadsUps> => {
  const rule = findHeadsUpRule(input.ruleId);
  if (!rule || rule.level !== "check" || !rule.checkWording) {
    throw new BadInputError(`"${input.ruleId}" is not a confirmable check.`);
  }

  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, input.projectId));
  if (!project) throw new NotFoundError(`Project ${input.projectId} not found`);

  await db
    .insert(projectConfirmations)
    .values({
      projectId: input.projectId,
      ruleId: rule.id,
      ruleVersion: HEADS_UP_RULE_VERSION,
      wording: rule.checkWording,
      confirmedBy: input.userId,
    })
    .onConflictDoNothing({
      target: [
        projectConfirmations.projectId,
        projectConfirmations.ruleId,
        projectConfirmations.ruleVersion,
      ],
    });

  return getProjectHeadsUps(db, input.projectId);
};
