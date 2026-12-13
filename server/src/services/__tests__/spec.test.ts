import { describe, expect, it, vi } from "vitest";
import { SPEC_FAILURES, type PlanItem } from "../../db/schema.ts";
import {
  applyPlanItemToSpec,
  emptySpecSections,
  parseSpecSections,
  parseStructuredSpec,
  planBriefWithIds,
  renderSpecMarkdown,
  rewriteSpecForPlanItem,
  specErrorMessage,
  specSectionForPlanItem,
  type SpecSections,
} from "../spec.ts";

type PlanItemInput = Pick<PlanItem, "id" | "section" | "text" | "phase" | "open">;

const item = (
  id: number,
  section: PlanItem["section"],
  text: string,
  phase: PlanItem["phase"] = "day_one",
  open = false
): PlanItemInput => ({ id, section, text, phase, open });

describe("specSectionForPlanItem", () => {
  it("maps day-one plan sections to spec sections and sends later items to later", () => {
    expect(specSectionForPlanItem({ section: "who", phase: "day_one" })).toBe("whoUsesIt");
    expect(specSectionForPlanItem({ section: "business", phase: "day_one" })).toBe("whoUsesIt");
    expect(specSectionForPlanItem({ section: "does", phase: "day_one" })).toBe("whatItDoes");
    expect(specSectionForPlanItem({ section: "rules", phase: "day_one" })).toBe("whatItDoes");
    expect(specSectionForPlanItem({ section: "replaces", phase: "day_one" })).toBe("whatItDoes");
    expect(specSectionForPlanItem({ section: "screens", phase: "day_one" })).toBe("screens");
    expect(specSectionForPlanItem({ section: "keeps", phase: "day_one" })).toBe("whatItKeeps");
    expect(specSectionForPlanItem({ section: "does", phase: "later" })).toBe("later");
    expect(specSectionForPlanItem({ section: "screens", phase: "later" })).toBe("later");
  });
});

describe("renderSpecMarkdown", () => {
  it("renders day-one sections in order and omits later items by default", () => {
    const sections: SpecSections = {
      whoUsesIt: [{ text: "The shop owner and two assistants", planItemId: 1 }],
      whatItDoes: [
        { text: "Log incoming bike repairs", planItemId: 2 },
        { text: "Mark repairs ready for pickup", planItemId: 3 },
      ],
      screens: [{ text: "Repair queue", planItemId: 4 }],
      whatItKeeps: [{ text: "Customer name, phone, and bike model", planItemId: 5 }],
      later: [{ text: "Text customers automatically", planItemId: 6 }],
    };

    const md = renderSpecMarkdown(sections);

    expect(md).toBe(
      [
        "## Who uses it",
        "- The shop owner and two assistants",
        "",
        "## What it does",
        "- Log incoming bike repairs",
        "- Mark repairs ready for pickup",
        "",
        "## Screens",
        "- Repair queue",
        "",
        "## What it keeps",
        "- Customer name, phone, and bike model",
      ].join("\n")
    );
    expect(md).not.toContain("Text customers automatically");
  });

  it("omits empty sections and can include Later when requested", () => {
    const sections: SpecSections = {
      ...emptySpecSections(),
      whatItDoes: [{ text: "Create an invoice", planItemId: 2 }],
      later: [{ text: "Accept card payments", planItemId: 9 }],
    };

    expect(renderSpecMarkdown(sections)).toBe("## What it does\n- Create an invoice");
    expect(renderSpecMarkdown(sections, { includeLater: true })).toBe(
      "## What it does\n- Create an invoice\n\n## Later\n- Accept card payments"
    );
  });

  it("renders optional visibility on whatItKeeps lines and round-trips through parseSpecSections", () => {
    const sections: SpecSections = {
      ...emptySpecSections(),
      whoUsesIt: [
        { text: "Staff", planItemId: 1 },
        { text: "Clients", planItemId: 2 },
      ],
      whatItKeeps: [
        { text: "Invoices and payment history", planItemId: 3, visibility: "own" },
        { text: "Service catalog and pricing", planItemId: 4, visibility: "everyone" },
        { text: "Shop hours", planItemId: 5 },
      ],
    };

    const md = renderSpecMarkdown(sections);
    expect(md).toContain("- Invoices and payment history (their own)");
    expect(md).toContain("- Service catalog and pricing (everyone's)");
    expect(md).toContain("- Shop hours");
    expect(md).not.toContain("- Shop hours (");

    const reparsed = parseSpecSections(md);
    expect(reparsed.whatItKeeps).toEqual([
      { text: "Invoices and payment history", planItemId: null, visibility: "own" },
      { text: "Service catalog and pricing", planItemId: null, visibility: "everyone" },
      { text: "Shop hours", planItemId: null },
    ]);
  });
});

