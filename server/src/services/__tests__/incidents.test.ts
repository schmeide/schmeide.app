import { describe, expect, it } from "vitest";
import {
  buildTenantSecurityNotices,
  extractKeptData,
  formatAffectedAppsSummary,
  groupTargetsByTenant,
  hasSelectionCriteria,
  incidentEmailEventKey,
  normalizeSelectionCriteria,
  type SecurityIncidentNoticeTarget,
} from "../incidents.ts";

describe("extractKeptData", () => {
  it("combines spec whatItKeeps and plan keeps items without duplicates", () => {
    const result = extractKeptData(
      {
        whoUsesIt: [{ text: "Staff", planItemId: 1 }],
        whatItDoes: [],
        screens: [],
        whatItKeeps: [
          { text: "  Customer names and emails  ", planItemId: 2 },
          { text: "Order history", planItemId: 3 },
        ],
        later: [],
      },
      ["customer names and emails", "Delivery addresses", "   ", "Order history"]
    );

    expect(result).toEqual(["Customer names and emails", "Order history", "Delivery addresses"]);
  });

  it("handles missing spec sections and empty plan items", () => {
    expect(extractKeptData(null, [])).toEqual([]);
    expect(extractKeptData(undefined, ["Invoice totals"])).toEqual(["Invoice totals"]);
  });
});

describe("selection criteria helpers", () => {
  it("normalizes, trims, deduplicates, and sorts criteria", () => {
    const normalized = normalizeSelectionCriteria({
      tenantIds: [5, 2, 5],
      projectIds: [12, 3, 12],
      templateSha: "  abcdef123456  ",
      packageName: "  lodash  ",
      packageVersion: "  4.17.20  ",
    });

    expect(normalized).toEqual({
      tenantIds: [2, 5],
      projectIds: [3, 12],
      templateSha: "abcdef123456",
      packageName: "lodash",
      packageVersion: "4.17.20",
    });
  });

  it("omits empty arrays and blank strings and detects empty criteria", () => {
    const empty = normalizeSelectionCriteria({
      tenantIds: [],
      projectIds: [],
      templateSha: "   ",
      packageName: "",
      packageVersion: " ",
    });

    expect(empty).toEqual({});
    expect(hasSelectionCriteria(empty)).toBe(false);
    expect(hasSelectionCriteria({ packageName: "react" })).toBe(true);
    expect(hasSelectionCriteria({ tenantIds: [4] })).toBe(true);
    expect(hasSelectionCriteria({ projectIds: [9] })).toBe(true);
    expect(hasSelectionCriteria({ templateSha: "a".repeat(40) })).toBe(true);
  });
});

describe("groupTargetsByTenant", () => {
  it("groups targets per tenant without mixing businesses and skips null tenantIds", () => {
    const grouped = groupTargetsByTenant([
      { id: 1, tenantId: 10, projectName: "Order book" },
      { id: 2, tenantId: 20, projectName: "Client tracker" },
      { id: 3, tenantId: 10, projectName: "Staff rota" },
      { id: 4, tenantId: null, projectName: "Deleted business app" },
    ]);

    expect([...grouped.keys()]).toEqual([10, 20]);
    expect(grouped.get(10)?.map((target) => target.projectName)).toEqual([
      "Order book",
      "Staff rota",
    ]);
    expect(grouped.get(20)?.map((target) => target.projectName)).toEqual(["Client tracker"]);
  });
});

describe("formatAffectedAppsSummary", () => {
  it("lists app names with their kept information when present", () => {
    const summary = formatAffectedAppsSummary([
      { projectName: "Order book", keptData: ["Customer names", "Delivery addresses"] },
      { projectName: "Staff rota", keptData: [] },
    ]);

    expect(summary).toBe("Order book (keeps: Customer names, Delivery addresses); Staff rota");
  });
});

describe("incidentEmailEventKey", () => {
  it("produces a stable per-incident, per-tenant, per-owner key", () => {
    expect(incidentEmailEventKey(7, 4, "user-ada")).toBe("incident:7:tenant:4:owner:user-ada");
  });
});

describe("buildTenantSecurityNotices", () => {
  const startedAt = new Date("2026-04-02T10:00:00Z");
  const discoveredAt = new Date("2026-04-03T08:00:00Z");
  const notifiedAt = new Date("2026-04-03T12:00:00Z");

  it("returns only notified incidents and only the requested tenant's apps", () => {
    const rows: readonly {
      readonly incident: {
        readonly id: number;
        readonly title: string;
        readonly summary: string;
        readonly startedAt: Date;
        readonly discoveredAt: Date;
        readonly notifiedAt: Date | null;
        readonly dataAffected: string;
        readonly actionsTaken: string;
        readonly ownerGuidance: string;
      };
      readonly target: SecurityIncidentNoticeTarget & {
        readonly tenantId: number | null;
        readonly notifiedAt: Date | null;
      };
    }[] = [
      {
        incident: {
          id: 1,
          title: "Notified incident",
          summary: "A dependency allowed unauthenticated downloads.",
          startedAt,
          discoveredAt,
          notifiedAt,
          dataAffected: "Uploaded files",
          actionsTaken: "Updated the dependency.",
          ownerGuidance: "Review your stored records.",
        },
        target: {
          tenantId: 10,
          projectId: 101,
          projectName: "Ada Orders",
          keptData: ["Customer emails"],
          notifiedAt,
        },
      },
      {
        incident: {
          id: 1,
          title: "Notified incident",
          summary: "A dependency allowed unauthenticated downloads.",
          startedAt,
          discoveredAt,
          notifiedAt,
          dataAffected: "Uploaded files",
          actionsTaken: "Updated the dependency.",
          ownerGuidance: "Review your stored records.",
        },
        target: {
          tenantId: 20,
          projectId: 202,
          projectName: "Bob Secret App",
          keptData: ["Private invoices"],
          notifiedAt,
        },
      },
      {
        incident: {
          id: 2,
          title: "Draft incident not yet sent",
          summary: "Still investigating.",
          startedAt,
          discoveredAt,
          notifiedAt: null,
          dataAffected: "Unknown",
          actionsTaken: "Investigating.",
          ownerGuidance: "Wait for follow-up.",
        },
        target: {
          tenantId: 10,
          projectId: 101,
          projectName: "Ada Orders",
          keptData: ["Customer emails"],
          notifiedAt: null,
        },
      },
    ];

    const adaNotices = buildTenantSecurityNotices(rows, 10);
    expect(adaNotices).toEqual([
      {
        id: 1,
        title: "Notified incident",
        summary: "A dependency allowed unauthenticated downloads.",
        startedAt,
        discoveredAt,
        notifiedAt,
        dataAffected: "Uploaded files",
        actionsTaken: "Updated the dependency.",
        ownerGuidance: "Review your stored records.",
        affectedApps: [
          {
            projectId: 101,
            projectName: "Ada Orders",
            keptData: ["Customer emails"],
          },
        ],
      },
    ]);
    expect(JSON.stringify(adaNotices)).not.toContain("Bob Secret App");
    expect(JSON.stringify(adaNotices)).not.toContain("Draft incident");
  });
});
