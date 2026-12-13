import { describe, expect, it } from "vitest";
import type { Answer, PlanItem, Question } from "../../db/schema.ts";
import {
  answersEqual,
  computePlanDiff,
  computeUncovered,
  interviewFingerprint,
  isNoOpReconcile,
  nextCovered,
  replaceTrailAnswer,
} from "../interviewReconcile.ts";

const at = new Date("2026-11-16T10:00:00Z");

const makeItem = (overrides: Partial<PlanItem> = {}): PlanItem => ({
  id: 1,
  projectId: 7,
  section: "does",
  text: "Create an invoice",
  source: "you",
  phase: "day_one",
  open: false,
  createdAt: at,
  ...overrides,
});

const makeQuestion = (overrides: Partial<Question> = {}): Question => ({
  id: 10,
  projectId: 7,
  text: "Who sends the invoices?",
  why: "So the right people can send them.",
  kind: "pick_one",
  choices: ["Just me", "Me and my staff"],
  answer: { type: "choices", values: ["Just me"] },
  note: false,
  askedAt: at,
  answeredAt: at,
  ...overrides,
});

describe("answersEqual", () => {
  it("compares choices, yes_no, text, and you_decide accurately", () => {
    expect(
      answersEqual({ type: "choices", values: ["A", "B"] }, { type: "choices", values: ["A", "B"] })
    ).toBe(true);
    expect(
      answersEqual({ type: "choices", values: ["A", "B"] }, { type: "choices", values: ["B", "A"] })
    ).toBe(false);
    expect(answersEqual({ type: "yes_no", value: true }, { type: "yes_no", value: true })).toBe(
      true
    );
    expect(answersEqual({ type: "yes_no", value: true }, { type: "yes_no", value: false })).toBe(
      false
    );
    expect(answersEqual({ type: "text", value: "Me" }, { type: "text", value: "Me" })).toBe(true);
    expect(answersEqual({ type: "text", value: "Me" }, { type: "text", value: "Staff" })).toBe(
      false
    );
    expect(answersEqual({ type: "you_decide" }, { type: "you_decide" })).toBe(true);
    expect(answersEqual({ type: "you_decide" }, { type: "text", value: "You decide" })).toBe(false);
  });
});

describe("replaceTrailAnswer", () => {
  const q1 = makeQuestion({ id: 10, answer: { type: "choices", values: ["Just me"] } });
  const note = makeQuestion({
    id: 11,
    text: "",
    kind: "text",
    choices: [],
    note: true,
    answer: { type: "text", value: "Invoices in French" },
  });
  const q2 = makeQuestion({
    id: 12,
    text: "Do invoices have a due date?",
    kind: "yes_no",
    choices: [],
    answer: { type: "yes_no", value: true },
  });

  it("replaces the targeted answer in place and keeps later notes and answers intact", () => {
    const newAnswer: Answer = { type: "choices", values: ["Me and my staff"] };
    const replaced = replaceTrailAnswer([q1, note, q2], q1.id, newAnswer);

    expect(replaced).not.toBeNull();
    expect(replaced?.changedIndex).toBe(1);
    expect(replaced?.previousAnswer).toEqual({ type: "choices", values: ["Just me"] });
    expect(replaced?.trail).toEqual([
      { question: q1, answer: newAnswer },
      { note: "Invoices in French" },
      { question: q2, answer: { type: "yes_no", value: true } },
    ]);
  });

  it("returns null for notes, missing ids, or unanswered questions", () => {
    expect(replaceTrailAnswer([q1, note], note.id, { type: "text", value: "Other" })).toBeNull();
    expect(replaceTrailAnswer([q1], 999, { type: "text", value: "Other" })).toBeNull();
    expect(
      replaceTrailAnswer([makeQuestion({ id: 13, answer: null })], 13, {
        type: "text",
        value: "Other",
      })
    ).toBeNull();
  });
});

