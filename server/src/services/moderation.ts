// Acting on a reported app (#278): taking an app offline while keeping its data, telling its
// owner, notifying the reporter without owner details, hearing an appeal, restoring or upholding,
// counting repeat upheld reports against the business, and publishing yearly counts.
import { WorkflowExecutionAlreadyStartedError, type WorkflowClient } from "@temporalio/client";
import { and, desc, eq, gte, inArray, lt } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import {
  appReports,
  appTakedowns,
  builds,
  projects,
  tenants,
  type AppReportReason,
  type AppReportStatus,
  type AppTakedownRow,
  type Project,
  type TakedownStatus,
} from "../db/schema.ts";
import type { restartWorkflow, stopWorkflow } from "../temporal/workflows.ts";
import type { AuditTarget } from "./audit.ts";
import { roleIn, setBusinessState } from "./businesses.ts";
import type { PlatformEmailService } from "./email.ts";
import { ConflictError, ForbiddenError, NotFoundError } from "./errors.ts";
import { findProject } from "./projects.ts";
import { readReviewSources, reopenReviewForAppeal } from "./review.ts";

export const REPEAT_WARNING_THRESHOLD = 2;
export const REPEAT_SUSPENSION_THRESHOLD = 3;

export const REPORT_REASON_LABELS: Readonly<Record<AppReportReason, string>> = {
  copies_my_work: "Copies someone else's work",
  impersonation: "Pretends to be another business",
  harmful: "Harmful or against the rules",
  other: "Against Schmeide's rules",
} as const;

export type RepeatAction = "none" | "warn" | "suspend";

export type ProjectModeration = {
  readonly id: number;
  readonly projectId: number;
  readonly reason: AppReportReason;
  readonly explanation: string;
  readonly status: TakedownStatus;
  readonly takenOfflineAt: Date;
  readonly appealText: string | null;
  readonly appealedAt: Date | null;
  readonly appealOutcome: string | null;
  readonly resolvedAt: Date | null;
  readonly canAppeal: boolean;
  readonly isCopyingDispute: boolean;
};

export type AdminModerationItem = ProjectModeration & {
  readonly tenantId: number;
  readonly tenantName: string;
  readonly projectName: string;
  readonly projectStatus: Project["status"];
  readonly reportId: number | null;
  readonly takenOfflineBy: string;
  readonly resolvedBy: string | null;
  readonly upheld: boolean;
};

export type AnnualReportStats = {
  readonly year: number;
  readonly received: number;
  readonly upheld: number;
  readonly appealed: number;
};

export type ModerationDeps = {
  readonly workflows?: Pick<WorkflowClient, "start" | "getHandle">;
  readonly taskQueue?: string;
  readonly buildsOff?: boolean;
  readonly email?: PlatformEmailService;
  readonly publicUrl?: string;
  readonly dataDir?: string;
  readonly now?: Date;
};

type Audit = (target: AuditTarget) => void;

export const repeatActionForCount = (strikes: number): RepeatAction => {
  if (strikes >= REPEAT_SUSPENSION_THRESHOLD) return "suspend";
  if (strikes >= REPEAT_WARNING_THRESHOLD) return "warn";
  return "none";
};

export const canOwnerAppeal = (takedown: Pick<AppTakedownRow, "status"> | null): boolean =>
  takedown?.status === "offline";

export const isCopyingDispute = (reason: AppReportReason): boolean => reason === "copies_my_work";

export const buildReporterDecisionSummary = (decision: "upheld" | "dismissed"): string =>
  decision === "upheld"
    ? "We upheld the report and took the app offline."
    : "We reviewed the report and took no action to keep the app offline.";

export const takedownOwnerEventKey = (takedownId: number, userId: string): string =>
  `takedown:${takedownId}:owner:${userId}`;

export const takedownReporterEventKey = (
  reportId: number,
  decision: "upheld" | "dismissed"
): string => `report:${reportId}:decision:${decision}`;

export const appealOutcomeEventKey = (
  takedownId: number,
  outcome: "restored" | "upheld",
  userId: string
): string => `takedown:${takedownId}:appeal:${outcome}:${userId}`;

