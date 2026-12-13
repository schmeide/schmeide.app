// Detects and safely cleans up cloud resources that no longer belong to any live business or
// project (#337). Every resource name is strictly validated against Schmeide's naming patterns so
// shared infrastructure is never listed or touched. All kinds start report-only; deletion requires
// an admin toggle, at least 2 reconcile runs, and a 7-day grace period, with every deletion audited.
import { ScheduleAlreadyRunning } from "@temporalio/client";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import {
  cloudOrphans,
  ORPHAN_KINDS,
  orphanCleanupConfig,
  projects,
  tenants,
  type OrphanKind,
} from "../db/schema.ts";
import type { Cluster } from "../kube/client.ts";
import type { Acr } from "./acr.ts";
import type { AppDatabases } from "./appDatabases.ts";
import { withAudit, type Actor, type AuditTarget } from "./audit.ts";
import type { FileStore } from "./fileStore.ts";
import type { Forgejo } from "./forgejo.ts";
import type { Copy } from "./resources.ts";

const DAY_MS = 86_400_000;

export const ORPHAN_GRACE_DAYS = 7;
export const ORPHAN_MIN_RUNS = 2;
export const ORPHAN_RECONCILE_SCHEDULE_ID = "schmeide-reconcile-orphans";
export const ORPHAN_ACTOR: Actor = { id: null, label: "orphan-cleanup" };

export const ESTIMATED_MONTHLY_USD: Readonly<Record<OrphanKind, number>> = {
  kube_namespace: 0,
  kube_app: 4,
  app_database: 1,
  forgejo_repo: 0.1,
  acr_repo: 0.5,
  file_prefix: 0.25,
};

// Delete child app resources before their namespace so per-app cleanup is recorded cleanly.
const DELETE_ORDER: readonly OrphanKind[] = [
  "kube_app",
  "kube_namespace",
  "app_database",
  "forgejo_repo",
  "acr_repo",
  "file_prefix",
];

const TENANT_NS_PATTERN = /^tenant-([1-9]\d*)$/;
const APP_RESOURCE_PATTERN = /^app-([1-9]\d*)(-staging)?$/;
const APP_DATABASE_PATTERN = /^app_([1-9]\d*)(_staging)?$/;
const FORGEJO_ORG_PATTERN = /^t([1-9]\d*)$/;
const ACR_REPO_PATTERN = /^apps\/t([1-9]\d*)\/([^/]+)\/(?:web|api)$/;
const FILE_PREFIX_PATTERN = /^files\/([1-9]\d*)\/([1-9]\d*)$/;

const isSafeSegment = (segment: string): boolean =>
  segment.length > 0 && segment !== "." && segment !== ".." && !segment.includes("/");

export const parseTenantNamespace = (name: string): number | null => {
  const match = TENANT_NS_PATTERN.exec(name);
  return match ? Number(match[1]) : null;
};

export const parseAppResourceName = (
  name: string
): { readonly projectId: number; readonly copy: Copy } | null => {
  const match = APP_RESOURCE_PATTERN.exec(name);
  if (!match) return null;
  return { projectId: Number(match[1]), copy: match[2] ? "staging" : "production" };
};

export const parseAppDatabaseName = (
  name: string
): { readonly projectId: number; readonly staging: boolean } | null => {
  const match = APP_DATABASE_PATTERN.exec(name);
  if (!match) return null;
  return { projectId: Number(match[1]), staging: Boolean(match[2]) };
};

export const parseForgejoRepo = (
  org: string,
  repo: string
): { readonly tenantId: number; readonly slug: string } | null => {
  const match = FORGEJO_ORG_PATTERN.exec(org);
  if (!match || !isSafeSegment(repo)) return null;
  return { tenantId: Number(match[1]), slug: repo };
};

export const parseAcrRepo = (
  repo: string
): { readonly tenantId: number; readonly slug: string } | null => {
  const match = ACR_REPO_PATTERN.exec(repo);
  if (!match || !isSafeSegment(match[2])) return null;
  return { tenantId: Number(match[1]), slug: match[2] };
};

