import { describe, expect, it } from "vitest";
import {
  CUSTOMER_PRICE_MULTIPLIER,
  DEFAULT_ALLOWANCE_USD,
  DEFAULT_HOSTING_USD_PER_APP,
  agentBudgetUsd,
  alertCapUsd,
  alertThresholdsCrossed,
  budgetExhaustedMessage,
  customerPriceFor,
  formatMonthUtc,
  hostingCostForApps,
  isAtLimit,
  liveCustomerCost,
  parseMonthBounds,
  remainingBudgetUsd,
  usageAlertEmailId,
  usageAlertEventKey,
  wouldExceedLimit,
} from "../metering.ts";
import { BadInputError } from "../errors.ts";

describe("customerPriceFor", () => {
  it("charges passed and canceled builds using the pricing multiplier", () => {
    expect(CUSTOMER_PRICE_MULTIPLIER).toBe(1);
    expect(customerPriceFor(1.2345, "passed")).toEqual({
      charged: true,
      chargedUsd: 1.2345,
    });
    expect(customerPriceFor(0.42, "canceled")).toEqual({
      charged: true,
      chargedUsd: 0.42,
    });
    expect(customerPriceFor(2, "passed", 1.25)).toEqual({
      charged: true,
      chargedUsd: 2.5,
    });
  });

  it("does not charge failed builds or unfinished statuses", () => {
    expect(customerPriceFor(3.75, "failed")).toEqual({
      charged: false,
      chargedUsd: 0,
    });
    expect(customerPriceFor(0.5, "running")).toEqual({
      charged: false,
      chargedUsd: 0,
    });
    expect(customerPriceFor(0.5, "queued")).toEqual({
      charged: false,
      chargedUsd: 0,
    });
  });

  it("clamps negative, zero, and non-finite raw costs cleanly", () => {
    expect(customerPriceFor(0, "passed")).toEqual({ charged: true, chargedUsd: 0 });
    expect(customerPriceFor(-1.5, "passed")).toEqual({ charged: true, chargedUsd: 0 });
    expect(customerPriceFor(Number.NaN, "passed")).toEqual({ charged: true, chargedUsd: 0 });
    expect(customerPriceFor(Number.POSITIVE_INFINITY, "canceled")).toEqual({
      charged: true,
      chargedUsd: 0,
    });
    expect(liveCustomerCost(0.1 + 0.2)).toBe(0.3);
  });
});

describe("alertThresholdsCrossed", () => {
  it("detects 50%, 80%, and 100% thresholds cleanly", () => {
    expect(alertThresholdsCrossed(0, 25)).toEqual([]);
    expect(alertThresholdsCrossed(12.49, 25)).toEqual([]);
    expect(alertThresholdsCrossed(12.5, 25)).toEqual([50]);
    expect(alertThresholdsCrossed(19.99, 25)).toEqual([50]);
    expect(alertThresholdsCrossed(20, 25)).toEqual([50, 80]);
    expect(alertThresholdsCrossed(24.99, 25)).toEqual([50, 80]);
    expect(alertThresholdsCrossed(25, 25)).toEqual([50, 80, 100]);
    expect(alertThresholdsCrossed(40, 25)).toEqual([50, 80, 100]);
  });

  it("returns empty when cap or spend is non-positive or non-finite", () => {
    expect(alertThresholdsCrossed(10, 0)).toEqual([]);
    expect(alertThresholdsCrossed(10, -5)).toEqual([]);
    expect(alertThresholdsCrossed(-1, 25)).toEqual([]);
    expect(alertThresholdsCrossed(Number.NaN, 25)).toEqual([]);
    expect(alertThresholdsCrossed(10, Number.NaN)).toEqual([]);
  });

  it("prefers monthlyLimitUsd over allowanceUsd when computing the alert cap", () => {
    expect(alertCapUsd({ allowanceUsd: 25, monthlyLimitUsd: 10 })).toBe(10);
    expect(alertCapUsd({ allowanceUsd: 25, monthlyLimitUsd: 50 })).toBe(50);
    expect(alertCapUsd({ allowanceUsd: 25, monthlyLimitUsd: 0 })).toBe(0);
    expect(alertCapUsd({ allowanceUsd: 25, monthlyLimitUsd: null })).toBe(25);
  });

  it("maps alert thresholds to platform email ids and deterministic event keys", () => {
    expect(usageAlertEmailId(50)).toBe("usage50");
    expect(usageAlertEmailId(80)).toBe("usage80");
    expect(usageAlertEmailId(100)).toBe("usage100");
    expect(usageAlertEventKey(7, "2026-12", 80, "user-1")).toBe("usage-alert:7:2026-12:80:user-1");
  });
});

