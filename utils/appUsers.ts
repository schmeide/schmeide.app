import { copy } from "../data/copy";
import type { AppStatsDay } from "../trpc";

const DAY_MS = 86_400_000;

export const APP_USERS_PERIODS = [7, 30, 90] as const;
export type AppUsersPeriod = (typeof APP_USERS_PERIODS)[number];
export const DEFAULT_APP_USERS_PERIOD: AppUsersPeriod = 30;

// Denominators below this threshold always display raw counts ("1 of 3"), never percentages.
export const SMALL_SAMPLE_THRESHOLD = 20;

export type PeriodWindow = {
  readonly days: AppUsersPeriod;
  readonly from: string;
  readonly to: string;
  readonly currentFrom: string;
  readonly currentTo: string;
  readonly previousFrom: string;
  readonly previousTo: string;
};

export type DeltaDirection = "up" | "down" | "flat" | "none";

export type MetricDelta = {
  readonly current: number;
  readonly previous: number | null;
  readonly diff: number | null;
  readonly direction: DeltaDirection;
};

export type PeopleSeriesPoint = {
  readonly key: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly signUps: number;
  readonly active: number;
};

export type PeopleSummary = {
  readonly total: MetricDelta;
  readonly signedUp: MetricDelta;
  readonly active: MetricDelta;
  readonly returning: MetricDelta;
  readonly series: readonly PeopleSeriesPoint[];
};

export type EventSummary = MetricDelta & {
  readonly key: string;
  readonly label: string;
};

export type FunnelStepSummary = {
  readonly label: string;
  readonly count: number;
  readonly shareOfFirst: number;
  readonly dropOffNote: string | null;
};

export type CohortSummary = {
  readonly week: string;
  readonly weekLabel: string;
  readonly joined: number;
  readonly returned: number;
  readonly shareText: string;
  readonly sentence: string;
};

export type DailyVisitsPoint = {
  readonly day: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly total: number;
  readonly mobile: number;
  readonly desktop: number;
};

export type VisitsSummary = {
  readonly total: MetricDelta;
  readonly mobile: number;
  readonly desktop: number;
  readonly deviceTotal: number;
  readonly mobileLabel: string | null;
  readonly desktopLabel: string | null;
  readonly mobileRatio: number;
  readonly desktopRatio: number;
  readonly daily: readonly DailyVisitsPoint[];
};

export type AppUsersViewState = "no_data" | "visits_only" | "full";

export type AppUsersSummary = {
  readonly viewState: AppUsersViewState;
  readonly hasAccounts: boolean;
  readonly headline: string;
  readonly people: PeopleSummary | null;
  readonly events: readonly EventSummary[];
  readonly funnel: readonly FunnelStepSummary[];
  readonly cohorts: readonly CohortSummary[];
  readonly visits: VisitsSummary;
};

const shortDayFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

const longDayFormat = new Intl.DateTimeFormat("en-US", {
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});

const utcDayString = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const parseIsoDayMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);

const formatShortIsoDay = (day: string): string => {
  const ms = parseIsoDayMs(day);
  return Number.isNaN(ms) ? day : shortDayFormat.format(new Date(ms));
};

const formatLongIsoDay = (day: string): string => {
  const ms = parseIsoDayMs(day);
  return Number.isNaN(ms) ? day : longDayFormat.format(new Date(ms));
};

// Monday of the ISO week containing `day` (YYYY-MM-DD).
const mondayOfIsoDay = (day: string): string => {
  const ms = parseIsoDayMs(day);
  const date = new Date(ms);
  const offsetFromMonday = (date.getUTCDay() + 6) % 7;
  return utcDayString(ms - offsetFromMonday * DAY_MS);
};

// Converts either an ISO week ("2026-W49") or ISO date ("2026-03-03") into a readable date.
const formatCohortWeekLabel = (week: string): string => {
  const isoWeekMatch = /^(\d{4})-W(\d{2})$/.exec(week);
  if (isoWeekMatch) {
    const year = Number(isoWeekMatch[1]);
    const weekNumber = Number(isoWeekMatch[2]);
    const jan4 = new Date(Date.UTC(year, 0, 4));
    const offsetFromMonday = (jan4.getUTCDay() + 6) % 7;
    const week1MondayMs = jan4.getTime() - offsetFromMonday * DAY_MS;
    const monday = new Date(week1MondayMs + (weekNumber - 1) * 7 * DAY_MS);
    return longDayFormat.format(monday);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(week)) {
    return formatLongIsoDay(week);
  }
  return week;
};

