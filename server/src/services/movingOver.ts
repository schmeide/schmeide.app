// Per-project "moving over" checklist after the first build (#73).
// Steps that do not apply to the project are left out: an app replacing an existing tool or
// process sees all 6 steps; an app started from a new idea sees only the 3 steps that apply.
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import {
  MOVING_OVER_STEPS,
  MOVING_OVER_STEP_STATUSES,
  planItems,
  projectMovingOver,
  type MovingOverStepId,
  type MovingOverStepStatus,
  type StoredMovingOverSteps,
} from "../db/schema.ts";
import { BadInputError } from "./errors.ts";

export {
  MOVING_OVER_STEPS,
  MOVING_OVER_STEP_STATUSES,
  type MovingOverStepId,
  type MovingOverStepStatus,
  type StoredMovingOverSteps,
};

export const MOVING_OVER_STATUSES = ["just_built", "part_done", "all_done", "dismissed"] as const;
export type MovingOverStatus = (typeof MOVING_OVER_STATUSES)[number];

export type MovingOverStepState = {
  readonly id: MovingOverStepId;
  readonly status: MovingOverStepStatus;
};

export type MovingOverState = {
  readonly applicableSteps: readonly MovingOverStepId[];
  readonly replaces: readonly string[];
  readonly steps: readonly MovingOverStepState[];
  readonly completedCount: number;
  readonly totalCount: number;
  readonly status: MovingOverStatus;
  readonly dismissed: boolean;
};

export type MovingOverSummary = {
  readonly completedCount: number;
  readonly totalCount: number;
  readonly status: MovingOverStatus;
  readonly dismissed: boolean;
};

const IDEA_STEPS: readonly MovingOverStepId[] = ["try_app", "choose_users", "connect_domain"];

// An app replacing something that runs today sees all 6 steps; an app started from a new idea
// sees only the 3 steps that apply.
export const applicableMovingOverSteps = (
  replaces: readonly string[]
): readonly MovingOverStepId[] => (replaces.length > 0 ? MOVING_OVER_STEPS : IDEA_STEPS);

export const applyStepStatus = (
  current: StoredMovingOverSteps,
  step: MovingOverStepId,
  status: MovingOverStepStatus
): StoredMovingOverSteps => {
  if (status === "pending") {
    const entries = Object.entries(current).filter(([key]) => key !== step);
    return Object.fromEntries(entries) as StoredMovingOverSteps;
  }
  return { ...current, [step]: status };
};

export const computeMovingOverState = (input: {
  readonly replaces: readonly string[];
  readonly storedSteps?: StoredMovingOverSteps;
  readonly dismissed?: boolean;
}): MovingOverState => {
  const applicableSteps = applicableMovingOverSteps(input.replaces);
  const stored = input.storedSteps ?? {};
  const steps: readonly MovingOverStepState[] = applicableSteps.map((id) => ({
    id,
    status: stored[id] ?? "pending",
  }));
  const completedCount = steps.filter(
    (step) => step.status === "done" || step.status === "skipped"
  ).length;
  const totalCount = steps.length;
  const dismissed = Boolean(input.dismissed);
  const status: MovingOverStatus = dismissed
    ? "dismissed"
    : totalCount > 0 && completedCount === totalCount
      ? "all_done"
      : completedCount > 0
        ? "part_done"
        : "just_built";

  return {
    applicableSteps,
    replaces: [...input.replaces],
    steps,
    completedCount,
    totalCount,
    status,
    dismissed,
  };
};

export const summarizeMovingOver = (state: MovingOverState): MovingOverSummary => ({
  completedCount: state.completedCount,
  totalCount: state.totalCount,
  status: state.status,
  dismissed: state.dismissed,
});

const projectReplaces = async (db: Db, projectId: number): Promise<readonly string[]> =>
  (
    await db
      .select({ text: planItems.text })
      .from(planItems)
      .where(and(eq(planItems.projectId, projectId), eq(planItems.section, "replaces")))
      .orderBy(asc(planItems.id))
  ).map((row) => row.text);