export const repeatWarningEventKey = (tenantId: number, userId: string): string =>
  `tenant:${tenantId}:repeat-warning:${userId}`;

export const repeatSuspensionEventKey = (tenantId: number, userId: string): string =>
  `tenant:${tenantId}:repeat-suspension:${userId}`;

export const formatProjectModeration = (row: AppTakedownRow): ProjectModeration => ({
  id: row.id,
  projectId: row.projectId,
  reason: row.reason,
  explanation: row.explanation,
  status: row.status,
  takenOfflineAt: row.takenOfflineAt,
  appealText: row.appealText,
  appealedAt: row.appealedAt,
  appealOutcome: row.appealOutcome,
  resolvedAt: row.resolvedAt,
  canAppeal: canOwnerAppeal(row),
  isCopyingDispute: isCopyingDispute(row.reason),
});

export const summarizeAnnualReportStats = (
  year: number,
  rows: readonly { readonly status: AppReportStatus; readonly appealedAt: Date | null }[]
): AnnualReportStats => {
  let upheld = 0;
  let appealed = 0;
  for (const row of rows) {
    if (row.status === "upheld" || row.status === "appealed") upheld += 1;
    if (row.status === "appealed" || row.appealedAt !== null) appealed += 1;
  }
  return {
    year,
    received: rows.length,
    upheld,
    appealed,
  };
};

// Counts refused requests and cant_build tier changes recorded in the review queue for one business.
export const countReviewRefusalsForTenant = async (
  dataDir: string | undefined,
  tenantId: number
): Promise<number> => {
  if (!dataDir) return 0;
  const sources = await readReviewSources(dataDir);
  const refusedRequests = sources.requests.filter(
    (entry) => entry.tenantId === tenantId && entry.outcome === "refused"
  ).length;
  const cantBuildTiers = sources.tiers.filter(
    (entry) => entry.tenantId === tenantId && entry.toTier === "cant_build"
  ).length;
  return refusedRequests + cantBuildTiers;
};

const baseUrlOf = (publicUrl?: string): string =>
  (publicUrl ?? "https://schmeide.app").replace(/\/+$/, "") || "https://schmeide.app";

const tenantNameOf = async (db: Db, tenantId: number): Promise<string> => {
  const [tenant] = await db
    .select({ name: tenants.name, slug: tenants.slug })
    .from(tenants)
    .where(eq(tenants.id, tenantId));
  return tenant?.name.trim() || tenant?.slug || "your business";
};

const whatYouCanDoFor = (reason: AppReportReason): string =>
  reason === "copies_my_work"
    ? "Open your app's home page to send a counter-notice or appeal if you have permission to use the material or believe this was a mistake."
    : "Open your app's home page to send an appeal explaining why this was a mistake or how you will resolve the issue.";

// Counts upheld takedowns, unlinked upheld reports, and cant_build/refused requests for a business.
export const countBusinessStrikes = async (
  db: Db,
  tenantId: number,
  dataDir?: string
): Promise<number> => {
  const upheldTakedowns = await db
    .select({ id: appTakedowns.id, reportId: appTakedowns.reportId })
    .from(appTakedowns)
    .where(and(eq(appTakedowns.tenantId, tenantId), eq(appTakedowns.upheld, true)));

  const linkedReportIds = new Set(
    upheldTakedowns
      .map((row) => row.reportId)
      .filter((reportId): reportId is number => reportId !== null)
  );

  const upheldReports = await db
    .select({ id: appReports.id })
    .from(appReports)
    .where(
      and(eq(appReports.tenantId, tenantId), inArray(appReports.status, ["upheld", "appealed"]))
    );

  const unlinkedUpheldReports = upheldReports.filter((row) => !linkedReportIds.has(row.id)).length;
  const reviewRefusals = await countReviewRefusalsForTenant(dataDir, tenantId);
  return upheldTakedowns.length + unlinkedUpheldReports + reviewRefusals;
};

