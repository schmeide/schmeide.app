import type { AppStatsDay } from "../../trpc";
import {
  APP_USERS_PERIODS,
  DEFAULT_APP_USERS_PERIOD,
  SMALL_SAMPLE_THRESHOLD,
  dateRangeForDays,
  formatShare,
  humanizeEventName,
  peoplePageUrl,
  summarizeAppUsers,
} from "../appUsers";

const fetchedAt = new Date("2026-12-13T12:00:00Z");

const aDay = (day: string, data: AppStatsDay["data"]): AppStatsDay => ({
  day,
  data,
  fetchedAt,
});

describe("dateRangeForDays", () => {
  it("builds current and previous UTC windows of equal length", () => {
    const today = new Date("2026-12-13T18:45:00Z");

    expect(APP_USERS_PERIODS).toEqual([7, 30, 90]);
    expect(DEFAULT_APP_USERS_PERIOD).toBe(30);

    expect(dateRangeForDays(7, today)).toEqual({
      days: 7,
      from: "2026-11-30",
      to: "2026-12-13",
      currentFrom: "2026-12-07",
      currentTo: "2026-12-13",
      previousFrom: "2026-11-30",
      previousTo: "2026-12-06",
    });

    expect(dateRangeForDays(30, today)).toEqual({
      days: 30,
      from: "2026-10-15",
      to: "2026-12-13",
      currentFrom: "2026-11-14",
      currentTo: "2026-12-13",
      previousFrom: "2026-10-15",
      previousTo: "2026-11-13",
    });

    expect(dateRangeForDays(90, today)).toEqual({
      days: 90,
      from: "2026-06-17",
      to: "2026-12-13",
      currentFrom: "2026-09-15",
      currentTo: "2026-12-13",
      previousFrom: "2026-06-17",
      previousTo: "2026-09-14",
    });
  });
});

describe("formatShare", () => {
  it("shows raw counts and never percentages when the denominator is below 20", () => {
    expect(SMALL_SAMPLE_THRESHOLD).toBe(20);
    expect(formatShare(1, 3)).toBe("1 of 3");
    expect(formatShare(6, 9)).toBe("6 of 9");
    expect(formatShare(0, 5)).toBe("0 of 5");
    expect(formatShare(19, 19)).toBe("19 of 19");
    expect(formatShare(1, 3)).not.toContain("%");
  });

  it("shows rounded percentages with raw counts when the denominator is 20 or more", () => {
    expect(formatShare(14, 20)).toBe("70% (14 of 20)");
    expect(formatShare(41, 210)).toBe("20% (41 of 210)");
    expect(formatShare(0, 0)).toBe("0");
  });
});

describe("humanizeEventName", () => {
  it("turns snake_case, kebab-case, dot.case, and camelCase keys into plain labels", () => {
    expect(humanizeEventName("bookings_made")).toBe("Bookings made");
    expect(humanizeEventName("invoice-sent")).toBe("Invoice sent");
    expect(humanizeEventName("order.completed")).toBe("Order completed");
    expect(humanizeEventName("quoteApproved")).toBe("Quote approved");
    expect(humanizeEventName("Bookings made")).toBe("Bookings made");
  });
});

describe("peoplePageUrl", () => {
  it("links to the live app's /people page and ignores blank URLs", () => {
    expect(peoplePageUrl("https://bakery.example.com")).toBe("https://bakery.example.com/people");
    expect(peoplePageUrl("https://bakery.example.com/")).toBe("https://bakery.example.com/people");
    expect(peoplePageUrl("  ")).toBeNull();
    expect(peoplePageUrl(null)).toBeNull();
  });
});

