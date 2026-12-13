import {
  buildWalkthroughPlanItems,
  clearPendingRebuildMode,
  consumePendingRebuildMode,
  OWNERSHIP_CHECK_RULE_ID,
  partitionWalkthrough,
  peekPendingRebuildMode,
  setPendingRebuildMode,
  validateExportFile,
  type WalkthroughExportField,
  type WalkthroughScreen,
} from "../rebuildWalkthrough";
import { MAX_DOCUMENT_BYTES, PLAN_ITEM_MAX } from "../uploads";

const aScreen = (overrides: Partial<WalkthroughScreen> = {}): WalkthroughScreen => ({
  key: "screen-1",
  displayName: "Jobs list",
  whatYouDo: "Review open jobs and assign technicians",
  decision: "keep",
  changeNote: "",
  proposals: [],
  status: "ready",
  errorMessage: null,
  ...overrides,
});

const anExportField = (
  overrides: Partial<WalkthroughExportField> = {}
): WalkthroughExportField => ({
  id: "field-1",
  text: "Customer name",
  sourceName: "customers.csv",
  keep: true,
  ...overrides,
});

describe("rebuildWalkthrough helpers", () => {
  beforeEach(() => {
    clearPendingRebuildMode();
  });

  it("uses the check.own_site_or_system rule ID from #80", () => {
    expect(OWNERSHIP_CHECK_RULE_ID).toBe("check.own_site_or_system");
  });

  it("partitions kept and left-behind screens and export fields", () => {
    const screens = [
      aScreen({ key: "s1", displayName: "Jobs", decision: "keep" }),
      aScreen({ key: "s2", displayName: "Reports", decision: "differently", changeNote: "Weekly" }),
      aScreen({ key: "s3", displayName: "Legacy fax", decision: "leave_behind" }),
    ];
    const fields = [
      anExportField({ id: "f1", text: "Customer name", keep: true }),
      anExportField({ id: "f2", text: "Old code", keep: false }),
    ];

    const result = partitionWalkthrough(screens, fields);

    expect(result.keptScreens.map((screen) => screen.key)).toEqual(["s1", "s2"]);
    expect(result.leftBehindScreens.map((screen) => screen.key)).toEqual(["s3"]);
    expect(result.keptFields.map((field) => field.id)).toEqual(["f1"]);
    expect(result.leftBehindFields.map((field) => field.id)).toEqual(["f2"]);
    expect(result.allScreensLeftBehind).toBe(false);
    expect(result.hasLeftBehind).toBe(true);
  });

  it("detects when every uploaded screen is marked leave_behind", () => {
    const allLeft = partitionWalkthrough(
      [
        aScreen({ key: "s1", decision: "leave_behind" }),
        aScreen({ key: "s2", decision: "leave_behind" }),
      ],
      []
    );
    expect(allLeft.allScreensLeftBehind).toBe(true);
    expect(allLeft.keptScreens).toHaveLength(0);

    const empty = partitionWalkthrough([], []);
    expect(empty.allScreensLeftBehind).toBe(false);
    expect(empty.hasLeftBehind).toBe(false);
  });

  it("builds structured plan items for kept screens, changed screens, extracted features, and kept export fields", () => {
    const screens = [
      aScreen({
        key: "s1",
        displayName: "Invoice list",
        whatYouDo: "Track paid and unpaid invoices",
        decision: "keep",
        proposals: [
          { section: "does", text: "Mark invoices as paid" },
          { section: "keeps", text: "Invoice total" },
        ],
      }),
      aScreen({
        key: "s2",
        displayName: "Job sheet",
        whatYouDo: "Log technician hours",
        decision: "differently",
        changeNote: "Make it work on a phone",
        proposals: [{ section: "does", text: "Assign a technician" }],
      }),
      aScreen({
        key: "s3",
        displayName: "Fax log",
        whatYouDo: "Archive sent faxes",
        decision: "leave_behind",
        proposals: [{ section: "does", text: "Send a fax" }],
      }),
    ];
    const fields = [
      anExportField({ id: "f1", text: "Client email", sourceName: "clients.csv", keep: true }),
      anExportField({ id: "f2", text: "Fax number", sourceName: "clients.csv", keep: false }),
    ];

    const items = buildWalkthroughPlanItems(screens, fields);

    expect(items).toEqual([
      { section: "screens", text: "Invoice list: Track paid and unpaid invoices" },
      { section: "does", text: "Mark invoices as paid (from Invoice list)" },
      { section: "keeps", text: "Invoice total (from Invoice list)" },
      {
        section: "screens",
        text: "Job sheet: Log technician hours (change: Make it work on a phone)",
      },
      { section: "does", text: "Assign a technician (from Job sheet)" },
      { section: "keeps", text: "Client email (from clients.csv)" },
    ]);
  });

  it("clamps long screen descriptions to PLAN_ITEM_MAX and deduplicates identical items", () => {
    const longDescription = "a".repeat(PLAN_ITEM_MAX + 50);
    const screens = [
      aScreen({
        key: "s1",
        displayName: "Dashboard",
        whatYouDo: longDescription,
        decision: "differently",
        changeNote: "Faster filters",
        proposals: [
          { section: "does", text: "Filter by status" },
          { section: "does", text: "filter by status" },
        ],
      }),
    ];

    const items = buildWalkthroughPlanItems(screens, []);

    expect(items).toHaveLength(2);
    expect(items[0].section).toBe("screens");
    expect(items[0].text.length).toBeLessThanOrEqual(PLAN_ITEM_MAX);
    expect(items[1]).toEqual({ section: "does", text: "Filter by status (from Dashboard)" });
  });

  it("validates CSV and XLSX export files and rejects non-spreadsheets", () => {
    expect(validateExportFile({ name: "clients.csv", type: "text/csv", size: 256 })).toEqual({
      ok: true,
    });
    expect(
      validateExportFile({
        name: "jobs.xlsx",
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        size: 512,
      })
    ).toEqual({ ok: true });
    expect(validateExportFile({ name: "empty.csv", type: "text/csv", size: 0 }).ok).toBe(false);
    expect(validateExportFile({ name: "shot.png", type: "image/png", size: 128 }).ok).toBe(false);
    expect(validateExportFile({ name: "form.pdf", type: "application/pdf", size: 128 }).ok).toBe(
      false
    );
    expect(
      validateExportFile({
        name: "huge.csv",
        type: "text/csv",
        size: MAX_DOCUMENT_BYTES + 1,
      }).ok
    ).toBe(false);
  });

  it("stores, peeks, consumes, and clears the pending rebuild mode handoff flag", () => {
    expect(peekPendingRebuildMode()).toBe(false);
    setPendingRebuildMode(true);
    expect(peekPendingRebuildMode()).toBe(true);
    expect(consumePendingRebuildMode()).toBe(true);
    expect(peekPendingRebuildMode()).toBe(false);

    setPendingRebuildMode(true);
    clearPendingRebuildMode();
    expect(peekPendingRebuildMode()).toBe(false);
  });
});
