// Daily app and business lifecycle policy (#335): evaluate inactivity and business closure
// milestones from one policy config, send idempotent warning emails before any destructive step,
// take idle or canceled apps offline with a recorded reason, delete after the warned grace window,
// support dry-run previews and admin exemptions, and audit every action.
import { ScheduleAlreadyRunning, type WorkflowClient } from "@temporalio/client";
import { and, asc, eq, lte, ne, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import {
  adminActions,
  appTrafficDaily,
  builds,
  businessClosures,
  businessLifecycleExemptions,
  memberships,
  projectLifecycle,
  projects,
  tenants,
  users,
  type BusinessClosureState,
  type Project,
  type ProjectLifecycleState,
  type ProjectOfflineReason,
} from "../db/schema.ts";
import type { Cluster } from "../kube/client.ts";
import type { Acr } from "./acr.ts";
import { utcDay } from "./activity.ts";
import type { AppDatabases } from "./appDatabases.ts";
import type { Actor, AuditTarget } from "./audit.ts";
import { deleteBusinessEverything, type ClosableProject } from "./businessClose.ts";
import type { EmailRecipient, PlatformEmailService } from "./email.ts";
import { NotFoundError } from "./errors.ts";
import type { FileStore } from "./fileStore.ts";
import type { Forgejo } from "./forgejo.ts";
import {
  deleteProject as deleteProjectService,
  stopProject as stopProjectService,
} from "./projects.ts";

const DAY_MS = 86_400_000;
const DEFAULT_PUBLIC_URL = "https://schmeide.app";

export const LIFECYCLE_SCHEDULE_ID = "schmeide-lifecycle-sweep";

export const LIFECYCLE_ACTOR: Actor = { id: null, label: "lifecycle" };

export const LIFECYCLE_POLICY = {
  // ~5 months idle -> warn 30 days before taking offline.
  inactivityWarnDays: 150,
  // ~6 months idle -> take offline with reason "inactive".
  inactivityOfflineDays: 180,
  // Minimum days between offline warning and taking offline, and between delete warning and deletion.
  inactivityWarnBeforeDeleteDays: 30,
  // Days offline before sending the deletion warning.
  offlineDeleteWarnDays: 60,
  // Days offline before eligible for deletion (30 days after the deletion warning).
  offlineDeleteDays: 90,
  // Minimum days between a closing-business deletion warning and deleting an app.
  canceledWarnBeforeDeleteDays: 1,
} as const;

export type LifecyclePolicy = {
  readonly inactivityWarnDays: number;
  readonly inactivityOfflineDays: number;
  readonly inactivityWarnBeforeDeleteDays: number;
  readonly offlineDeleteWarnDays: number;
  readonly offlineDeleteDays: number;
  readonly canceledWarnBeforeDeleteDays?: number;
};

export type LifecycleProjectInput = {
  readonly id: number;
  readonly tenantId: number;
  readonly name: string;
  readonly slug: string;
  readonly status: Project["status"];
  readonly createdAt: Date;
};

export type LifecycleRecordInput = {
  readonly state: ProjectLifecycleState;
  readonly offlineReason: ProjectOfflineReason | null;
  readonly offlineSince: Date | null;
  readonly offlineWarnedAt: Date | null;
  readonly deleteWarnedAt: Date | null;
};

export type LifecycleClosureInput = {
  readonly state: BusinessClosureState;
  readonly requestedAt: Date;
  readonly offlineAt: Date;
  readonly deleteAt: Date;
};

export type EvaluateProjectLifecycleInput = {
  readonly project: LifecycleProjectInput;
  readonly lastVisitAt?: Date | null;
  readonly lastChangeAt?: Date | null;
  readonly lastActivityAt?: Date | null;
  readonly closure?: LifecycleClosureInput | null;
  readonly lifecycle?: LifecycleRecordInput | null;
  readonly exempt?: boolean;
  readonly now: Date;
  readonly policy?: LifecyclePolicy;
};

export type LifecycleDecisionAction =
  "none" | "warn_offline" | "take_offline" | "warn_delete" | "delete_project";

export type LifecycleDecisionReason =
  | ProjectOfflineReason
  | "exempt"
  | "paid_until"
  | "active"
  | "waiting_offline_warning"
  | "waiting_delete_warning"
  | "not_applicable";

export type LifecycleDecision = {
  readonly action: LifecycleDecisionAction;
  readonly state: ProjectLifecycleState;
  readonly reason: LifecycleDecisionReason;
  readonly idleDays: number | null;
  readonly offlineDays: number | null;
  readonly effectiveActivityAt: Date;
  readonly scheduledOfflineAt: Date | null;
  readonly scheduledDeleteAt: Date | null;
};

const elapsedDays = (from: Date, to: Date): number =>
  Math.floor((to.getTime() - from.getTime()) / DAY_MS);

const latestOf = (dates: readonly (Date | null | undefined)[]): Date | null => {
  let best: Date | null = null;
  for (const date of dates) {
    if (!date) continue;
    if (best === null || date.getTime() > best.getTime()) best = date;
  }
  return best;
};

const formatUtcDate = (date: Date): string =>
  new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);