describe("parseSpecSections", () => {
  it("parses legacy markdown headings and matches lines back to planItemId", () => {
    const planItems: readonly PlanItemInput[] = [
      item(10, "who", "The bakery owner"),
      item(11, "does", "Track daily cake orders"),
      item(12, "screens", "Orders calendar"),
      item(13, "keeps", "Cake flavor, pickup date, and customer phone"),
      item(14, "does", "Online payment checkout", "later"),
    ];
    const legacy = [
      "## Features",
      "- Track daily cake orders",
      "- Print an order ticket",
      "",
      "## Screens",
      "- Orders calendar",
      "",
      "## Data it stores",
      "- Cake flavor, pickup date, and customer phone",
    ].join("\n");

    const sections = parseSpecSections(legacy, planItems);

    expect(sections.whatItDoes).toEqual([
      { text: "Track daily cake orders", planItemId: 11 },
      { text: "Print an order ticket", planItemId: null },
    ]);
    expect(sections.screens).toEqual([{ text: "Orders calendar", planItemId: 12 }]);
    expect(sections.whatItKeeps).toEqual([
      { text: "Cake flavor, pickup date, and customer phone", planItemId: 13 },
    ]);
    // Legacy markdown omitted later items; parser recovers them from the plan with their ids.
    expect(sections.later).toEqual([{ text: "Online payment checkout", planItemId: 14 }]);
  });

  it("parses new section headings directly", () => {
    const md = [
      "## Who uses it",
      "- Reception staff",
      "",
      "## What it does",
      "- Book appointments",
      "",
      "## Screens",
      "- Today's schedule",
      "",
      "## What it keeps",
      "- Client name and appointment time",
      "",
      "## Later",
      "- Reminder emails",
    ].join("\n");

    expect(parseSpecSections(md)).toEqual({
      whoUsesIt: [{ text: "Reception staff", planItemId: null }],
      whatItDoes: [{ text: "Book appointments", planItemId: null }],
      screens: [{ text: "Today's schedule", planItemId: null }],
      whatItKeeps: [{ text: "Client name and appointment time", planItemId: null }],
      later: [{ text: "Reminder emails", planItemId: null }],
    });
  });

  it("returns empty sections for null or blank markdown", () => {
    expect(parseSpecSections(null)).toEqual(emptySpecSections());
    expect(parseSpecSections("   ")).toEqual(emptySpecSections());
  });
});

