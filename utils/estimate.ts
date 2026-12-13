import { copy } from "../data/copy";
import type { BuildEstimate } from "../trpc";
import { formatCost } from "./usage";

export const formatMinutesRange = (low: number, high: number): string =>
  low === high
    ? copy.project.estimate.minutesSingle(low)
    : copy.project.estimate.minutesRange(low, high);

export const formatCostRange = (lowUsd: number, highUsd: number): string => {
  const low = formatCost(lowUsd);
  const high = formatCost(highUsd);
  return low === high
    ? copy.project.estimate.costSingle(low)
    : copy.project.estimate.costRange(low, high);
};

export const formatEstimate = (
  estimate: Pick<BuildEstimate, "minutesLow" | "minutesHigh" | "costLowUsd" | "costHighUsd">
): string =>
  copy.project.estimate.summary(
    formatMinutesRange(estimate.minutesLow, estimate.minutesHigh),
    formatCostRange(estimate.costLowUsd, estimate.costHighUsd)
  );