describe("remainingBudgetUsd, isAtLimit, and wouldExceedLimit", () => {
  it("returns null remaining budget and never blocks when monthlyLimitUsd is null", () => {
    expect(remainingBudgetUsd(100, null)).toBeNull();
    expect(isAtLimit(100, null)).toBe(false);
    expect(wouldExceedLimit(100, 50, null)).toBe(false);
  });

  it("computes remaining budget clamped to zero", () => {
    expect(remainingBudgetUsd(0, 25)).toBe(25);
    expect(remainingBudgetUsd(10.25, 25)).toBe(14.75);
    expect(remainingBudgetUsd(25, 25)).toBe(0);
    expect(remainingBudgetUsd(30, 25)).toBe(0);
    expect(remainingBudgetUsd(-5, 25)).toBe(25);
  });

  it("identifies when spend is at the limit or an estimate would exceed it", () => {
    expect(isAtLimit(9.99, 10)).toBe(false);
    expect(isAtLimit(10, 10)).toBe(true);
    expect(isAtLimit(10.5, 10)).toBe(true);
    expect(isAtLimit(0, 0)).toBe(true);

    expect(wouldExceedLimit(5, 0.55, 10)).toBe(false);
    expect(wouldExceedLimit(9.45, 0.55, 10)).toBe(false);
    expect(wouldExceedLimit(9.46, 0.55, 10)).toBe(true);
    expect(wouldExceedLimit(10, 0, 10)).toBe(true);
    expect(wouldExceedLimit(0, 0.55, 0)).toBe(true);
  });

  it("computes per-run agentBudgetUsd from the remaining monthly spending limit", () => {
    expect(agentBudgetUsd(10, null)).toBeUndefined();
    expect(agentBudgetUsd(0, 25)).toBe(25);
    expect(agentBudgetUsd(10.25, 25)).toBe(14.75);
    expect(agentBudgetUsd(25, 25)).toBe(0);
    expect(agentBudgetUsd(30, 25)).toBe(0);
    // Accounts for a non-1 customer price multiplier when translating to raw model USD.
    expect(agentBudgetUsd(15, 25, 1.25)).toBe(8);
    expect(agentBudgetUsd(15, 25, 0)).toBe(0);
  });

  it("formats a clear message when an agent run exhausts its budget", () => {
    expect(budgetExhaustedMessage(10)).toBe(
      "Reached your monthly spending limit ($10.00); stopping this run cleanly. Raise your monthly spending limit on the Usage page or wait until next month to build."
    );
    expect(budgetExhaustedMessage(12.5)).toContain("$12.50");
    expect(budgetExhaustedMessage(null)).toBe(
      "Reached the spending limit for this run; stopping this run cleanly."
    );
    expect(budgetExhaustedMessage(undefined)).toBe(
      "Reached the spending limit for this run; stopping this run cleanly."
    );
  });
});

describe("hostingCostForApps", () => {
  it("multiplies live app count by the monthly hosting price per app", () => {
    expect(DEFAULT_ALLOWANCE_USD).toBe(25);
    expect(DEFAULT_HOSTING_USD_PER_APP).toBe(5);
    expect(hostingCostForApps(0)).toBe(0);
    expect(hostingCostForApps(1)).toBe(5);
    expect(hostingCostForApps(3, 5)).toBe(15);
    expect(hostingCostForApps(2, 7.5)).toBe(15);
    expect(hostingCostForApps(-2, 5)).toBe(0);
    expect(hostingCostForApps(2, -5)).toBe(0);
  });
});

describe("month parsing and UTC bounds", () => {
  it("formats UTC months and computes exact start, end, and reset date", () => {
    const now = new Date("2026-12-15T18:30:00Z");
    expect(formatMonthUtc(now)).toBe("2026-12");

    const current = parseMonthBounds(undefined, now);
    expect(current.month).toBe("2026-12");
    expect(current.start.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(current.end.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(current.resetDateLabel).toBe("January 1, 2027");

    const april = parseMonthBounds("2026-04", now);
    expect(april.month).toBe("2026-04");
    expect(april.start.toISOString()).toBe("2026-04-01T00:00:00.000Z");
    expect(april.end.toISOString()).toBe("2026-05-01T00:00:00.000Z");
    expect(april.resetDateLabel).toBe("May 1, 2026");
  });

  it("rejects malformed month strings with BadInputError", () => {
    for (const bad of ["2026-1", "2026-00", "2026-13", "2026/04", "not-a-month", ""]) {
      expect(() => parseMonthBounds(bad)).toThrow(BadInputError);
    }
  });
});
