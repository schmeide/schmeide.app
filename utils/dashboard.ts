import { copy } from "../data/copy";
import type {
  ListedProject,
  ProjectStatus,
  ServerAttentionItem,
  TenantUsageSummary,
} from "../trpc";
import { appName } from "./appName";
import { pathTo } from "./routes";
import { formatCost, isNearMonthlyLimit } from "./usage";

// Statuses of apps that have never entered a build yet; shown under "Not built yet".
export const UNBUILT_STATUSES: readonly ProjectStatus[] = [
  "draft",
  "spec_generating",
  "spec_ready",
];

export const isUnbuiltProject = (project: Pick<ListedProject, "status">): boolean =>
  UNBUILT_STATUSES.includes(project.status);

export const isCanceledBuild = (
  project: Pick<ListedProject, "status" | "latestBuildStatus">
): boolean => project.status === "failed" && project.latestBuildStatus === "canceled";

export const isFailedBuild = (
  project: Pick<ListedProject, "status" | "latestBuildStatus">
): boolean => project.status === "failed" && !isCanceledBuild(project);

export const canOpenApp = <T extends Pick<ListedProject, "status" | "previewUrl">>(
  project: T
): project is T & { readonly previewUrl: string } =>
  project.status === "live" && Boolean(project.previewUrl);

export const partitionProjects = <T extends Pick<ListedProject, "status">>(
  projects: readonly T[]
): { readonly built: readonly T[]; readonly unbuilt: readonly T[] } => {
  const built: T[] = [];
  const unbuilt: T[] = [];
  for (const project of projects) {
    if (isUnbuiltProject(project)) unbuilt.push(project);
    else built.push(project);
  }
  return { built, unbuilt };
};