export const getMovingOver = async (db: Db, projectId: number): Promise<MovingOverState> => {
  const [replaces, [row]] = await Promise.all([
    projectReplaces(db, projectId),
    db.select().from(projectMovingOver).where(eq(projectMovingOver.projectId, projectId)),
  ]);
  return computeMovingOverState({
    replaces,
    storedSteps: row?.steps,
    dismissed: row?.dismissed,
  });
};

export const setMovingOverStep = async (
  db: Db,
  input: {
    readonly id: number;
    readonly step: MovingOverStepId;
    readonly status: MovingOverStepStatus;
  }
): Promise<MovingOverState> =>
  db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const replaces = await projectReplaces(tx, input.id);
    if (!applicableMovingOverSteps(replaces).includes(input.step)) {
      throw new BadInputError("That step does not apply to this app.");
    }
    const [existing] = await tx
      .select()
      .from(projectMovingOver)
      .where(eq(projectMovingOver.projectId, input.id))
      .for("update");
    const nextSteps = applyStepStatus(existing?.steps ?? {}, input.step, input.status);
    const dismissed = existing?.dismissed ?? false;
    await tx
      .insert(projectMovingOver)
      .values({ projectId: input.id, steps: nextSteps, dismissed })
      .onConflictDoUpdate({
        target: projectMovingOver.projectId,
        set: { steps: nextSteps, updatedAt: new Date() },
      });
    return computeMovingOverState({ replaces, storedSteps: nextSteps, dismissed });
  });

export const setMovingOverDismissed = async (
  db: Db,
  input: { readonly id: number; readonly dismissed: boolean }
): Promise<MovingOverState> =>
  db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const [replaces, [existing]] = await Promise.all([
      projectReplaces(tx, input.id),
      tx
        .select()
        .from(projectMovingOver)
        .where(eq(projectMovingOver.projectId, input.id))
        .for("update"),
    ]);
    const storedSteps = existing?.steps ?? {};
    await tx
      .insert(projectMovingOver)
      .values({ projectId: input.id, steps: storedSteps, dismissed: input.dismissed })
      .onConflictDoUpdate({
        target: projectMovingOver.projectId,
        set: { dismissed: input.dismissed, updatedAt: new Date() },
      });
    return computeMovingOverState({ replaces, storedSteps, dismissed: input.dismissed });
  });

// Batch query used by `listProjects` for dashboard cards: returns a summary per project ID.
export const listMovingOverSummaries = async (
  db: Db,
  projectIds: readonly number[]
): Promise<ReadonlyMap<number, MovingOverSummary>> => {
  if (projectIds.length === 0) return new Map();
  const ids = [...projectIds];
  const [replaceRows, stateRows] = await Promise.all([
    db
      .select({ projectId: planItems.projectId, text: planItems.text })
      .from(planItems)
      .where(and(inArray(planItems.projectId, ids), eq(planItems.section, "replaces")))
      .orderBy(asc(planItems.id)),
    db.select().from(projectMovingOver).where(inArray(projectMovingOver.projectId, ids)),
  ]);

  const replacesByProject = new Map<number, string[]>();
  for (const row of replaceRows) {
    const list = replacesByProject.get(row.projectId);
    if (list) list.push(row.text);
    else replacesByProject.set(row.projectId, [row.text]);
  }
  const stateByProject = new Map(stateRows.map((row) => [row.projectId, row]));

  const summaries = new Map<number, MovingOverSummary>();
  for (const id of ids) {
    const row = stateByProject.get(id);
    summaries.set(
      id,
      summarizeMovingOver(
        computeMovingOverState({
          replaces: replacesByProject.get(id) ?? [],
          storedSteps: row?.steps,
          dismissed: row?.dismissed,
        })
      )
    );
  }
  return summaries;
};