// Fetches both the chosen period and the immediately preceding period of the same length so every
// figure can be compared against the prior period.
export const dateRangeForDays = (days: AppUsersPeriod, today: Date = new Date()): PeriodWindow => {
  const todayMidnightMs = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const currentTo = utcDayString(todayMidnightMs);
  const currentFromMs = todayMidnightMs - (days - 1) * DAY_MS;
  const currentFrom = utcDayString(currentFromMs);
  const previousTo = utcDayString(currentFromMs - DAY_MS);
  const previousFrom = utcDayString(currentFromMs - days * DAY_MS);
  return {
    days,
    from: previousFrom,
    to: currentTo,
    currentFrom,
    currentTo,
    previousFrom,
    previousTo,
  };
};

// Shows raw counts ("1 of 3") whenever the denominator is below 20 so small samples never masquerade
// as confident percentages.
export const formatShare = (part: number, total: number): string => {
  if (total <= 0) return "0";
  if (total < SMALL_SAMPLE_THRESHOLD) return copy.project.users.shareSmall(part, total);
  const percent = Math.round((part / total) * 100);
  return copy.project.users.sharePercent(part, total, percent);
};

// Turns machine event keys (snake_case, kebab-case, dot.case, camelCase) into plain English labels.
export const humanizeEventName = (key: string): string => {
  const spaced = key
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_.-]+/g, " ")
    .replace(/\s+/g, " ");
  if (!spaced) return key;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
};

export const peoplePageUrl = (previewUrl: string | null | undefined): string | null => {
  const trimmed = previewUrl?.trim();
  if (!trimmed) return null;
  return `${trimmed.replace(/\/+$/, "")}/people`;
};

const buildDelta = (current: number, previous: number | null): MetricDelta => {
  if (previous === null) {
    return { current, previous: null, diff: null, direction: "none" };
  }
  const diff = current - previous;
  const direction: DeltaDirection = diff > 0 ? "up" : diff < 0 ? "down" : "flat";
  return { current, previous, diff, direction };
};

export const formatDeltaText = (delta: MetricDelta, days: AppUsersPeriod): string => {
  if (delta.diff === null) return copy.project.users.delta.noPrior(days);
  if (delta.diff > 0) return copy.project.users.delta.more(delta.diff, days);
  if (delta.diff < 0) return copy.project.users.delta.fewer(Math.abs(delta.diff), days);
  return copy.project.users.delta.same(days);
};

const hasAnyStatsContent = (row: AppStatsDay): boolean =>
  row.data.users !== undefined ||
  row.data.visits !== undefined ||
  row.data.hasAccounts !== undefined ||
  (row.data.events !== undefined && Object.keys(row.data.events).length > 0) ||
  (row.data.funnel !== undefined && row.data.funnel.length > 0) ||
  (row.data.cohorts !== undefined && row.data.cohorts.length > 0);

const detectHasAccounts = (sortedDays: readonly AppStatsDay[]): boolean => {
  for (let index = sortedDays.length - 1; index >= 0; index -= 1) {
    const flag = sortedDays[index].data.hasAccounts;
    if (typeof flag === "boolean") return flag;
  }
  return sortedDays.some((row) => row.data.users !== undefined);
};

type PeriodPeopleTotals = {
  readonly total: number;
  readonly signedUp: number;
  readonly active: number;
  readonly returning: number;
};

const aggregatePeoplePeriod = (rows: readonly AppStatsDay[]): PeriodPeopleTotals | null => {
  const withUsers = rows.filter(
    (
      row
    ): row is AppStatsDay & {
      readonly data: { readonly users: NonNullable<AppStatsDay["data"]["users"]> };
    } => row.data.users !== undefined
  );
  if (withUsers.length === 0) return null;

  const latestTotal = withUsers[withUsers.length - 1].data.users.total;
  const signedUp = withUsers.reduce((sum, row) => sum + row.data.users.new, 0);
  const rawActive = withUsers.reduce((sum, row) => sum + row.data.users.active, 0);
  const rawReturning = withUsers.reduce((sum, row) => sum + row.data.users.returning, 0);
  const active = latestTotal > 0 ? Math.min(latestTotal, rawActive) : rawActive;
  const returning = Math.min(active, rawReturning);
  return { total: latestTotal, signedUp, active, returning };
};