// Strips the scheme and trailing slash so an app's address reads cleanly on its card.
export const displayAddress = (url: string): string => {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.host}${path}`;
  } catch {
    return url;
  }
};

// Total spend this month across building and live-app hosting, rounded to micro-dollars.
export const monthlySpendTotalUsd = (
  usage: Pick<TenantUsageSummary, "buildingUsedUsd" | "hostingTotalUsd">
): number => {
  const sum = Math.max(0, usage.buildingUsedUsd) + Math.max(0, usage.hostingTotalUsd);
  const rounded = Math.round(sum * 1_000_000) / 1_000_000;
  return rounded === 0 ? 0 : rounded;
};

export type AttentionItem = {
  readonly id: string;
  readonly tone: "danger" | "warning";
  readonly summary: string;
  readonly instruction: string;
  readonly actionLabel: string;
  readonly to: string;
};

export const buildAttentionItems = (
  projects: readonly Pick<
    ListedProject,
    "id" | "name" | "pageTitle" | "status" | "latestBuildStatus"
  >[],
  usage: Pick<
    TenantUsageSummary,
    "buildingUsedUsd" | "monthlyLimitUsd" | "limitRemainingUsd" | "atLimit"
  > | null
): readonly AttentionItem[] => {
  const items: AttentionItem[] = [];

  if (usage && usage.monthlyLimitUsd !== null) {
    if (usage.atLimit) {
      items.push({
        id: "spending-at-limit",
        tone: "danger",
        summary: copy.list.attention.atLimitSummary(formatCost(usage.monthlyLimitUsd)),
        instruction: copy.list.attention.atLimitAction,
        actionLabel: copy.list.attention.reviewUsage,
        to: pathTo("usage"),
      });
    } else if (isNearMonthlyLimit(usage.buildingUsedUsd, usage.monthlyLimitUsd, usage.atLimit)) {
      const remaining =
        usage.limitRemainingUsd ?? Math.max(0, usage.monthlyLimitUsd - usage.buildingUsedUsd);
      items.push({
        id: "spending-near-limit",
        tone: "warning",
        summary: copy.list.attention.nearLimitSummary(
          formatCost(usage.buildingUsedUsd),
          formatCost(usage.monthlyLimitUsd)
        ),
        instruction: copy.list.attention.nearLimitAction(formatCost(remaining)),
        actionLabel: copy.list.attention.reviewUsage,
        to: pathTo("usage"),
      });
    }
  }

  for (const project of projects) {
    if (!isFailedBuild(project)) continue;
    const name = appName(project);
    items.push({
      id: `failed-build-${project.id}`,
      tone: "danger",
      summary: copy.list.attention.failedBuildSummary(name),
      instruction: copy.list.attention.failedBuildAction,
      actionLabel: copy.list.attention.openFailedApp(name),
      to: pathTo("project", { id: project.id }),
    });
  }

  return items;
};

// Maps server-returned `projects.needsAttention` items into display rows for the dashboard (#89).
export const formatAttentionItems = (
  serverItems: readonly ServerAttentionItem[]
): readonly AttentionItem[] =>
  serverItems.map((item) => {
    switch (item.kind) {
      case "spending_limit":
        return {
          id: "spending-at-limit",
          tone: "danger",
          summary: item.hasHardLimit
            ? copy.list.attention.atLimitSummary(formatCost(item.effectiveLimitUsd))
            : copy.list.attention.allowanceAtLimitSummary(formatCost(item.effectiveLimitUsd)),
          instruction: item.hasHardLimit
            ? copy.list.attention.atLimitAction
            : copy.list.attention.allowanceAtLimitAction,
          actionLabel: copy.list.attention.reviewUsage,
          to: pathTo("usage"),
        };
      case "spending_warning":
        return {
          id: "spending-near-limit",
          tone: "warning",
          summary: item.hasHardLimit
            ? copy.list.attention.nearLimitSummary(
                formatCost(item.monthCostUsd),
                formatCost(item.effectiveLimitUsd)
              )
            : copy.list.attention.allowanceNearLimitSummary(
                formatCost(item.monthCostUsd),
                formatCost(item.effectiveLimitUsd)
              ),
          instruction: item.hasHardLimit
            ? copy.list.attention.nearLimitAction(formatCost(item.remainingUsd))
            : copy.list.attention.allowanceNearLimitAction(formatCost(item.remainingUsd)),
          actionLabel: copy.list.attention.reviewUsage,
          to: pathTo("usage"),
        };
      case "failed_build": {
        const name = appName({ name: item.projectName, pageTitle: item.projectPageTitle });
        return {
          id: `failed-build-${item.projectId}`,
          tone: "danger",
          summary: copy.list.attention.failedBuildSummary(name),
          instruction: copy.list.attention.failedBuildAction,
          actionLabel: copy.list.attention.openFailedApp(name),
          to: pathTo("project", { id: item.projectId }),
        };
      }
      case "checks_waiting": {
        const name = appName({ name: item.projectName, pageTitle: item.projectPageTitle });
        return {
          id: `checks-waiting-${item.projectId}`,
          tone: "warning",
          summary: copy.list.attention.checksWaitingSummary(name, item.count),
          instruction: copy.list.attention.checksWaitingAction,
          actionLabel: copy.list.attention.openChecksApp(name),
          to: pathTo("project", { id: item.projectId }),
        };
      }
      case "domain_needs_attention": {
        const name = appName({ name: item.projectName, pageTitle: item.projectPageTitle });
        const stopped = item.domainState === "stopped_working";
        return {
          id: `domain-attention-${item.projectId}`,
          tone: stopped ? "danger" : "warning",
          summary: stopped
            ? copy.list.attention.domainStoppedSummary(name, item.domain)
            : copy.list.attention.domainRecordsWrongSummary(name, item.domain),
          instruction:
            item.lastError ??
            (stopped
              ? copy.list.attention.domainStoppedAction
              : copy.list.attention.domainRecordsWrongAction),
          actionLabel: copy.list.attention.openDomainSettings(name),
          to: pathTo("projectSettings", { id: item.projectId }),
        };
      }
    }
  });
