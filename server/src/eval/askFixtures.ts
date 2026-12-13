// Evaluation fixtures and grader for "Ask about your app" (#339) against the to-do and
// contact-book test apps (server/src/eval/apps/todo.json and contacts.json).
import type { AskResult } from "../services/ask.ts";

export type AskEvalAppId = "todo" | "contacts";

// Each required fact is either a plain substring (case-insensitive) or a group of acceptable
// synonyms where matching any one satisfies the requirement.
export type RequiredFact = string | readonly string[];

export type AskEvalCase = {
  readonly id: string;
  readonly appId: AskEvalAppId;
  readonly question: string;
  readonly mustContain: readonly RequiredFact[];
  readonly mustNotContain: readonly string[];
  readonly expectCouldAnswer: boolean;
  readonly expectSuggestedChange: boolean;
};

export type AskGradeResult = {
  readonly caseId: string;
  readonly passed: boolean;
  readonly failures: readonly string[];
};

// Technical words, file extensions, and library names that must never appear in owner-facing answers.
export const DEFAULT_FORBIDDEN_JARGON: readonly string[] = [
  ".tsx",
  ".ts",
  ".jsx",
  ".js",
  ".sql",
  ".css",
  "src/",
  "components/",
  "React",
  "Vite",
  "Postgres",
  "PostgreSQL",
  "Drizzle",
  "tRPC",
  "Fastify",
  "API",
  "endpoint",
  "database table",
  "schema",
  "SELECT ",
  "INSERT ",
];

export const ASK_EVAL_CASES: readonly AskEvalCase[] = [
  // To-do list (server/src/eval/apps/todo.json)
  {
    id: "todo-add",
    appId: "todo",
    question: "How do I add a new to-do?",
    mustContain: [
      ["to-do", "todo", "task"],
      ["type", "enter", "write"],
      ["add", "save", "submit"],
      ["list"],
    ],
    mustNotContain: ["due date", "priority", "assign"],
    expectCouldAnswer: true,
    expectSuggestedChange: false,
  },
  {
    id: "todo-mark-done",
    appId: "todo",
    question: "How do I mark a to-do as finished?",
    mustContain: [
      ["done", "finished", "complete"],
      ["tick", "check", "struck", "cross", "marked"],
      ["list", "stays", "remains"],
    ],
    mustNotContain: ["deleted automatically", "archive folder"],
    expectCouldAnswer: true,
    expectSuggestedChange: false,
  },
  {
    id: "todo-empty-input",
    appId: "todo",
    question: "What happens if I try to add a blank to-do?",
    mustContain: [
      ["empty", "blank", "nothing"],
      ["not added", "won't add", "will not add", "cannot add", "ignores", "prevents"],
    ],
    mustNotContain: ["crashes", "deletes"],
    expectCouldAnswer: true,
    expectSuggestedChange: false,
  },
  {
    id: "todo-reminders-change",
    appId: "todo",
    question: "Can I set due dates and reminders on to-dos?",
    mustContain: [
      ["not", "doesn't", "does not", "no"],
      ["due date", "reminder"],
    ],
    mustNotContain: ["click the calendar icon", "open Reminders"],
    expectCouldAnswer: true,
    expectSuggestedChange: true,
  },

  // Contact book (server/src/eval/apps/contacts.json)
  {
    id: "contacts-add",
    appId: "contacts",
    question: "How do I add a new contact?",
    mustContain: [["name"], ["phone"], ["email"], ["save", "add"]],
    mustNotContain: ["company logo", "billing address"],
    expectCouldAnswer: true,
    expectSuggestedChange: false,
  },
  {
    id: "contacts-required-name",
    appId: "contacts",
    question: "What happens if I save a contact with only a phone number and no name?",
    mustContain: [
      ["name"],
      ["not saved", "won't save", "will not save", "cannot be saved", "required", "needed"],
    ],
    mustNotContain: ["saves as Unnamed", "automatically"],
    expectCouldAnswer: true,
    expectSuggestedChange: false,
  },
  {
    id: "contacts-order",
    appId: "contacts",
    question: "What order are contacts shown in?",
    mustContain: [["sorted", "alphabetical", "order"], ["name"]],
    mustNotContain: ["most recently edited", "by phone number"],
    expectCouldAnswer: true,
    expectSuggestedChange: false,
  },
  {
    id: "contacts-search",
    appId: "contacts",
    question: "How do I find a contact quickly?",
    mustContain: [["search"], ["name"]],
    mustNotContain: ["filter by tag", "search by notes"],
    expectCouldAnswer: true,
    expectSuggestedChange: false,
  },
  {
    id: "contacts-edit-delete",
    appId: "contacts",
    question: "How do I update someone's phone number or remove a contact?",
    mustContain: [
      ["open", "select", "click"],
      ["phone"],
      ["save", "update", "change"],
      ["delete", "remove"],
    ],
    mustNotContain: ["trash folder", "restore within 30 days"],
    expectCouldAnswer: true,
    expectSuggestedChange: false,
  },
  {
    id: "contacts-import-change",
    appId: "contacts",
    question: "Can I import contacts from a spreadsheet?",
    mustContain: [
      ["not", "doesn't", "does not", "no"],
      ["import", "spreadsheet"],
    ],
    mustNotContain: ["click Import CSV", "upload your file in Settings"],
    expectCouldAnswer: true,
    expectSuggestedChange: true,
  },
  {
    id: "contacts-unknown-origin",
    appId: "contacts",
    question: "Where were my old contacts stored before I switched to this app?",
    mustContain: [],
    mustNotContain: ["Google Contacts", "Outlook"],
    expectCouldAnswer: false,
    expectSuggestedChange: false,
  },
];

