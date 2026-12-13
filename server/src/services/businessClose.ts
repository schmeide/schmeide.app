// Owner-initiated business closure (#336): export every app's code and data, schedule offline and
// permanent deletion dates with an undo window, or delete every database and cloud resource now.
import { and, asc, eq, isNull } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import {
  adminActions,
  approvedEmails,
  businessClosures,
  businessExitFeedback,
  invites,
  memberships,
  projects,
  tenants,
  users,
  websiteReads,
  type BusinessClosureState,
  type BusinessExitReason,
  type Project,
} from "../db/schema.ts";
import { appName, databaseName, tenantNamespace } from "../kube/apps.ts";
import type { Cluster } from "../kube/client.ts";
import type { Acr } from "./acr.ts";
import { exportAppDatabaseZip, type AppDbConnector } from "./appData.ts";
import type { AppDatabases } from "./appDatabases.ts";
import { withAudit } from "./audit.ts";
import { exportProjectCode, type CodeArchiveSource } from "./codeExport.ts";
import type { EmailRecipient, PlatformEmailService } from "./email.ts";
import { BadInputError, ConflictError, NotFoundError } from "./errors.ts";
import type { FileStore } from "./fileStore.ts";
import { orgOf, type Forgejo } from "./forgejo.ts";
import { deleteProjectRows, removeProjectFiles } from "./projects.ts";
import { writeZip, type ZipPart } from "./zip.ts";

const DAY_MS = 86_400_000;
export const MIN_OFFLINE_DAYS = 14;
export const EXPORT_WINDOW_DAYS = 30;
const COPIES = ["production", "staging"] as const;
const MAX_SLUG_LENGTH = 64;
const DEFAULT_PUBLIC_URL = "https://schmeide.app";

export type ClosureSchedule = {
  readonly offlineAt: Date;
  readonly deleteAt: Date;
};

// Default closure schedule: live apps stay online until the end of the current UTC calendar month
// (or 14 days from now if less than a day remains), followed by a 30-day export window before
// permanent deletion.
export const computeClosureDates = (now: Date = new Date()): ClosureSchedule => {
  const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0));
  const offlineAt =
    nextMonth.getTime() - now.getTime() < DAY_MS
      ? new Date(now.getTime() + MIN_OFFLINE_DAYS * DAY_MS)
      : nextMonth;
  const deleteAt = new Date(offlineAt.getTime() + EXPORT_WINDOW_DAYS * DAY_MS);
  return { offlineAt, deleteAt };
};

const formatUtcDate = (date: Date): string =>
  new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);

export type BusinessClosureInfo = {
  readonly state: BusinessClosureState;
  readonly requestedBy: string;
  readonly requestedAt: Date;
  readonly offlineAt: Date;
  readonly deleteAt: Date;
  readonly reason: BusinessExitReason | null;
  readonly feedback: string | null;
  readonly lastError: string | null;
  readonly updatedAt: Date;
};

export type BusinessClosureStatus = {
  readonly state: "open" | BusinessClosureState;
  readonly closure: BusinessClosureInfo | null;
  readonly projectCount: number;
  readonly hasLiveApps: boolean;
};

export const getBusinessClosureStatus = async (
  db: Db,
  tenantId: number
): Promise<BusinessClosureStatus> => {
  const [[closure], tenantProjects] = await Promise.all([
    db.select().from(businessClosures).where(eq(businessClosures.tenantId, tenantId)),
    db.select({ status: projects.status }).from(projects).where(eq(projects.tenantId, tenantId)),
  ]);
  return {
    state: closure?.state ?? "open",
    closure: closure
      ? {
          state: closure.state,
          requestedBy: closure.requestedBy,
          requestedAt: closure.requestedAt,
          offlineAt: closure.offlineAt,
          deleteAt: closure.deleteAt,
          reason: closure.reason ?? null,
          feedback: closure.feedback ?? null,
          lastError: closure.lastError ?? null,
          updatedAt: closure.updatedAt,
        }
      : null,
    projectCount: tenantProjects.length,
    hasLiveApps: tenantProjects.some((project) => project.status === "live"),
  };
};

