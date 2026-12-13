import { createHash } from "node:crypto";
import type { Answer, PlanItem, PlanSection, Question } from "../db/schema.ts";

export type PendingChangeQuestion = {
  readonly text: string;
  readonly why: string;
  readonly kind: Question["kind"];
  readonly choices: readonly string[];
};

export type PendingChangeTurn = {
  readonly add: readonly {
    readonly section: PlanSection;
    readonly text: string;
    readonly phase: PlanItem["phase"];
  }[];
  readonly update: readonly { readonly id: number; readonly text: string }[];
  readonly remove: readonly number[];
  readonly covered: readonly string[];
  readonly uncover: readonly string[];
  readonly question: PendingChangeQuestion | null;
};

// A proposed reconciliation of the plan after changing an earlier answer, stored on `interviews`
// until the person confirms it or the plan/trail moves on.
export type PendingAnswerChange = {
  readonly changeId: string;
  readonly questionId: number;
  readonly answer: Answer;
  readonly fingerprint: string;
  readonly turn: PendingChangeTurn;
};

export type PlanDiffAdded = {
  readonly section: PlanSection;
  readonly text: string;
  readonly phase: PlanItem["phase"];
};

export type PlanDiffReworded = {
  readonly id: number;
  readonly section: PlanSection;
  readonly before: string;
  readonly after: string;
  readonly source: PlanItem["source"];
};

export type PlanDiffRemoved = {
  readonly id: number;
  readonly section: PlanSection;
  readonly text: string;
  readonly source: PlanItem["source"];
};

export type PlanDiff = {
  readonly added: readonly PlanDiffAdded[];
  readonly reworded: readonly PlanDiffReworded[];
  readonly removed: readonly PlanDiffRemoved[];
};

export type ReconcileContext = {
  // 1-based position in `trail` of the answer that changed.
  readonly changedIndex: number;
  readonly question: Pick<Question, "text" | "kind" | "choices">;
  readonly previousAnswer: Answer;
  readonly newAnswer: Answer;
};

type ReconcileTrailEntry =
  | { readonly question: Pick<Question, "text" | "kind" | "choices">; readonly answer: Answer }
  | { readonly note: string };

export const answersEqual = (a: Answer, b: Answer): boolean => {
  if (a.type !== b.type) return false;
  switch (a.type) {
    case "choices":
      return (
        b.type === "choices" &&
        a.values.length === b.values.length &&
        a.values.every((value, index) => value === b.values[index])
      );
    case "yes_no":
      return b.type === "yes_no" && a.value === b.value;
    case "text":
      return b.type === "text" && a.value === b.value;
    case "you_decide":
      return true;
  }
};

// Replaces one answered question's answer in the trail, keeping every later answer and note in order.
export const replaceTrailAnswer = (
  questions: readonly Question[],
  questionId: number,
  newAnswer: Answer
): {
  readonly trail: readonly ReconcileTrailEntry[];
  readonly changedIndex: number;
  readonly previousAnswer: Answer;
  readonly question: Question;
} | null => {
  const target = questions.find((q) => q.id === questionId);
  if (!target || target.note || !target.answer) return null;

  let changedIndex = 0;
  const trail: ReconcileTrailEntry[] = [];
  for (const question of questions) {
    const { answer } = question;
    if (!answer) continue;
    if (question.note && answer.type === "text") {
      trail.push({ note: answer.value });
      continue;
    }
    const isTarget = question.id === questionId;
    trail.push({ question, answer: isTarget ? newAnswer : answer });
    if (isTarget) changedIndex = trail.length;
  }
  if (changedIndex === 0) return null;
  return { trail, changedIndex, previousAnswer: target.answer, question: target };
};

// Translates a model turn's add/update/remove operations against the current plan into a named diff.
export const computePlanDiff = (
  items: readonly PlanItem[],
  turn: Pick<PendingChangeTurn, "add" | "update" | "remove">
): PlanDiff => {
  const byId = new Map(items.map((item) => [item.id, item]));
  const removedIds = new Set<number>();
  const removed: PlanDiffRemoved[] = [];
  for (const id of turn.remove) {
    if (removedIds.has(id)) continue;
    const existing = byId.get(id);
    if (!existing) continue;
    removedIds.add(id);
    removed.push({
      id: existing.id,
      section: existing.section,
      text: existing.text,
      source: existing.source,
    });
  }

  const reworded: PlanDiffReworded[] = [];
  const seenUpdated = new Set<number>();
  for (const change of turn.update) {
    if (removedIds.has(change.id) || seenUpdated.has(change.id)) continue;
    const existing = byId.get(change.id);
    if (!existing || existing.text === change.text) continue;
    seenUpdated.add(change.id);
    reworded.push({
      id: existing.id,
      section: existing.section,
      before: existing.text,
      after: change.text,
      source: existing.source,
    });
  }

  const added: PlanDiffAdded[] = turn.add.map((item) => ({
    section: item.section,
    text: item.text,
    phase: item.phase,
  }));

  return { added, reworded, removed };
};

// Checklist points that were settled and are now unsettled by the changed answer.
export const computeUncovered = (
  currentCovered: readonly string[],
  turnUncover: readonly string[],
  validIds: readonly string[]
): readonly string[] =>
  validIds.filter((id) => currentCovered.includes(id) && turnUncover.includes(id));

// Next covered checklist points in canonical order: adds newly covered points and drops uncovered ones.
export const nextCovered = (
  currentCovered: readonly string[],
  turnCovered: readonly string[],
  turnUncover: readonly string[],
  validIds: readonly string[]
): readonly string[] =>
  validIds.filter(
    (id) => !turnUncover.includes(id) && (currentCovered.includes(id) || turnCovered.includes(id))
  );

export const isNoOpReconcile = (diff: PlanDiff, question: PendingChangeQuestion | null): boolean =>
  diff.added.length === 0 &&
  diff.reworded.length === 0 &&
  diff.removed.length === 0 &&
  question === null;

type FingerprintInput = {
  readonly items: readonly Pick<
    PlanItem,
    "id" | "section" | "text" | "source" | "phase" | "open"
  >[];
  readonly questions: readonly Pick<Question, "id" | "note" | "answer">[];
  readonly current: Pick<Question, "id"> | null;
  readonly covered: readonly string[];
  readonly finished: boolean;
};

// Snapshot fingerprint of the plan and trail so stale previews are rejected with CONFLICT.
export const interviewFingerprint = (state: FingerprintInput): string => {
  const payload = {
    items: [...state.items]
      .sort((a, b) => a.id - b.id)
      .map((item) => ({
        id: item.id,
        section: item.section,
        text: item.text,
        source: item.source,
        phase: item.phase,
        open: item.open,
      })),
    questions: [...state.questions]
      .sort((a, b) => a.id - b.id)
      .map((question) => ({
        id: question.id,
        note: question.note,
        answer: question.answer,
      })),
    current: state.current?.id ?? null,
    covered: [...state.covered],
    finished: state.finished,
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
};