const toDateOrNull = (value: Date | string | null | undefined): Date | null => {
  if (!value) return null;
  return value instanceof Date ? value : new Date(value);
};

// Pure lifecycle state machine: computes the next policy action for one project without side effects.
export const evaluateProjectLifecycle = (
  input: EvaluateProjectLifecycleInput
): LifecycleDecision => {
  const policy = input.policy ?? LIFECYCLE_POLICY;
  const { project, closure, lifecycle, now } = input;
  const effectiveActivityAt =
    latestOf([input.lastActivityAt, input.lastVisitAt, input.lastChangeAt, project.createdAt]) ??
    project.createdAt;

  if (input.exempt === true) {
    return {
      action: "none",
      state: "active",
      reason: "exempt",
      idleDays: null,
      offlineDays: null,
      effectiveActivityAt,
      scheduledOfflineAt: null,
      scheduledDeleteAt: null,
    };
  }

  // Closing/canceled business branch.
  if (closure?.state === "closing") {
    if (now.getTime() < closure.offlineAt.getTime()) {
      return {
        action: "none",
        state: lifecycle?.state ?? "active",
        reason: "paid_until",
        idleDays: null,
        offlineDays: null,
        effectiveActivityAt,
        scheduledOfflineAt: closure.offlineAt,
        scheduledDeleteAt: closure.deleteAt,
      };
    }

    if (project.status === "live") {
      return {
        action: "take_offline",
        state: "offline_canceled",
        reason: "canceled",
        idleDays: null,
        offlineDays: 0,
        effectiveActivityAt,
        scheduledOfflineAt: closure.offlineAt,
        scheduledDeleteAt: closure.deleteAt,
      };
    }

    if (project.status === "building" || project.status === "spec_generating") {
      return {
        action: "none",
        state: lifecycle?.state ?? "active",
        reason: "not_applicable",
        idleDays: null,
        offlineDays: null,
        effectiveActivityAt,
        scheduledOfflineAt: closure.offlineAt,
        scheduledDeleteAt: closure.deleteAt,
      };
    }

    if (now.getTime() >= closure.deleteAt.getTime()) {
      const minWarnDays = policy.canceledWarnBeforeDeleteDays ?? 1;
      const validDeleteWarnedAt =
        lifecycle?.deleteWarnedAt &&
        lifecycle.deleteWarnedAt.getTime() >= closure.requestedAt.getTime()
          ? lifecycle.deleteWarnedAt
          : null;
      if (!validDeleteWarnedAt) {
        return {
          action: "warn_delete",
          state: "warned_delete",
          reason: "canceled",
          idleDays: null,
          offlineDays: lifecycle?.offlineSince ? elapsedDays(lifecycle.offlineSince, now) : null,
          effectiveActivityAt,
          scheduledOfflineAt: closure.offlineAt,
          scheduledDeleteAt: new Date(
            Math.max(closure.deleteAt.getTime(), now.getTime() + minWarnDays * DAY_MS)
          ),
        };
      }
      if (elapsedDays(validDeleteWarnedAt, now) < minWarnDays) {
        return {
          action: "none",
          state: "warned_delete",
          reason: "waiting_delete_warning",
          idleDays: null,
          offlineDays: lifecycle?.offlineSince ? elapsedDays(lifecycle.offlineSince, now) : null,
          effectiveActivityAt,
          scheduledOfflineAt: closure.offlineAt,
          scheduledDeleteAt: new Date(validDeleteWarnedAt.getTime() + minWarnDays * DAY_MS),
        };
      }
      return {
        action: "delete_project",
        state: "due_delete",
        reason: "canceled",
        idleDays: null,
        offlineDays: lifecycle?.offlineSince ? elapsedDays(lifecycle.offlineSince, now) : null,
        effectiveActivityAt,
        scheduledOfflineAt: closure.offlineAt,
        scheduledDeleteAt: closure.deleteAt,
      };
    }

    return {
      action: "none",
      state: lifecycle?.deleteWarnedAt ? "warned_delete" : "offline_canceled",
      reason: "canceled",
      idleDays: null,
      offlineDays: lifecycle?.offlineSince ? elapsedDays(lifecycle.offlineSince, now) : null,
      effectiveActivityAt,
      scheduledOfflineAt: closure.offlineAt,
      scheduledDeleteAt: closure.deleteAt,
    };
  }

  // Inactivity branch for live apps.
  if (project.status === "live") {
    const idleDays = Math.max(0, elapsedDays(effectiveActivityAt, now));
    if (idleDays < policy.inactivityWarnDays) {
      return {
        action: "none",
        state: "active",
        reason: "active",
        idleDays,
        offlineDays: null,
        effectiveActivityAt,
        scheduledOfflineAt: null,
        scheduledDeleteAt: null,
      };
    }

    // Only count an offline warning sent on or after the latest recorded activity.
    const validOfflineWarnedAt =
      lifecycle?.offlineWarnedAt &&
      lifecycle.offlineWarnedAt.getTime() >= effectiveActivityAt.getTime()
        ? lifecycle.offlineWarnedAt
        : null;

    if (!validOfflineWarnedAt) {
      const scheduledOfflineAt = new Date(
        Math.max(
          effectiveActivityAt.getTime() + policy.inactivityOfflineDays * DAY_MS,
          now.getTime() + policy.inactivityWarnBeforeDeleteDays * DAY_MS
        )
      );
      return {
        action: "warn_offline",
        state: "warned_offline",
        reason: "inactive",
        idleDays,
        offlineDays: null,
        effectiveActivityAt,
        scheduledOfflineAt,
        scheduledDeleteAt: null,
      };
    }

    const warnedElapsed = elapsedDays(validOfflineWarnedAt, now);
    if (
      idleDays >= policy.inactivityOfflineDays &&
      warnedElapsed >= policy.inactivityWarnBeforeDeleteDays
    ) {
      return {
        action: "take_offline",
        state: "offline_inactive",
        reason: "inactive",
        idleDays,
        offlineDays: 0,
        effectiveActivityAt,
        scheduledOfflineAt: now,
        scheduledDeleteAt: new Date(now.getTime() + policy.offlineDeleteDays * DAY_MS),
      };
    }

    return {
      action: "none",
      state: "warned_offline",
      reason: "waiting_offline_warning",
      idleDays,
      offlineDays: null,
      effectiveActivityAt,
      scheduledOfflineAt: new Date(
        Math.max(
          effectiveActivityAt.getTime() + policy.inactivityOfflineDays * DAY_MS,
          validOfflineWarnedAt.getTime() + policy.inactivityWarnBeforeDeleteDays * DAY_MS
        )
      ),
      scheduledDeleteAt: null,
    };
  }

  // Inactivity deletion branch for apps already taken offline for inactivity.
  if (
    project.status === "stopped" &&
    lifecycle?.offlineReason === "inactive" &&
    lifecycle.offlineSince
  ) {
    const offlineDays = Math.max(0, elapsedDays(lifecycle.offlineSince, now));
    if (offlineDays < policy.offlineDeleteWarnDays) {
      return {
        action: "none",
        state: "offline_inactive",
        reason: "inactive",
        idleDays: null,
        offlineDays,
        effectiveActivityAt,
        scheduledOfflineAt: lifecycle.offlineSince,
        scheduledDeleteAt: new Date(
          lifecycle.offlineSince.getTime() + policy.offlineDeleteDays * DAY_MS
        ),
      };
    }

    const validDeleteWarnedAt =
      lifecycle.deleteWarnedAt &&
      lifecycle.deleteWarnedAt.getTime() >= lifecycle.offlineSince.getTime()
        ? lifecycle.deleteWarnedAt
        : null;

    if (!validDeleteWarnedAt) {
      const scheduledDeleteAt = new Date(
        Math.max(
          lifecycle.offlineSince.getTime() + policy.offlineDeleteDays * DAY_MS,
          now.getTime() + policy.inactivityWarnBeforeDeleteDays * DAY_MS
        )
      );
      return {
        action: "warn_delete",
        state: "warned_delete",
        reason: "inactive",
        idleDays: null,
        offlineDays,
        effectiveActivityAt,
        scheduledOfflineAt: lifecycle.offlineSince,
        scheduledDeleteAt,
      };
    }

    const warnedElapsed = elapsedDays(validDeleteWarnedAt, now);
    if (
      offlineDays >= policy.offlineDeleteDays &&
      warnedElapsed >= policy.inactivityWarnBeforeDeleteDays
    ) {
      return {
        action: "delete_project",
        state: "due_delete",
        reason: "inactive",
        idleDays: null,
        offlineDays,
        effectiveActivityAt,
        scheduledOfflineAt: lifecycle.offlineSince,
        scheduledDeleteAt: now,
      };
    }

    return {
      action: "none",
      state: "warned_delete",
      reason: "waiting_delete_warning",
      idleDays: null,
      offlineDays,
      effectiveActivityAt,
      scheduledOfflineAt: lifecycle.offlineSince,
      scheduledDeleteAt: new Date(
        Math.max(
          lifecycle.offlineSince.getTime() + policy.offlineDeleteDays * DAY_MS,
          validDeleteWarnedAt.getTime() + policy.inactivityWarnBeforeDeleteDays * DAY_MS
        )
      ),
    };
  }

  return {
    action: "none",
    state: lifecycle?.state ?? "active",
    reason: "not_applicable",
    idleDays: null,
    offlineDays: null,
    effectiveActivityAt,
    scheduledOfflineAt: null,
    scheduledDeleteAt: null,
  };
};

