// Security incident records and owner notifications (#279).
// Incident and target rows are append-only so every incident remains auditable even after an
// affected project or business is deleted.
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import type { Db } from "../db/client.ts";
import {
  buildDependencies,
  builds,
  planItems,
  projects,
  securityIncidents,
  securityIncidentTargets,
  tenants,
  type IncidentSelectionCriteria,
  type recordIncidentSchema,
} from "../db/schema.ts";
import type { AuditTarget } from "./audit.ts";
import type { PlatformEmailService } from "./email.ts";
import { BadInputError, ConflictError, NotFoundError } from "./errors.ts";
import type { SpecSections } from "./spec.ts";

export type AffectedProjectMatch = {
  readonly projectId: number;
  readonly projectName: string;
  readonly tenantId: number;
  readonly tenantName: string;
  readonly templateSha: string | null;
  readonly keptData: readonly string[];
};

export type SecurityIncidentTargetSummary = {
  readonly id: number;
  readonly projectId: number | null;
  readonly projectName: string;
  readonly tenantId: number | null;
  readonly keptData: readonly string[];
  readonly notifiedAt: Date | null;
};

export type SecurityIncidentListItem = {
  readonly id: number;
  readonly title: string;
  readonly summary: string;
  readonly startedAt: Date;
  readonly discoveredAt: Date;
  readonly dataAffected: string;
  readonly actionsTaken: string;
  readonly ownerGuidance: string;
  readonly selectionCriteria: IncidentSelectionCriteria;
  readonly recordedBy: string;
  readonly createdAt: Date;
  readonly notifiedAt: Date | null;
  readonly targetCount: number;
  readonly notifiedTargetCount: number;
  readonly tenantCount: number;
  readonly targets: readonly SecurityIncidentTargetSummary[];
};

export type SecurityIncidentNoticeTarget = {
  readonly projectId: number | null;
  readonly projectName: string;
  readonly keptData: readonly string[];
};

export type TenantSecurityNotice = {
  readonly id: number;
  readonly title: string;
  readonly summary: string;
  readonly startedAt: Date;
  readonly discoveredAt: Date;
  readonly notifiedAt: Date;
  readonly dataAffected: string;
  readonly actionsTaken: string;
  readonly ownerGuidance: string;
  readonly affectedApps: readonly SecurityIncidentNoticeTarget[];
};

export type NotifyIncidentResult = {
  readonly incidentId: number;
  readonly notifiedAt: Date;
  readonly tenantsNotified: number;
  readonly emailsSent: number;
  readonly emailsDuplicate: number;
};

export type RecordIncidentInput = z.infer<typeof recordIncidentSchema>;

// Extracts deduplicated "what it keeps" descriptions from structured spec sections and plan items.
export const extractKeptData = (
  specSections: SpecSections | null | undefined,
  planKeeps: readonly string[] = []
): readonly string[] => {
  const seen = new Set<string>();
  const kept: string[] = [];
  const candidates = [...(specSections?.whatItKeeps.map((line) => line.text) ?? []), ...planKeeps];
  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(trimmed);
  }
  return kept;
};

const uniqueSortedIds = (ids: readonly number[] | undefined): readonly number[] | undefined => {
  if (!ids || ids.length === 0) return undefined;
  const unique = [...new Set(ids)].sort((a, b) => a - b);
  return unique.length > 0 ? unique : undefined;
};

export const normalizeSelectionCriteria = (
  criteria: IncidentSelectionCriteria
): IncidentSelectionCriteria => {
  const tenantIds = uniqueSortedIds(criteria.tenantIds);
  const projectIds = uniqueSortedIds(criteria.projectIds);
  const templateSha = criteria.templateSha?.trim() || undefined;
  const packageName = criteria.packageName?.trim() || undefined;
  const packageVersion = packageName ? criteria.packageVersion?.trim() || undefined : undefined;
  return {
    ...(tenantIds ? { tenantIds } : {}),
    ...(projectIds ? { projectIds } : {}),
    ...(templateSha ? { templateSha } : {}),
    ...(packageName ? { packageName } : {}),
    ...(packageVersion ? { packageVersion } : {}),
  };
};

