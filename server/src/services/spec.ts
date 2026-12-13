// Structured spec sections (#81): maps the interview plan into sections ("Who uses it",
// "What it does", "Screens", "What it keeps", and a separate "Later" list), keeps each line
// linked to its plan item, stays in sync with `projects.spec` markdown, and updates only the
// affected section(s) when a single plan item changes.
import { z } from "zod";
import type { PlanItem, PlanSection, SpecFailure } from "../db/schema.ts";

export const SPEC_SECTION_KEYS = [
  "whoUsesIt",
  "whatItDoes",
  "screens",
  "whatItKeeps",
  "later",
] as const;
export type SpecSectionKey = (typeof SPEC_SECTION_KEYS)[number];

export const DAY_ONE_SPEC_SECTIONS = ["whoUsesIt", "whatItDoes", "screens", "whatItKeeps"] as const;

export const SPEC_SECTION_TITLES: Readonly<Record<SpecSectionKey, string>> = {
  whoUsesIt: "Who uses it",
  whatItDoes: "What it does",
  screens: "Screens",
  whatItKeeps: "What it keeps",
  later: "Later",
};

export const SPEC_KEEPS_VISIBILITIES = ["own", "everyone"] as const;
export type SpecKeepsVisibility = (typeof SPEC_KEEPS_VISIBILITIES)[number];

export const SPEC_KEEPS_VISIBILITY_LABELS: Readonly<Record<SpecKeepsVisibility, string>> = {
  own: "their own",
  everyone: "everyone's",
};

export const specLineSchema = z.strictObject({
  text: z.string().trim().min(1).max(500),
  planItemId: z.number().int().positive().nullable(),
});

export const specKeepsLineSchema = z.strictObject({
  text: z.string().trim().min(1).max(500),
  planItemId: z.number().int().positive().nullable(),
  visibility: z.enum(SPEC_KEEPS_VISIBILITIES).optional(),
});

export const specSectionsSchema = z.strictObject({
  whoUsesIt: z.array(specLineSchema),
  whatItDoes: z.array(specLineSchema),
  screens: z.array(specLineSchema),
  whatItKeeps: z.array(specKeepsLineSchema),
  later: z.array(specLineSchema),
});

export type SpecLine = {
  readonly text: string;
  readonly planItemId: number | null;
  readonly visibility?: SpecKeepsVisibility;
};

export type SpecSections = {
  readonly whoUsesIt: readonly SpecLine[];
  readonly whatItDoes: readonly SpecLine[];
  readonly screens: readonly SpecLine[];
  readonly whatItKeeps: readonly SpecLine[];
  readonly later: readonly SpecLine[];
};

export type PlanItemRef = Pick<PlanItem, "id" | "section" | "text" | "phase" | "open">;

export const emptySpecSections = (): SpecSections => ({
  whoUsesIt: [],
  whatItDoes: [],
  screens: [],
  whatItKeeps: [],
  later: [],
});

export const hasDayOneSpecLines = (sections: SpecSections): boolean =>
  DAY_ONE_SPEC_SECTIONS.some((key) => sections[key].length > 0);

export const specSectionForPlanItem = (
  item: Pick<PlanItem, "section" | "phase">
): SpecSectionKey => {
  if (item.phase === "later") return "later";
  switch (item.section) {
    case "who":
    case "business":
      return "whoUsesIt";
    case "screens":
      return "screens";
    case "keeps":
      return "whatItKeeps";
    case "does":
    case "rules":
    case "replaces":
      return "whatItDoes";
  }
};

const formatSpecLineMarkdown = (key: SpecSectionKey, line: SpecLine): string =>
  key === "whatItKeeps" && line.visibility !== undefined
    ? `- ${line.text} (${SPEC_KEEPS_VISIBILITY_LABELS[line.visibility]})`
    : `- ${line.text}`;