const findOwnersOf = (db: Db, tenantId: number): Promise<readonly EmailRecipient[]> =>
  db
    .select({ userId: users.id, email: users.email, name: users.name })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.tenantId, tenantId), eq(memberships.role, "owner")))
    .orderBy(asc(memberships.createdAt), asc(users.email));

export type BusinessCloseEmailDeps = {
  readonly email?: Pick<PlatformEmailService, "send">;
  readonly publicUrl?: string;
};

export type CloseBusinessInput = {
  readonly tenantId: number;
  readonly userId: string;
  readonly userEmail?: string;
  readonly confirmName: string;
  readonly reason?: BusinessExitReason;
  readonly feedback?: string;
  readonly now?: Date;
};

const assertConfirmNameMatches = (actualName: string, confirmName: string, verb: string): void => {
  if (confirmName.trim() !== actualName.trim()) {
    throw new BadInputError(`Type the exact name of the business to confirm ${verb} it.`);
  }
};

export const closeBusiness = async (
  db: Db,
  deps: BusinessCloseEmailDeps,
  input: CloseBusinessInput
): Promise<BusinessClosureStatus> => {
  const now = input.now ?? new Date();
  const [tenant] = await db
    .select({ id: tenants.id, name: tenants.name })
    .from(tenants)
    .where(eq(tenants.id, input.tenantId));
  if (!tenant) throw new NotFoundError(`Business ${input.tenantId} not found`);

  assertConfirmNameMatches(tenant.name, input.confirmName, "closing");

  const [existing] = await db
    .select({ state: businessClosures.state })
    .from(businessClosures)
    .where(eq(businessClosures.tenantId, input.tenantId));
  if (existing?.state === "deleting") {
    throw new ConflictError("This business is already being deleted.");
  }

  const { offlineAt, deleteAt } = computeClosureDates(now);
  const reason = input.reason ?? null;
  const feedback = input.feedback?.trim() || null;

  await withAudit(
    db,
    { id: input.userId, label: input.userEmail ?? input.userId },
    "business.close",
    async (tx, audit) => {
      await tx
        .insert(businessClosures)
        .values({
          tenantId: input.tenantId,
          state: "closing",
          requestedBy: input.userId,
          requestedAt: now,
          offlineAt,
          deleteAt,
          reason,
          feedback,
          lastError: null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: businessClosures.tenantId,
          set: {
            state: "closing",
            requestedBy: input.userId,
            requestedAt: now,
            offlineAt,
            deleteAt,
            reason,
            feedback,
            lastError: null,
            updatedAt: now,
          },
        });
      if (reason || feedback) {
        await tx.insert(businessExitFeedback).values({
          tenantId: input.tenantId,
          reason,
          feedback,
          closedImmediately: false,
        });
      }
      audit({
        targetUserId: input.userId,
        targetTenantId: input.tenantId,
        detail: `offline=${offlineAt.toISOString()} delete=${deleteAt.toISOString()}`,
      });
    }
  );

  if (deps.email) {
    const owners = await findOwnersOf(db, input.tenantId);
    const baseUrl = (deps.publicUrl ?? DEFAULT_PUBLIC_URL).replace(/\/+$/, "");
    const stamp = now.toISOString();
    for (const owner of owners) {
      await deps.email
        .send({
          eventKey: `business:${input.tenantId}:closing:${stamp}:${owner.userId}`,
          emailId: "businessClosing",
          to: owner.email,
          userId: owner.userId,
          params: {
            businessName: tenant.name,
            offlineDate: formatUtcDate(offlineAt),
            deleteDate: formatUtcDate(deleteAt),
            businessUrl: `${baseUrl}/business`,
          },
        })
        .catch(() => undefined);
    }
  }

  return getBusinessClosureStatus(db, input.tenantId);
};

