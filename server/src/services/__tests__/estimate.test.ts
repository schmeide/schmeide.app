import { describe, expect, it } from "vitest";
import {
  ESTIMATE_OVERRUN_POLICY,
  changeComplexity,
  computeChangeEstimate,
  computeInitialEstimate,
  countEstimateOverruns,
  countSpecFeatures,
  exceededEstimate,
  type BuildEstimate,
  type RecordedBuildSample,
} from "../estimate.ts";
import type { SpecSections } from "../spec.ts";

describe("countSpecFeatures", () => {
  it("counts whatItDoes lines from structured sections and ignores later items", () => {
    const sections: SpecSections = {
      whoUsesIt: [{ text: "A solo plumber", planItemId: 1 }],
      whatItDoes: [
        { text: "Track customer jobs", planItemId: 2 },
        { text: "Send invoices", planItemId: 3 },
      ],
      screens: [{ text: "Jobs list", planItemId: 4 }],
      whatItKeeps: [{ text: "Customer name and phone", planItemId: 5 }],
      later: [
        { text: "Automatic SMS reminders", planItemId: 6 },
        { text: "Calendar sync", planItemId: 7 },
      ],
    };

    expect(countSpecFeatures(null, sections)).toBe(2);
  });

  it("falls back to other day-one sections when whatItDoes is empty", () => {
    const sections: SpecSections = {
      whoUsesIt: [{ text: "Shop staff", planItemId: 1 }],
      whatItDoes: [],
      screens: [
        { text: "Dashboard", planItemId: 2 },
        { text: "Orders", planItemId: 3 },
      ],
      whatItKeeps: [],
      later: [{ text: "Reports", planItemId: 4 }],
    };

    expect(countSpecFeatures(null, sections)).toBe(3);
  });

  it("counts bullets under Features or What it does in legacy markdown", () => {
    const markdown = [
      "## Features",
      "- Add a to-do item",
      "- Mark a to-do done",
      "",
      "## Screens",
      "- Home",
    ].join("\n");

    expect(countSpecFeatures(markdown)).toBe(2);
  });

  it("clamps empty specs to at least 1 feature", () => {
    expect(countSpecFeatures("")).toBe(1);
    expect(countSpecFeatures(null)).toBe(1);
  });
});