describe("parseStructuredSpec", () => {
  it("parses JSON output, strips hallucinated planItemIds, ensures later items, and renders markdown", () => {
    const planItems: readonly PlanItemInput[] = [
      item(1, "who", "Only the owner"),
      item(2, "does", "Create an invoice"),
      item(3, "does", "Export to QuickBooks", "later"),
    ];
    const raw = [
      "```json",
      JSON.stringify({
        whoUsesIt: [{ text: "Only the business owner signs in", planItemId: 1 }],
        whatItDoes: [
          { text: "Create and save invoices", planItemId: 2 },
          { text: "Hallucinated link", planItemId: 999 },
        ],
        screens: [{ text: "Invoice list", planItemId: null }],
        whatItKeeps: [{ text: "Invoice rows and totals", planItemId: null }],
        later: [],
      }),
      "```",
    ].join("\n");

    const parsed = parseStructuredSpec(raw, planItems);

    expect(parsed.sections).toEqual({
      whoUsesIt: [{ text: "Only the business owner signs in", planItemId: 1 }],
      whatItDoes: [
        { text: "Create and save invoices", planItemId: 2 },
        { text: "Hallucinated link", planItemId: null },
      ],
      screens: [{ text: "Invoice list", planItemId: null }],
      whatItKeeps: [{ text: "Invoice rows and totals", planItemId: null }],
      later: [{ text: "Export to QuickBooks", planItemId: 3 }],
    });
    expect(parsed.spec).toContain("## Who uses it\n- Only the business owner signs in");
    expect(parsed.spec).toContain("## What it does\n- Create and save invoices");
    expect(parsed.spec).not.toContain("Export to QuickBooks");
  });

  it("falls back to parseSpecSections and preserves plain markdown verbatim", () => {
    const raw = "## Features\n- notes";
    const parsed = parseStructuredSpec(raw, []);

    expect(parsed.spec).toBe("## Features\n- notes");
    expect(parsed.sections.whatItDoes).toEqual([{ text: "notes", planItemId: null }]);
  });

  it("preserves optional visibility on whatItKeeps lines in structured JSON output and stays backwards-compatible when omitted", () => {
    const planItems: readonly PlanItemInput[] = [
      item(1, "who", "Staff and clients"),
      item(2, "keeps", "Invoices"),
      item(3, "keeps", "Price list"),
    ];
    const raw = JSON.stringify({
      whoUsesIt: [{ text: "Staff and clients", planItemId: 1 }],
      whatItDoes: [{ text: "View invoices", planItemId: null }],
      screens: [{ text: "Invoices", planItemId: null }],
      whatItKeeps: [
        { text: "Invoices", planItemId: 2, visibility: "own" },
        { text: "Price list", planItemId: 3, visibility: "everyone" },
        { text: "Shop hours", planItemId: null },
      ],
      later: [],
    });

    const parsed = parseStructuredSpec(raw, planItems);

    expect(parsed.sections.whatItKeeps).toEqual([
      { text: "Invoices", planItemId: 2, visibility: "own" },
      { text: "Price list", planItemId: 3, visibility: "everyone" },
      { text: "Shop hours", planItemId: null },
    ]);
    expect(parsed.spec).toContain("- Invoices (their own)");
    expect(parsed.spec).toContain("- Price list (everyone's)");
    expect(parsed.spec).toContain("- Shop hours");
  });
});

describe("planBriefWithIds", () => {
  it("tags each plan item with its id for structured spec attribution", () => {
    const brief = planBriefWithIds([
      item(4, "who", "The owner"),
      item(5, "does", "Send invoices"),
      item(6, "does", "Recurring billing", "later"),
    ]);

    expect(brief).toContain("[#4] The owner");
    expect(brief).toContain("[#5] Send invoices");
    expect(brief).toContain("[#6] Recurring billing");
  });
});

