import { copy } from "../data/copy";

// How tokens, cost, and time read on a project's page and in the admin area.
const count = new Intl.NumberFormat("en-US");

export const TOKEN_FIELDS = [
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheCreationTokens",
] as const;

export const NO_USAGE = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  costUsd: 0,
} as const;

export const formatTokens = (tokens: number): string => count.format(tokens);
export const formatCost = (usd: number): string => `$${usd.toFixed(2)}`;

// Minutes and seconds under an hour, hours and minutes from an hour on.
export const formatDuration = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? copy.duration(minutes, seconds % 60)
    : copy.longDuration(Math.floor(minutes / 60), minutes % 60);
};

// The month `now` falls in, in UTC, as its first and last day: what the usage page opens on.
export const currentMonth = (now: Date): { readonly from: string; readonly to: string } => {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  // Day 0 of the next month is the last day of this one.
  const day = (monthOffset: number, date: number) =>
    new Date(Date.UTC(year, month + monthOffset, date)).toISOString().slice(0, 10);
  return { from: day(0, 1), to: day(1, 0) };
};

const MONTH_KEY = /^(\d{4})-(0[1-9]|1[0-2])$/;
const MONTH_LABEL = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const DOLLAR_INPUT = /^\$?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/;
const MAX_LIMIT_USD = 1_000_000;
const NEAR_LIMIT_RATIO = 0.8;
const EPSILON = 1e-9;

// Formats a UTC YYYY-MM billing month for display ("December 2026").
export const formatMonthLabel = (month: string): string => {
  const match = MONTH_KEY.exec(month);
  if (!match) return month;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  return MONTH_LABEL.format(new Date(Date.UTC(year, monthIndex, 1)));
};

export const allowancePercent = (usedUsd: number, allowanceUsd: number): number => {
  if (allowanceUsd <= 0) return usedUsd > 0 ? 100 : 0;
  return Math.max(0, Math.min(100, Math.round((usedUsd / allowanceUsd) * 100)));
};

export const isNearMonthlyLimit = (
  usedUsd: number,
  monthlyLimitUsd: number | null,
  atLimit: boolean
): boolean => {
  if (atLimit || monthlyLimitUsd === null || monthlyLimitUsd <= 0) return false;
  return usedUsd + EPSILON >= monthlyLimitUsd * NEAR_LIMIT_RATIO;
};

export type ParsedDollarInput =
  { readonly ok: true; readonly value: number | null } | { readonly ok: false };

export const parseDollarInput = (raw: string): ParsedDollarInput => {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!DOLLAR_INPUT.test(trimmed)) return { ok: false };
  const numeric = Number(trimmed.replace(/[$,\s]/g, ""));
  if (!Number.isFinite(numeric) || numeric < 0 || numeric > MAX_LIMIT_USD) return { ok: false };
  return { ok: true, value: numeric };
};

export const formatDollarInput = (value: number | null): string => {
  if (value === null) return "";
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
};
