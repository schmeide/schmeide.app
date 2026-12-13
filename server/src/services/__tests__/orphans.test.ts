import { ScheduleAlreadyRunning } from "@temporalio/client";
import { describe, expect, it, vi } from "vitest";
import type { OrphanKind } from "../../db/schema.ts";
import {
  ageInDays,
  createCloudInventory,
  ensureOrphanReconcileSchedule,
  ESTIMATED_MONTHLY_USD,
  isEligibleForDeletion,
  ORPHAN_GRACE_DAYS,
  ORPHAN_MIN_RUNS,
  ORPHAN_RECONCILE_SCHEDULE_ID,
  parseAcrRepo,
  parseAppDatabaseName,
  parseAppResourceName,
  parseFilePrefix,
  parseForgejoRepo,
  parseTenantNamespace,
  reconcileOrphansWithStore,
  type CloudInventory,
  type OrphanRecord,
  type OrphanStore,
} from "../orphans.ts";

const DAY_MS = 86_400_000;

describe("Schmeide naming matchers", () => {
  it("parseTenantNamespace accepts only tenant-<positive-int> and rejects shared infra", () => {
    expect(parseTenantNamespace("tenant-1")).toBe(1);
    expect(parseTenantNamespace("tenant-42")).toBe(42);
    for (const ignored of [
      "schmeide-app",
      "schmeide-builds",
      "traefik",
      "kube-system",
      "default",
      "forgejo",
      "tenant-0",
      "tenant-01",
      "tenant-abc",
      "tenant-42-extra",
      "my-tenant-42",
      "",
    ]) {
      expect([ignored, parseTenantNamespace(ignored)]).toEqual([ignored, null]);
    }
  });

  it("parseAppResourceName accepts only app-<id> and app-<id>-staging", () => {
    expect(parseAppResourceName("app-99")).toEqual({ projectId: 99, copy: "production" });
    expect(parseAppResourceName("app-99-staging")).toEqual({ projectId: 99, copy: "staging" });
    for (const ignored of [
      "schmeide-app",
      "app-0",
      "app-01",
      "app-99-canary",
      "app-99-production",
      "postgres",
      "traefik",
      "default-deny",
      "tenant",
      "",
    ]) {
      expect([ignored, parseAppResourceName(ignored)]).toEqual([ignored, null]);
    }
  });

  it("parseAppDatabaseName accepts only app_<id> and app_<id>_staging", () => {
    expect(parseAppDatabaseName("app_99")).toEqual({ projectId: 99, staging: false });
    expect(parseAppDatabaseName("app_99_staging")).toEqual({ projectId: 99, staging: true });
    for (const ignored of [
      "postgres",
      "schmeide",
      "schmeide_app_template",
      "template0",
      "template1",
      "azure_pg_admin",
      "schmeide_provisioner",
      "app_0",
      "app_01",
      "app_99_backup",
      "app-99",
      "",
    ]) {
      expect([ignored, parseAppDatabaseName(ignored)]).toEqual([ignored, null]);
    }
  });

  it("parseForgejoRepo accepts only t<tenantId>/<slug> and rejects platform orgs", () => {
    expect(parseForgejoRepo("t42", "notes")).toEqual({ tenantId: 42, slug: "notes" });
    expect(parseForgejoRepo("t1", "invoice-tracker")).toEqual({
      tenantId: 1,
      slug: "invoice-tracker",
    });
    for (const [org, repo] of [
      ["schmeide", "template"],
      ["admin", "ops"],
      ["t0", "notes"],
      ["t01", "notes"],
      ["tenant-42", "notes"],
      ["t42", ""],
      ["t42", "."],
      ["t42", ".."],
      ["t42", "nested/repo"],
    ] as const) {
      expect([`${org}/${repo}`, parseForgejoRepo(org, repo)]).toEqual([`${org}/${repo}`, null]);
    }
  });

  it("parseAcrRepo accepts only apps/t<tenantId>/<slug>/(web|api)", () => {
    expect(parseAcrRepo("apps/t42/notes/web")).toEqual({ tenantId: 42, slug: "notes" });
    expect(parseAcrRepo("apps/t42/notes/api")).toEqual({ tenantId: 42, slug: "notes" });
    for (const ignored of [
      "schmeide-app",
      "schmeide-worker",
      "apps/shared/web",
      "apps/t0/notes/web",
      "apps/t01/notes/api",
      "apps/t42/notes/worker",
      "apps/t42/notes",
      "t42/notes/web",
      "apps/t42/notes/web/extra",
      "",
    ]) {
      expect([ignored, parseAcrRepo(ignored)]).toEqual([ignored, null]);
    }
  });

  it("parseFilePrefix accepts only files/<tenantId>/<projectId>", () => {
    expect(parseFilePrefix("files/42/99")).toEqual({ tenantId: 42, projectId: 99 });
    for (const ignored of [
      "logs/42/99",
      "sessions/42/99",
      "files/0/99",
      "files/42/0",
      "files/01/99",
      "files/42/abc",
      "files/42/99/1",
      "files/42",
      "",
    ]) {
      expect([ignored, parseFilePrefix(ignored)]).toEqual([ignored, null]);
    }
  });
});