export type SweepProjectCandidate = {
  readonly project: LifecycleProjectInput;
  readonly tenantName: string;
  readonly lastVisitAt: Date | null;
  readonly lastChangeAt: Date | null;
  readonly closure: LifecycleClosureInput | null;
  readonly lifecycle: LifecycleRecordInput | null;
  readonly exempt: boolean;
};

export type ClosingBusinessCandidate = {
  readonly tenantId: number;
  readonly tenantName: string;
  readonly rawTenantName?: string;
  readonly requestedBy: string;
  readonly deleteAt: Date;
  readonly remainingProjects: number;
};

export type LifecycleUpsertPatch = {
  readonly state: ProjectLifecycleState;
  readonly offlineReason?: ProjectOfflineReason | null;
  readonly offlineSince?: Date | null;
  readonly offlineWarnedAt?: Date | null;
  readonly deleteWarnedAt?: Date | null;
  readonly now: Date;
};

export type LifecycleSweepStore = {
  readonly listProjectCandidates: () => Promise<readonly SweepProjectCandidate[]>;
  readonly listClosingBusinessesPastDelete: (
    now: Date
  ) => Promise<readonly ClosingBusinessCandidate[]>;
  readonly findOwners: (tenantId: number) => Promise<readonly EmailRecipient[]>;
  readonly upsertLifecycle: (projectId: number, patch: LifecycleUpsertPatch) => Promise<void>;
  readonly markProjectStopped: (projectId: number) => Promise<void>;
  readonly recordAudit: (entry: {
    readonly actor: Actor;
    readonly action: string;
    readonly targetTenantId?: number | null;
    readonly detail?: string;
  }) => Promise<void>;
};

