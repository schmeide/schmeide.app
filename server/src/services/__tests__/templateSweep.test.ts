import { describe, expect, it, vi } from "vitest";
import { BusinessSuspendedError, ConflictError } from "../errors.ts";
import {
  partitionEligibleForSweep,
  selectProjectsBehindTemplate,
  sweepProjectsBehindTemplate,
  type TemplateSweepCandidate,
} from "../templateSweep.ts";

const OLD_SHA = "1".repeat(40);
const LATEST_SHA = "2".repeat(40);
const FAILED_AT = new Date("2026-12-10T12:00:00Z");

const aCandidate = (overrides: Partial<TemplateSweepCandidate> = {}): TemplateSweepCandidate => ({
  id: 1,
  name: "Invoices",
  slug: "invoices",
  tenantId: 10,
  tenantName: "Ada's Bakery",
  tenantState: "active",
  status: "live",
  templateSha: OLD_SHA,
  hasRunningInitialBuild: false,
  pendingTemplateBuildId: null,
  lastFailedTemplateError: null,
  lastFailedTemplateAt: null,
  ...overrides,
});

describe("selectProjectsBehindTemplate", () => {
  it("returns an empty list and null SHA when latestSha is missing or invalid", () => {
    const candidates = [aCandidate()];
    expect(selectProjectsBehindTemplate(candidates, null)).toEqual({
      latestTemplateSha: null,
      behind: [],
    });
    expect(selectProjectsBehindTemplate(candidates, "not-a-sha")).toEqual({
      latestTemplateSha: null,
      behind: [],
    });
  });

  it("includes built behind projects and excludes up-to-date, draft, spec, and initial-building apps", () => {
    const candidates: readonly TemplateSweepCandidate[] = [
      aCandidate({ id: 1, name: "Live Old", status: "live", templateSha: OLD_SHA }),
      aCandidate({ id: 2, name: "Live Unknown", status: "live", templateSha: null }),
      aCandidate({ id: 3, name: "Offline Old", status: "stopped", templateSha: OLD_SHA }),
      aCandidate({
        id: 4,
        name: "Failed Old",
        status: "failed",
        templateSha: OLD_SHA,
        lastFailedTemplateError: "make test failed",
        lastFailedTemplateAt: FAILED_AT,
      }),
      aCandidate({
        id: 5,
        name: "Building Change",
        status: "building",
        templateSha: OLD_SHA,
        hasRunningInitialBuild: false,
      }),
      aCandidate({
        id: 6,
        name: "Building Template",
        status: "building",
        templateSha: OLD_SHA,
        pendingTemplateBuildId: 88,
      }),
      // Excluded: up to date, unbuilt, or building initial workspace.
      aCandidate({ id: 7, name: "Up To Date", status: "live", templateSha: LATEST_SHA }),
      aCandidate({ id: 8, name: "Draft App", status: "draft", templateSha: null }),
      aCandidate({ id: 9, name: "Spec Gen", status: "spec_generating", templateSha: null }),
      aCandidate({ id: 10, name: "Spec Ready", status: "spec_ready", templateSha: OLD_SHA }),
      aCandidate({
        id: 11,
        name: "First Build",
        status: "building",
        templateSha: null,
        hasRunningInitialBuild: true,
      }),
    ];

    const result = selectProjectsBehindTemplate(candidates, LATEST_SHA);
    expect(result.latestTemplateSha).toBe(LATEST_SHA);
    expect(result.behind.map((project) => project.id)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(result.behind.find((project) => project.id === 4)).toMatchObject({
      lastFailedTemplateError: "make test failed",
      lastFailedTemplateAt: FAILED_AT,
    });
    expect(result.behind.find((project) => project.id === 6)).toMatchObject({
      pendingTemplateBuildId: 88,
    });
  });
});

describe("partitionEligibleForSweep", () => {
  it("separates active idle behind apps from already-queued and suspended ones", () => {
    const behind = selectProjectsBehindTemplate(
      [
        aCandidate({ id: 1 }),
        aCandidate({ id: 2, pendingTemplateBuildId: 42 }),
        aCandidate({ id: 3, tenantState: "suspended" }),
        aCandidate({ id: 4, status: "failed", lastFailedTemplateError: "lint failed" }),
      ],
      LATEST_SHA
    ).behind;

    const { eligible, skipped } = partitionEligibleForSweep(behind);
    expect(eligible.map((project) => project.id)).toEqual([1, 4]);
    expect(skipped.map((project) => project.id)).toEqual([2, 3]);
  });
});

describe("sweepProjectsBehindTemplate", () => {
  it("queues eligible behind projects, skips pending/suspended ones, and handles race conflicts", async () => {
    const behind = selectProjectsBehindTemplate(
      [
        aCandidate({ id: 1 }),
        aCandidate({ id: 2, pendingTemplateBuildId: 50 }),
        aCandidate({ id: 3, tenantState: "suspended" }),
        aCandidate({ id: 4 }),
        aCandidate({ id: 5 }),
        aCandidate({ id: 6 }),
      ],
      LATEST_SHA
    ).behind;

    const queueUpgrade = vi.fn(async ({ id }: { readonly id: number }) => {
      if (id === 4) throw new ConflictError("A template update is already queued for this app.");
      if (id === 5) throw new BusinessSuspendedError();
      return { id };
    });

    const result = await sweepProjectsBehindTemplate(behind, {
      latestSha: LATEST_SHA,
      actorUserId: "admin-1",
      queueUpgrade,
    });

    expect(result).toEqual({
      latestTemplateSha: LATEST_SHA,
      queued: 2,
      skipped: 4,
      projectIds: [1, 6],
    });
    expect(queueUpgrade).toHaveBeenCalledTimes(4);
    expect(queueUpgrade).toHaveBeenNthCalledWith(1, {
      id: 1,
      byUserId: "admin-1",
      latestTemplateSha: LATEST_SHA,
    });
    expect(queueUpgrade).toHaveBeenLastCalledWith({
      id: 6,
      byUserId: "admin-1",
      latestTemplateSha: LATEST_SHA,
    });
  });

  it("re-throws unexpected errors from queueUpgrade", async () => {
    const behind = selectProjectsBehindTemplate([aCandidate({ id: 1 })], LATEST_SHA).behind;
    const queueUpgrade = vi.fn(async () => {
      throw new Error("database unavailable");
    });

    await expect(
      sweepProjectsBehindTemplate(behind, {
        latestSha: LATEST_SHA,
        queueUpgrade,
      })
    ).rejects.toThrow("database unavailable");
  });
});
