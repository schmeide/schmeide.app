import {
  allowancePercent,
  currentMonth,
  formatCost,
  formatDollarInput,
  formatDuration,
  formatMonthLabel,
  formatTokens,
  isNearMonthlyLimit,
  parseDollarInput,
} from "../usage";

describe("usage", () => {
  it("formats tokens and cost as a project's page shows them", () => {
    expect(formatTokens(1234567)).toBe("1,234,567");
    expect(formatCost(0.3)).toBe("$0.30");
  });

  it("takes the current month in UTC, first day to last", () => {
    expect(currentMonth(new Date("2026-02-10T12:00:00Z"))).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
    });
    // Evening of 30 November in New York is already December in UTC.
    expect(currentMonth(new Date("2026-11-30T21:00:00-05:00"))).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
    });
  });

  it("formats a duration in minutes and seconds under an hour, hours and minutes above", () => {
    expect(formatDuration(0)).toBe("0 s");
    expect(formatDuration(-500)).toBe("0 s");
    expect(formatDuration(59_400)).toBe("59 s");
    expect(formatDuration(61_000)).toBe("1 min 1 s");
    expect(formatDuration(3_599_000)).toBe("59 min 59 s");
    expect(formatDuration(3_600_000)).toBe("1 h 0 min");
    expect(formatDuration(5_430_000)).toBe("1 h 30 min");
    expect(formatDuration(30 * 3_600_000)).toBe("30 h 0 min");
  });

  it("formats YYYY-MM month strings in UTC", () => {
    expect(formatMonthLabel("2026-12")).toBe("December 2026");
    expect(formatMonthLabel("2026-01")).toBe("January 2026");
    expect(formatMonthLabel("invalid")).toBe("invalid");
  });

  it("computes clamped allowance percentages", () => {
    expect(allowancePercent(0, 25)).toBe(0);
    expect(allowancePercent(12.5, 25)).toBe(50);
    expect(allowancePercent(40, 25)).toBe(100);
    expect(allowancePercent(0, 0)).toBe(0);
    expect(allowancePercent(5, 0)).toBe(100);
  });

  it("identifies near-limit spend at or above 80% without being at the limit", () => {
    expect(isNearMonthlyLimit(15, 20, false)).toBe(false);
    expect(isNearMonthlyLimit(16, 20, false)).toBe(true);
    expect(isNearMonthlyLimit(20, 20, true)).toBe(false);
    expect(isNearMonthlyLimit(10, null, false)).toBe(false);
  });

  it("parses and formats optional dollar inputs", () => {
    expect(parseDollarInput("")).toEqual({ ok: true, value: null });
    expect(parseDollarInput("   ")).toEqual({ ok: true, value: null });
    expect(parseDollarInput("25")).toEqual({ ok: true, value: 25 });
    expect(parseDollarInput("$12.50")).toEqual({ ok: true, value: 12.5 });
    expect(parseDollarInput("1,000.25")).toEqual({ ok: true, value: 1000.25 });
    expect(parseDollarInput("0")).toEqual({ ok: true, value: 0 });
    expect(parseDollarInput("-5")).toEqual({ ok: false });
    expect(parseDollarInput("abc")).toEqual({ ok: false });
    expect(parseDollarInput("12.345")).toEqual({ ok: false });
    expect(parseDollarInput("2000000")).toEqual({ ok: false });

    expect(formatDollarInput(null)).toBe("");
    expect(formatDollarInput(25)).toBe("25");
    expect(formatDollarInput(12.5)).toBe("12.50");
  });
});