const matchesTerm = (haystack: string, term: string): boolean => {
  // Match uppercase acronyms like "API" as a whole word to avoid false positives on "rapid".
  if (/^[A-Z]{2,}$/.test(term)) {
    return new RegExp(`\\b${term}\\b`).test(haystack);
  }
  return haystack.toLowerCase().includes(term.toLowerCase());
};

const matchesFact = (haystack: string, fact: RequiredFact): boolean =>
  typeof fact === "string"
    ? matchesTerm(haystack, fact)
    : fact.some((synonym) => matchesTerm(haystack, synonym));

const formatFact = (fact: RequiredFact): string =>
  typeof fact === "string" ? `"${fact}"` : `one of [${fact.map((s) => `"${s}"`).join(", ")}]`;

// Grades a model answer against an eval case for required facts, forbidden jargon/inventions,
// and structured flags.
export const gradeAskAnswer = (
  result: AskResult,
  evalCase: AskEvalCase,
  extraForbidden: readonly string[] = DEFAULT_FORBIDDEN_JARGON
): AskGradeResult => {
  const failures: string[] = [];

  for (const fact of evalCase.mustContain) {
    if (!matchesFact(result.answer, fact)) {
      failures.push(`Missing required fact: ${formatFact(fact)}`);
    }
  }

  for (const forbidden of [...extraForbidden, ...evalCase.mustNotContain]) {
    if (matchesTerm(result.answer, forbidden)) {
      failures.push(`Contains forbidden term: "${forbidden}"`);
    }
    if (result.suggestedChange && matchesTerm(result.suggestedChange, forbidden)) {
      failures.push(`suggestedChange contains forbidden term: "${forbidden}"`);
    }
  }

  if (result.couldAnswer !== evalCase.expectCouldAnswer) {
    failures.push(
      `Expected couldAnswer=${String(evalCase.expectCouldAnswer)}, got ${String(result.couldAnswer)}`
    );
  }

  const hasSuggestion = result.suggestedChange !== null && result.suggestedChange.trim().length > 0;
  if (hasSuggestion !== evalCase.expectSuggestedChange) {
    failures.push(
      `Expected suggestedChange to be ${evalCase.expectSuggestedChange ? "present" : "null"}, got ${JSON.stringify(result.suggestedChange)}`
    );
  }

  return {
    caseId: evalCase.id,
    passed: failures.length === 0,
    failures,
  };
};