export const parseFilePrefix = (
  prefix: string
): { readonly tenantId: number; readonly projectId: number } | null => {
  const match = FILE_PREFIX_PATTERN.exec(prefix);
  if (!match) return null;
  return { tenantId: Number(match[1]), projectId: Number(match[2]) };
};

export const ageInDays = (firstSeenAt: Date, now: Date): number =>
  Math.max(0, Math.floor((now.getTime() - firstSeenAt.getTime()) / DAY_MS));

export const isEligibleForDeletion = (
  orphan: {
    readonly firstSeenAt: Date;
    readonly seenCount: number;
    readonly deletedAt: Date | null;
  },
  now: Date,
  deleteEnabled: boolean
): boolean =>
  deleteEnabled &&
  orphan.deletedAt === null &&
  orphan.seenCount >= ORPHAN_MIN_RUNS &&
  now.getTime() - orphan.firstSeenAt.getTime() >= ORPHAN_GRACE_DAYS * DAY_MS;

export type ForgejoRepoRef = { readonly org: string; readonly repo: string };

export type CloudInventory = {
  readonly kube?: {
    readonly listNamespaces: () => Promise<readonly string[]>;
    readonly deleteNamespace: (namespace: string) => Promise<void>;
    readonly listAppResources: (namespace: string) => Promise<readonly string[]>;
    readonly deleteAppResources: (namespace: string, name: string) => Promise<void>;
  };
  readonly databases?: {
    readonly list: () => Promise<readonly string[]>;
    readonly drop: (name: string) => Promise<void>;
  };
  readonly forgejo?: {
    readonly listRepos: () => Promise<readonly ForgejoRepoRef[]>;
    readonly deleteRepo: (org: string, repo: string) => Promise<void>;
  };
  readonly acr?: {
    readonly listRepos: () => Promise<readonly string[]>;
    readonly deleteRepo: (repo: string) => Promise<void>;
  };
  readonly files?: {
    readonly listPrefixes: () => Promise<readonly string[]>;
    readonly deletePrefix: (tenantId: number, projectId: number) => Promise<void>;
  };
};

export type CloudInventoryDeps = {
  readonly cluster?: Pick<Cluster, "list" | "remove">;
  readonly databases?: Pick<AppDatabases, "list" | "drop">;
  readonly forgejo?: Pick<Forgejo, "listRepos" | "deleteRepo">;
  readonly acr?: Partial<Pick<Acr, "listRepos" | "deleteRepo">>;
  readonly files?: Pick<FileStore, "listPrefixes" | "removeProject">;
};

export const createCloudInventory = (deps: CloudInventoryDeps): CloudInventory => {
  const { cluster, databases, forgejo, acr, files } = deps;
  const encode = encodeURIComponent;
  return {
    ...(cluster && {
      kube: {
        listNamespaces: async () =>
          (await cluster.list("/api/v1/namespaces")).map((meta) => meta.name),
        deleteNamespace: async (namespace) => {
          if (parseTenantNamespace(namespace) === null) return;
          await cluster.remove(`/api/v1/namespaces/${encode(namespace)}`);
        },
        listAppResources: async (namespace) => {
          if (parseTenantNamespace(namespace) === null) return [];
          const ns = encode(namespace);
          const [deployments, services, ingresses, secrets] = await Promise.all([
            cluster.list(`/apis/apps/v1/namespaces/${ns}/deployments`),
            cluster.list(`/api/v1/namespaces/${ns}/services`),
            cluster.list(`/apis/networking.k8s.io/v1/namespaces/${ns}/ingresses`),
            cluster.list(`/api/v1/namespaces/${ns}/secrets`),
          ]);
          return [
            ...new Set(
              [...deployments, ...services, ...ingresses, ...secrets].map((meta) => meta.name)
            ),
          ];
        },
        deleteAppResources: async (namespace, name) => {
          if (parseTenantNamespace(namespace) === null || parseAppResourceName(name) === null)
            return;
          const ns = encode(namespace);
          const item = encode(name);
          await Promise.all([
            cluster.remove(`/apis/apps/v1/namespaces/${ns}/deployments/${item}`),
            cluster.remove(`/api/v1/namespaces/${ns}/services/${item}`),
            cluster.remove(`/apis/networking.k8s.io/v1/namespaces/${ns}/ingresses/${item}`),
            cluster.remove(`/api/v1/namespaces/${ns}/secrets/${item}`),
          ]);
        },
      },
    }),
    ...(databases && {
      databases: {
        list: () => databases.list(),
        drop: async (name) => {
          if (parseAppDatabaseName(name) === null) return;
          await databases.drop(name, { role: true });
        },
      },
    }),
    ...(forgejo && {
      forgejo: {
        listRepos: () => forgejo.listRepos(),
        deleteRepo: async (org, repo) => {
          if (parseForgejoRepo(org, repo) === null) return;
          await forgejo.deleteRepo(org, repo);
        },
      },
    }),
    ...(acr?.listRepos &&
      acr.deleteRepo && {
        acr: {
          listRepos: () => acr.listRepos!(),
          deleteRepo: async (repo) => {
            if (parseAcrRepo(repo) === null) return;
            await acr.deleteRepo!(repo);
          },
        },
      }),
    ...(files?.listPrefixes && {
      files: {
        listPrefixes: () => files.listPrefixes!(),
        deletePrefix: (tenantId, projectId) => files.removeProject({ tenantId, projectId }),
      },
    }),
  };
};