export type LifecycleActionKind =
  "warn_offline" | "take_offline" | "warn_delete" | "delete_project" | "delete_business";

export type LifecycleAction = {
  readonly action: LifecycleActionKind;
  readonly tenantId: number;
  readonly tenantName: string;
  readonly projectId: number | null;
  readonly projectName: string | null;
  readonly reason: ProjectOfflineReason;
  readonly scheduledAt: Date | null;
};

export type LifecycleSweepError = {
  readonly action: LifecycleActionKind;
  readonly tenantId: number;
  readonly projectId: number | null;
  readonly message: string;
};

export type LifecycleSweepResult = {
  readonly dryRun: boolean;
  readonly evaluatedProjects: number;
  readonly planned: readonly LifecycleAction[];
  readonly executed: readonly LifecycleAction[];
  readonly errors: readonly LifecycleSweepError[];
};

export type LifecycleSweepDeps = {
  readonly email?: Pick<PlatformEmailService, "send">;
  readonly publicUrl?: string;
  readonly stopProject?: (projectId: number) => Promise<void>;
  readonly deleteProject?: (projectId: number) => Promise<void>;
  readonly deleteBusiness?: (input: {
    readonly tenantId: number;
    readonly tenantName: string;
    readonly confirmName: string;
    readonly requestedBy: string;
  }) => Promise<void>;
  readonly workflows?: Pick<WorkflowClient, "start" | "getHandle">;
  readonly taskQueue?: string;
  readonly buildsOff?: boolean;
  readonly dataDir?: string;
  readonly cluster?: Pick<Cluster, "remove">;
  readonly appDatabases?: Pick<AppDatabases, "drop">;
  readonly forgejo?: Partial<Pick<Forgejo, "deleteRepo" | "deleteOrg">>;
  readonly acr?: Partial<Pick<Acr, "deleteImages">>;
  readonly files?: Partial<Pick<FileStore, "removeProject" | "removeTenant">>;
  readonly removeProject?: (project: ClosableProject) => Promise<void>;
};

export type LifecycleSweepOptions = {
  readonly dryRun?: boolean;
  readonly now?: Date;
  readonly policy?: LifecyclePolicy;
  readonly actor?: Actor;
};

const errorMessage = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, 500);

const projectReason = (reason: LifecycleDecisionReason): ProjectOfflineReason =>
  reason === "canceled" ? "canceled" : "inactive";

