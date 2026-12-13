import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  REPEAT_SUSPENSION_THRESHOLD,
  REPEAT_WARNING_THRESHOLD,
  REPORT_REASON_LABELS,
  appealOutcomeEventKey,
  buildReporterDecisionSummary,
  canOwnerAppeal,
  countReviewRefusalsForTenant,
  formatProjectModeration,
  isCopyingDispute,
  repeatActionForCount,
  repeatSuspensionEventKey,
  repeatWarningEventKey,
  summarizeAnnualReportStats,
  takedownOwnerEventKey,
  takedownReporterEventKey,
} from "../moderation.ts";
import { recordFlaggedRequest, recordTierChange } from "../review.ts";

describe("moderation thresholds and helpers", () => {
  it("warns at 2 upheld items and suspends at 3 or more", () => {
    expect(REPEAT_WARNING_THRESHOLD).toBe(2);
    expect(REPEAT_SUSPENSION_THRESHOLD).toBe(3);

    expect(repeatActionForCount(0)).toBe("none");
    expect(repeatActionForCount(1)).toBe("none");
    expect(repeatActionForCount(2)).toBe("warn");
    expect(repeatActionForCount(3)).toBe("suspend");
    expect(repeatActionForCount(5)).toBe("suspend");
  });

  it("allows an appeal only while the takedown is awaiting owner response", () => {
    expect(canOwnerAppeal(null)).toBe(false);
    expect(canOwnerAppeal({ status: "offline" })).toBe(true);
    expect(canOwnerAppeal({ status: "appealed" })).toBe(false);
    expect(canOwnerAppeal({ status: "upheld" })).toBe(false);
    expect(canOwnerAppeal({ status: "restored" })).toBe(false);
  });

  it("recognizes copying disputes and labels every report reason", () => {
    expect(isCopyingDispute("copies_my_work")).toBe(true);
    expect(isCopyingDispute("impersonation")).toBe(false);
    expect(isCopyingDispute("harmful")).toBe(false);
    expect(isCopyingDispute("other")).toBe(false);

    expect(Object.keys(REPORT_REASON_LABELS).sort()).toEqual([
      "copies_my_work",
      "harmful",
      "impersonation",
      "other",
    ]);
  });

  it("produces reporter decision summaries without any owner details", () => {
    const upheld = buildReporterDecisionSummary("upheld");
    const dismissed = buildReporterDecisionSummary("dismissed");

    expect(upheld).toContain("offline");
    expect(dismissed).toContain("no action");
    expect(upheld).not.toMatch(/owner|email|@|business/i);
    expect(dismissed).not.toMatch(/owner|email|@|business/i);
  });

  it("generates stable idempotent event keys for moderation emails", () => {
    expect(takedownOwnerEventKey(14, "user-1")).toBe("takedown:14:owner:user-1");
    expect(takedownReporterEventKey(9, "upheld")).toBe("report:9:decision:upheld");
    expect(appealOutcomeEventKey(14, "restored", "user-1")).toBe(
      "takedown:14:appeal:restored:user-1"
    );
    expect(repeatWarningEventKey(4, "user-1")).toBe("tenant:4:repeat-warning:user-1");
    expect(repeatSuspensionEventKey(4, "user-1")).toBe("tenant:4:repeat-suspension:user-1");
  });

  it("summarizes annual transparency counts across open, upheld, appealed, and overturned reports", () => {
    const stats = summarizeAnnualReportStats(2026, [
      { status: "open", appealedAt: null },
      { status: "upheld", appealedAt: null },
      { status: "appealed", appealedAt: new Date("2026-04-02T10:00:00Z") },
      { status: "upheld", appealedAt: new Date("2026-05-01T10:00:00Z") },
      { status: "dismissed", appealedAt: new Date("2026-06-01T10:00:00Z") },
      { status: "dismissed", appealedAt: null },
    ]);

    expect(stats).toEqual({
      year: 2026,
      received: 6,
      upheld: 3,
      appealed: 3,
    });
  });

  it("counts refused requests and cant_build tier changes for one business only", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "schmeide-moderation-refusals-"));
    const at = new Date("2026-06-01T12:00:00Z");

    await recordFlaggedRequest(
      dataDir,
      {
        tenantId: 4,
        projectId: 10,
        requestText: "patient records",
        rule: "health-records",
        outcome: "refused",
      },
      at
    );
    await recordFlaggedRequest(
      dataDir,
      {
        tenantId: 4,
        projectId: 10,
        requestText: "unclear",
        rule: null,
        outcome: "unclassified",
      },
      at
    );
    await recordTierChange(
      dataDir,
      {
        tenantId: 4,
        projectId: 10,
        fromTier: "build",
        toTier: "cant_build",
        cause: "hiring decisions",
      },
      at
    );
    await recordTierChange(
      dataDir,
      {
        tenantId: 4,
        projectId: 10,
        fromTier: "build",
        toTier: "guardrails",
        cause: "customer contacts",
      },
      at
    );
    await recordFlaggedRequest(
      dataDir,
      {
        tenantId: 9,
        projectId: 20,
        requestText: "other business",
        rule: "health-records",
        outcome: "refused",
      },
      at
    );

    expect(await countReviewRefusalsForTenant(dataDir, 4)).toBe(2);
    expect(await countReviewRefusalsForTenant(dataDir, 9)).toBe(1);
    expect(await countReviewRefusalsForTenant(undefined, 4)).toBe(0);
  });

  it("formats a takedown row for the owner home view", () => {
    const takenOfflineAt = new Date("2026-07-01T10:00:00Z");
    const formatted = formatProjectModeration({
      id: 5,
      projectId: 7,
      tenantId: 1,
      reportId: 3,
      reason: "copies_my_work",
      explanation: "Copied product photos without permission.",
      takenOfflineBy: "admin-1",
      takenOfflineAt,
      status: "offline",
      appealText: null,
      appealedBy: null,
      appealedAt: null,
      appealOutcome: null,
      resolvedBy: null,
      resolvedAt: null,
      upheld: true,
    });

    expect(formatted).toEqual({
      id: 5,
      projectId: 7,
      reason: "copies_my_work",
      explanation: "Copied product photos without permission.",
      status: "offline",
      takenOfflineAt,
      appealText: null,
      appealedAt: null,
      appealOutcome: null,
      resolvedAt: null,
      canAppeal: true,
      isCopyingDispute: true,
    });
  });
});