describe("computeInitialEstimate", () => {
  it("matches docs/mvp.md anchor for 2 features (~3 minutes, ~$0.74) with no history", () => {
    const estimate = computeInitialEstimate(2, []);

    expect(estimate.basis).toBe("baseline");
    expect(estimate.sampleSize).toBe(0);
    expect(estimate.minutesLow).toBeLessThanOrEqual(3);
    expect(estimate.minutesHigh).toBeGreaterThanOrEqual(3);
    expect(estimate.costLowUsd).toBeLessThanOrEqual(0.74);
    expect(estimate.costHighUsd).toBeGreaterThanOrEqual(0.74);
    expect(estimate.minutesLow).toBeGreaterThanOrEqual(1);
    expect(estimate.minutesHigh).toBeGreaterThan(estimate.minutesLow);
    expect(estimate.costHighUsd).toBeGreaterThan(estimate.costLowUsd);
  });

  it("matches docs/mvp.md anchor for 9 features (~9 minutes, ~$2.06) with no history", () => {
    const estimate = computeInitialEstimate(9, []);

    expect(estimate.basis).toBe("baseline");
    expect(estimate.sampleSize).toBe(0);
    expect(estimate.minutesLow).toBeLessThanOrEqual(9);
    expect(estimate.minutesHigh).toBeGreaterThanOrEqual(9);
    expect(estimate.costLowUsd).toBeLessThanOrEqual(2.06);
    expect(estimate.costHighUsd).toBeGreaterThanOrEqual(2.06);
  });

  it("scales monotonically as feature count grows", () => {
    const small = computeInitialEstimate(2, []);
    const medium = computeInitialEstimate(6, []);
    const large = computeInitialEstimate(12, []);

    expect(small.minutesLow).toBeLessThanOrEqual(medium.minutesLow);
    expect(medium.minutesLow).toBeLessThanOrEqual(large.minutesLow);
    expect(small.minutesHigh).toBeLessThan(medium.minutesHigh);
    expect(medium.minutesHigh).toBeLessThan(large.minutesHigh);
    expect(small.costLowUsd).toBeLessThan(medium.costLowUsd);
    expect(medium.costLowUsd).toBeLessThan(large.costLowUsd);
    expect(small.costHighUsd).toBeLessThan(medium.costHighUsd);
    expect(medium.costHighUsd).toBeLessThan(large.costHighUsd);
  });

  it("blends similar-sized initial builds with baseline when fewer than 5 samples exist", () => {
    const baseline = computeInitialEstimate(3, []);
    const history: readonly RecordedBuildSample[] = [
      { kind: "initial", size: 3, durationMinutes: 6, costUsd: 1.8 },
      { kind: "initial", size: 4, durationMinutes: 7, costUsd: 2.0 },
      // Wrong kind — ignored.
      { kind: "change", size: 3, durationMinutes: 1, costUsd: 0.1 },
      // Far larger size — ignored for a 3-feature build.
      { kind: "initial", size: 25, durationMinutes: 40, costUsd: 12.0 },
      // Fake agent zero-cost run — ignored.
      { kind: "initial", size: 3, durationMinutes: 0.2, costUsd: 0 },
    ];

    const blended = computeInitialEstimate(3, history);

    expect(blended.basis).toBe("blended");
    expect(blended.sampleSize).toBe(2);
    expect(blended.costHighUsd).toBeGreaterThan(baseline.costHighUsd);
    expect(blended.minutesHigh).toBeGreaterThan(baseline.minutesHigh);
  });

  it("uses historical distribution directly once 5 or more similar builds exist", () => {
    const history: readonly RecordedBuildSample[] = [
      { kind: "initial", size: 8, durationMinutes: 10, costUsd: 2.2 },
      { kind: "initial", size: 9, durationMinutes: 11, costUsd: 2.5 },
      { kind: "initial", size: 9, durationMinutes: 12, costUsd: 2.8 },
      { kind: "initial", size: 10, durationMinutes: 14, costUsd: 3.1 },
      { kind: "initial", size: 10, durationMinutes: 15, costUsd: 3.4 },
    ];

    const estimate = computeInitialEstimate(9, history);

    expect(estimate.basis).toBe("history");
    expect(estimate.sampleSize).toBe(5);
    expect(estimate.minutesLow).toBeGreaterThanOrEqual(10);
    expect(estimate.minutesHigh).toBeLessThanOrEqual(15);
    expect(estimate.costLowUsd).toBeGreaterThanOrEqual(2.2);
    expect(estimate.costHighUsd).toBeLessThanOrEqual(3.4);
    expect(estimate.minutesHigh).toBeGreaterThan(estimate.minutesLow);
    expect(estimate.costHighUsd).toBeGreaterThan(estimate.costLowUsd);
  });
});