// Executes (or previews in dry-run mode) one full daily lifecycle sweep against a store.
export const runLifecycleSweepWithStore = async (
  store: LifecycleSweepStore,
  deps: LifecycleSweepDeps,
  options: LifecycleSweepOptions = {}
): Promise<LifecycleSweepResult> => {
  const dryRun = options.dryRun ?? false;
  const now = options.now ?? new Date();
  const policy = options.policy ?? LIFECYCLE_POLICY;
  const actor = options.actor ?? LIFECYCLE_ACTOR;
  const baseUrl = (deps.publicUrl ?? DEFAULT_PUBLIC_URL).replace(/\/+$/, "");

  const candidates = await store.listProjectCandidates();
  const evaluated = candidates.map((candidate) => ({
    candidate,
    decision: evaluateProjectLifecycle({
      project: candidate.project,
      lastVisitAt: candidate.lastVisitAt,
      lastChangeAt: candidate.lastChangeAt,
      closure: candidate.closure,
      lifecycle: candidate.lifecycle,
      exempt: candidate.exempt,
      now,
      policy,
    }),
  }));

  const projectPlans = evaluated.filter(
    (
      entry
    ): entry is {
      readonly candidate: SweepProjectCandidate;
      readonly decision: LifecycleDecision & {
        readonly action: Exclude<LifecycleDecisionAction, "none">;
      };
    } => entry.decision.action !== "none"
  );

  const planned: LifecycleAction[] = projectPlans.map(({ candidate, decision }) => ({
    action: decision.action,
    tenantId: candidate.project.tenantId,
    tenantName: candidate.tenantName,
    projectId: candidate.project.id,
    projectName: candidate.project.name,
    reason: projectReason(decision.reason),
    scheduledAt:
      decision.action === "warn_offline"
        ? decision.scheduledOfflineAt
        : decision.action === "warn_delete"
          ? decision.scheduledDeleteAt
          : now,
  }));

  // Also include closing businesses that are already at 0 projects (or will reach 0 after deletions).
  const closingBusinesses = await store.listClosingBusinessesPastDelete(now);
  const deletedPerTenant = new Map<number, number>();
  for (const plan of planned) {
    if (plan.action === "delete_project") {
      deletedPerTenant.set(plan.tenantId, (deletedPerTenant.get(plan.tenantId) ?? 0) + 1);
    }
  }
  for (const business of closingBusinesses) {
    const remainingAfterDeletes =
      business.remainingProjects - (deletedPerTenant.get(business.tenantId) ?? 0);
    if (remainingAfterDeletes <= 0) {
      planned.push({
        action: "delete_business",
        tenantId: business.tenantId,
        tenantName: business.tenantName,
        projectId: null,
        projectName: null,
        reason: "canceled",
        scheduledAt: business.deleteAt,
      });
    }
  }

  if (dryRun) {
    return {
      dryRun: true,
      evaluatedProjects: candidates.length,
      planned,
      executed: [],
      errors: [],
    };
  }

  const executed: LifecycleAction[] = [];
  const errors: LifecycleSweepError[] = [];

  for (const { candidate, decision } of projectPlans) {
    const { project, tenantName } = candidate;
    const reason = projectReason(decision.reason);
    const appUrl = `${baseUrl}/projects/${project.id}`;
    const actionItem: LifecycleAction = {
      action: decision.action,
      tenantId: project.tenantId,
      tenantName,
      projectId: project.id,
      projectName: project.name,
      reason,
      scheduledAt:
        decision.action === "warn_offline"
          ? decision.scheduledOfflineAt
          : decision.action === "warn_delete"
            ? decision.scheduledDeleteAt
            : now,
    };

    if (decision.action === "warn_offline" || decision.action === "warn_delete") {
      if (!deps.email) {
        errors.push({
          action: decision.action,
          tenantId: project.tenantId,
          projectId: project.id,
          message: "Email service is not configured; skipping warning so app is not changed.",
        });
        continue;
      }
      const owners = await store.findOwners(project.tenantId);
      if (owners.length === 0) {
        errors.push({
          action: decision.action,
          tenantId: project.tenantId,
          projectId: project.id,
          message: "Business has no owners to notify; skipping warning so app is not changed.",
        });
        continue;
      }

      let failedMessage: string | null = null;
      for (const owner of owners) {
        try {
          if (decision.action === "warn_offline") {
            const offlineDate = formatUtcDate(decision.scheduledOfflineAt ?? now);
            const result = await deps.email.send({
              eventKey: `lifecycle:project:${project.id}:warn_offline:${utcDay(decision.effectiveActivityAt)}:${owner.userId}`,
              emailId: "appInactiveWarning",
              to: owner.email,
              userId: owner.userId,
              params: {
                appName: project.name,
                businessName: tenantName,
                offlineDate,
                appUrl,
              },
            });
            if (result.status !== "sent" && result.status !== "duplicate") {
              failedMessage = `Warning email skipped for ${owner.email}`;
            }
          } else {
            const anchor = candidate.lifecycle?.offlineSince ?? candidate.closure?.deleteAt ?? now;
            const deleteDate = formatUtcDate(decision.scheduledDeleteAt ?? now);
            const result = await deps.email.send({
              eventKey: `lifecycle:project:${project.id}:warn_delete:${utcDay(anchor)}:${owner.userId}`,
              emailId: "appDeletionWarning",
              to: owner.email,
              userId: owner.userId,
              params: {
                appName: project.name,
                businessName: tenantName,
                deleteDate,
                appUrl,
              },
            });
            if (result.status !== "sent" && result.status !== "duplicate") {
              failedMessage = `Deletion warning email skipped for ${owner.email}`;
            }
          }
        } catch (error) {
          failedMessage = errorMessage(error);
        }
      }

      // Never record the warning timestamp unless delivery succeeded for every owner.
      if (failedMessage !== null) {
        errors.push({
          action: decision.action,
          tenantId: project.tenantId,
          projectId: project.id,
          message: failedMessage,
        });
        continue;
      }

      if (decision.action === "warn_offline") {
        await store.upsertLifecycle(project.id, {
          state: "warned_offline",
          offlineWarnedAt: now,
          now,
        });
      } else {
        await store.upsertLifecycle(project.id, {
          state: "warned_delete",
          deleteWarnedAt: now,
          now,
        });
      }

      await store.recordAudit({
        actor,
        action: `lifecycle.${decision.action}`,
        targetTenantId: project.tenantId,
        detail: `${project.name} (#${project.id}, ${reason})`,
      });
      executed.push(actionItem);
      continue;
    }

    if (decision.action === "take_offline") {
      try {
        if (deps.stopProject) {
          await deps.stopProject(project.id);
        }
        await store.markProjectStopped(project.id);
        await store.upsertLifecycle(project.id, {
          state: reason === "canceled" ? "offline_canceled" : "offline_inactive",
          offlineReason: reason,
          offlineSince: now,
          now,
        });
        await store.recordAudit({
          actor,
          action: "lifecycle.take_offline",
          targetTenantId: project.tenantId,
          detail: `${project.name} (#${project.id}, ${reason})`,
        });
        executed.push(actionItem);

        if (reason === "inactive" && deps.email) {
          const owners = await store.findOwners(project.tenantId);
          const offlineDate = formatUtcDate(now);
          const deleteDate = formatUtcDate(
            decision.scheduledDeleteAt ??
              new Date(now.getTime() + policy.offlineDeleteDays * DAY_MS)
          );
          for (const owner of owners) {
            await deps.email
              .send({
                eventKey: `lifecycle:project:${project.id}:offline_inactive:${utcDay(now)}:${owner.userId}`,
                emailId: "appOfflineForInactivity",
                to: owner.email,
                userId: owner.userId,
                params: {
                  appName: project.name,
                  businessName: tenantName,
                  offlineDate,
                  deleteDate,
                  appUrl,
                },
              })
              .catch((error: unknown) => {
                errors.push({
                  action: "take_offline",
                  tenantId: project.tenantId,
                  projectId: project.id,
                  message: errorMessage(error),
                });
              });
          }
        }
      } catch (error) {
        errors.push({
          action: "take_offline",
          tenantId: project.tenantId,
          projectId: project.id,
          message: errorMessage(error),
        });
      }
      continue;
    }

    if (decision.action === "delete_project") {
      try {
        if (!deps.deleteProject) {
          throw new Error("deleteProject handler is not configured.");
        }
        await deps.deleteProject(project.id);
        await store.recordAudit({
          actor,
          action: "lifecycle.delete_project",
          targetTenantId: project.tenantId,
          detail: `${project.name} (#${project.id}, ${reason})`,
        });
        executed.push(actionItem);
      } catch (error) {
        errors.push({
          action: "delete_project",
          tenantId: project.tenantId,
          projectId: project.id,
          message: errorMessage(error),
        });
      }
    }
  }

  // Re-check closing businesses past deleteAt: delete any that now have 0 projects left.
  const remainingClosing = await store.listClosingBusinessesPastDelete(now);
  for (const business of remainingClosing) {
    if (business.remainingProjects > 0) continue;
    try {
      if (!deps.deleteBusiness) {
        throw new Error("deleteBusiness handler is not configured.");
      }
      await deps.deleteBusiness({
        tenantId: business.tenantId,
        tenantName: business.tenantName,
        confirmName: business.rawTenantName ?? business.tenantName,
        requestedBy: business.requestedBy,
      });
      await store.recordAudit({
        actor,
        action: "lifecycle.delete_business",
        targetTenantId: null,
        detail: `${business.tenantName} (tenant ${business.tenantId}, canceled)`,
      });
      executed.push({
        action: "delete_business",
        tenantId: business.tenantId,
        tenantName: business.tenantName,
        projectId: null,
        projectName: null,
        reason: "canceled",
        scheduledAt: business.deleteAt,
      });
    } catch (error) {
      errors.push({
        action: "delete_business",
        tenantId: business.tenantId,
        projectId: null,
        message: errorMessage(error),
      });
    }
  }

  return {
    dryRun: false,
    evaluatedProjects: candidates.length,
    planned,
    executed,
    errors,
  };
};