describe("isEligibleForDeletion", () => {
  const day0 = new Date("2026-12-01T00:00:00Z");

  it("enforces grace period of 7 days, minimum 2 runs, and admin toggle", () => {
    expect(ORPHAN_GRACE_DAYS).toBe(7);
    expect(ORPHAN_MIN_RUNS).toBe(2);

    // 1st run only, even past 7 days with delete enabled -> NOT eligible.
    expect(
      isEligibleForDeletion(
        { firstSeenAt: day0, seenCount: 1, deletedAt: null },
        new Date(day0.getTime() + 10 * DAY_MS),
        true
      )
    ).toBe(false);

    // 2nd run, 1 ms short of 7 days -> NOT eligible.
    expect(
      isEligibleForDeletion(
        { firstSeenAt: day0, seenCount: 2, deletedAt: null },
        new Date(day0.getTime() + 7 * DAY_MS - 1),
        true
      )
    ).toBe(false);

    // 2nd run, >= 7 days, but delete toggle OFF -> NOT eligible.
    expect(
      isEligibleForDeletion(
        { firstSeenAt: day0, seenCount: 2, deletedAt: null },
        new Date(day0.getTime() + 7 * DAY_MS),
        false
      )
    ).toBe(false);

    // Already deleted -> NOT eligible.
    expect(
      isEligibleForDeletion(
        { firstSeenAt: day0, seenCount: 3, deletedAt: new Date(day0.getTime() + 8 * DAY_MS) },
        new Date(day0.getTime() + 9 * DAY_MS),
        true
      )
    ).toBe(false);

    // 2nd run, >= 7 days, delete toggle ON, not yet deleted -> ELIGIBLE.
    expect(
      isEligibleForDeletion(
        { firstSeenAt: day0, seenCount: 2, deletedAt: null },
        new Date(day0.getTime() + 7 * DAY_MS),
        true
      )
    ).toBe(true);
  });

  it("computes non-negative whole days for ageInDays", () => {
    expect(ageInDays(day0, day0)).toBe(0);
    expect(ageInDays(day0, new Date(day0.getTime() + 6.9 * DAY_MS))).toBe(6);
    expect(ageInDays(day0, new Date(day0.getTime() + 7 * DAY_MS))).toBe(7);
    expect(ageInDays(day0, new Date(day0.getTime() - DAY_MS))).toBe(0);
  });
});

// In-memory store and cloud fakes that mirror Postgres, kube, Forgejo, ACR, and file storage.
const createFakeState = (live: {
  readonly tenantIds: readonly number[];
  readonly projects: readonly {
    readonly id: number;
    readonly tenantId: number;
    readonly slug: string;
  }[];
}) => {
  let nextId = 1;
  const rows = new Map<string, OrphanRecord>();
  const deleteEnabled = new Set<OrphanKind>();
  const auditEntries: { readonly action: string; readonly detail: string }[] = [];

  const keyOf = (kind: OrphanKind, identifier: string) => `${kind}:${identifier}`;

  const store: OrphanStore = {
    loadLive: async () => ({
      tenantIds: new Set(live.tenantIds),
      projects: live.projects,
    }),
    loadOrphansByKinds: async (kinds) =>
      [...rows.values()].filter((row) => kinds.includes(row.kind)),
    upsertOrphan: async (input) => {
      const key = keyOf(input.kind, input.identifier);
      const existing = rows.get(key);
      if (existing && existing.deletedAt === null) {
        const updated: OrphanRecord = {
          ...existing,
          estimatedMonthlyUsd: input.estimatedMonthlyUsd,
          lastSeenAt: input.now,
          seenCount: existing.seenCount + 1,
        };
        rows.set(key, updated);
        return updated;
      }
      const created: OrphanRecord = {
        id: existing?.id ?? nextId++,
        kind: input.kind,
        identifier: input.identifier,
        estimatedMonthlyUsd: input.estimatedMonthlyUsd,
        firstSeenAt: input.now,
        lastSeenAt: input.now,
        seenCount: 1,
        deletedAt: null,
      };
      rows.set(key, created);
      return created;
    },
    removeStaleUnresolved: async (ids) => {
      const removeSet = new Set(ids);
      for (const [key, row] of rows) {
        if (removeSet.has(row.id) && row.deletedAt === null) rows.delete(key);
      }
    },
    loadDeleteEnabledKinds: async () => new Set(deleteEnabled),
    markDeletedWithAudit: async (id, now, _actor, detail) => {
      for (const [key, row] of rows) {
        if (row.id === id) {
          rows.set(key, { ...row, deletedAt: now });
          auditEntries.push({ action: "orphans.delete", detail });
          return;
        }
      }
    },
  };

  return { store, rows, deleteEnabled, auditEntries };
};