export const hasSelectionCriteria = (criteria: IncidentSelectionCriteria): boolean => {
  const normalized = normalizeSelectionCriteria(criteria);
  return Boolean(
    (normalized.tenantIds && normalized.tenantIds.length > 0) ||
    (normalized.projectIds && normalized.projectIds.length > 0) ||
    normalized.templateSha ||
    normalized.packageName
  );
};

export const groupTargetsByTenant = <T extends { readonly tenantId: number | null }>(
  targets: readonly T[]
): ReadonlyMap<number, readonly T[]> => {
  const grouped = new Map<number, T[]>();
  for (const target of targets) {
    if (target.tenantId === null) continue;
    const existing = grouped.get(target.tenantId);
    if (existing) {
      existing.push(target);
    } else {
      grouped.set(target.tenantId, [target]);
    }
  }
  return grouped;
};

export const formatAffectedAppsSummary = (
  targets: readonly Pick<SecurityIncidentNoticeTarget, "projectName" | "keptData">[]
): string =>
  targets
    .map((target) =>
      target.keptData.length > 0
        ? `${target.projectName} (keeps: ${target.keptData.join(", ")})`
        : target.projectName
    )
    .join("; ");

export const incidentEmailEventKey = (
  incidentId: number,
  tenantId: number,
  userId: string
): string => `incident:${incidentId}:tenant:${tenantId}:owner:${userId}`;

type NoticeRow = {
  readonly incident: {
    readonly id: number;
    readonly title: string;
    readonly summary: string;
    readonly startedAt: Date;
    readonly discoveredAt: Date;
    readonly notifiedAt: Date | null;
    readonly dataAffected: string;
    readonly actionsTaken: string;
    readonly ownerGuidance: string;
  };
  readonly target: SecurityIncidentNoticeTarget & {
    readonly tenantId: number | null;
    readonly notifiedAt: Date | null;
  };
};

// Pure tenant-isolation filter: returns only notified incidents and only targets belonging to
// `tenantId`, preserving the input order.
export const buildTenantSecurityNotices = (
  rows: readonly NoticeRow[],
  tenantId: number
): readonly TenantSecurityNotice[] => {
  const byIncident = new Map<
    number,
    {
      readonly notice: Omit<TenantSecurityNotice, "affectedApps">;
      readonly apps: SecurityIncidentNoticeTarget[];
    }
  >();

  for (const row of rows) {
    if (row.incident.notifiedAt === null) continue;
    if (row.target.tenantId !== tenantId) continue;
    if (row.target.notifiedAt === null) continue;

    const app: SecurityIncidentNoticeTarget = {
      projectId: row.target.projectId,
      projectName: row.target.projectName,
      keptData: row.target.keptData,
    };
    const existing = byIncident.get(row.incident.id);
    if (existing) {
      existing.apps.push(app);
    } else {
      byIncident.set(row.incident.id, {
        notice: {
          id: row.incident.id,
          title: row.incident.title,
          summary: row.incident.summary,
          startedAt: row.incident.startedAt,
          discoveredAt: row.incident.discoveredAt,
          notifiedAt: row.incident.notifiedAt,
          dataAffected: row.incident.dataAffected,
          actionsTaken: row.incident.actionsTaken,
          ownerGuidance: row.incident.ownerGuidance,
        },
        apps: [app],
      });
    }
  }

  return [...byIncident.values()].map(({ notice, apps }) => ({
    ...notice,
    affectedApps: apps,
  }));
};