const buildPeopleSeries = (
  currentRows: readonly AppStatsDay[],
  days: AppUsersPeriod
): readonly PeopleSeriesPoint[] => {
  const withUsers = currentRows.filter(
    (
      row
    ): row is AppStatsDay & {
      readonly data: { readonly users: NonNullable<AppStatsDay["data"]["users"]> };
    } => row.data.users !== undefined
  );
  if (withUsers.length === 0) return [];

  if (days === 7) {
    return withUsers.map((row) => {
      const label = formatShortIsoDay(row.day);
      return {
        key: row.day,
        label,
        shortLabel: label,
        signUps: row.data.users.new,
        active: row.data.users.active,
      };
    });
  }

  const buckets = new Map<
    string,
    { readonly signUps: number; readonly rawActive: number; readonly latestTotal: number }
  >();
  for (const row of withUsers) {
    const monday = mondayOfIsoDay(row.day);
    const existing = buckets.get(monday);
    buckets.set(monday, {
      signUps: (existing?.signUps ?? 0) + row.data.users.new,
      rawActive: (existing?.rawActive ?? 0) + row.data.users.active,
      latestTotal: row.data.users.total,
    });
  }

  return [...buckets.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([monday, bucket]) => {
      const shortLabel = formatShortIsoDay(monday);
      const active =
        bucket.latestTotal > 0 ? Math.min(bucket.latestTotal, bucket.rawActive) : bucket.rawActive;
      return {
        key: monday,
        label: copy.project.users.people.weekOf(shortLabel),
        shortLabel,
        signUps: bucket.signUps,
        active,
      };
    });
};

const aggregateEvents = (
  currentRows: readonly AppStatsDay[],
  previousRows: readonly AppStatsDay[]
): readonly EventSummary[] => {
  const currentTotals = new Map<string, number>();
  const previousTotals = new Map<string, number>();
  const hasPreviousEvents = previousRows.some(
    (row) => row.data.events !== undefined && Object.keys(row.data.events).length > 0
  );

  for (const row of currentRows) {
    if (!row.data.events) continue;
    for (const [key, count] of Object.entries(row.data.events)) {
      currentTotals.set(key, (currentTotals.get(key) ?? 0) + count);
    }
  }
  for (const row of previousRows) {
    if (!row.data.events) continue;
    for (const [key, count] of Object.entries(row.data.events)) {
      previousTotals.set(key, (previousTotals.get(key) ?? 0) + count);
    }
  }

  const keys = new Set<string>([...currentTotals.keys(), ...previousTotals.keys()]);
  return [...keys]
    .map((key): EventSummary => {
      const current = currentTotals.get(key) ?? 0;
      const previous = hasPreviousEvents ? (previousTotals.get(key) ?? 0) : null;
      return {
        key,
        label: humanizeEventName(key),
        ...buildDelta(current, previous),
      };
    })
    .sort((left, right) => {
      if (right.current !== left.current) return right.current - left.current;
      if ((right.previous ?? 0) !== (left.previous ?? 0)) {
        return (right.previous ?? 0) - (left.previous ?? 0);
      }
      return left.label.localeCompare(right.label);
    });
};

const aggregateFunnel = (currentRows: readonly AppStatsDay[]): readonly FunnelStepSummary[] => {
  const rowsWithFunnel = currentRows.filter(
    (row) => row.data.funnel !== undefined && row.data.funnel.length > 0
  );
  if (rowsWithFunnel.length === 0) return [];

  const latestFunnel = rowsWithFunnel[rowsWithFunnel.length - 1].data.funnel ?? [];
  const stepOrder = latestFunnel.map((step) => step.label);
  const counts = new Map<string, number>();
  for (const label of stepOrder) counts.set(label, 0);

  for (const row of rowsWithFunnel) {
    for (const step of row.data.funnel ?? []) {
      if (!counts.has(step.label)) stepOrder.push(step.label);
      counts.set(step.label, (counts.get(step.label) ?? 0) + step.count);
    }
  }

  const orderedSteps = stepOrder.map((label) => ({ label, count: counts.get(label) ?? 0 }));
  const firstCount = orderedSteps[0]?.count ?? 0;

  return orderedSteps.map((step, index): FunnelStepSummary => {
    const shareOfFirst = firstCount > 0 ? Math.min(1, Math.max(0, step.count / firstCount)) : 0;
    if (index === 0) {
      return { label: step.label, count: step.count, shareOfFirst, dropOffNote: null };
    }
    const previousCount = orderedSteps[index - 1].count;
    if (previousCount <= 0) {
      return { label: step.label, count: step.count, shareOfFirst, dropOffNote: null };
    }
    const dropped = Math.max(0, previousCount - step.count);
    const dropOffNote =
      previousCount < SMALL_SAMPLE_THRESHOLD
        ? copy.project.users.funnel.continuedSmall(step.count, previousCount, dropped)
        : copy.project.users.funnel.continuedPercent(
            step.count,
            previousCount,
            Math.round((step.count / previousCount) * 100),
            dropped
          );
    return { label: step.label, count: step.count, shareOfFirst, dropOffNote };
  });
};