describe("reconcileOrphansWithStore", () => {
  it("never lists or deletes live resources or shared infrastructure, and only deletes orphans after 2 runs + 7 days + toggle ON", async () => {
    const state = createFakeState({
      tenantIds: [1],
      projects: [{ id: 10, tenantId: 1, slug: "invoices" }],
    });

    const namespaces = new Set([
      "schmeide-app",
      "schmeide-builds",
      "traefik",
      "tenant-1",
      "tenant-99",
    ]);
    const appsByNs = new Map<string, Set<string>>([
      ["tenant-1", new Set(["app-10", "app-10-staging", "app-77", "default-deny"])],
      ["tenant-99", new Set(["app-88"])],
    ]);
    const databases = new Set([
      "postgres",
      "schmeide",
      "schmeide_app_template",
      "app_10",
      "app_10_staging",
      "app_77",
      "app_88_staging",
    ]);
    const forgejoRepos = new Set([
      "schmeide/template",
      "t1/invoices",
      "t1/deleted-app",
      "t99/gone",
    ]);
    const acrRepos = new Set([
      "schmeide-app",
      "apps/t1/invoices/web",
      "apps/t1/invoices/api",
      "apps/t1/deleted-app/web",
      "apps/t99/gone/api",
    ]);
    const filePrefixes = new Set(["logs/1/10", "files/1/10", "files/1/77", "files/99/88"]);

    const inventory: CloudInventory = {
      kube: {
        listNamespaces: async () => [...namespaces],
        deleteNamespace: async (ns) => {
          namespaces.delete(ns);
          appsByNs.delete(ns);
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

    const day0 = new Date("2026-12-01T00:00:00Z");

    // Run 1 (Day 0): lists ONLY orphaned Schmeide resources, deletes NOTHING.
    const run1 = await reconcileOrphansWithStore(state.store, inventory, { now: day0 });
    expect(run1.deletedCount).toBe(0);
    expect(run1.activeCount).toBe(11);
    const activeIds = () =>
      [...state.rows.values()]
        .filter((row) => row.deletedAt === null)
        .map((row) => `${row.kind}:${row.identifier}`)
        .sort();
    expect(activeIds()).toEqual([
      "acr_repo:apps/t1/deleted-app/web",
      "acr_repo:apps/t99/gone/api",
      "app_database:app_77",
      "app_database:app_88_staging",
      "file_prefix:files/1/77",
      "file_prefix:files/99/88",
      "forgejo_repo:t1/deleted-app",
      "forgejo_repo:t99/gone",
      "kube_app:tenant-1/app-77",
      "kube_app:tenant-99/app-88",
      "kube_namespace:tenant-99",
    ]);
    expect(state.auditEntries).toEqual([]);

    // Verify estimated costs were recorded per kind.
    expect(state.rows.get("kube_app:tenant-1/app-77")?.estimatedMonthlyUsd).toBe(
      ESTIMATED_MONTHLY_USD.kube_app
    );

    // Run 2 (Day 3): seen twice, still inside 7-day grace period -> nothing deleted even if enabled.
    state.deleteEnabled.add("app_database");
    const run2 = await reconcileOrphansWithStore(state.store, inventory, {
      now: new Date(day0.getTime() + 3 * DAY_MS),
    });
    expect(run2.deletedCount).toBe(0);
    expect(databases.has("app_77")).toBe(true);
    expect(state.rows.get("app_database:app_77")?.seenCount).toBe(2);

    // Run 3 (Day 8): past 7-day grace period with ONLY app_database enabled -> deletes ONLY app_database!
    const run3 = await reconcileOrphansWithStore(state.store, inventory, {
      now: new Date(day0.getTime() + 8 * DAY_MS),
    });
    expect(run3.deletedCount).toBe(2);
    expect(run3.deleted).toEqual([
      { kind: "app_database", identifier: "app_77" },
      { kind: "app_database", identifier: "app_88_staging" },
    ]);
    expect(databases.has("app_77")).toBe(false);
    expect(databases.has("app_88_staging")).toBe(false);
    // Live & platform databases are untouched.
    expect(databases.has("app_10")).toBe(true);
    expect(databases.has("app_10_staging")).toBe(true);
    expect(databases.has("postgres")).toBe(true);
    expect(databases.has("schmeide")).toBe(true);
    expect(databases.has("schmeide_app_template")).toBe(true);
    // Other orphan kinds are still report-only, so untouched.
    expect(namespaces.has("tenant-99")).toBe(true);
    expect(forgejoRepos.has("t1/deleted-app")).toBe(true);
    expect(state.auditEntries).toHaveLength(2);
    expect(state.auditEntries[0]).toEqual({
      action: "orphans.delete",
      detail: "app_database app_77",
    });

    // Run 4 (Day 9): enable all remaining kinds -> all remaining orphans are deleted, live/shared remain!
    for (const kind of [
      "kube_namespace",
      "kube_app",
      "forgejo_repo",
      "acr_repo",
      "file_prefix",
    ] as const) {
      state.deleteEnabled.add(kind);
    }
    const run4 = await reconcileOrphansWithStore(state.store, inventory, {
      now: new Date(day0.getTime() + 9 * DAY_MS),
    });
    expect(run4.deletedCount).toBe(9);
    expect(run4.activeCount).toBe(0);
    expect(state.auditEntries).toHaveLength(11);

    // Every live resource and every shared infrastructure resource survived untouched!
    expect([...namespaces].sort()).toEqual([
      "schmeide-app",
      "schmeide-builds",
      "tenant-1",
      "traefik",
    ]);
    expect([...(appsByNs.get("tenant-1") ?? [])].sort()).toEqual([
      "app-10",
      "app-10-staging",
      "default-deny",
    ]);
    expect([...databases].sort()).toEqual([
      "app_10",
      "app_10_staging",
      "postgres",
      "schmeide",
      "schmeide_app_template",
    ]);
    expect([...forgejoRepos].sort()).toEqual(["schmeide/template", "t1/invoices"]);
    expect([...acrRepos].sort()).toEqual([
      "apps/t1/invoices/api",
      "apps/t1/invoices/web",
      "schmeide-app",
    ]);
    expect([...filePrefixes].sort()).toEqual(["files/1/10", "logs/1/10"]);
  });

  it("removes stale unresolved rows when an orphan disappears externally and preserves unscanned kinds", async () => {
    const state = createFakeState({ tenantIds: [1], projects: [] });
    const databases = new Set(["app_55"]);
    const acrRepos = new Set(["apps/t1/old/web"]);
    const day0 = new Date("2026-12-01T00:00:00Z");

    await reconcileOrphansWithStore(
      state.store,
      {
        databases: { list: async () => [...databases], drop: async () => undefined },
        acr: { listRepos: async () => [...acrRepos], deleteRepo: async () => undefined },
      },
      { now: day0 }
    );
    expect(state.rows.size).toBe(2);

    // Database disappears externally; ACR is omitted from inventory on this run.
    databases.delete("app_55");
    const result = await reconcileOrphansWithStore(
      state.store,
      {
        databases: { list: async () => [...databases], drop: async () => undefined },
      },
      { now: new Date(day0.getTime() + DAY_MS) }
    );
    expect(result.scannedKinds).toEqual(["app_database"]);
    expect(state.rows.has("app_database:app_55")).toBe(false);
    // Unscanned ACR row is preserved!
    expect(state.rows.has("acr_repo:apps/t1/old/web")).toBe(true);
  });

  it("resets grace period if a previously deleted orphan reappears later", async () => {
    const state = createFakeState({ tenantIds: [], projects: [] });
    state.deleteEnabled.add("app_database");
    const databases = new Set(["app_55"]);
    const inventory: CloudInventory = {
      databases: {
        list: async () => [...databases],
        drop: async (name) => {
          databases.delete(name);
        },
      },
    };
    const day0 = new Date("2026-12-01T00:00:00Z");
    await reconcileOrphansWithStore(state.store, inventory, { now: day0 });
    const run2 = await reconcileOrphansWithStore(state.store, inventory, {
      now: new Date(day0.getTime() + 8 * DAY_MS),
    });
    expect(run2.deletedCount).toBe(1);

    // Resource reappears on day 20: must NOT be deleted immediately!
    databases.add("app_55");
    const day20 = new Date(day0.getTime() + 20 * DAY_MS);
    const run3 = await reconcileOrphansWithStore(state.store, inventory, { now: day20 });
    expect(run3.deletedCount).toBe(0);
    expect(databases.has("app_55")).toBe(true);
    expect(state.rows.get("app_database:app_55")).toMatchObject({
      seenCount: 1,
      firstSeenAt: day20,
      deletedAt: null,
    });
  });
});

describe("ensureOrphanReconcileSchedule", () => {
  it("registers the daily schedule and ignores ScheduleAlreadyRunning", async () => {
    const create = vi.fn(async () => undefined);
    expect(await ensureOrphanReconcileSchedule({ create }, "schmeide")).toBe("created");
    expect(create).toHaveBeenCalledWith({
      scheduleId: ORPHAN_RECONCILE_SCHEDULE_ID,
      spec: { intervals: [{ every: "24 hours" }] },
      action: {
        type: "startWorkflow",
        workflowType: "reconcileOrphansWorkflow",
        taskQueue: "schmeide",
      },
    });

    create.mockRejectedValueOnce(
      new ScheduleAlreadyRunning("exists", ORPHAN_RECONCILE_SCHEDULE_ID)
    );
    expect(await ensureOrphanReconcileSchedule({ create }, "schmeide")).toBe("exists");

    create.mockRejectedValueOnce(new Error("temporal down"));
    await expect(ensureOrphanReconcileSchedule({ create }, "schmeide")).rejects.toThrow(
      "temporal down"
    );
  });
});

describe("createCloudInventory", () => {
  it("lists Deployments, Services, Ingresses and Secrets only in tenant namespaces and refuses to delete non-Schmeide names", async () => {
    const listed: string[] = [];
    const removed: string[] = [];
    const dropped: string[] = [];
    const deletedRepos: string[] = [];
    const deletedAcr: string[] = [];

    const inventory = createCloudInventory({
      cluster: {
        list: async (path) => {
          listed.push(path);
          if (path === "/api/v1/namespaces")
            return [{ name: "tenant-5" }, { name: "schmeide-app" }];
          if (path.endsWith("/deployments")) return [{ name: "app-12" }];
          if (path.endsWith("/secrets")) return [{ name: "app-12-staging" }];
          return [];
        },
        remove: async (path) => {
          removed.push(path);
        },
      },
      databases: {
        list: async () => ["postgres", "app_12"],
        drop: async (name) => {
          dropped.push(name);
        },
      },
      forgejo: {
        listRepos: async () => [{ org: "t5", repo: "notes" }],
        deleteRepo: async (org, repo) => {
          deletedRepos.push(`${org}/${repo}`);
        },
      },
      acr: {
        listRepos: async () => ["apps/t5/notes/web"],
        deleteRepo: async (repo) => {
          deletedAcr.push(repo);
        },
      },
    });

    expect(await inventory.kube?.listAppResources("schmeide-app")).toEqual([]);
    expect(await inventory.kube?.listAppResources("tenant-5")).toEqual([
      "app-12",
      "app-12-staging",
    ]);
    expect(listed.some((path) => path.includes("schmeide-app"))).toBe(false);

    // Non-Schmeide names are rejected as no-ops at the adapter layer too.
    await inventory.kube?.deleteNamespace("schmeide-app");
    await inventory.kube?.deleteAppResources("schmeide-app", "app-12");
    await inventory.kube?.deleteAppResources("tenant-5", "traefik");
    await inventory.databases?.drop("postgres");
    await inventory.forgejo?.deleteRepo("schmeide", "template");
    await inventory.acr?.deleteRepo("schmeide-app");
    expect(removed).toEqual([]);
    expect(dropped).toEqual([]);
    expect(deletedRepos).toEqual([]);
    expect(deletedAcr).toEqual([]);

    // Valid Schmeide app copy deletes Deployment, Service, Ingress, and Secret.
    await inventory.kube?.deleteAppResources("tenant-5", "app-12");
    expect(removed).toEqual([
      "/apis/apps/v1/namespaces/tenant-5/deployments/app-12",
      "/api/v1/namespaces/tenant-5/services/app-12",
      "/apis/networking.k8s.io/v1/namespaces/tenant-5/ingresses/app-12",
      "/api/v1/namespaces/tenant-5/secrets/app-12",
    ]);
  });
});