export type LiveOwnership = {
  readonly tenantIds: ReadonlySet<number>;
  readonly projects: readonly {
    readonly id: number;
    readonly tenantId: number;
    readonly slug: string;
  }[];
};

export type OrphanRecord = {
  readonly id: number;
  readonly kind: OrphanKind;
  readonly identifier: string;
  readonly estimatedMonthlyUsd: number;
  readonly firstSeenAt: Date;
  readonly lastSeenAt: Date;
  readonly seenCount: number;
  readonly deletedAt: Date | null;
};

export type OrphanStore = {
  readonly loadLive: () => Promise<LiveOwnership>;
  readonly loadOrphansByKinds: (kinds: readonly OrphanKind[]) => Promise<readonly OrphanRecord[]>;
  readonly upsertOrphan: (input: {
    readonly kind: OrphanKind;
    readonly identifier: string;
    readonly estimatedMonthlyUsd: number;
    readonly now: Date;
  }) => Promise<OrphanRecord>;
  readonly removeStaleUnresolved: (ids: readonly number[]) => Promise<void>;
  readonly loadDeleteEnabledKinds: () => Promise<ReadonlySet<OrphanKind>>;
  readonly markDeletedWithAudit: (
    id: number,
    now: Date,
    actor: Actor,
    detail: string
  ) => Promise<void>;
};

export type ReconcileOptions = {
  readonly now?: Date;
  readonly deleteEnabledKinds?: ReadonlySet<OrphanKind>;
  readonly actor?: Actor;
};

export type ReconcileResult = {
  readonly scannedKinds: readonly OrphanKind[];
  readonly activeCount: number;
  readonly deletedCount: number;
  readonly deleted: readonly { readonly kind: OrphanKind; readonly identifier: string }[];
};

const orphanKey = (kind: OrphanKind, identifier: string): string => `${kind}:${identifier}`;

const deleteFromProvider = async (
  inventory: CloudInventory,
  kind: OrphanKind,
  identifier: string
): Promise<boolean> => {
  switch (kind) {
    case "kube_namespace": {
      if (!inventory.kube || parseTenantNamespace(identifier) === null) return false;
      await inventory.kube.deleteNamespace(identifier);
      return true;
    }
    case "kube_app": {
      const slash = identifier.indexOf("/");
      if (!inventory.kube || slash <= 0) return false;
      const namespace = identifier.slice(0, slash);
      const name = identifier.slice(slash + 1);
      if (parseTenantNamespace(namespace) === null || parseAppResourceName(name) === null)
        return false;
      await inventory.kube.deleteAppResources(namespace, name);
      return true;
    }
    case "app_database": {
      if (!inventory.databases || parseAppDatabaseName(identifier) === null) return false;
      await inventory.databases.drop(identifier);
      return true;
    }
    case "forgejo_repo": {
      const slash = identifier.indexOf("/");
      if (!inventory.forgejo || slash <= 0) return false;
      const org = identifier.slice(0, slash);
      const repo = identifier.slice(slash + 1);
      if (parseForgejoRepo(org, repo) === null) return false;
      await inventory.forgejo.deleteRepo(org, repo);
      return true;
    }
    case "acr_repo": {
      if (!inventory.acr || parseAcrRepo(identifier) === null) return false;
      await inventory.acr.deleteRepo(identifier);
      return true;
    }
    case "file_prefix": {
      const parsed = parseFilePrefix(identifier);
      if (!inventory.files || !parsed) return false;
      await inventory.files.deletePrefix(parsed.tenantId, parsed.projectId);
      return true;
    }
  }
};