// Warns at 2 upheld items and suspends the business at 3 or more (#278).
export const evaluateBusinessRepeats = async (
  db: Db,
  deps: Pick<ModerationDeps, "email" | "publicUrl" | "dataDir">,
  tenantId: number
): Promise<{ readonly strikes: number; readonly action: RepeatAction }> => {
  const strikes = await countBusinessStrikes(db, tenantId, deps.dataDir);
  const action = repeatActionForCount(strikes);
  if (action === "none") return { strikes, action };

  const baseUrl = baseUrlOf(deps.publicUrl);
  const helpUrl = `${baseUrl}/help`;
  const businessName = await tenantNameOf(db, tenantId);

  if (action === "warn") {
    if (deps.email) {
      const owners = await deps.email.billingRecipients(tenantId);
      for (const owner of owners) {
        await deps.email.send({
          eventKey: repeatWarningEventKey(tenantId, owner.userId),
          emailId: "businessRepeatWarning",
          to: owner.email,
          userId: owner.userId,
          params: {
            businessName,
            upheldCount: strikes,
            suspensionThreshold: REPEAT_SUSPENSION_THRESHOLD,
            helpUrl,
          },
        });
      }
    }
    return { strikes, action };
  }

  const [tenant] = await db
    .select({ state: tenants.state })
    .from(tenants)
    .where(eq(tenants.id, tenantId));

  if (tenant && tenant.state !== "suspended") {
    await setBusinessState(
      db,
      () => undefined,
      {
        id: tenantId,
        reason: `Suspended automatically after ${strikes} upheld reports or policy refusals.`,
      },
      "suspended"
    );
  }

  if (deps.email) {
    const owners = await deps.email.billingRecipients(tenantId);
    for (const owner of owners) {
      await deps.email.send({
        eventKey: repeatSuspensionEventKey(tenantId, owner.userId),
        emailId: "businessSuspendedForReports",
        to: owner.email,
        userId: owner.userId,
        params: {
          businessName,
          upheldCount: strikes,
          helpUrl,
        },
      });
    }
  }

  return { strikes, action };
};