// Renders structured sections to the plain-language markdown kept in `projects.spec`.
// Later items are excluded by default so the builder only implements day-one scope.
export const renderSpecMarkdown = (
  sections: SpecSections,
  options: { readonly includeLater?: boolean } = {}
): string => {
  const keys: readonly SpecSectionKey[] = options.includeLater
    ? SPEC_SECTION_KEYS
    : DAY_ONE_SPEC_SECTIONS;
  return keys
    .filter((key) => sections[key].length > 0)
    .map(
      (key) =>
        `## ${SPEC_SECTION_TITLES[key]}\n${sections[key]
          .map((line) => formatSpecLineMarkdown(key, line))
          .join("\n")}`
    )
    .join("\n\n");
};

const HEADING_MAP: Readonly<Record<string, SpecSectionKey>> = {
  "who uses it": "whoUsesIt",
  who: "whoUsesIt",
  users: "whoUsesIt",
  people: "whoUsesIt",
  audience: "whoUsesIt",
  "what it does": "whatItDoes",
  features: "whatItDoes",
  capabilities: "whatItDoes",
  rules: "whatItDoes",
  actions: "whatItDoes",
  screens: "screens",
  "its screens": "screens",
  pages: "screens",
  views: "screens",
  "what it keeps": "whatItKeeps",
  "data it stores": "whatItKeeps",
  data: "whatItKeeps",
  information: "whatItKeeps",
  keeps: "whatItKeeps",
  records: "whatItKeeps",
  later: "later",
  "wanted later": "later",
  "for later": "later",
  "out of scope": "later",
  future: "later",
};

const normalizeText = (value: string): string =>
  value
    .toLowerCase()
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const tokensOf = (value: string): readonly string[] =>
  normalizeText(value)
    .split(" ")
    .filter((word) => word.length > 2);

