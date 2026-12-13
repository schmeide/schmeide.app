import { describe, expect, it, vi } from "vitest";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { designBrief } from "../designBrief.ts";
import type { SpecSections } from "../spec.ts";
import { buildPrompt, interfacePassPrompt } from "../../temporal/activities.ts";
import {
  computeMockupHash,
  createMockupGenerator,
  designKeyOf,
  mockupPrompt,
  mockupsNote,
  selectMockupTargets,
  type MockupTarget,
} from "../mockups.ts";

const SECTIONS: SpecSections = {
  whoUsesIt: [{ text: "Plumber on a phone", planItemId: 1 }],
  whatItDoes: [
    { text: "Create an invoice for a client", planItemId: 2 },
    { text: "Track unpaid balances", planItemId: 3 },
  ],
  screens: [
    { text: "Home — shows today's unpaid invoices and quick New invoice button", planItemId: 4 },
    { text: "Invoices — list of all invoices with status filters", planItemId: 5 },
    { text: "Client details — contact info and past invoices for one client", planItemId: 6 },
    { text: "New invoice — form to add line items and send", planItemId: 7 },
    { text: "Settings — business name and invoice footer", planItemId: 8 },
  ],
  whatItKeeps: [{ text: "Clients and invoices", planItemId: 9 }],
  later: [],
};

describe("computeMockupHash & designKeyOf", () => {
  it("is deterministic and changes whenever spec or chosen look changes", () => {
    const calm = designBrief({ style: "calm", reason: "Calm", screens: [] }, []);
    const bold = designBrief({ style: "bold", reason: "Bold", screens: [] }, []);
    const calmBranded = designBrief({ style: "calm", reason: "Calm", screens: [] }, ["#1f6f54"]);

    const h1 = computeMockupHash("## Spec A", designKeyOf(calm));
    const h2 = computeMockupHash("## Spec A", designKeyOf(calm));
    const hSpecChanged = computeMockupHash("## Spec B", designKeyOf(calm));
    const hLookChanged = computeMockupHash("## Spec A", designKeyOf(bold));
    const hBrandChanged = computeMockupHash("## Spec A", designKeyOf(calmBranded));

    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(hSpecChanged).not.toBe(h1);
    expect(hLookChanged).not.toBe(h1);
    expect(hBrandChanged).not.toBe(h1);
  });

  it("produces the same hash after object keys are reordered as Postgres jsonb does", () => {
    const reorderLikeJsonb = (value: unknown): unknown => {
      if (value === null || typeof value !== "object") return value;
      if (Array.isArray(value)) return value.map(reorderLikeJsonb);
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([, v]) => v !== undefined)
          .sort(([a], [b]) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => [k, reorderLikeJsonb(v)])
      );
    };

    const fallback = designBrief(undefined, [], "fallback");
    const persisted = reorderLikeJsonb(fallback) as typeof fallback;

    expect(designKeyOf(persisted)).toBe(designKeyOf(fallback));
    expect(computeMockupHash("## Spec A", designKeyOf(persisted))).toBe(
      computeMockupHash("## Spec A", designKeyOf(fallback))
    );
  });
});

describe("selectMockupTargets", () => {
  it("prefers designBrief.screens and caps at 4 screens with safe unique slug ids", () => {
    const brief = designBrief(
      {
        style: "ledger",
        reason: "Clear ledger",
        screens: [
          { name: "Dashboard", layout: "Summary cards and recent orders." },
          { name: "Orders", layout: "Table of open orders." },
          { name: "Orders", layout: "Detail view for a single order." },
          { name: "Customers", layout: "Customer directory." },
          { name: "Reports", layout: "Monthly totals." },
        ],
      },
      []
    );

    const targets = selectMockupTargets(SECTIONS, brief);
    expect(targets).toHaveLength(4);
    expect(targets.map((t) => t.id)).toEqual(["dashboard", "orders", "orders-2", "customers"]);
    expect(targets[0]).toEqual({
      id: "dashboard",
      name: "Dashboard",
      layoutNote: "Summary cards and recent orders.",
    });
  });

  it("selects 2 to 4 screens from specSections.screens when brief has no screens", () => {
    const brief = designBrief({ style: "calm", reason: "Calm", screens: [] }, []);

    const targets = selectMockupTargets(SECTIONS, brief);
    expect(targets).toHaveLength(4);
    expect(targets[0].name).toBe("Home");
    expect(targets[1].name).toBe("Invoices");
    expect(targets[2].name).toBe("Client details");
    expect(targets[3].name).toBe("New invoice");
    for (const target of targets) {
      expect(target.id).toMatch(/^[a-z0-9-]+$/);
    }
  });

  it("guarantees at least 2 targets even when the spec lists fewer screens", () => {
    const sparse: SpecSections = {
      whoUsesIt: [],
      whatItDoes: [{ text: "Log daily deliveries", planItemId: null }],
      screens: [],
      whatItKeeps: [],
      later: [],
    };
    const brief = designBrief(undefined, []);

    const targets = selectMockupTargets(sparse, brief);
    expect(targets.length).toBeGreaterThanOrEqual(2);
    expect(targets.length).toBeLessThanOrEqual(4);
    expect(targets[0].id).toBe("home");
  });
});