// Takes a reported app offline while keeping its stored data, notifies its owners and the reporter
// (without sharing any owner details), checks repeat thresholds, and audits the action.
export const takeProjectOffline = async (
  db: Db,
  audit: Audit,
  deps: ModerationDeps,
  input: {
    readonly projectId: number;
    readonly reportId?: number;
    readonly reason: AppReportReason;
    readonly explanation: string;
    readonly adminId: string;
  }
): Promise<{
  readonly takedown: ProjectModeration;
  readonly project: Project;
  readonly strikes: number;
  readonly repeatAction: RepeatAction;
}> => {
  const project = await findProject(db, input.projectId);
  if (project.status === "taken_offline") {
    throw new ConflictError("This app is already taken offline by Schmeide.");
  }

  let linkedReport:
    | {
        readonly id: number;
        readonly appUrl: string;
        readonly replyEmail: string;
      }
    | undefined;
  if (input.reportId !== undefined) {
    const [report] = await db
      .select({
        id: appReports.id,
        appUrl: appReports.appUrl,
        replyEmail: appReports.replyEmail,
      })
      .from(appReports)
      .where(eq(appReports.id, input.reportId));
    if (!report) {
      throw new NotFoundError(`Report ${input.reportId} not found`);
    }
    linkedReport = report;
  }

  const now = deps.now ?? new Date();

  if (project.status === "building" && deps.workflows) {
    const [runningBuild] = await db
      .select({ id: builds.id })
      .from(builds)
      .where(and(eq(builds.projectId, project.id), eq(builds.status, "running")))
      .limit(1);
    if (runningBuild) {
      try {
        await deps.workflows.getHandle(`build-${runningBuild.id}`)?.cancel();
      } catch {
        // Best-effort cancellation if the workflow has already ended.
      }
    }
  }

  const [updatedProject] = await db
    .update(projects)
    .set({ status: "taken_offline", previewUrl: null, stagingUrl: null })
    .where(eq(projects.id, project.id))
    .returning();

  if (deps.workflows && !deps.buildsOff) {
    try {
      await deps.workflows.start<typeof stopWorkflow>("stopWorkflow", {
        taskQueue: deps.taskQueue ?? "default",
        workflowId: `stop-${project.id}-${now.getTime()}`,
        args: [project.id],
      });
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    }
  }

  const [takedown] = await db
    .insert(appTakedowns)
    .values({
      projectId: project.id,
      tenantId: project.tenantId,
      reportId: linkedReport?.id ?? null,
      reason: input.reason,
      explanation: input.explanation,
      takenOfflineBy: input.adminId,
      takenOfflineAt: now,
      status: "offline",
      upheld: true,
    })
    .returning();

  const decisionSummary = buildReporterDecisionSummary("upheld");
  if (linkedReport) {
    await db
      .update(appReports)
      .set({
        status: "upheld",
        decisionSummary,
        decidedAt: now,
      })
      .where(eq(appReports.id, linkedReport.id));
  }

  const baseUrl = baseUrlOf(deps.publicUrl);
  const appUrl = `${baseUrl}/projects/${project.id}`;
  const reportUrl = `${baseUrl}/report`;
  const businessName = await tenantNameOf(db, project.tenantId);

  if (deps.email) {
    const owners = await deps.email.billingRecipients(project.tenantId);
    for (const owner of owners) {
      await deps.email.send({
        eventKey: takedownOwnerEventKey(takedown.id, owner.userId),
        emailId: "appTakenOffline",
        to: owner.email,
        userId: owner.userId,
        params: {
          appName: project.name,
          businessName,
          reasonLabel: REPORT_REASON_LABELS[input.reason],
          explanation: input.explanation,
          whatYouCanDo: whatYouCanDoFor(input.reason),
          appUrl,
        },
      });
    }

    if (linkedReport?.replyEmail) {
      const outcome = await deps.email.send({
        eventKey: takedownReporterEventKey(linkedReport.id, "upheld"),
        emailId: "reportDecision",
        to: linkedReport.replyEmail,
        userId: null,
        params: {
          appAddress: linkedReport.appUrl,
          decision: decisionSummary,
          reportUrl,
        },
      });
      if (outcome.status === "sent" || outcome.status === "duplicate") {
        await db
          .update(appReports)
          .set({ reporterNotifiedAt: now })
          .where(eq(appReports.id, linkedReport.id));
      }
    }
  }

  const repeats = await evaluateBusinessRepeats(db, deps, project.tenantId);

  audit({
    targetTenantId: project.tenantId,
    detail: `project #${project.id} (${input.reason}): ${input.explanation}${
      repeats.action === "suspend"
        ? ` [business suspended at ${repeats.strikes} upheld]`
        : repeats.action === "warn"
          ? ` [repeat warning sent at ${repeats.strikes} upheld]`
          : ""
    }`,
  });

  return {
    takedown: formatProjectModeration(takedown),
    project: updatedProject,
    strikes: repeats.strikes,
    repeatAction: repeats.action,
  };
};