export const createDbLifecycleSweepStore = (db: Db): LifecycleSweepStore => ({
  listProjectCandidates: async () => {
    const trafficSubquery = db
      .select({
        projectId: appTrafficDaily.projectId,
        lastVisitAt: sql<Date | string | null>`max(${appTrafficDaily.lastRequestAt})`.as(
          "last_visit_at"
        ),
      })
      .from(appTrafficDaily)
      .where(eq(appTrafficDaily.copy, "production"))
      .groupBy(appTrafficDaily.projectId)
      .as("project_traffic");

    const changeSubquery = db
      .select({
        projectId: builds.projectId,
        lastChangeAt: sql<
          Date | string | null
        >`max(coalesce(${builds.finishedAt}, ${builds.startedAt}))`.as("last_change_at"),
      })
      .from(builds)
      .where(ne(builds.status, "queued"))
      .groupBy(builds.projectId)
      .as("project_changes");

    const rows = await db
      .select({
        id: projects.id,
        tenantId: projects.tenantId,
        name: projects.name,
        slug: projects.slug,
        status: projects.status,
        createdAt: projects.createdAt,
        tenantName: tenants.name,
        tenantSlug: tenants.slug,
        lastVisitAt: trafficSubquery.lastVisitAt,
        lastChangeAt: changeSubquery.lastChangeAt,
        closureState: businessClosures.state,
        closureRequestedAt: businessClosures.requestedAt,
        closureOfflineAt: businessClosures.offlineAt,
        closureDeleteAt: businessClosures.deleteAt,
        lifecycleState: projectLifecycle.state,
        offlineReason: projectLifecycle.offlineReason,
        offlineSince: projectLifecycle.offlineSince,
        offlineWarnedAt: projectLifecycle.offlineWarnedAt,
        deleteWarnedAt: projectLifecycle.deleteWarnedAt,
        exemptTenantId: businessLifecycleExemptions.tenantId,
      })
      .from(projects)
      .innerJoin(tenants, eq(tenants.id, projects.tenantId))
      .leftJoin(trafficSubquery, eq(trafficSubquery.projectId, projects.id))
      .leftJoin(changeSubquery, eq(changeSubquery.projectId, projects.id))
      .leftJoin(businessClosures, eq(businessClosures.tenantId, projects.tenantId))
      .leftJoin(projectLifecycle, eq(projectLifecycle.projectId, projects.id))
      .leftJoin(
        businessLifecycleExemptions,
        eq(businessLifecycleExemptions.tenantId, projects.tenantId)
      )
      .orderBy(asc(projects.id));

    return rows.map((row) => ({
      project: {
        id: row.id,
        tenantId: row.tenantId,
        name: row.name,
        slug: row.slug,
        status: row.status,
        createdAt: row.createdAt,
      },
      tenantName: row.tenantName.trim() || row.tenantSlug,
      lastVisitAt: toDateOrNull(row.lastVisitAt),
      lastChangeAt: toDateOrNull(row.lastChangeAt),
      closure:
        row.closureState && row.closureRequestedAt && row.closureOfflineAt && row.closureDeleteAt
          ? {
              state: row.closureState,
              requestedAt: row.closureRequestedAt,
              offlineAt: row.closureOfflineAt,
              deleteAt: row.closureDeleteAt,
            }
          : null,
      lifecycle: row.lifecycleState
        ? {
            state: row.lifecycleState,
            offlineReason: row.offlineReason ?? null,
            offlineSince: row.offlineSince ?? null,
            offlineWarnedAt: row.offlineWarnedAt ?? null,
            deleteWarnedAt: row.deleteWarnedAt ?? null,
          }
        : null,
      exempt: row.exemptTenantId !== null,
    }));
  },

  listClosingBusinessesPastDelete: async (now) => {
    const rows = await db
      .select({
        tenantId: businessClosures.tenantId,
        tenantName: tenants.name,
        tenantSlug: tenants.slug,
        requestedBy: businessClosures.requestedBy,
        deleteAt: businessClosures.deleteAt,
        exemptTenantId: businessLifecycleExemptions.tenantId,
        remainingProjects: db.$count(projects, eq(projects.tenantId, businessClosures.tenantId)),
      })
      .from(businessClosures)
      .innerJoin(tenants, eq(tenants.id, businessClosures.tenantId))
      .leftJoin(
        businessLifecycleExemptions,
        eq(businessLifecycleExemptions.tenantId, businessClosures.tenantId)
      )
      .where(and(eq(businessClosures.state, "closing"), lte(businessClosures.deleteAt, now)))
      .orderBy(asc(businessClosures.tenantId));

    return rows
      .filter((row) => row.exemptTenantId === null)
      .map((row) => ({
        tenantId: row.tenantId,
        tenantName: row.tenantName.trim() || row.tenantSlug,
        rawTenantName: row.tenantName,
        requestedBy: row.requestedBy,
        deleteAt: row.deleteAt,
        remainingProjects: row.remainingProjects,
      }));
  },

  findOwners: (tenantId) =>
    db
      .select({ userId: users.id, email: users.email, name: users.name })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.role, "owner")))
      .orderBy(asc(memberships.createdAt), asc(users.email)),

  upsertLifecycle: async (projectId, patch) => {
    const updateSet: {
      state: ProjectLifecycleState;
      updatedAt: Date;
      offlineReason?: ProjectOfflineReason | null;
      offlineSince?: Date | null;
      offlineWarnedAt?: Date | null;
      deleteWarnedAt?: Date | null;
    } = {
      state: patch.state,
      updatedAt: patch.now,
    };
    if (patch.offlineReason !== undefined) updateSet.offlineReason = patch.offlineReason;
    if (patch.offlineSince !== undefined) updateSet.offlineSince = patch.offlineSince;
    if (patch.offlineWarnedAt !== undefined) updateSet.offlineWarnedAt = patch.offlineWarnedAt;
    if (patch.deleteWarnedAt !== undefined) updateSet.deleteWarnedAt = patch.deleteWarnedAt;

    await db
      .insert(projectLifecycle)
      .values({
        projectId,
        state: patch.state,
        offlineReason: patch.offlineReason ?? null,
        offlineSince: patch.offlineSince ?? null,
        offlineWarnedAt: patch.offlineWarnedAt ?? null,
        deleteWarnedAt: patch.deleteWarnedAt ?? null,
        updatedAt: patch.now,
      })
      .onConflictDoUpdate({
        target: projectLifecycle.projectId,
        set: updateSet,
      });
  },

  markProjectStopped: async (projectId) => {
    await db
      .update(projects)
      .set({ status: "stopped", previewUrl: null, stagingUrl: null })
      .where(and(eq(projects.id, projectId), eq(projects.status, "live")));
  },

  recordAudit: async ({ actor, action, targetTenantId, detail }) => {
    await db.insert(adminActions).values({
      adminId: actor.id,
      adminLabel: actor.label,
      action,
      targetTenantId: targetTenantId ?? null,
      detail: detail ?? "",
    });
  },
});