describe("incremental spec updates when one plan item changes", () => {
  const baseSections: SpecSections = {
    whoUsesIt: [{ text: "The studio owner", planItemId: 1 }],
    whatItDoes: [
      { text: "Schedule client sessions", planItemId: 2 },
      { text: "Track attendance", planItemId: 3 },
    ],
    screens: [{ text: "Weekly calendar", planItemId: 4 }],
    whatItKeeps: [{ text: "Client names and session times", planItemId: 5 }],
    later: [{ text: "Waitlist notifications", planItemId: 6 }],
  };

  it("adds a new item only to its target section and preserves all other sections", () => {
    const added = item(7, "screens", "Client profile page");
    const result = applyPlanItemToSpec(baseSections, { kind: "add", item: added });

    expect(result.changed).toBe(true);
    expect(result.affectedSections).toEqual(["screens"]);
    expect(result.sections.screens).toEqual([
      { text: "Weekly calendar", planItemId: 4 },
      { text: "Client profile page", planItemId: 7 },
    ]);
    expect(result.sections.whoUsesIt).toBe(baseSections.whoUsesIt);
    expect(result.sections.whatItDoes).toBe(baseSections.whatItDoes);
    expect(result.sections.whatItKeeps).toBe(baseSections.whatItKeeps);
    expect(result.sections.later).toBe(baseSections.later);
  });

  it("updates an edited item in place without touching unrelated sections or planItemIds", () => {
    const before = item(2, "does", "Schedule client sessions");
    const after = item(2, "does", "Schedule one-on-one and group sessions");

    const result = applyPlanItemToSpec(baseSections, { kind: "update", before, after });

    expect(result.changed).toBe(true);
    expect(result.affectedSections).toEqual(["whatItDoes"]);
    expect(result.sections.whatItDoes).toEqual([
      { text: "Schedule one-on-one and group sessions", planItemId: 2 },
      { text: "Track attendance", planItemId: 3 },
    ]);
    expect(result.sections.whoUsesIt).toBe(baseSections.whoUsesIt);
    expect(result.sections.screens).toBe(baseSections.screens);
    expect(result.sections.whatItKeeps).toBe(baseSections.whatItKeeps);
    expect(result.sections.later).toBe(baseSections.later);
  });

  it("moves an item between sections when its phase changes from day_one to later", () => {
    const before = item(3, "does", "Track attendance", "day_one");
    const after = item(3, "does", "Track attendance", "later");

    const result = applyPlanItemToSpec(baseSections, { kind: "update", before, after });

    expect(result.affectedSections).toEqual(["whatItDoes", "later"]);
    expect(result.sections.whatItDoes).toEqual([
      { text: "Schedule client sessions", planItemId: 2 },
    ]);
    expect(result.sections.later).toEqual([
      { text: "Waitlist notifications", planItemId: 6 },
      { text: "Track attendance", planItemId: 3 },
    ]);
    expect(result.sections.screens).toBe(baseSections.screens);
  });

  it("removes only the lines tied to a removed plan item", () => {
    const removed = item(3, "does", "Track attendance");
    const result = applyPlanItemToSpec(baseSections, { kind: "remove", item: removed });

    expect(result.changed).toBe(true);
    expect(result.affectedSections).toEqual(["whatItDoes"]);
    expect(result.sections.whatItDoes).toEqual([
      { text: "Schedule client sessions", planItemId: 2 },
    ]);
    expect(result.sections.whoUsesIt).toBe(baseSections.whoUsesIt);
  });

  it("invokes a custom rewriter only for affected sections and keeps spec markdown synced", async () => {
    const allItems: readonly PlanItemInput[] = [
      item(1, "who", "The studio owner"),
      item(2, "does", "Schedule group classes"),
      item(3, "does", "Track attendance"),
      item(4, "screens", "Weekly calendar"),
      item(5, "keeps", "Client names and session times"),
      item(6, "does", "Waitlist notifications", "later"),
    ];
    const rewriter = vi.fn(async () => [
      { text: "Schedule group classes with capacity limits", planItemId: 2 },
      { text: "Track attendance per class", planItemId: 3 },
      { text: "Bogus id gets cleared", planItemId: 999 },
    ]);

    const updated = await rewriteSpecForPlanItem(
      baseSections,
      allItems,
      {
        kind: "update",
        before: item(2, "does", "Schedule client sessions"),
        after: item(2, "does", "Schedule group classes"),
      },
      rewriter
    );

    expect(rewriter).toHaveBeenCalledTimes(1);
    expect(rewriter).toHaveBeenCalledWith(expect.objectContaining({ section: "whatItDoes" }));
    expect(updated.affectedSections).toEqual(["whatItDoes"]);
    expect(updated.sections.whatItDoes).toEqual([
      { text: "Schedule group classes with capacity limits", planItemId: 2 },
      { text: "Track attendance per class", planItemId: 3 },
      { text: "Bogus id gets cleared", planItemId: null },
    ]);
    expect(updated.sections.whoUsesIt).toBe(baseSections.whoUsesIt);
    expect(updated.sections.screens).toBe(baseSections.screens);
    expect(updated.spec).toContain("- Schedule group classes with capacity limits");
    expect(updated.spec).not.toContain("Waitlist notifications");
  });
});

describe("specErrorMessage", () => {
  it("provides a plain-language reason for every SpecFailure code", () => {
    for (const reason of SPEC_FAILURES) {
      const message = specErrorMessage(reason);
      expect(message).not.toBeNull();
      expect((message ?? "").trim().length).toBeGreaterThan(10);
    }
    expect(specErrorMessage(null)).toBeNull();
  });
});