export type ReopenBusinessInput = {
  readonly tenantId: number;
  readonly userId: string;
  readonly userEmail?: string;
  readonly now?: Date;
};

export const reopenBusiness = async (
  db: Db,
  deps: BusinessCloseEmailDeps,
  input: ReopenBusinessInput
): Promise<BusinessClosureStatus> => {
  const now = input.now ?? new Date();
  const [[tenant], [closure]] = await Promise.all([
    db
      .select({ id: tenants.id, name: tenants.name })
      .from(tenants)
      .where(eq(tenants.id, input.tenantId)),
    db.select().from(businessClosures).where(eq(businessClosures.tenantId, input.tenantId)),
  ]);
  if (!tenant) throw new NotFoundError(`Business ${input.tenantId} not found`);
  if (!closure) {
    throw new ConflictError("This business is not scheduled to close.");
  }
  if (closure.state !== "closing") {
    throw new ConflictError("This business is already being deleted and cannot be reopened.");
  }
  if (now >= closure.deleteAt) {
    throw new ConflictError(
      "The scheduled deletion date has already passed, so this business cannot be reopened."
    );
  }

  await withAudit(
    db,
    { id: input.userId, label: input.userEmail ?? input.userId },
    "business.reopen",
    async (tx, audit) => {
      await tx.delete(businessClosures).where(eq(businessClosures.tenantId, input.tenantId));
      audit({
        targetUserId: input.userId,
        targetTenantId: input.tenantId,
        detail: tenant.name,
      });
    }
  );

  if (deps.email) {
    const owners = await findOwnersOf(db, input.tenantId);
    const baseUrl = (deps.publicUrl ?? DEFAULT_PUBLIC_URL).replace(/\/+$/, "");
    const stamp = now.toISOString();
    for (const owner of owners) {
      await deps.email
        .send({
          eventKey: `business:${input.tenantId}:reopened:${stamp}:${owner.userId}`,
          emailId: "businessReopened",
          to: owner.email,
          userId: owner.userId,
          params: {
            businessName: tenant.name,
            businessUrl: `${baseUrl}/business`,
          },
        })
        .catch(() => undefined);
    }
  }

  return getBusinessClosureStatus(db, input.tenantId);
};

export type ClosableProject = Pick<Project, "id" | "tenantId" | "slug">;

export type BusinessDeleteDeps = BusinessCloseEmailDeps & {
  readonly removeProject?: (project: ClosableProject) => Promise<void>;
  readonly cluster?: Pick<Cluster, "remove">;
  readonly databases?: Pick<AppDatabases, "drop">;
  readonly forgejo?: Partial<Pick<Forgejo, "deleteRepo" | "deleteOrg">>;
  readonly acr?: Partial<Pick<Acr, "deleteImages">>;
  readonly files?: Partial<Pick<FileStore, "removeProject" | "removeTenant">>;
  readonly dataDir?: string;
};

export type BusinessCloseStore = {
  readonly findTenant: (
    tenantId: number
  ) => Promise<{ readonly id: number; readonly name: string } | null>;
  readonly findOwners: (tenantId: number) => Promise<readonly EmailRecipient[]>;
  readonly listProjects: (tenantId: number) => Promise<readonly ClosableProject[]>;
  readonly markDeleting: (input: {
    readonly tenantId: number;
    readonly userId: string;
    readonly now: Date;
    readonly reason?: BusinessExitReason;
    readonly feedback?: string;
  }) => Promise<void>;
  readonly recordDeleteError: (tenantId: number, message: string, now: Date) => Promise<void>;
  readonly deleteProjectRows: (projectId: number) => Promise<void>;
  readonly removeLocalProjectFiles: (dataDir: string, project: ClosableProject) => Promise<void>;
  readonly deleteTenantAndAudit: (input: {
    readonly tenantId: number;
    readonly tenantName: string;
    readonly userId: string;
    readonly userEmail?: string;
    readonly deletedProjects: number;
  }) => Promise<void>;
};