const aggregateCohorts = (sortedDays: readonly AppStatsDay[]): readonly CohortSummary[] => {
  const latestByWeek = new Map<string, { readonly joined: number; readonly returned: number }>();
  for (const row of sortedDays) {
    for (const cohort of row.data.cohorts ?? []) {
      latestByWeek.set(cohort.week, { joined: cohort.joined, returned: cohort.returned });
    }
  }

  return [...latestByWeek.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([week, { joined, returned }]): CohortSummary => {
      const weekLabel = formatCohortWeekLabel(week);
      const shareText = formatShare(returned, joined);
      const sentence =
        joined < SMALL_SAMPLE_THRESHOLD
          ? copy.project.users.cohorts.sentenceSmall(joined, weekLabel, returned)
          : copy.project.users.cohorts.sentencePercent(
              joined,
              weekLabel,
              returned,
              Math.round((returned / joined) * 100)
            );
      return { week, weekLabel, joined, returned, shareText, sentence };
    });
};

const aggregateVisits = (
  currentRows: readonly AppStatsDay[],
  previousRows: readonly AppStatsDay[]
): VisitsSummary => {
  const currentVisitsRows = currentRows.filter(
    (
      row
    ): row is AppStatsDay & {
      readonly data: { readonly visits: NonNullable<AppStatsDay["data"]["visits"]> };
    } => row.data.visits !== undefined
  );
  const previousVisitsRows = previousRows.filter((row) => row.data.visits !== undefined);

  const currentTotal = currentVisitsRows.reduce((sum, row) => sum + row.data.visits.total, 0);
  const previousTotal =
    previousVisitsRows.length > 0
      ? previousVisitsRows.reduce((sum, row) => sum + (row.data.visits?.total ?? 0), 0)
      : null;

  const mobile = currentVisitsRows.reduce((sum, row) => sum + row.data.visits.mobile, 0);
  const desktop = currentVisitsRows.reduce((sum, row) => sum + row.data.visits.desktop, 0);
  const deviceTotal = mobile + desktop;

  let mobileLabel: string | null = null;
  let desktopLabel: string | null = null;
  if (deviceTotal > 0) {
    if (deviceTotal < SMALL_SAMPLE_THRESHOLD) {
      mobileLabel = copy.project.users.shareSmall(mobile, deviceTotal);
      desktopLabel = copy.project.users.shareSmall(desktop, deviceTotal);
    } else {
      const mobilePct = Math.round((mobile / deviceTotal) * 100);
      const desktopPct = 100 - mobilePct;
      mobileLabel = copy.project.users.sharePercent(mobile, deviceTotal, mobilePct);
      desktopLabel = copy.project.users.sharePercent(desktop, deviceTotal, desktopPct);
    }
  }

  const daily: readonly DailyVisitsPoint[] = currentVisitsRows.map((row) => {
    const shortLabel = formatShortIsoDay(row.day);
    return {
      day: row.day,
      label: shortLabel,
      shortLabel,
      total: row.data.visits.total,
      mobile: row.data.visits.mobile,
      desktop: row.data.visits.desktop,
    };
  });

  return {
    total: buildDelta(currentTotal, previousTotal),
    mobile,
    desktop,
    deviceTotal,
    mobileLabel,
    desktopLabel,
    mobileRatio: deviceTotal > 0 ? mobile / deviceTotal : 0,
    desktopRatio: deviceTotal > 0 ? desktop / deviceTotal : 0,
    daily,
  };
};