export const runLifecycleSweep = (
  db: Db,
  deps: LifecycleSweepDeps,
  options: LifecycleSweepOptions = {}
): Promise<LifecycleSweepResult> => {
  const stopProject =
    deps.stopProject ??
    (deps.workflows && deps.taskQueue && !deps.buildsOff
      ? async (projectId: number) => {
          await stopProjectService(
            {
              db,
              workflows: deps.workflows!,
              taskQueue: deps.taskQueue!,
              buildsOff: deps.buildsOff,
            },
            projectId
          );
        }
      : undefined);

  const deleteProject =
    deps.deleteProject ??
    (deps.workflows && deps.taskQueue
      ? async (projectId: number) => {
          await deleteProjectService(
            {
              db,
              workflows: deps.workflows!,
              taskQueue: deps.taskQueue!,
              buildsOff: deps.buildsOff,
            },
            projectId
          );
        }
      : undefined);

  const deleteBusiness =
    deps.deleteBusiness ??
    (async (input: {
      readonly tenantId: number;
      readonly tenantName: string;
      readonly confirmName: string;
      readonly requestedBy: string;
    }) => {
      await deleteBusinessEverything(
        db,
        {
          removeProject: deps.removeProject,
          cluster: deps.cluster,
          databases: deps.appDatabases,
          forgejo: deps.forgejo,
          acr: deps.acr,
          files: deps.files,
          dataDir: deps.dataDir,
          email: deps.email,
          publicUrl: deps.publicUrl,
        },
        {
          tenantId: input.tenantId,
          userId: input.requestedBy,
          userEmail: (options.actor ?? LIFECYCLE_ACTOR).label,
          confirmName: input.confirmName,
          now: options.now,
        }
      );
    });

  return runLifecycleSweepWithStore(
    createDbLifecycleSweepStore(db),
    {
      ...deps,
      stopProject,
      deleteProject,
      deleteBusiness,
    },
    options
  );
};