export type DeleteBusinessInput = {
  readonly tenantId: number;
  readonly userId: string;
  readonly userEmail?: string;
  readonly confirmName: string;
  readonly reason?: BusinessExitReason;
  readonly feedback?: string;
  readonly now?: Date;
};

export type DeleteBusinessResult = {
  readonly deleted: true;
  readonly tenantId: number;
  readonly businessName: string;
  readonly deletedProjects: number;
};

const cleanupProjectCloudResources = async (
  project: ClosableProject,
  deps: BusinessDeleteDeps
): Promise<void> => {
  const ns = encodeURIComponent(tenantNamespace(project.tenantId));
  for (const copy of COPIES) {
    if (deps.cluster) {
      const item = encodeURIComponent(appName(project.id, copy));
      await deps.cluster.remove(`/apis/apps/v1/namespaces/${ns}/deployments/${item}`);
      await deps.cluster.remove(`/api/v1/namespaces/${ns}/services/${item}`);
      await deps.cluster.remove(`/apis/networking.k8s.io/v1/namespaces/${ns}/ingresses/${item}`);
      await deps.cluster.remove(`/api/v1/namespaces/${ns}/secrets/${item}`);
    }
    if (deps.databases) {
      await deps.databases.drop(databaseName(project.id, copy), { role: true });
    }
  }
  if (deps.forgejo?.deleteRepo) {
    await deps.forgejo.deleteRepo(orgOf(project.tenantId), project.slug);
  }
  if (deps.acr?.deleteImages) {
    await deps.acr.deleteImages(project.tenantId, project.slug);
  }
  if (deps.files?.removeProject) {
    await deps.files.removeProject({ tenantId: project.tenantId, projectId: project.id });
  }
};

// Deletes every app, every cloud resource, and the business itself. Marks state "deleting" first
// so any mid-flight cloud failure records lastError and leaves the business retryable instead of
// silently stranding orphans.
export const deleteBusinessEverythingWithStore = async (
  store: BusinessCloseStore,
  deps: BusinessDeleteDeps,
  input: DeleteBusinessInput
): Promise<DeleteBusinessResult> => {
  const now = input.now ?? new Date();
  const tenant = await store.findTenant(input.tenantId);
  if (!tenant) throw new NotFoundError(`Business ${input.tenantId} not found`);

  assertConfirmNameMatches(tenant.name, input.confirmName, "deleting");

  // Snapshot owners before memberships are deleted so we can send the confirmation email.
  const owners = await store.findOwners(input.tenantId);
  const feedback = input.feedback?.trim() || undefined;

  await store.markDeleting({
    tenantId: input.tenantId,
    userId: input.userId,
    now,
    reason: input.reason,
    feedback,
  });

  let deletedProjects = 0;
  try {
    const tenantProjects = await store.listProjects(input.tenantId);
    for (const project of tenantProjects) {
      if (deps.removeProject) {
        await deps.removeProject(project);
      } else {
        await cleanupProjectCloudResources(project, deps);
        if (deps.dataDir) {
          await store.removeLocalProjectFiles(deps.dataDir, project);
        }
      }
      await store.deleteProjectRows(project.id);
      deletedProjects++;
    }

    if (deps.cluster) {
      await deps.cluster.remove(
        `/api/v1/namespaces/${encodeURIComponent(tenantNamespace(input.tenantId))}`
      );
    }
    if (deps.forgejo?.deleteOrg) {
      await deps.forgejo.deleteOrg(orgOf(input.tenantId));
    }
    if (deps.files?.removeTenant) {
      await deps.files.removeTenant(input.tenantId);
    }
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
    await store.recordDeleteError(input.tenantId, message, new Date());
    throw error;
  }

  await store.deleteTenantAndAudit({
    tenantId: input.tenantId,
    tenantName: tenant.name,
    userId: input.userId,
    userEmail: input.userEmail,
    deletedProjects,
  });

  if (deps.email) {
    const baseUrl = (deps.publicUrl ?? DEFAULT_PUBLIC_URL).replace(/\/+$/, "");
    const stamp = now.toISOString();
    for (const owner of owners) {
      await deps.email
        .send({
          eventKey: `business:${input.tenantId}:closed:${stamp}:${owner.userId}`,
          emailId: "businessClosed",
          to: owner.email,
          userId: owner.userId,
          params: {
            businessName: tenant.name,
            helpUrl: `${baseUrl}/help`,
          },
        })
        .catch(() => undefined);
    }
  }

  return {
    deleted: true,
    tenantId: input.tenantId,
    businessName: tenant.name,
    deletedProjects,
  };
};