// Restores an app taken offline by moderation, keeping its data intact, marking the takedown as
// no longer upheld, and telling the owner.
export const restoreTakenOfflineProject = async (
  db: Db,
  audit: Audit,
  deps: ModerationDeps,
  input: {
    readonly projectId: number;
    readonly outcome: string;
    readonly adminId: string;
  }
): Promise<{ readonly takedown: ProjectModeration; readonly project: Project }> => {
  const project = await findProject(db, input.projectId);
  if (project.status !== "taken_offline") {
    throw new ConflictError("This app is not currently taken offline by Schmeide.");
  }

  const [active] = await db
    .select()
    .from(appTakedowns)
    .where(
      and(
        eq(appTakedowns.projectId, project.id),
        inArray(appTakedowns.status, ["offline", "appealed", "upheld"])
      )
    )
    .orderBy(desc(appTakedowns.takenOfflineAt), desc(appTakedowns.id))
    .limit(1);

  if (!active) {
    throw new ConflictError("This app has no active takedown record to restore.");
  }

  const now = deps.now ?? new Date();
  const [updatedTakedown] = await db
    .update(appTakedowns)
    .set({
      status: "restored",
      upheld: false,
      appealOutcome: input.outcome,
      resolvedBy: input.adminId,
      resolvedAt: now,
    })
    .where(eq(appTakedowns.id, active.id))
    .returning();

  if (active.reportId !== null) {
    await db
      .update(appReports)
      .set({
        status: "dismissed",
        decisionSummary: buildReporterDecisionSummary("dismissed"),
        decidedAt: now,
      })
      .where(eq(appReports.id, active.reportId));
  }

  const [updatedProject] = await db
    .update(projects)
    .set({ status: "stopped" })
    .where(eq(projects.id, project.id))
    .returning();

  const [passed] = await db
    .select({ id: builds.id })
    .from(builds)
    .where(and(eq(builds.projectId, project.id), eq(builds.status, "passed")))
    .limit(1);

  if (passed && deps.workflows && !deps.buildsOff) {
    try {
      await deps.workflows.start<typeof restartWorkflow>("restartWorkflow", {
        taskQueue: deps.taskQueue ?? "default",
        workflowId: `start-${project.id}-${now.getTime()}`,
        args: [project.id],
      });
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    }
  }

  const baseUrl = baseUrlOf(deps.publicUrl);
  const appUrl = `${baseUrl}/projects/${project.id}`;

  if (deps.email) {
    const owners = await deps.email.billingRecipients(project.tenantId);
    for (const owner of owners) {
      await deps.email.send({
        eventKey: appealOutcomeEventKey(updatedTakedown.id, "restored", owner.userId),
        emailId: "appealOutcome",
        to: owner.email,
        userId: owner.userId,
        params: {
          appName: project.name,
          decisionLabel: "Restored",
          outcome: input.outcome,
          appUrl,
        },
      });
    }
  }

  audit({
    targetTenantId: project.tenantId,
    detail: `project #${project.id} restored: ${input.outcome}`,
  });

  return { takedown: formatProjectModeration(updatedTakedown), project: updatedProject };
};

// Upholds an owner's appeal, keeping the app taken offline and recording the explanation shown
// to the owner.
export const upholdAppeal = async (
  db: Db,
  audit: Audit,
  deps: ModerationDeps,
  input: {
    readonly projectId: number;
    readonly outcome: string;
    readonly adminId: string;
  }
): Promise<{ readonly takedown: ProjectModeration; readonly project: Project }> => {
  const project = await findProject(db, input.projectId);
  if (project.status !== "taken_offline") {
    throw new ConflictError("This app is not currently taken offline by Schmeide.");
  }

  const [appealed] = await db
    .select()
    .from(appTakedowns)
    .where(and(eq(appTakedowns.projectId, project.id), eq(appTakedowns.status, "appealed")))
    .orderBy(desc(appTakedowns.takenOfflineAt), desc(appTakedowns.id))
    .limit(1);

  if (!appealed) {
    throw new ConflictError("This app does not have an open appeal to uphold.");
  }

  const now = deps.now ?? new Date();
  const [updatedTakedown] = await db
    .update(appTakedowns)
    .set({
      status: "upheld",
      upheld: true,
      appealOutcome: input.outcome,
      resolvedBy: input.adminId,
      resolvedAt: now,
    })
    .where(eq(appTakedowns.id, appealed.id))
    .returning();

  if (appealed.reportId !== null) {
    await db
      .update(appReports)
      .set({ status: "upheld", decidedAt: now })
      .where(eq(appReports.id, appealed.reportId));
  }

  const baseUrl = baseUrlOf(deps.publicUrl);
  const appUrl = `${baseUrl}/projects/${project.id}`;

  if (deps.email) {
    const owners = await deps.email.billingRecipients(project.tenantId);
    for (const owner of owners) {
      await deps.email.send({
        eventKey: appealOutcomeEventKey(updatedTakedown.id, "upheld", owner.userId),
        emailId: "appealOutcome",
        to: owner.email,
        userId: owner.userId,
        params: {
          appName: project.name,
          decisionLabel: "Kept offline",
          outcome: input.outcome,
          appUrl,
        },
      });
    }
  }

  audit({
    targetTenantId: project.tenantId,
    detail: `project #${project.id} appeal upheld: ${input.outcome}`,
  });

  return { takedown: formatProjectModeration(updatedTakedown), project };
};