describe("computePlanDiff", () => {
  const owner = makeItem({ id: 1, section: "who", text: "Only the owner", source: "you" });
  const invoice = makeItem({
    id: 2,
    section: "does",
    text: "Create an invoice",
    source: "schmeide",
  });

  it("lists added, reworded, and removed items with names and sections", () => {
    const diff = computePlanDiff([owner, invoice], {
      add: [{ section: "rules", text: "Staff see only their own jobs", phase: "day_one" }],
      update: [{ id: owner.id, text: "The owner and two staff" }],
      remove: [invoice.id],
    });

    expect(diff).toEqual({
      added: [{ section: "rules", text: "Staff see only their own jobs", phase: "day_one" }],
      reworded: [
        {
          id: owner.id,
          section: "who",
          before: "Only the owner",
          after: "The owner and two staff",
          source: "you",
        },
      ],
      removed: [
        {
          id: invoice.id,
          section: "does",
          text: "Create an invoice",
          source: "schmeide",
        },
      ],
    });
  });

  it("ignores unknown ids, no-op rewords, duplicate removes, and updates to removed items", () => {
    const diff = computePlanDiff([owner, invoice], {
      add: [],
      update: [
        { id: owner.id, text: "Only the owner" },
        { id: invoice.id, text: "Would be removed anyway" },
        { id: 999, text: "Unknown item" },
      ],
      remove: [invoice.id, invoice.id, 999],
    });

    expect(diff).toEqual({
      added: [],
      reworded: [],
      removed: [{ id: invoice.id, section: "does", text: "Create an invoice", source: "schmeide" }],
    });
  });
});

describe("computeUncovered and nextCovered", () => {
  const valid = ["business.offer", "people.roles", "people.access", "rules.money"] as const;

  it("returns only currently covered checklist points listed in uncover", () => {
    expect(
      computeUncovered(
        ["business.offer", "people.roles"],
        ["people.roles", "people.access", "bogus"],
        valid
      )
    ).toEqual(["people.roles"]);
  });

  it("adds newly covered points and removes uncovered points, preserving canonical order", () => {
    expect(
      nextCovered(
        ["business.offer", "people.roles", "people.access"],
        ["rules.money", "not.real"],
        ["people.access"],
        valid
      )
    ).toEqual(["business.offer", "people.roles", "rules.money"]);
  });

  it("lets uncover win when the same point appears in both covered and uncover", () => {
    expect(
      nextCovered(["people.roles", "people.access"], ["people.access"], ["people.access"], valid)
    ).toEqual(["people.roles"]);
  });
});

describe("isNoOpReconcile", () => {
  it("is true when diff is empty and no question change is proposed", () => {
    expect(isNoOpReconcile({ added: [], reworded: [], removed: [] }, null)).toBe(true);
  });

  it("is false when any plan item changes or a question is proposed", () => {
    expect(
      isNoOpReconcile(
        {
          added: [{ section: "who", text: "Two staff", phase: "day_one" }],
          reworded: [],
          removed: [],
        },
        null
      )
    ).toBe(false);
    expect(
      isNoOpReconcile(
        { added: [], reworded: [], removed: [] },
        { text: "What can staff see?", why: "To set permissions.", kind: "text", choices: [] }
      )
    ).toBe(false);
  });
});

describe("interviewFingerprint", () => {
  const base = {
    items: [makeItem()],
    questions: [makeQuestion()],
    current: makeQuestion({ id: 20, answer: null, answeredAt: null }),
    covered: ["business.offer"],
    finished: false,
  };

  it("is stable for identical state and changes on any plan, answer, or waiting-question edit", () => {
    const first = interviewFingerprint(base);
    expect(interviewFingerprint({ ...base })).toBe(first);

    expect(
      interviewFingerprint({ ...base, items: [makeItem({ text: "Send an invoice" })] })
    ).not.toBe(first);
    expect(interviewFingerprint({ ...base, items: [makeItem({ source: "schmeide" })] })).not.toBe(
      first
    );
    expect(
      interviewFingerprint({
        ...base,
        questions: [makeQuestion({ answer: { type: "text", value: "My staff" } })],
      })
    ).not.toBe(first);
    expect(interviewFingerprint({ ...base, current: null })).not.toBe(first);
    expect(interviewFingerprint({ ...base, covered: ["business.offer", "people.roles"] })).not.toBe(
      first
    );
  });
});