// Finds projects matching all provided criteria (business ids, project ids, template SHA, and/or
// a package and optional version recorded on the project's live build).
export const findAffectedProjects = async (
  db: Db,
  criteria: IncidentSelectionCriteria
): Promise<readonly AffectedProjectMatch[]> => {
  const normalized = normalizeSelectionCriteria(criteria);
  if (!hasSelectionCriteria(normalized)) return [];

  const conditions: SQL[] = [];
  if (normalized.tenantIds) {
    conditions.push(inArray(projects.tenantId, [...normalized.tenantIds]));
  }
  if (normalized.projectIds) {
    conditions.push(inArray(projects.id, [...normalized.projectIds]));
  }
  if (normalized.templateSha) {
    conditions.push(eq(projects.templateSha, normalized.templateSha));
  }
  if (normalized.packageName) {
    const versionClause = normalized.packageVersion
      ? sql` and bd.version = ${normalized.packageVersion}`
      : sql``;
    conditions.push(sql`exists (
      select 1
      from ${builds} b
      inner join ${buildDependencies} bd on bd.build_id = b.id
      where b.project_id = ${projects.id}
        and b.status = 'passed'
        and bd.name = ${normalized.packageName}${versionClause}
        and (
          (${projects.productionCommit} is not null and b.commit = ${projects.productionCommit})
          or (
            ${projects.productionCommit} is null
            and b.id = (
              select b2.id
              from ${builds} b2
              where b2.project_id = ${projects.id}
                and b2.status = 'passed'
                and exists (
                  select 1 from ${buildDependencies} bd2 where bd2.build_id = b2.id
                )
              order by b2.id desc
              limit 1
            )
          )
        )
    )`);
  }

  const matched = await db
    .select({
      projectId: projects.id,
      projectName: projects.name,
      tenantId: tenants.id,
      tenantName: tenants.name,
      tenantSlug: tenants.slug,
      templateSha: projects.templateSha,
      specSections: projects.specSections,
    })
    .from(projects)
    .innerJoin(tenants, eq(tenants.id, projects.tenantId))
    .where(and(...conditions))
    .orderBy(asc(tenants.name), asc(projects.name), asc(projects.id));

  if (matched.length === 0) return [];

  const projectIds = matched.map((row) => row.projectId);
  const keepRows = await db
    .select({ projectId: planItems.projectId, text: planItems.text })
    .from(planItems)
    .where(and(inArray(planItems.projectId, projectIds), eq(planItems.section, "keeps")))
    .orderBy(asc(planItems.id));

  const keepsByProject = new Map<number, string[]>();
  for (const row of keepRows) {
    const list = keepsByProject.get(row.projectId);
    if (list) {
      list.push(row.text);
    } else {
      keepsByProject.set(row.projectId, [row.text]);
    }
  }

  return matched.map((row) => ({
    projectId: row.projectId,
    projectName: row.projectName,
    tenantId: row.tenantId,
    tenantName: row.tenantName.trim() || row.tenantSlug,
    templateSha: row.templateSha,
    keptData: extractKeptData(row.specSections, keepsByProject.get(row.projectId) ?? []),
  }));
};

const summarizeIncident = (
  incident: typeof securityIncidents.$inferSelect,
  targets: readonly SecurityIncidentTargetSummary[]
): SecurityIncidentListItem => {
  const tenantsTouched = new Set(
    targets.map((target) => target.tenantId).filter((id): id is number => id !== null)
  );
  return {
    id: incident.id,
    title: incident.title,
    summary: incident.summary,
    startedAt: incident.startedAt,
    discoveredAt: incident.discoveredAt,
    dataAffected: incident.dataAffected,
    actionsTaken: incident.actionsTaken,
    ownerGuidance: incident.ownerGuidance,
    selectionCriteria: incident.selectionCriteria,
    recordedBy: incident.recordedBy,
    createdAt: incident.createdAt,
    notifiedAt: incident.notifiedAt,
    targetCount: targets.length,
    notifiedTargetCount: targets.filter((target) => target.notifiedAt !== null).length,
    tenantCount: tenantsTouched.size,
    targets,
  };
};