describe("summarizeAppUsers", () => {
  const today = new Date("2026-12-13T12:00:00Z");

  it("returns no_data when no days have been recorded", () => {
    const summary = summarizeAppUsers("Corner Bakery", [], dateRangeForDays(7, today));
    expect(summary.viewState).toBe("no_data");
    expect(summary.hasAccounts).toBe(false);
    expect(summary.people).toBeNull();
    expect(summary.events).toEqual([]);
    expect(summary.funnel).toEqual([]);
    expect(summary.cohorts).toEqual([]);
    expect(summary.visits.daily).toEqual([]);
  });

  it("returns visits_only when the app has visits and no accounts", () => {
    const window = dateRangeForDays(7, today);
    const days: readonly AppStatsDay[] = [
      aDay("2026-12-02", { hasAccounts: false, visits: { total: 10, mobile: 6, desktop: 4 } }),
      aDay("2026-12-11", { hasAccounts: false, visits: { total: 8, mobile: 6, desktop: 2 } }),
      aDay("2026-12-12", { hasAccounts: false, visits: { total: 7, mobile: 5, desktop: 2 } }),
    ];

    const summary = summarizeAppUsers("Menu Board", days, window);
    expect(summary.viewState).toBe("visits_only");
    expect(summary.hasAccounts).toBe(false);
    expect(summary.people).toBeNull();
    expect(summary.visits.total).toEqual({
      current: 15,
      previous: 10,
      diff: 5,
      direction: "up",
    });
    expect(summary.headline).toBe(
      "Menu Board had 15 visits in the last 7 days, 5 more than the 7 days before. Most visits come from phones."
    );
    // Small sample (< 20): raw counts only, no percentages.
    expect(summary.visits.mobileLabel).toBe("11 of 15");
    expect(summary.visits.desktopLabel).toBe("4 of 15");
    expect(summary.visits.mobileLabel).not.toContain("%");
  });

  it("aggregates full accounts, comparisons, events, funnel drop-offs, cohorts, and visits", () => {
    const window = dateRangeForDays(7, today);
    const days: readonly AppStatsDay[] = [
      // Previous 7-day period (2026-11-30..2026-12-06)
      aDay("2026-12-03", {
        hasAccounts: true,
        users: { total: 28, active: 12, new: 4, returning: 8 },
        events: { bookings_made: 29, messages_sent: 10 },
        visits: { total: 90, mobile: 60, desktop: 30 },
      }),
      // Current 7-day period (2026-12-07..2026-12-13)
      aDay("2026-12-10", {
        hasAccounts: true,
        users: { total: 31, active: 10, new: 3, returning: 7 },
        events: { bookings_made: 20, messages_sent: 5 },
        funnel: [
          { label: "Visited booking page", count: 110 },
          { label: "Booking made", count: 20 },
          { label: "Confirmed", count: 18 },
        ],
        cohorts: [
          { week: "2026-03-03", joined: 9, returned: 6 },
          { week: "2026-W49", joined: 25, returned: 15 },
        ],
        visits: { total: 60, mobile: 45, desktop: 15 },
      }),
      aDay("2026-12-12", {
        hasAccounts: true,
        users: { total: 34, active: 14, new: 3, returning: 11 },
        events: { bookings_made: 21, messages_sent: 5 },
        funnel: [
          { label: "Visited booking page", count: 100 },
          { label: "Booking made", count: 21 },
          { label: "Confirmed", count: 20 },
        ],
        cohorts: [
          { week: "2026-03-03", joined: 9, returned: 6 },
          { week: "2026-W49", joined: 25, returned: 18 },
        ],
        visits: { total: 70, mobile: 55, desktop: 15 },
      }),
    ];

    const summary = summarizeAppUsers("River Salon", days, window);
    expect(summary.viewState).toBe("full");
    expect(summary.hasAccounts).toBe(true);
    expect(summary.headline).toBe(
      "34 people use River Salon. 6 signed up in the last 7 days, 2 more than the 7 days before. Most visits come from phones."
    );

    expect(summary.people?.total).toEqual({
      current: 34,
      previous: 28,
      diff: 6,
      direction: "up",
    });
    expect(summary.people?.signedUp).toEqual({
      current: 6,
      previous: 4,
      diff: 2,
      direction: "up",
    });
    expect(summary.people?.active).toEqual({
      current: 24,
      previous: 12,
      diff: 12,
      direction: "up",
    });
    expect(summary.people?.returning).toEqual({
      current: 18,
      previous: 8,
      diff: 10,
      direction: "up",
    });

    // Events sorted by count descending with humanized labels and comparison
    expect(summary.events).toEqual([
      {
        key: "bookings_made",
        label: "Bookings made",
        current: 41,
        previous: 29,
        diff: 12,
        direction: "up",
      },
      {
        key: "messages_sent",
        label: "Messages sent",
        current: 10,
        previous: 10,
        diff: 0,
        direction: "flat",
      },
    ]);

    // Funnel sums across current period with drop-offs
    expect(summary.funnel).toHaveLength(3);
    expect(summary.funnel[0]).toMatchObject({
      label: "Visited booking page",
      count: 210,
      dropOffNote: null,
    });
    expect(summary.funnel[1]).toMatchObject({
      label: "Booking made",
      count: 41,
      dropOffNote: "41 of 210 continued (20%), 169 stopped here",
    });
    expect(summary.funnel[2]).toMatchObject({
      label: "Confirmed",
      count: 38,
      dropOffNote: "38 of 41 continued (93%), 3 stopped here",
    });

    // Cohorts deduplicated by week (newest day wins), respecting the small-number rule
    expect(summary.cohorts).toHaveLength(2);
    expect(summary.cohorts[0]).toMatchObject({
      week: "2026-03-03",
      joined: 9,
      returned: 6,
      shareText: "6 of 9",
      sentence: "Of the 9 people who joined the week of March 3, 6 came back the week after.",
    });
    expect(summary.cohorts[0].sentence).not.toContain("%");

    expect(summary.cohorts[1]).toMatchObject({
      week: "2026-W49",
      joined: 25,
      returned: 18,
      shareText: "72% (18 of 25)",
      sentence:
        "Of the 25 people who joined the week of November 30, 18 came back the week after (72%).",
    });

    // Device split for >= 20 visits includes percentages
    expect(summary.visits.mobileLabel).toBe("77% (100 of 130)");
    expect(summary.visits.desktopLabel).toBe("23% (30 of 130)");
  });

  it("uses raw counts for funnel drop-offs when step counts are below 20", () => {
    const window = dateRangeForDays(30, today);
    const days: readonly AppStatsDay[] = [
      aDay("2026-12-12", {
        hasAccounts: true,
        users: { total: 5, active: 3, new: 2, returning: 1 },
        funnel: [
          { label: "Opened form", count: 5 },
          { label: "Submitted form", count: 2 },
        ],
      }),
    ];

    const summary = summarizeAppUsers("Tiny Shop", days, window);
    expect(summary.funnel[1].dropOffNote).toBe("2 of 5 continued (3 stopped here)");
    expect(summary.funnel[1].dropOffNote).not.toContain("%");
  });

  it("buckets people series by week for 30-day and 90-day windows", () => {
    const window = dateRangeForDays(30, today);
    const days: readonly AppStatsDay[] = [
      aDay("2026-11-30", {
        hasAccounts: true,
        users: { total: 10, active: 4, new: 2, returning: 2 },
      }),
      aDay("2026-12-02", {
        hasAccounts: true,
        users: { total: 12, active: 5, new: 2, returning: 3 },
      }),
      aDay("2026-12-08", {
        hasAccounts: true,
        users: { total: 15, active: 6, new: 3, returning: 3 },
      }),
    ];

    const summary = summarizeAppUsers("Bakery", days, window);
    expect(summary.people?.series).toEqual([
      {
        key: "2026-11-30",
        label: "Week of Nov 30",
        shortLabel: "Nov 30",
        signUps: 4,
        active: 9,
      },
      {
        key: "2026-12-07",
        label: "Week of Dec 7",
        shortLabel: "Dec 7",
        signUps: 3,
        active: 6,
      },
    ]);
  });
});