const headingSection = (heading: string): SpecSectionKey | null => {
  const cleaned = heading
    .replace(/^#+\s*/, "")
    .replace(/[:.\s]+$/, "")
    .trim()
    .toLowerCase();
  return HEADING_MAP[cleaned] ?? null;
};

const stripBullet = (line: string): string => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim();

const extractKeepsVisibility = (
  rawText: string
): { readonly text: string; readonly visibility?: SpecKeepsVisibility } => {
  const match = /^(.*?)\s*\((their own|everyone['’]s)\)\s*$/i.exec(rawText);
  if (!match) return { text: rawText };
  const text = match[1].trim();
  if (!text) return { text: rawText };
  const visibility: SpecKeepsVisibility =
    match[2].toLowerCase() === "their own" ? "own" : "everyone";
  return { text, visibility };
};

const matchPlanItemId = (
  text: string,
  section: SpecSectionKey,
  items: readonly PlanItemRef[],
  usedIds: ReadonlySet<number>
): number | null => {
  const candidates = items.filter(
    (item) => !usedIds.has(item.id) && specSectionForPlanItem(item) === section
  );
  if (candidates.length === 0) return null;

  const targetNorm = normalizeText(text);
  const exact = candidates.find((item) => normalizeText(item.text) === targetNorm);
  if (exact) return exact.id;

  const targetTokens = new Set(tokensOf(text));
  if (targetTokens.size === 0) return null;

  const best = candidates.reduce<{ readonly id: number | null; readonly score: number }>(
    (acc, item) => {
      const itemTokens = tokensOf(item.text);
      if (itemTokens.length === 0) return acc;
      const overlap = itemTokens.filter((token) => targetTokens.has(token)).length;
      const score = overlap / Math.max(itemTokens.length, targetTokens.size);
      return score > acc.score ? { id: item.id, score } : acc;
    },
    { id: null, score: 0 }
  );
  return best.score >= 0.6 ? best.id : null;
};

const ensureLaterItems = (
  sections: SpecSections,
  planItems: readonly PlanItemRef[]
): SpecSections => {
  const laterItems = planItems.filter((item) => item.phase === "later" && !item.open);
  if (laterItems.length === 0) return sections;

  const existingIds = new Set(
    sections.later.map((line) => line.planItemId).filter((id): id is number => id !== null)
  );
  const existingTexts = new Set(sections.later.map((line) => normalizeText(line.text)));
  const missing = laterItems
    .filter((item) => !existingIds.has(item.id) && !existingTexts.has(normalizeText(item.text)))
    .map((item): SpecLine => ({ text: item.text.trim(), planItemId: item.id }));

  return missing.length > 0 ? { ...sections, later: [...sections.later, ...missing] } : sections;
};

// Deterministic parser for legacy plain-text `projects.spec` markdown (or plain markdown returned
// by a fake agent), matching lines back to `planItems` and populating the separate Later list.
export const parseSpecSections = (
  markdown: string | null,
  planItems: readonly PlanItemRef[] = []
): SpecSections => {
  const buckets: Record<SpecSectionKey, SpecLine[]> = {
    whoUsesIt: [],
    whatItDoes: [],
    screens: [],
    whatItKeeps: [],
    later: [],
  };

  if (markdown && markdown.trim().length > 0) {
    const usedIds = new Set<number>();
    let current: SpecSectionKey = "whatItDoes";

    for (const rawLine of markdown.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;

      if (/^#{1,6}\s+/.test(trimmed)) {
        const mapped = headingSection(trimmed);
        if (mapped) current = mapped;
        continue;
      }

      const rawText = stripBullet(trimmed);
      if (!rawText) continue;
      const { text, visibility } =
        current === "whatItKeeps" ? extractKeepsVisibility(rawText) : { text: rawText };
      const planItemId = matchPlanItemId(text, current, planItems, usedIds);
      if (planItemId !== null) usedIds.add(planItemId);
      buckets[current].push({
        text,
        planItemId,
        ...(visibility !== undefined ? { visibility } : {}),
      });
    }
  }

  return ensureLaterItems(buckets, planItems);
};

const sanitizeLines = (
  lines: readonly SpecLine[],
  validIds: ReadonlySet<number>,
  keepVisibility = false
): readonly SpecLine[] =>
  lines.map((line) => ({
    text: line.text.trim(),
    planItemId: line.planItemId !== null && validIds.has(line.planItemId) ? line.planItemId : null,
    ...(keepVisibility && line.visibility !== undefined ? { visibility: line.visibility } : {}),
  }));

const sanitizeSections = (
  sections: SpecSections,
  planItems: readonly PlanItemRef[]
): SpecSections => {
  const validIds = new Set(planItems.map((item) => item.id));
  const sanitized: SpecSections = {
    whoUsesIt: sanitizeLines(sections.whoUsesIt, validIds),
    whatItDoes: sanitizeLines(sections.whatItDoes, validIds),
    screens: sanitizeLines(sections.screens, validIds),
    whatItKeeps: sanitizeLines(sections.whatItKeeps, validIds, true),
    later: sanitizeLines(sections.later, validIds),
  };
  return ensureLaterItems(sanitized, planItems);
};

// Parses model output from spec generation: accepts structured JSON matching `specSectionsSchema`
// (rendering synced markdown for `projects.spec`) and falls back to `parseSpecSections` when given
// plain markdown (preserving the markdown verbatim for legacy/fake-agent compatibility).
export const parseStructuredSpec = (
  raw: string,
  planItems: readonly PlanItemRef[] = []
): { readonly spec: string; readonly sections: SpecSections } => {
  const unfenced = raw
    .trim()
    .replace(/^```(?:json|markdown|md)?\s*\n/i, "")
    .replace(/\n```\s*$/, "")
    .trim();

  if (unfenced.startsWith("{")) {
    try {
      const parsed = specSectionsSchema.safeParse(JSON.parse(unfenced));
      if (parsed.success) {
        const sections = sanitizeSections(parsed.data, planItems);
        const spec = renderSpecMarkdown(sections);
        return { spec, sections };
      }
    } catch {
      // Fall through to markdown parser.
    }
  }

  return {
    spec: unfenced,
    sections: parseSpecSections(unfenced, planItems),
  };
};

const BRIEF_SECTION_TITLES: Readonly<Record<PlanSection, string>> = {
  business: "The business, and what the app is for",
  rules: "Rules: the cases a simple version would get wrong",
  who: "Who uses it",
  does: "What it does",
  screens: "Its screens",
  keeps: "What it keeps",
  replaces: "What it replaces, which they use today",
};

const PLAN_SECTION_ORDER: readonly PlanSection[] = [
  "business",
  "who",
  "does",
  "rules",
  "screens",
  "keeps",
  "replaces",
];

const taggedBullets = (title: string, items: readonly PlanItemRef[]): readonly string[] =>
  items.length
    ? [`${title}:\n${items.map((item) => `- [#${item.id}] ${item.text}`).join("\n")}`]
    : [];

// Same grouping as `planBrief`, but each line includes `[#<id>]` so the spec writer can return
// `planItemId` on every spec line.
export const planBriefWithIds = (items: readonly PlanItemRef[]): string =>
  [
    ...PLAN_SECTION_ORDER.flatMap((section) =>
      taggedBullets(
        BRIEF_SECTION_TITLES[section],
        items.filter((item) => item.section === section && item.phase === "day_one" && !item.open)
      )
    ),
    ...taggedBullets(
      "Wanted later, not part of this version",
      items.filter((item) => item.phase === "later" && !item.open)
    ),
    ...taggedBullets(
      "Assumed, because the owner left it open (state these in the spec as assumptions)",
      items.filter((item) => item.open)
    ),
  ].join("\n\n");

export type PlanItemSpecChange =
  | { readonly kind: "add"; readonly item: PlanItemRef }
  | { readonly kind: "update"; readonly before: PlanItemRef; readonly after: PlanItemRef }
  | { readonly kind: "remove"; readonly item: PlanItemRef };

export const affectedSpecSections = (change: PlanItemSpecChange): readonly SpecSectionKey[] => {
  switch (change.kind) {
    case "add":
    case "remove":
      return [specSectionForPlanItem(change.item)];
    case "update": {
      const from = specSectionForPlanItem(change.before);
      const to = specSectionForPlanItem(change.after);
      return from === to ? [to] : [from, to];
    }
  }
};

// Applies a single plan item change incrementally to structured spec sections without rewriting or
// disturbing unaffected sections or their planItemId links.
export const applyPlanItemToSpec = (
  sections: SpecSections,
  change: PlanItemSpecChange
): {
  readonly sections: SpecSections;
  readonly affectedSections: readonly SpecSectionKey[];
  readonly changed: boolean;
} => {
  const affected = affectedSpecSections(change);

  switch (change.kind) {
    case "add": {
      const [target] = affected;
      const line: SpecLine = { text: change.item.text.trim(), planItemId: change.item.id };
      return {
        sections: {
          ...sections,
          [target]: [...sections[target], line],
        },
        affectedSections: affected,
        changed: true,
      };
    }

    case "remove": {
      const id = change.item.id;
      const touched = new Set<SpecSectionKey>();
      const next: SpecSections = {
        whoUsesIt: sections.whoUsesIt.some((line) => line.planItemId === id)
          ? (touched.add("whoUsesIt"), sections.whoUsesIt.filter((line) => line.planItemId !== id))
          : sections.whoUsesIt,
        whatItDoes: sections.whatItDoes.some((line) => line.planItemId === id)
          ? (touched.add("whatItDoes"),
            sections.whatItDoes.filter((line) => line.planItemId !== id))
          : sections.whatItDoes,
        screens: sections.screens.some((line) => line.planItemId === id)
          ? (touched.add("screens"), sections.screens.filter((line) => line.planItemId !== id))
          : sections.screens,
        whatItKeeps: sections.whatItKeeps.some((line) => line.planItemId === id)
          ? (touched.add("whatItKeeps"),
            sections.whatItKeeps.filter((line) => line.planItemId !== id))
          : sections.whatItKeeps,
        later: sections.later.some((line) => line.planItemId === id)
          ? (touched.add("later"), sections.later.filter((line) => line.planItemId !== id))
          : sections.later,
      };
      return {
        sections: next,
        affectedSections: touched.size > 0 ? [...touched] : affected,
        changed: touched.size > 0,
      };
    }

    case "update": {
      const from = specSectionForPlanItem(change.before);
      const to = specSectionForPlanItem(change.after);
      const id = change.after.id;
      const updatedLine: SpecLine = { text: change.after.text.trim(), planItemId: id };

      if (from === to) {
        const existing = sections[to];
        const firstIndex = existing.findIndex((line) => line.planItemId === id);
        const existingVisibility =
          to === "whatItKeeps" && firstIndex >= 0 ? existing[firstIndex]?.visibility : undefined;
        const nextLine: SpecLine =
          existingVisibility !== undefined
            ? { ...updatedLine, visibility: existingVisibility }
            : updatedLine;
        const replaced =
          firstIndex >= 0
            ? [
                ...existing.slice(0, firstIndex),
                nextLine,
                ...existing.slice(firstIndex + 1).filter((line) => line.planItemId !== id),
              ]
            : [...existing, nextLine];
        return {
          sections: {
            ...sections,
            [to]: replaced,
          },
          affectedSections: [to],
          changed: true,
        };
      }

      const removedFrom = sections[from].filter((line) => line.planItemId !== id);
      const withoutDupInTo = sections[to].filter((line) => line.planItemId !== id);
      return {
        sections: {
          ...sections,
          [from]: removedFrom,
          [to]: [...withoutDupInTo, updatedLine],
        },
        affectedSections: [from, to],
        changed: true,
      };
    }
  }
};

export type SectionRewriter = (input: {
  readonly section: SpecSectionKey;
  readonly currentLines: readonly SpecLine[];
  readonly sectionItems: readonly PlanItemRef[];
  readonly changedItem: PlanItemRef;
  readonly changeKind: PlanItemSpecChange["kind"];
}) => Promise<readonly SpecLine[]>;

// Updates only the section(s) affected by a single plan item change, using an optional model-backed
// `rewriter` for each affected section and keeping all unaffected sections untouched.
export const rewriteSpecForPlanItem = async (
  sections: SpecSections,
  allItems: readonly PlanItemRef[],
  change: PlanItemSpecChange,
  rewriter?: SectionRewriter
): Promise<{
  readonly sections: SpecSections;
  readonly spec: string;
  readonly affectedSections: readonly SpecSectionKey[];
}> => {
  if (!rewriter) {
    const applied = applyPlanItemToSpec(sections, change);
    return {
      sections: applied.sections,
      spec: renderSpecMarkdown(applied.sections),
      affectedSections: applied.affectedSections,
    };
  }

  const affected = affectedSpecSections(change);
  const changedItem = change.kind === "update" ? change.after : change.item;
  const validIds = new Set(allItems.map((item) => item.id));

  const updatedEntries = await Promise.all(
    affected.map(async (section) => {
      const sectionItems = allItems.filter((item) => specSectionForPlanItem(item) === section);
      const rewritten = await rewriter({
        section,
        currentLines: sections[section],
        sectionItems,
        changedItem,
        changeKind: change.kind,
      });
      return [section, sanitizeLines(rewritten, validIds, section === "whatItKeeps")] as const;
    })
  );

  const nextSections = updatedEntries.reduce<SpecSections>(
    (acc, [section, lines]) => ({ ...acc, [section]: lines }),
    sections
  );

  return {
    sections: nextSections,
    spec: renderSpecMarkdown(nextSections),
    affectedSections: affected,
  };
};

const SPEC_ERROR_MESSAGES: Readonly<Record<SpecFailure, string>> = {
  claude_login:
    "Schmeide could not reach the model because its sign-in needs attention on the server.",
  usage_limit: "The model's usage limit was reached while writing the spec. Try again in a moment.",
  timed_out: "Writing the spec took longer than expected and timed out. Try again.",
  suspended: "This business is suspended, so a spec cannot be written right now.",
  unknown: "Something went wrong while writing the spec. Try again.",
};

// Clear customer-facing reason why a spec could not be written (#37, #81).
export const specErrorMessage = (error: SpecFailure | null): string | null =>
  error ? SPEC_ERROR_MESSAGES[error] : null;