export const reconcileOrphansWithStore = async (
  store: OrphanStore,
  inventory: CloudInventory,
  options: ReconcileOptions = {}
): Promise<ReconcileResult> => {
  const now = options.now ?? new Date();
  const actor = options.actor ?? ORPHAN_ACTOR;
  const live = await store.loadLive();
  const liveProjectsById = new Map(live.projects.map((project) => [project.id, project]));
  const liveProjectSlugs = new Set(
    live.projects.map((project) => `${project.tenantId}/${project.slug}`)
  );

  const scannedKinds: OrphanKind[] = [];
  const discovered: { readonly kind: OrphanKind; readonly identifier: string }[] = [];

  if (inventory.kube) {
    scannedKinds.push("kube_namespace", "kube_app");
    const namespaces = await inventory.kube.listNamespaces();
    const seenApps = new Set<string>();
    for (const namespace of [...new Set(namespaces)]) {
      const tenantId = parseTenantNamespace(namespace);
      if (tenantId === null) continue;
      if (!live.tenantIds.has(tenantId)) {
        discovered.push({ kind: "kube_namespace", identifier: namespace });
      }
      const resources = await inventory.kube.listAppResources(namespace);
      for (const name of [...new Set(resources)]) {
        const parsed = parseAppResourceName(name);
        if (!parsed) continue;
        const owner = liveProjectsById.get(parsed.projectId);
        if (!live.tenantIds.has(tenantId) || !owner || owner.tenantId !== tenantId) {
          const identifier = `${namespace}/${name}`;
          if (!seenApps.has(identifier)) {
            seenApps.add(identifier);
            discovered.push({ kind: "kube_app", identifier });
          }
        }
      }
    }
  }

  if (inventory.databases) {
    scannedKinds.push("app_database");
    const names = await inventory.databases.list();
    for (const name of [...new Set(names)]) {
      const parsed = parseAppDatabaseName(name);
      if (!parsed) continue;
      if (!liveProjectsById.has(parsed.projectId)) {
        discovered.push({ kind: "app_database", identifier: name });
      }
    }
  }

  if (inventory.forgejo) {
    scannedKinds.push("forgejo_repo");
    const repos = await inventory.forgejo.listRepos();
    const seen = new Set<string>();
    for (const { org, repo } of repos) {
      const parsed = parseForgejoRepo(org, repo);
      if (!parsed) continue;
      const slugKey = `${parsed.tenantId}/${parsed.slug}`;
      if (!live.tenantIds.has(parsed.tenantId) || !liveProjectSlugs.has(slugKey)) {
        const identifier = `${org}/${repo}`;
        if (!seen.has(identifier)) {
          seen.add(identifier);
          discovered.push({ kind: "forgejo_repo", identifier });
        }
      }
    }
  }

  if (inventory.acr) {
    scannedKinds.push("acr_repo");
    const repos = await inventory.acr.listRepos();
    for (const repo of [...new Set(repos)]) {
      const parsed = parseAcrRepo(repo);
      if (!parsed) continue;
      const slugKey = `${parsed.tenantId}/${parsed.slug}`;
      if (!live.tenantIds.has(parsed.tenantId) || !liveProjectSlugs.has(slugKey)) {
        discovered.push({ kind: "acr_repo", identifier: repo });
      }
    }
  }

  if (inventory.files) {
    scannedKinds.push("file_prefix");
    const prefixes = await inventory.files.listPrefixes();
    for (const prefix of [...new Set(prefixes)]) {
      const parsed = parseFilePrefix(prefix);
      if (!parsed) continue;
      const owner = liveProjectsById.get(parsed.projectId);
      if (!live.tenantIds.has(parsed.tenantId) || !owner || owner.tenantId !== parsed.tenantId) {
        discovered.push({ kind: "file_prefix", identifier: prefix });
      }
    }
  }

  if (scannedKinds.length === 0) {
    return { scannedKinds: [], activeCount: 0, deletedCount: 0, deleted: [] };
  }

  const existing = await store.loadOrphansByKinds(scannedKinds);
  const discoveredKeys = new Set(discovered.map((item) => orphanKey(item.kind, item.identifier)));
  const staleIds = existing
    .filter(
      (row) => row.deletedAt === null && !discoveredKeys.has(orphanKey(row.kind, row.identifier))
    )
    .map((row) => row.id);
  if (staleIds.length > 0) await store.removeStaleUnresolved(staleIds);

  const activeRows: OrphanRecord[] = [];
  for (const item of discovered) {
    const row = await store.upsertOrphan({
      kind: item.kind,
      identifier: item.identifier,
      estimatedMonthlyUsd: ESTIMATED_MONTHLY_USD[item.kind],
      now,
    });
    activeRows.push(row);
  }

  const enabledKinds = options.deleteEnabledKinds ?? (await store.loadDeleteEnabledKinds());
  const rankOf = (kind: OrphanKind) => DELETE_ORDER.indexOf(kind);
  const ordered = [...activeRows].sort(
    (left, right) =>
      rankOf(left.kind) - rankOf(right.kind) || left.identifier.localeCompare(right.identifier)
  );

  const deleted: { readonly kind: OrphanKind; readonly identifier: string }[] = [];
  for (const orphan of ordered) {
    if (!isEligibleForDeletion(orphan, now, enabledKinds.has(orphan.kind))) continue;
    const removed = await deleteFromProvider(inventory, orphan.kind, orphan.identifier);
    if (!removed) continue;
    await store.markDeletedWithAudit(orphan.id, now, actor, `${orphan.kind} ${orphan.identifier}`);
    deleted.push({ kind: orphan.kind, identifier: orphan.identifier });
  }

  return {
    scannedKinds,
    activeCount: activeRows.length - deleted.length,
    deletedCount: deleted.length,
    deleted,
  };
};

