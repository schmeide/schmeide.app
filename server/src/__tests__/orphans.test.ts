import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import { adminActions, cloudOrphans, orphanCleanupConfig } from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import { reconcileOrphans, type CloudInventory } from "../services/orphans.ts";
import { createProject } from "../services/projects.ts";
import { aSignedInAdmin, aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const DAY_MS = 86_400_000;

let activeInventory: CloudInventory = {};

const deps: AppContext = {
  db,
  workflows: { start: vi.fn(), getHandle: vi.fn() as never },
  taskQueue: "test",
  interviewer: vi.fn(),
  siteFetcher: vi.fn(),
  websiteReader: vi.fn(),
  files: { put: vi.fn(), get: vi.fn(), remove: vi.fn(), removeProject: vi.fn() },
  reader: vi.fn(),
  resources: {} as never,
  orphanInventory: {
    kube: {
      listNamespaces: () => activeInventory.kube?.listNamespaces() ?? Promise.resolve([]),
      deleteNamespace: (ns) => activeInventory.kube?.deleteNamespace(ns) ?? Promise.resolve(),
      listAppResources: (ns) => activeInventory.kube?.listAppResources(ns) ?? Promise.resolve([]),
      deleteAppResources: (ns, name) =>
        activeInventory.kube?.deleteAppResources(ns, name) ?? Promise.resolve(),
    },
    databases: {
      list: () => activeInventory.databases?.list() ?? Promise.resolve([]),
      drop: (name) => activeInventory.databases?.drop(name) ?? Promise.resolve(),
    },
    forgejo: {
      listRepos: () => activeInventory.forgejo?.listRepos() ?? Promise.resolve([]),
      deleteRepo: (org, repo) =>
        activeInventory.forgejo?.deleteRepo(org, repo) ?? Promise.resolve(),
    },
    acr: {
      listRepos: () => activeInventory.acr?.listRepos() ?? Promise.resolve([]),
      deleteRepo: (repo) => activeInventory.acr?.deleteRepo(repo) ?? Promise.resolve(),
    },
    files: {
      listPrefixes: () => activeInventory.files?.listPrefixes() ?? Promise.resolve([]),
      deletePrefix: (tenantId, projectId) =>
        activeInventory.files?.deletePrefix(tenantId, projectId) ?? Promise.resolve(),
    },
  },
  auth: testAuth(db),
  providers: [],
};
const app = buildApp(deps);
afterAll(() => app.close());

beforeEach(async () => {
  activeInventory = {};
  await db.delete(cloudOrphans);
  await db.delete(orphanCleanupConfig);
});

describe("cloud orphan reconciliation and admin API", () => {
  it("never lists live projects or shared infra, lists orphans on run 1, and deletes only after run 2 + 7 days + kind enabled with audit log", async () => {
    const admin = await aSignedInAdmin(app, deps);
    const owner = await aSignedInPerson(app, deps);
    const liveProject = await createProject(db, {
      name: `Live ${randomUUID().slice(0, 8)}`,
      tenantId: owner.tenantId,
    });

    const ghostTenantId = 999_999;
    const ghostProjectId = 888_888;
    const namespaces = new Set([
      "schmeide-app",
      "traefik",
      `tenant-${owner.tenantId}`,
      `tenant-${ghostTenantId}`,
    ]);
    const appsByNs = new Map<string, Set<string>>([
      [`tenant-${owner.tenantId}`, new Set([`app-${liveProject.id}`, `app-${ghostProjectId}`])],
      [`tenant-${ghostTenantId}`, new Set([`app-${ghostProjectId}-staging`])],
    ]);
    const databases = new Set([
      "postgres",
      "schmeide",
      `app_${liveProject.id}`,
      `app_${ghostProjectId}`,
    ]);
    const forgejoRepos = new Set([
      "schmeide/template",
      `t${owner.tenantId}/${liveProject.slug}`,
      `t${ghostTenantId}/ghost-app`,
    ]);
    const acrRepos = new Set([
      "schmeide-app",
      `apps/t${owner.tenantId}/${liveProject.slug}/web`,
      `apps/t${ghostTenantId}/ghost-app/web`,
    ]);
    const filePrefixes = new Set([
      `files/${owner.tenantId}/${liveProject.id}`,
      `files/${ghostTenantId}/${ghostProjectId}`,
    ]);

    const inventory: CloudInventory = {
      kube: {
        listNamespaces: async () => [...namespaces],
        deleteNamespace: async (ns) => {
          namespaces.delete(ns);
        },
        listAppResources: async (ns) => [...(appsByNs.get(ns) ?? [])],
        deleteAppResources: async (ns, name) => {
          appsByNs.get(ns)?.delete(name);
        },
      },
      databases: {
        list: async () => [...databases],
        drop: async (name) => {
          databases.delete(name);
        },
      },
      forgejo: {
        listRepos: async () =>
          [...forgejoRepos].map((full) => {
            const [org, repo] = full.split("/");
            return { org, repo };
          }),
        deleteRepo: async (org, repo) => {
          forgejoRepos.delete(`${org}/${repo}`);
        },
      },
      acr: {
        listRepos: async () => [...acrRepos],
        deleteRepo: async (repo) => {
          acrRepos.delete(repo);
        },
      },
      files: {
        listPrefixes: async () => [...filePrefixes],
        deletePrefix: async (tenantId, projectId) => {
          filePrefixes.delete(`files/${tenantId}/${projectId}`);
        },
      },
    };
    activeInventory = inventory;

    const day0 = new Date("2026-12-01T00:00:00Z");

    // Run 1: detects only the 7 orphaned resources; deletes nothing.
    const run1 = await reconcileOrphans(db, inventory, { now: day0 });
    expect(run1.deletedCount).toBe(0);
    expect(run1.activeCount).toBe(7);

    const listed1 = await callApi(app, "admin.orphans.list", undefined, admin.cookie);
    expect(listed1.status).toBe(200);
    const listedOrphans = listed1.data.orphans as readonly {
      readonly kind: string;
      readonly identifier: string;
      readonly seenCount: number;
    }[];
    expect(listedOrphans.map((o) => `${o.kind}:${o.identifier}`).sort()).toEqual(
      [
        `acr_repo:apps/t${ghostTenantId}/ghost-app/web`,
        `app_database:app_${ghostProjectId}`,
        `file_prefix:files/${ghostTenantId}/${ghostProjectId}`,
        `forgejo_repo:t${ghostTenantId}/ghost-app`,
        `kube_app:tenant-${ghostTenantId}/app-${ghostProjectId}-staging`,
        `kube_app:tenant-${owner.tenantId}/app-${ghostProjectId}`,
        `kube_namespace:tenant-${ghostTenantId}`,
      ].sort()
    );
    // All kinds default to deleteEnabled = false.
    expect(
      (listed1.data.config as readonly { readonly deleteEnabled: boolean }[]).every(
        (entry) => entry.deleteEnabled === false
      )
    ).toBe(true);

    // Run 2 (day 8, still report-only): seenCount becomes 2, still nothing deleted.
    const run2 = await reconcileOrphans(db, inventory, {
      now: new Date(day0.getTime() + 8 * DAY_MS),
    });
    expect(run2.deletedCount).toBe(0);
    expect(databases.has(`app_${ghostProjectId}`)).toBe(true);

    // Admin enables deletion for app_database via tRPC (audited).
    const toggled = await callApi(
      app,
      "admin.orphans.setDeleteEnabled",
      { kind: "app_database", enabled: true },
      admin.cookie
    );
    expect(toggled.status).toBe(200);
    expect(toggled.data).toEqual({ kind: "app_database", deleteEnabled: true });

    const toggleAudits = await db
      .select()
      .from(adminActions)
      .where(
        and(eq(adminActions.action, "orphans.toggle"), eq(adminActions.adminLabel, admin.email))
      );
    expect(toggleAudits).toHaveLength(1);
    expect(toggleAudits[0].detail).toBe("app_database: enabled");

    // Run 3 (day 9): app_database is now deleted and audited; live DB and other orphan kinds remain.
    const run3 = await reconcileOrphans(db, inventory, {
      now: new Date(day0.getTime() + 9 * DAY_MS),
    });
    expect(run3.deleted).toEqual([{ kind: "app_database", identifier: `app_${ghostProjectId}` }]);
    expect(databases.has(`app_${ghostProjectId}`)).toBe(false);
    expect(databases.has(`app_${liveProject.id}`)).toBe(true);
    expect(databases.has("postgres")).toBe(true);
    expect(namespaces.has(`tenant-${ghostTenantId}`)).toBe(true);

    const deleteAudits = await db
      .select()
      .from(adminActions)
      .where(eq(adminActions.action, "orphans.delete"));
    expect(deleteAudits).toEqual([
      expect.objectContaining({
        action: "orphans.delete",
        detail: `app_database app_${ghostProjectId}`,
      }),
    ]);

    // On-demand admin scan succeeds and leaves an audit entry.
    const scanRes = await callApi(app, "admin.orphans.scan", undefined, admin.cookie);
    expect(scanRes.status).toBe(200);
    expect(scanRes.data.activeCount).toBe(6);

    // Non-admin gets NOT_FOUND on orphan endpoints.
    expect((await callApi(app, "admin.orphans.list", undefined, owner.cookie)).code).toBe(
      "NOT_FOUND"
    );
  });
});