// Owner-only appeal on a taken-offline app; reopens the item in the admin review queue.
export const submitAppeal = async (
  db: Db,
  deps: Pick<ModerationDeps, "dataDir" | "now">,
  input: {
    readonly projectId: number;
    readonly tenantId: number;
    readonly userId: string;
    readonly appealText: string;
  }
): Promise<ProjectModeration> => {
  const role = await roleIn(db, input.tenantId, input.userId);
  if (role !== "owner") {
    throw new ForbiddenError(
      "Only an owner of this business can appeal a takedown. Ask an owner to send the appeal."
    );
  }

  const project = await findProject(db, input.projectId);
  if (project.status !== "taken_offline") {
    throw new ConflictError("This app is not currently taken offline by Schmeide.");
  }

  const [latest] = await db
    .select()
    .from(appTakedowns)
    .where(eq(appTakedowns.projectId, project.id))
    .orderBy(desc(appTakedowns.takenOfflineAt), desc(appTakedowns.id))
    .limit(1);

  if (!latest || !canOwnerAppeal(latest)) {
    throw new ConflictError("An appeal cannot be sent for this takedown right now.");
  }

  const now = deps.now ?? new Date();
  const [updated] = await db
    .update(appTakedowns)
    .set({
      status: "appealed",
      appealText: input.appealText,
      appealedBy: input.userId,
      appealedAt: now,
    })
    .where(eq(appTakedowns.id, latest.id))
    .returning();

  if (latest.reportId !== null) {
    await db
      .update(appReports)
      .set({ status: "appealed", appealedAt: now })
      .where(eq(appReports.id, latest.reportId));
  }

  if (deps.dataDir) {
    await reopenReviewForAppeal(
      deps.dataDir,
      {
        tenantId: input.tenantId,
        projectId: project.id,
        takedownId: updated.id,
        reason: updated.reason,
        appealText: input.appealText,
      },
      now
    );
  }

  return formatProjectModeration(updated);
};

// Returns the latest moderation record for a project's home view, or null if never taken offline.
export const getProjectModeration = async (
  db: Db,
  projectId: number
): Promise<ProjectModeration | null> => {
  const [row] = await db
    .select()
    .from(appTakedowns)
    .where(eq(appTakedowns.projectId, projectId))
    .orderBy(desc(appTakedowns.takenOfflineAt), desc(appTakedowns.id))
    .limit(1);
  return row ? formatProjectModeration(row) : null;
};

// Admin view: lists moderation takedown records newest first, optionally filtered by business.
export const listModerationTakedowns = async (
  db: Db,
  options: { readonly tenantId?: number } = {}
): Promise<readonly AdminModerationItem[]> => {
  const rows = await db
    .select({
      takedown: appTakedowns,
      projectName: projects.name,
      projectStatus: projects.status,
      tenantName: tenants.name,
      tenantSlug: tenants.slug,
    })
    .from(appTakedowns)
    .innerJoin(projects, eq(projects.id, appTakedowns.projectId))
    .innerJoin(tenants, eq(tenants.id, appTakedowns.tenantId))
    .where(options.tenantId !== undefined ? eq(appTakedowns.tenantId, options.tenantId) : undefined)
    .orderBy(desc(appTakedowns.takenOfflineAt), desc(appTakedowns.id));

  return rows.map(({ takedown, projectName, projectStatus, tenantName, tenantSlug }) => ({
    ...formatProjectModeration(takedown),
    tenantId: takedown.tenantId,
    tenantName: tenantName.trim() || tenantSlug,
    projectName,
    projectStatus,
    reportId: takedown.reportId,
    takenOfflineBy: takedown.takenOfflineBy,
    resolvedBy: takedown.resolvedBy,
    upheld: takedown.upheld,
  }));
};

// Public yearly transparency counts: how many reports arrived, were upheld, and were appealed.
export const getAnnualReportStats = async (
  db: Db,
  year: number = new Date().getUTCFullYear()
): Promise<AnnualReportStats> => {
  const start = new Date(Date.UTC(year, 0, 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(year + 1, 0, 1, 0, 0, 0, 0));
  const rows = await db
    .select({
      status: appReports.status,
      appealedAt: appReports.appealedAt,
    })
    .from(appReports)
    .where(and(gte(appReports.createdAt, start), lt(appReports.createdAt, end)));
  return summarizeAnnualReportStats(year, rows);
};