describe("mockupPrompt", () => {
  const target: MockupTarget = {
    id: "home",
    name: "Home",
    layoutNote: "Shows unpaid invoices first.",
  };

  it("includes tokens CSS, fenced spec, target layout, and static safety rules", () => {
    const brief = designBrief({ style: "friendly", reason: "Warm shop", screens: [] }, []);
    const prompt = mockupPrompt(
      {
        projectId: 7,
        projectName: "Bakery Orders",
        spec: "## What it does\n- Track cake orders",
        brief,
        tokensCss: ":root { --bg: #fff; }",
        target,
        allTargets: [target],
      },
      "fixed-marker"
    );

    expect(prompt).toContain("Bakery Orders");
    expect(prompt).toContain(":root { --bg: #fff; }");
    expect(prompt).toContain("BEGIN UNTRUSTED SPEC fixed-marker");
    expect(prompt).toContain("Track cake orders");
    expect(prompt).toContain("360px");
    expect(prompt).toContain("<script>");
    expect(prompt).toContain("Shows unpaid invoices first.");
  });

  it("includes fenced owner correction when redrawing a screen", () => {
    const brief = designBrief({ style: "calm", reason: "Calm", screens: [] }, []);
    const prompt = mockupPrompt(
      {
        projectId: 7,
        projectName: "Invoices",
        spec: "## What it does\n- Send invoices",
        brief,
        tokensCss: ":root { --bg: #fff; }",
        target,
        allTargets: [target],
        previousHtml: "<!doctype html><html><body>old</body></html>",
        correction: "Put the New invoice button at the top right",
      },
      "fixed-marker"
    );

    expect(prompt).toContain("BEGIN UNTRUSTED CORRECTION fixed-marker");
    expect(prompt).toContain("Put the New invoice button at the top right");
  });
});

describe("createMockupGenerator", () => {
  it("runs Claude with no tools and records mockup runKind usage", async () => {
    const html = "<!doctype html><html><body><h1>Home</h1></body></html>";
    const fakeResult = {
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 1400,
      result: JSON.stringify({ html }),
      structured_output: { html },
      modelUsage: {
        "claude-sonnet-4-6": {
          inputTokens: 400,
          outputTokens: 600,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
          costUSD: 0.012,
        },
      },
    } as unknown as SDKMessage;

    const query = vi.fn(async function* () {
      yield fakeResult;
    });

    const generator = createMockupGenerator(
      { dataDir: "/tmp", claudeBin: undefined, model: "sonnet" },
      query as never
    );

    const brief = designBrief({ style: "calm", reason: "Calm", screens: [] }, []);
    const target: MockupTarget = { id: "home", name: "Home", layoutNote: "Overview" };
    const out = await generator({
      projectId: 42,
      projectName: "Invoices",
      spec: "## What it does\n- Invoices",
      brief,
      tokensCss: ":root { --bg: #fff; }",
      target,
      allTargets: [target],
    });

    expect(out.html).toBe(html);
    expect(out.usage?.run).toMatchObject({ projectId: 42, buildId: null, runKind: "mockup" });
    expect(out.usage?.models[0]).toMatchObject({
      runKind: "mockup",
      model: "claude-sonnet-4-6",
      costUsd: 0.012,
    });
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ model: "sonnet", tools: [] }),
      })
    );
  });
});

describe("mockupsNote and prompt integration", () => {
  it("returns empty string when there are no approved mockups", () => {
    expect(mockupsNote([])).toBe("");
  });

  it("includes approved mockups note in buildPrompt and interfacePassPrompt only when present", () => {
    const baseBuild = buildPrompt("initial", "## Spec", "");
    expect(baseBuild).not.toContain("APPROVED MOCKUPS");

    const note = mockupsNote([
      {
        id: "home",
        name: "Home",
        layoutNote: "Unpaid invoices first",
        path: "/tmp/attachments/build-1/mockups/home.html",
      },
    ]);
    expect(note).toContain("schmeide:build-design");
    expect(note).toContain("/tmp/attachments/build-1/mockups/home.html");
    expect(note).toContain("Home");

    const withMockupsBuild = buildPrompt(
      "initial",
      "## Spec",
      "",
      [],
      undefined,
      [],
      undefined,
      note
    );
    expect(withMockupsBuild).toContain("/tmp/attachments/build-1/mockups/home.html");
    expect(withMockupsBuild).toContain("schmeide:build-design");

    const baseInterface = interfacePassPrompt({ kind: "initial", spec: "## Spec" });
    expect(baseInterface).not.toContain("APPROVED MOCKUPS");

    const withMockupsInterface = interfacePassPrompt({
      kind: "initial",
      spec: "## Spec",
      mockups: note,
    });
    expect(withMockupsInterface).toContain("/tmp/attachments/build-1/mockups/home.html");
    expect(withMockupsInterface).toContain("schmeide:build-design");
  });
});