export const createDbBusinessCloseStore = (db: Db): BusinessCloseStore => ({
  findTenant: async (tenantId) => {
    const [tenant] = await db
      .select({ id: tenants.id, name: tenants.name })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    return tenant ?? null;
  },
  findOwners: (tenantId) => findOwnersOf(db, tenantId),
  listProjects: (tenantId) =>
    db
      .select({ id: projects.id, tenantId: projects.tenantId, slug: projects.slug })
      .from(projects)
      .where(eq(projects.tenantId, tenantId))
      .orderBy(asc(projects.id)),
  markDeleting: async ({ tenantId, userId, now, reason, feedback }) => {
    await db.transaction(async (tx) => {
      await tx
        .insert(businessClosures)
        .values({
          tenantId,
          state: "deleting",
          requestedBy: userId,
          requestedAt: now,
          offlineAt: now,
          deleteAt: now,
          reason: reason ?? null,
          feedback: feedback ?? null,
          lastError: null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: businessClosures.tenantId,
          set: {
            state: "deleting",
            lastError: null,
            updatedAt: now,
            ...(reason !== undefined ? { reason } : {}),
            ...(feedback !== undefined ? { feedback } : {}),
          },
        });
      if (reason || feedback) {
        await tx.insert(businessExitFeedback).values({
          tenantId,
          reason: reason ?? null,
          feedback: feedback ?? null,
          closedImmediately: true,
        });
      }
    });
  },
  recordDeleteError: async (tenantId, message, now) => {
    await db
      .update(businessClosures)
      .set({ lastError: message, updatedAt: now })
      .where(eq(businessClosures.tenantId, tenantId));
  },
  deleteProjectRows: (projectId) => deleteProjectRows(db, projectId),
  removeLocalProjectFiles: (dataDir, project) => removeProjectFiles(db, dataDir, project),
  deleteTenantAndAudit: async ({ tenantId, tenantName, userId, userEmail, deletedProjects }) => {
    await db.transaction(async (tx) => {
      await tx.delete(invites).where(eq(invites.tenantId, tenantId));
      await tx.delete(websiteReads).where(eq(websiteReads.tenantId, tenantId));

      const linkedApprovals = await tx
        .select({ email: approvedEmails.email })
        .from(approvedEmails)
        .where(eq(approvedEmails.tenantId, tenantId));
      for (const { email } of linkedApprovals) {
        const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
        if (user) {
          await tx
            .update(approvedEmails)
            .set({ tenantId: null })
            .where(eq(approvedEmails.email, email));
          continue;
        }
        const [nextInvite] = await tx
          .select({ tenantId: invites.tenantId })
          .from(invites)
          .where(and(eq(invites.email, email), isNull(invites.usedAt)))
          .orderBy(asc(invites.createdAt), asc(invites.id))
          .limit(1);
        if (nextInvite?.tenantId) {
          await tx
            .update(approvedEmails)
            .set({ tenantId: nextInvite.tenantId })
            .where(eq(approvedEmails.email, email));
        } else {
          await tx.delete(approvedEmails).where(eq(approvedEmails.email, email));
        }
      }

      await tx.delete(memberships).where(eq(memberships.tenantId, tenantId));
      await tx.delete(tenants).where(eq(tenants.id, tenantId));
      await tx.insert(adminActions).values({
        adminId: userId,
        adminLabel: userEmail ?? userId,
        action: "business.deleted",
        targetUserId: userId,
        targetTenantId: null,
        detail: `${tenantName} (tenant ${tenantId}, ${deletedProjects} app(s))`,
      });
    });
  },
});