// Records an incident and snapshots every affected app at incident time.
export const recordSecurityIncident = async (
  db: Db,
  audit: (target: AuditTarget) => void,
  input: RecordIncidentInput,
  recordedBy: string
): Promise<SecurityIncidentListItem> => {
  if (input.discoveredAt.getTime() < input.startedAt.getTime()) {
    throw new BadInputError("Discovered time cannot be earlier than started time.");
  }
  const selection = normalizeSelectionCriteria(input.selection);
  if (!hasSelectionCriteria(selection)) {
    throw new BadInputError(
      "Select at least one business, app, template version, or package before recording."
    );
  }

  const affected = await findAffectedProjects(db, selection);
  if (affected.length === 0) {
    throw new BadInputError("No apps matched those selection criteria.");
  }

  const [incident] = await db
    .insert(securityIncidents)
    .values({
      title: input.title,
      summary: input.summary,
      startedAt: input.startedAt,
      discoveredAt: input.discoveredAt,
      dataAffected: input.dataAffected,
      actionsTaken: input.actionsTaken,
      ownerGuidance: input.ownerGuidance,
      selectionCriteria: selection,
      recordedBy,
    })
    .returning();

  const insertedTargets = await db
    .insert(securityIncidentTargets)
    .values(
      affected.map((match) => ({
        incidentId: incident.id,
        projectId: match.projectId,
        tenantId: match.tenantId,
        projectName: match.projectName,
        keptData: [...match.keptData],
      }))
    )
    .returning();

  const uniqueTenants = new Set(affected.map((match) => match.tenantId));
  audit({
    targetTenantId: uniqueTenants.size === 1 ? [...uniqueTenants][0] : null,
    detail: `incident #${incident.id}: ${incident.title} (${affected.length} apps, ${uniqueTenants.size} businesses)`,
  });

  return summarizeIncident(
    incident,
    insertedTargets.map((target) => ({
      id: target.id,
      projectId: target.projectId,
      projectName: target.projectName,
      tenantId: target.tenantId,
      keptData: target.keptData,
      notifiedAt: target.notifiedAt,
    }))
  );
};

// Sends each affected business's owners one idempotent security email listing only their own
// affected apps, and reveals the dashboard notice for those businesses.
export const notifySecurityIncident = async (
  db: Db,
  audit: (target: AuditTarget) => void,
  emailService: PlatformEmailService | undefined,
  publicUrl: string,
  incidentId: number
): Promise<NotifyIncidentResult> => {
  if (!emailService) {
    throw new ConflictError("Email delivery is not configured on this server.");
  }
  const [incident] = await db
    .select()
    .from(securityIncidents)
    .where(eq(securityIncidents.id, incidentId));
  if (!incident) {
    throw new NotFoundError("That security incident does not exist.");
  }

  const targets = await db
    .select()
    .from(securityIncidentTargets)
    .where(eq(securityIncidentTargets.incidentId, incidentId))
    .orderBy(asc(securityIncidentTargets.id));

  const grouped = groupTargetsByTenant(targets);
  const tenantIds = [...grouped.keys()];
  const tenantRows =
    tenantIds.length > 0
      ? await db
          .select({ id: tenants.id, name: tenants.name, slug: tenants.slug })
          .from(tenants)
          .where(inArray(tenants.id, tenantIds))
      : [];
  const tenantNames = new Map(tenantRows.map((row) => [row.id, row.name.trim() || row.slug]));

  const baseUrl = publicUrl.replace(/\/+$/, "") || "https://schmeide.app";
  const appsUrl = `${baseUrl}/`;

  let tenantsNotified = 0;
  let emailsSent = 0;
  let emailsDuplicate = 0;

  for (const [tenantId, tenantTargets] of grouped.entries()) {
    const owners = await emailService.billingRecipients(tenantId);
    const businessName = tenantNames.get(tenantId) ?? "your business";
    const affectedApps = formatAffectedAppsSummary(tenantTargets);
    let contactedOwner = false;

    for (const owner of owners) {
      const outcome = await emailService.send({
        eventKey: incidentEmailEventKey(incidentId, tenantId, owner.userId),
        emailId: "securityIncident",
        to: owner.email,
        userId: owner.userId,
        params: {
          businessName,
          incidentTitle: incident.title,
          summary: incident.summary,
          affectedApps,
          dataAffected: incident.dataAffected,
          actionsTaken: incident.actionsTaken,
          ownerGuidance: incident.ownerGuidance,
          appsUrl,
        },
      });
      if (outcome.status === "sent") {
        emailsSent += 1;
        contactedOwner = true;
      } else if (outcome.status === "duplicate") {
        emailsDuplicate += 1;
        contactedOwner = true;
      }
    }

    if (contactedOwner) {
      tenantsNotified += 1;
    }
  }

  const now = new Date();
  await db
    .update(securityIncidentTargets)
    .set({ notifiedAt: now })
    .where(
      and(
        eq(securityIncidentTargets.incidentId, incidentId),
        isNull(securityIncidentTargets.notifiedAt)
      )
    );

  const notifiedAt = incident.notifiedAt ?? now;
  if (incident.notifiedAt === null) {
    await db
      .update(securityIncidents)
      .set({ notifiedAt })
      .where(and(eq(securityIncidents.id, incidentId), isNull(securityIncidents.notifiedAt)));
  }

  audit({
    targetTenantId: tenantIds.length === 1 ? tenantIds[0] : null,
    detail: `incident #${incidentId}: notified ${tenantsNotified} businesses (sent=${emailsSent}, duplicate=${emailsDuplicate})`,
  });

  return {
    incidentId,
    notifiedAt,
    tenantsNotified,
    emailsSent,
    emailsDuplicate,
  };
};