describe("computeChangeEstimate", () => {
  it("matches docs/mvp.md anchor measurements for a small change request", () => {
    const estimate = computeChangeEstimate("Add a delete button per to-do", []);

    expect(estimate.basis).toBe("baseline");
    expect(estimate.sampleSize).toBe(0);
    expect(changeComplexity("Add a delete button per to-do")).toBe(1);
    // Covers both docs/mvp.md change runs: 1m42s/$0.40 and 2m07s/$0.16.
    expect(estimate.minutesLow).toBeLessThanOrEqual(2);
    expect(estimate.minutesHigh).toBeGreaterThanOrEqual(3);
    expect(estimate.costLowUsd).toBeLessThanOrEqual(0.16);
    expect(estimate.costHighUsd).toBeGreaterThanOrEqual(0.4);
  });

  it("estimates larger multi-part change requests higher than a single short request", () => {
    const small = computeChangeEstimate("Sort contacts by name", []);
    const large = computeChangeEstimate(
      [
        "Add a recurring invoices section with weekly and monthly schedules",
        "Send an email reminder three days before an invoice is overdue",
        "Add a client portal where clients view past invoices and download PDFs",
        "Show a monthly revenue chart filtered by client and payment status",
      ].join("\n"),
      []
    );

    expect(large.minutesHigh).toBeGreaterThan(small.minutesHigh);
    expect(large.costHighUsd).toBeGreaterThan(small.costHighUsd);
  });

  it("incorporates historical change builds of similar complexity", () => {
    const history: readonly RecordedBuildSample[] = [
      { kind: "change", size: 1, durationMinutes: 3, costUsd: 0.5 },
      { kind: "change", size: 1, durationMinutes: 4, costUsd: 0.6 },
      { kind: "change", size: 1, durationMinutes: 4, costUsd: 0.7 },
      { kind: "change", size: 1, durationMinutes: 5, costUsd: 0.8 },
      { kind: "change", size: 1, durationMinutes: 6, costUsd: 0.9 },
    ];

    const estimate = computeChangeEstimate("Sort contacts by name", history);

    expect(estimate.basis).toBe("history");
    expect(estimate.sampleSize).toBe(5);
    expect(estimate.minutesLow).toBeGreaterThanOrEqual(3);
    expect(estimate.minutesHigh).toBeLessThanOrEqual(6);
    expect(estimate.costLowUsd).toBeGreaterThanOrEqual(0.5);
    expect(estimate.costHighUsd).toBeLessThanOrEqual(0.9);
  });
});

describe("exceededEstimate and overrun policy", () => {
  const estimate: BuildEstimate = {
    minutesLow: 2,
    minutesHigh: 5,
    costLowUsd: 0.56,
    costHighUsd: 1.04,
    sampleSize: 0,
    basis: "baseline",
  };

  it("continues up to the spending limit rather than pausing at the high estimate", () => {
    expect(ESTIMATE_OVERRUN_POLICY).toBe("continue_to_spending_limit");
  });

  it("reports when actuals stay within the high bounds", () => {
    expect(exceededEstimate({ durationMinutes: 4.5, costUsd: 1.04 }, estimate)).toEqual({
      exceededTime: false,
      exceededCost: false,
      exceededEither: false,
      timeRatio: 0.9,
      costRatio: 1,
    });
  });

  it("reports time-only, cost-only, and dual overruns accurately", () => {
    expect(exceededEstimate({ durationMinutes: 6, costUsd: 0.9 }, estimate)).toMatchObject({
      exceededTime: true,
      exceededCost: false,
      exceededEither: true,
      timeRatio: 1.2,
    });
    expect(exceededEstimate({ durationMinutes: 4, costUsd: 1.56 }, estimate)).toMatchObject({
      exceededTime: false,
      exceededCost: true,
      exceededEither: true,
      costRatio: 1.5,
    });
    expect(exceededEstimate({ durationMinutes: 7.5, costUsd: 2.08 }, estimate)).toEqual({
      exceededTime: true,
      exceededCost: true,
      exceededEither: true,
      timeRatio: 1.5,
      costRatio: 2,
    });
  });

  it("counts overrun frequency across completed builds", () => {
    const counts = countEstimateOverruns([
      { actual: { durationMinutes: 3, costUsd: 0.7 }, estimate },
      { actual: { durationMinutes: 6, costUsd: 0.8 }, estimate },
      { actual: { durationMinutes: 4, costUsd: 1.5 }, estimate },
      { actual: { durationMinutes: 8, costUsd: 2.0 }, estimate },
    ]);

    expect(counts).toEqual({
      total: 4,
      exceededTime: 2,
      exceededCost: 2,
      exceededEither: 3,
    });
  });
});