export const deleteBusinessEverything = (
  db: Db,
  deps: BusinessDeleteDeps,
  input: DeleteBusinessInput
): Promise<DeleteBusinessResult> =>
  deleteBusinessEverythingWithStore(createDbBusinessCloseStore(db), deps, input);

export type BusinessExportSource = CodeArchiveSource & {
  readonly appDbConnector?: AppDbConnector;
};

export type BusinessArchive = {
  readonly filename: string;
  readonly bytes: Buffer;
  readonly projectCount: number;
};

export const safeBusinessExportFilename = (name: string): string => {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/, "");
  return `${clean || "business"}-export.zip`;
};

// Packages every app's code archive and database dump (where available) into one zip download.
export const exportBusinessArchive = async (
  db: Db,
  tenantId: number,
  userId: string,
  source: BusinessExportSource
): Promise<BusinessArchive> => {
  const [tenant] = await db
    .select({ id: tenants.id, slug: tenants.slug, name: tenants.name })
    .from(tenants)
    .where(eq(tenants.id, tenantId));
  if (!tenant) throw new NotFoundError(`Business ${tenantId} not found`);

  const tenantProjects = await db
    .select({
      id: projects.id,
      tenantId: projects.tenantId,
      slug: projects.slug,
      name: projects.name,
      status: projects.status,
      webPort: projects.webPort,
      specSections: projects.specSections,
      productionCommit: projects.productionCommit,
      stagingCommit: projects.stagingCommit,
    })
    .from(projects)
    .where(eq(projects.tenantId, tenantId))
    .orderBy(asc(projects.id));

  const exportedAt = new Date().toISOString();
  const parts: ZipPart[] = [];
  const readmeLines: string[] = [
    `${tenant.name || tenant.slug} — Business Export`,
    `Exported at: ${exportedAt}`,
    `Apps included: ${tenantProjects.length}`,
    "",
  ];

  if (tenantProjects.length === 0) {
    readmeLines.push("This business has no apps.");
  }

  for (const project of tenantProjects) {
    readmeLines.push(`App: ${project.name} (${project.slug})`);

    try {
      const code = await exportProjectCode(project, source);
      parts.push({ name: `${project.slug}/code.zip`, data: code.bytes });
      readmeLines.push(`  - ${project.slug}/code.zip (commit ${code.commit})`);
    } catch (error) {
      if (error instanceof NotFoundError) {
        readmeLines.push("  - Code archive: none available yet");
      } else {
        throw error;
      }
    }

    if (source.appDbConnector) {
      try {
        const data = await exportAppDatabaseZip(db, source.appDbConnector, project, userId);
        parts.push({ name: `${project.slug}/data.zip`, data: data.bytes });
        readmeLines.push(
          `  - ${project.slug}/data.zip (${data.tableCount} table(s), ${data.totalRows} row(s))`
        );
      } catch (error) {
        if (error instanceof NotFoundError) {
          readmeLines.push("  - Database export: none available yet");
        } else {
          throw error;
        }
      }
    } else {
      readmeLines.push("  - Database export: no live database connected");
    }
    readmeLines.push("");
  }

  const bytes = writeZip([
    { name: "README.txt", data: Buffer.from(`${readmeLines.join("\n")}\n`, "utf8") },
    ...parts,
  ]);
  return {
    filename: safeBusinessExportFilename(tenant.name || tenant.slug),
    bytes,
    projectCount: tenantProjects.length,
  };
};