const deviceHeadlineSentence = (visits: VisitsSummary): string | null => {
  if (visits.deviceTotal === 0) return null;
  if (visits.mobile === visits.desktop) return copy.project.users.headline.devicesEven;
  if (visits.mobile > visits.desktop) {
    return visits.mobileRatio >= 0.6
      ? copy.project.users.headline.devicesMostPhones
      : copy.project.users.headline.devicesMorePhones;
  }
  return visits.desktopRatio >= 0.6
    ? copy.project.users.headline.devicesMostComputers
    : copy.project.users.headline.devicesMoreComputers;
};

const buildHeadline = (
  appName: string,
  days: AppUsersPeriod,
  people: PeopleSummary | null,
  visits: VisitsSummary
): string => {
  const parts: string[] = [];
  if (people) {
    parts.push(
      people.total.current === 0
        ? copy.project.users.headline.noAccountsYet(appName)
        : copy.project.users.headline.peopleCount(people.total.current, appName)
    );
    parts.push(
      people.signedUp.diff !== null
        ? copy.project.users.headline.signedUpWithDiff(
            people.signedUp.current,
            days,
            people.signedUp.diff
          )
        : copy.project.users.headline.signedUpNoPrior(people.signedUp.current, days)
    );
  } else {
    parts.push(
      visits.total.diff !== null
        ? copy.project.users.headline.visitsWithDiff(
            appName,
            visits.total.current,
            days,
            visits.total.diff
          )
        : copy.project.users.headline.visitsNoPrior(appName, visits.total.current, days)
    );
  }

  const deviceSentence = deviceHeadlineSentence(visits);
  if (deviceSentence) parts.push(deviceSentence);
  return parts.join(" ");
};

export const summarizeAppUsers = (
  appName: string,
  days: readonly AppStatsDay[],
  window: PeriodWindow
): AppUsersSummary => {
  const sortedDays = [...days]
    .filter(hasAnyStatsContent)
    .sort((left, right) => left.day.localeCompare(right.day));

  if (sortedDays.length === 0) {
    return {
      viewState: "no_data",
      hasAccounts: false,
      headline: "",
      people: null,
      events: [],
      funnel: [],
      cohorts: [],
      visits: {
        total: buildDelta(0, null),
        mobile: 0,
        desktop: 0,
        deviceTotal: 0,
        mobileLabel: null,
        desktopLabel: null,
        mobileRatio: 0,
        desktopRatio: 0,
        daily: [],
      },
    };
  }

  const currentRows = sortedDays.filter(
    (row) => row.day >= window.currentFrom && row.day <= window.currentTo
  );
  const previousRows = sortedDays.filter(
    (row) => row.day >= window.previousFrom && row.day <= window.previousTo
  );

  const hasAccounts = detectHasAccounts(sortedDays);
  const currentPeople = hasAccounts ? aggregatePeoplePeriod(currentRows) : null;
  const previousPeople = hasAccounts ? aggregatePeoplePeriod(previousRows) : null;

  let people: PeopleSummary | null = null;
  if (hasAccounts) {
    const latestKnownTotal = currentPeople?.total ?? aggregatePeoplePeriod(sortedDays)?.total ?? 0;
    people = {
      total: buildDelta(latestKnownTotal, previousPeople?.total ?? null),
      signedUp: buildDelta(currentPeople?.signedUp ?? 0, previousPeople?.signedUp ?? null),
      active: buildDelta(currentPeople?.active ?? 0, previousPeople?.active ?? null),
      returning: buildDelta(currentPeople?.returning ?? 0, previousPeople?.returning ?? null),
      series: buildPeopleSeries(currentRows, window.days),
    };
  }

  const events = aggregateEvents(currentRows, previousRows);
  const funnel = aggregateFunnel(currentRows);
  const cohorts = hasAccounts ? aggregateCohorts(sortedDays) : [];
  const visits = aggregateVisits(currentRows, previousRows);
  const viewState: AppUsersViewState = hasAccounts ? "full" : "visits_only";
  const headline = buildHeadline(appName, window.days, people, visits);

  return {
    viewState,
    hasAccounts,
    headline,
    people,
    events,
    funnel,
    cohorts,
    visits,
  };
};
