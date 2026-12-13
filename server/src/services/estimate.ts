// Cost and time estimates for initial builds and change requests (#81).
// Seeded with the measurements in docs/mvp.md (2 features -> ~3 min, $0.74; 9 features -> ~9 min,
// $2.06; small changes -> ~2 min, $0.16-$0.40) and automatically blended with recorded passed
// builds of a similar size as real history accumulates.
import { and, desc, eq, isNotNull, ne, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { builds, usage } from "../db/schema.ts";
import { parseSpecSections, type SpecSections } from "./spec.ts";

export const ESTIMATE_BASES = ["baseline", "blended", "history"] as const;
export type EstimateBasis = (typeof ESTIMATE_BASES)[number];

// Decision (#81): when a build reaches its high estimate, continue running up to the business's
// spending limit (#83) rather than pausing to ask, and count how often builds exceed their high
// estimate so the model can be calibrated.
export const ESTIMATE_OVERRUN_POLICY = "continue_to_spending_limit" as const;

export type BuildEstimate = {
  readonly minutesLow: number;
  readonly minutesHigh: number;
  readonly costLowUsd: number;
  readonly costHighUsd: number;
  readonly sampleSize: number;
  readonly basis: EstimateBasis;
};

export type RecordedBuildSample = {
  readonly kind: "initial" | "change";
  readonly size: number;
  readonly durationMinutes: number;
  readonly costUsd: number;
};

export type BuildActual = {
  readonly durationMinutes: number;
  readonly costUsd: number;
};

export type EstimateOverrun = {
  readonly exceededTime: boolean;
  readonly exceededCost: boolean;
  readonly exceededEither: boolean;
  readonly timeRatio: number;
  readonly costRatio: number;
};

export type EstimateOverrunCounts = {
  readonly total: number;
  readonly exceededTime: number;
  readonly exceededCost: number;
  readonly exceededEither: number;
};

// Number of similar recorded passed builds needed before estimates rely purely on history.
export const HISTORY_ONLY_THRESHOLD = 5;

// Anchor measurements from docs/mvp.md:
// - To-do list (2 features): 2 min 56 s (~3 min), $0.74
// - Contact book (9 features): 8 min 40 s (~9 min), $2.06
const INITIAL_ANCHOR_SMALL = { features: 2, minutes: 3.0, costUsd: 0.74 } as const;
const INITIAL_ANCHOR_LARGE = { features: 9, minutes: 9.0, costUsd: 2.06 } as const;

const MINUTES_PER_FEATURE =
  (INITIAL_ANCHOR_LARGE.minutes - INITIAL_ANCHOR_SMALL.minutes) /
  (INITIAL_ANCHOR_LARGE.features - INITIAL_ANCHOR_SMALL.features);
const BASE_INITIAL_MINUTES =
  INITIAL_ANCHOR_SMALL.minutes - INITIAL_ANCHOR_SMALL.features * MINUTES_PER_FEATURE;

const COST_PER_FEATURE =
  (INITIAL_ANCHOR_LARGE.costUsd - INITIAL_ANCHOR_SMALL.costUsd) /
  (INITIAL_ANCHOR_LARGE.features - INITIAL_ANCHOR_SMALL.features);
const BASE_INITIAL_COST =
  INITIAL_ANCHOR_SMALL.costUsd - INITIAL_ANCHOR_SMALL.features * COST_PER_FEATURE;

// Baseline spread factors around midpoint when there is not yet enough history.
const LOW_FACTOR = 0.75;
const HIGH_FACTOR = 1.4;
const MIN_COST_USD = 0.05;

const roundCents = (usd: number): number => Math.round(usd * 100) / 100;

const percentile = (sorted: readonly number[], p: number): number => {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const index = (sorted.length - 1) * p;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
};

const finalizeBounds = (
  rawMinutesLow: number,
  rawMinutesHigh: number,
  rawCostLow: number,
  rawCostHigh: number,
  sampleSize: number,
  basis: EstimateBasis
): BuildEstimate => {
  const minutesLow = Math.max(1, Math.floor(rawMinutesLow));
  const minutesHigh = Math.max(minutesLow + 1, Math.ceil(rawMinutesHigh));
  const costLowUsd = Math.max(MIN_COST_USD, roundCents(rawCostLow));
  const costHighUsd = Math.max(roundCents(costLowUsd + 0.05), roundCents(rawCostHigh));
  return { minutesLow, minutesHigh, costLowUsd, costHighUsd, sampleSize, basis };
};

export const countSpecFeatures = (spec: string | null, sections?: SpecSections | null): number => {
  const resolved = sections ?? parseSpecSections(spec);
  if (resolved.whatItDoes.length > 0) return resolved.whatItDoes.length;
  const fallback =
    resolved.whoUsesIt.length + resolved.screens.length + resolved.whatItKeeps.length;
  return Math.max(1, fallback);
};

// Sizes a change request into a coarse complexity bucket (1 = small single change, 2 = medium,
// 3 = large multi-part change, 4 = extensive change) from non-empty lines and word count.
export const changeComplexity = (request: string): number => {
  const trimmed = request.trim();
  if (!trimmed) return 1;
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const words = trimmed.split(/\s+/).filter(Boolean).length;
  const lineScore = lines.length >= 4 ? 3 : lines.length >= 2 ? 2 : 1;
  const wordScore = words > 120 ? 4 : words > 60 ? 3 : words > 25 ? 2 : 1;
  return Math.max(lineScore, wordScore);
};

const initialBaselineMidpoint = (
  featureCount: number
): { readonly minutes: number; readonly costUsd: number } => {
  const count = Math.max(1, featureCount);
  return {
    minutes: BASE_INITIAL_MINUTES + count * MINUTES_PER_FEATURE,
    costUsd: BASE_INITIAL_COST + count * COST_PER_FEATURE,
  };
};

// Change anchors from docs/mvp.md:
// - Delete button per to-do: 1 min 42 s (~1.70 min), $0.40
// - Sort contacts by name: 2 min 7 s (~2.12 min), $0.16
const CHANGE_BASELINES: Readonly<
  Record<
    number,
    {
      readonly minutesLow: number;
      readonly minutesHigh: number;
      readonly costLowUsd: number;
      readonly costHighUsd: number;
      readonly midMinutes: number;
      readonly midCostUsd: number;
    }
  >
> = {
  1: {
    minutesLow: 1,
    minutesHigh: 3,
    costLowUsd: 0.15,
    costHighUsd: 0.55,
    midMinutes: 2.0,
    midCostUsd: 0.3,
  },
  2: {
    minutesLow: 2,
    minutesHigh: 5,
    costLowUsd: 0.4,
    costHighUsd: 1.0,
    midMinutes: 3.5,
    midCostUsd: 0.65,
  },
  3: {
    minutesLow: 4,
    minutesHigh: 8,
    costLowUsd: 0.75,
    costHighUsd: 1.75,
    midMinutes: 5.5,
    midCostUsd: 1.15,
  },
  4: {
    minutesLow: 6,
    minutesHigh: 12,
    costLowUsd: 1.2,
    costHighUsd: 2.6,
    midMinutes: 8.5,
    midCostUsd: 1.8,
  },
};

const combineWithHistory = (
  baseline: {
    readonly minutesLow: number;
    readonly minutesHigh: number;
    readonly costLowUsd: number;
    readonly costHighUsd: number;
    readonly midMinutes: number;
    readonly midCostUsd: number;
  },
  similar: readonly RecordedBuildSample[]
): BuildEstimate => {
  const sampleSize = similar.length;
  if (sampleSize === 0) {
    return finalizeBounds(
      baseline.minutesLow,
      baseline.minutesHigh,
      baseline.costLowUsd,
      baseline.costHighUsd,
      0,
      "baseline"
    );
  }

  const minutes = similar.map((sample) => sample.durationMinutes).sort((a, b) => a - b);
  const costs = similar.map((sample) => sample.costUsd).sort((a, b) => a - b);

  if (sampleSize >= HISTORY_ONLY_THRESHOLD) {
    return finalizeBounds(
      percentile(minutes, 0.2),
      percentile(minutes, 0.8),
      percentile(costs, 0.2),
      percentile(costs, 0.8),
      sampleSize,
      "history"
    );
  }

  const weight = sampleSize / HISTORY_ONLY_THRESHOLD;
  const histMidMinutes = percentile(minutes, 0.5);
  const histMidCost = percentile(costs, 0.5);
  const blendedMinutes = baseline.midMinutes * (1 - weight) + histMidMinutes * weight;
  const blendedCost = baseline.midCostUsd * (1 - weight) + histMidCost * weight;

  const minLow = Math.min(blendedMinutes * LOW_FACTOR, minutes[0]);
  const minHigh = Math.max(blendedMinutes * HIGH_FACTOR, minutes[minutes.length - 1]);
  const costLow = Math.min(blendedCost * LOW_FACTOR, costs[0]);
  const costHigh = Math.max(blendedCost * HIGH_FACTOR, costs[costs.length - 1]);

  return finalizeBounds(minLow, minHigh, costLow, costHigh, sampleSize, "blended");
};

const validSamples = (
  history: readonly RecordedBuildSample[],
  kind: "initial" | "change"
): readonly RecordedBuildSample[] =>
  history.filter(
    (sample) =>
      sample.kind === kind &&
      Number.isFinite(sample.durationMinutes) &&
      sample.durationMinutes > 0 &&
      Number.isFinite(sample.costUsd) &&
      sample.costUsd > 0
  );

export const computeInitialEstimate = (
  featureCount: number,
  history: readonly RecordedBuildSample[]
): BuildEstimate => {
  const target = Math.max(1, featureCount);
  const tolerance = Math.max(3, Math.round(target * 0.5));
  const similar = validSamples(history, "initial").filter(
    (sample) => Math.abs(sample.size - target) <= tolerance
  );
  const mid = initialBaselineMidpoint(target);
  return combineWithHistory(
    {
      minutesLow: mid.minutes * LOW_FACTOR,
      minutesHigh: mid.minutes * HIGH_FACTOR,
      costLowUsd: mid.costUsd * LOW_FACTOR,
      costHighUsd: mid.costUsd * HIGH_FACTOR,
      midMinutes: mid.minutes,
      midCostUsd: mid.costUsd,
    },
    similar
  );
};

export const computeChangeEstimate = (
  request: string,
  history: readonly RecordedBuildSample[]
): BuildEstimate => {
  const target = changeComplexity(request);
  const similar = validSamples(history, "change").filter(
    (sample) => Math.abs(sample.size - target) <= 1
  );
  const baseline = CHANGE_BASELINES[target] ?? CHANGE_BASELINES[4];
  return combineWithHistory(baseline, similar);
};

export const exceededEstimate = (actual: BuildActual, estimate: BuildEstimate): EstimateOverrun => {
  const exceededTime = actual.durationMinutes > estimate.minutesHigh;
  const exceededCost = actual.costUsd > estimate.costHighUsd;
  return {
    exceededTime,
    exceededCost,
    exceededEither: exceededTime || exceededCost,
    timeRatio: estimate.minutesHigh > 0 ? actual.durationMinutes / estimate.minutesHigh : 0,
    costRatio: estimate.costHighUsd > 0 ? actual.costUsd / estimate.costHighUsd : 0,
  };
};

export const countEstimateOverruns = (
  records: readonly { readonly actual: BuildActual; readonly estimate: BuildEstimate }[]
): EstimateOverrunCounts =>
  records.reduce<EstimateOverrunCounts>(
    (acc, record) => {
      const check = exceededEstimate(record.actual, record.estimate);
      return {
        total: acc.total + 1,
        exceededTime: acc.exceededTime + (check.exceededTime ? 1 : 0),
        exceededCost: acc.exceededCost + (check.exceededCost ? 1 : 0),
        exceededEither: acc.exceededEither + (check.exceededEither ? 1 : 0),
      };
    },
    { total: 0, exceededTime: 0, exceededCost: 0, exceededEither: 0 }
  );

// Reads recent passed builds and their customer-billed model cost from Postgres.
export const recordedSamples = async (
  db: Db,
  kind: "initial" | "change",
  limit = 100
): Promise<readonly RecordedBuildSample[]> => {
  const rows = await db
    .select({
      request: builds.request,
      startedAt: builds.startedAt,
      finishedAt: builds.finishedAt,
      costUsd: sql<number>`coalesce(sum(${usage.costUsd}), 0)`.mapWith(Number),
    })
    .from(builds)
    .leftJoin(usage, and(eq(usage.buildId, builds.id), ne(usage.runKind, "summary")))
    .where(and(eq(builds.kind, kind), eq(builds.status, "passed"), isNotNull(builds.finishedAt)))
    .groupBy(builds.id)
    .orderBy(desc(builds.id))
    .limit(limit);

  return rows.flatMap((row): readonly RecordedBuildSample[] => {
    if (!row.finishedAt) return [];
    const durationMinutes = (row.finishedAt.getTime() - row.startedAt.getTime()) / 60_000;
    if (durationMinutes <= 0 || row.costUsd <= 0) return [];
    const size =
      kind === "initial" ? countSpecFeatures(row.request) : changeComplexity(row.request);
    return [{ kind, size, durationMinutes, costUsd: row.costUsd }];
  });
};

export const estimateInitialBuild = async (
  db: Db,
  spec: string | null,
  sections?: SpecSections | null
): Promise<BuildEstimate> => {
  const history = await recordedSamples(db, "initial");
  return computeInitialEstimate(countSpecFeatures(spec, sections), history);
};

export const estimateChangeRequest = async (db: Db, request: string): Promise<BuildEstimate> => {
  const history = await recordedSamples(db, "change");
  return computeChangeEstimate(request, history);
};