// Admin view: every recorded security incident newest first, with target counts and summaries.
export const listSecurityIncidents = async (
  db: Db
): Promise<readonly SecurityIncidentListItem[]> => {
  const incidents = await db
    .select()
    .from(securityIncidents)
    .orderBy(desc(securityIncidents.createdAt), desc(securityIncidents.id));

  if (incidents.length === 0) return [];

  const incidentIds = incidents.map((incident) => incident.id);
  const targets = await db
    .select()
    .from(securityIncidentTargets)
    .where(inArray(securityIncidentTargets.incidentId, incidentIds))
    .orderBy(asc(securityIncidentTargets.id));

  const targetsByIncident = new Map<number, SecurityIncidentTargetSummary[]>();
  for (const target of targets) {
    const summary: SecurityIncidentTargetSummary = {
      id: target.id,
      projectId: target.projectId,
      projectName: target.projectName,
      tenantId: target.tenantId,
      keptData: target.keptData,
      notifiedAt: target.notifiedAt,
    };
    const existing = targetsByIncident.get(target.incidentId);
    if (existing) {
      existing.push(summary);
    } else {
      targetsByIncident.set(target.incidentId, [summary]);
    }
  }

  return incidents.map((incident) =>
    summarizeIncident(incident, targetsByIncident.get(incident.id) ?? [])
  );
};

// Owner/member dashboard view: only notified incidents touching `tenantId`, with only that
// business's own affected apps.
export const listTenantSecurityNotices = async (
  db: Db,
  tenantId: number
): Promise<readonly TenantSecurityNotice[]> => {
  const rows = await db
    .select({
      incident: {
        id: securityIncidents.id,
        title: securityIncidents.title,
        summary: securityIncidents.summary,
        startedAt: securityIncidents.startedAt,
        discoveredAt: securityIncidents.discoveredAt,
        notifiedAt: securityIncidents.notifiedAt,
        dataAffected: securityIncidents.dataAffected,
        actionsTaken: securityIncidents.actionsTaken,
        ownerGuidance: securityIncidents.ownerGuidance,
      },
      target: {
        tenantId: securityIncidentTargets.tenantId,
        projectId: securityIncidentTargets.projectId,
        projectName: securityIncidentTargets.projectName,
        keptData: securityIncidentTargets.keptData,
        notifiedAt: securityIncidentTargets.notifiedAt,
      },
    })
    .from(securityIncidentTargets)
    .innerJoin(securityIncidents, eq(securityIncidents.id, securityIncidentTargets.incidentId))
    .where(
      and(
        eq(securityIncidentTargets.tenantId, tenantId),
        isNotNull(securityIncidentTargets.notifiedAt),
        isNotNull(securityIncidents.notifiedAt)
      )
    )
    .orderBy(
      desc(securityIncidents.notifiedAt),
      desc(securityIncidents.id),
      asc(securityIncidentTargets.id)
    );

  return buildTenantSecurityNotices(rows, tenantId);
};