const createDbOrphanStore = (db: Db): OrphanStore => ({
  loadLive: async () => {
    const [tenantRows, projectRows] = await Promise.all([
      db.select({ id: tenants.id }).from(tenants),
      db
        .select({ id: projects.id, tenantId: projects.tenantId, slug: projects.slug })
        .from(projects),
    ]);
    return {
      tenantIds: new Set(tenantRows.map((row) => row.id)),
      projects: projectRows,
    };
  },
  loadOrphansByKinds: (kinds) =>
    db
      .select()
      .from(cloudOrphans)
      .where(inArray(cloudOrphans.kind, [...kinds])),
  upsertOrphan: async ({ kind, identifier, estimatedMonthlyUsd, now }) => {
    const [existing] = await db
      .select()
      .from(cloudOrphans)
      .where(and(eq(cloudOrphans.kind, kind), eq(cloudOrphans.identifier, identifier)));
    if (existing && existing.deletedAt === null) {
      const [updated] = await db
        .update(cloudOrphans)
        .set({
          estimatedMonthlyUsd,
          lastSeenAt: now,
          seenCount: existing.seenCount + 1,
        })
        .where(eq(cloudOrphans.id, existing.id))
        .returning();
      return updated;
    }
    if (existing) {
      // Previously deleted resource reappeared: reset its grace period and run count.
      const [reset] = await db
        .update(cloudOrphans)
        .set({
          estimatedMonthlyUsd,
          firstSeenAt: now,
          lastSeenAt: now,
          seenCount: 1,
          deletedAt: null,
        })
        .where(eq(cloudOrphans.id, existing.id))
        .returning();
      return reset;
    }
    const [inserted] = await db
      .insert(cloudOrphans)
      .values({
        kind,
        identifier,
        estimatedMonthlyUsd,
        firstSeenAt: now,
        lastSeenAt: now,
        seenCount: 1,
        deletedAt: null,
      })
      .returning();
    return inserted;
  },
  removeStaleUnresolved: async (ids) => {
    await db
      .delete(cloudOrphans)
      .where(and(inArray(cloudOrphans.id, [...ids]), isNull(cloudOrphans.deletedAt)));
  },
  loadDeleteEnabledKinds: async () => {
    const rows = await db
      .select({ kind: orphanCleanupConfig.kind })
      .from(orphanCleanupConfig)
      .where(eq(orphanCleanupConfig.deleteEnabled, true));
    return new Set(rows.map((row) => row.kind));
  },
  markDeletedWithAudit: async (id, now, actor, detail) => {
    await withAudit(db, actor, "orphans.delete", async (tx, audit) => {
      await tx.update(cloudOrphans).set({ deletedAt: now }).where(eq(cloudOrphans.id, id));
      audit({ detail });
    });
  },
});