export type BusinessLifecycleExemption = {
  readonly tenantId: number;
  readonly exempt: boolean;
  readonly reason: string | null;
  readonly exemptedBy: string | null;
  readonly createdAt: Date | null;
};

type Audit = (target: AuditTarget) => void;

export const setBusinessLifecycleExemption = async (
  db: Db,
  audit: Audit,
  input: {
    readonly tenantId: number;
    readonly exempt: boolean;
    readonly reason?: string;
    readonly adminId: string;
  }
): Promise<BusinessLifecycleExemption> => {
  const [tenant] = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.id, input.tenantId));
  if (!tenant) throw new NotFoundError(`Business ${input.tenantId} not found`);

  if (input.exempt) {
    const reason = input.reason?.trim() || "Exempted from lifecycle sweeps";
    const now = new Date();
    const [row] = await db
      .insert(businessLifecycleExemptions)
      .values({
        tenantId: input.tenantId,
        reason,
        exemptedBy: input.adminId,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: businessLifecycleExemptions.tenantId,
        set: {
          reason,
          exemptedBy: input.adminId,
          createdAt: now,
        },
      })
      .returning();
    audit({ targetTenantId: input.tenantId, detail: `exempt: ${reason}` });
    return {
      tenantId: input.tenantId,
      exempt: true,
      reason: row.reason,
      exemptedBy: row.exemptedBy,
      createdAt: row.createdAt,
    };
  }

  await db
    .delete(businessLifecycleExemptions)
    .where(eq(businessLifecycleExemptions.tenantId, input.tenantId));
  const detail = input.reason?.trim() ? `unexempt: ${input.reason.trim()}` : "unexempt";
  audit({ targetTenantId: input.tenantId, detail });
  return {
    tenantId: input.tenantId,
    exempt: false,
    reason: null,
    exemptedBy: null,
    createdAt: null,
  };
};

export type LifecycleScheduleCreator = {
  readonly create: (options: {
    scheduleId: string;
    spec: { intervals: { every: "24 hours" }[] };
    action: {
      type: "startWorkflow";
      workflowType: "lifecycleSweepWorkflow";
      taskQueue: string;
    };
  }) => Promise<unknown>;
};

export const ensureLifecycleSchedule = async (
  schedules: LifecycleScheduleCreator,
  taskQueue: string
): Promise<"created" | "exists"> => {
  try {
    await schedules.create({
      scheduleId: LIFECYCLE_SCHEDULE_ID,
      spec: { intervals: [{ every: "24 hours" }] },
      action: {
        type: "startWorkflow",
        workflowType: "lifecycleSweepWorkflow",
        taskQueue,
      },
    });
    return "created";
  } catch (error) {
    if (error instanceof ScheduleAlreadyRunning) return "exists";
    throw error;
  }
};