export const reconcileOrphans = (
  db: Db,
  inventory: CloudInventory,
  options: ReconcileOptions = {}
): Promise<ReconcileResult> =>
  reconcileOrphansWithStore(createDbOrphanStore(db), inventory, options);

export const listOrphans = async (db: Db, now: Date = new Date()) => {
  const [rows, configRows] = await Promise.all([
    db
      .select()
      .from(cloudOrphans)
      .where(isNull(cloudOrphans.deletedAt))
      .orderBy(asc(cloudOrphans.firstSeenAt), asc(cloudOrphans.id)),
    db.select().from(orphanCleanupConfig),
  ]);
  const configByKind = new Map(configRows.map((row) => [row.kind, row]));
  const config = ORPHAN_KINDS.map((kind) => {
    const row = configByKind.get(kind);
    return {
      kind,
      deleteEnabled: row?.deleteEnabled ?? false,
      updatedAt: row?.updatedAt ?? null,
    };
  });
  const enabledSet = new Set(
    config.filter((entry) => entry.deleteEnabled).map((entry) => entry.kind)
  );
  const orphans = rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    identifier: row.identifier,
    estimatedMonthlyUsd: row.estimatedMonthlyUsd,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    seenCount: row.seenCount,
    ageDays: ageInDays(row.firstSeenAt, now),
    eligibleForDeletion: isEligibleForDeletion(row, now, enabledSet.has(row.kind)),
  }));
  const totalEstimatedMonthlyUsd =
    Math.round(orphans.reduce((sum, item) => sum + item.estimatedMonthlyUsd, 0) * 100) / 100;
  return {
    orphans,
    totalEstimatedMonthlyUsd,
    config,
    graceDays: ORPHAN_GRACE_DAYS,
    minRuns: ORPHAN_MIN_RUNS,
  };
};

export const setOrphanDeleteEnabled = async (
  db: Db,
  audit: (target: AuditTarget) => void,
  userId: string,
  input: { readonly kind: OrphanKind; readonly enabled: boolean }
) => {
  const now = new Date();
  await db
    .insert(orphanCleanupConfig)
    .values({
      kind: input.kind,
      deleteEnabled: input.enabled,
      updatedBy: userId,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: orphanCleanupConfig.kind,
      set: {
        deleteEnabled: input.enabled,
        updatedBy: userId,
        updatedAt: now,
      },
    });
  audit({ detail: `${input.kind}: ${input.enabled ? "enabled" : "disabled"}` });
  return { kind: input.kind, deleteEnabled: input.enabled };
};

export type ScheduleCreator = {
  readonly create: (options: {
    scheduleId: string;
    spec: { intervals: { every: "24 hours" }[] };
    action: {
      type: "startWorkflow";
      workflowType: "reconcileOrphansWorkflow";
      taskQueue: string;
    };
  }) => Promise<unknown>;
};

export const ensureOrphanReconcileSchedule = async (
  schedules: ScheduleCreator,
  taskQueue: string
): Promise<"created" | "exists"> => {
  try {
    await schedules.create({
      scheduleId: ORPHAN_RECONCILE_SCHEDULE_ID,
      spec: { intervals: [{ every: "24 hours" }] },
      action: {
        type: "startWorkflow",
        workflowType: "reconcileOrphansWorkflow",
        taskQueue,
      },
    });
    return "created";
  } catch (error) {
    if (error instanceof ScheduleAlreadyRunning) return "exists";
    throw error;
  }
};
