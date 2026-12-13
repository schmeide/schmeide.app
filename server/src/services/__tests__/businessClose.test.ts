import { mkdtemp, access, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { BusinessClosureState } from "../../db/schema.ts";
import { createBlobFileStore, createLocalFileStore } from "../fileStore.ts";
import { createForgejo, ForgejoError } from "../forgejo.ts";
import {
  computeClosureDates,
  deleteBusinessEverythingWithStore,
  type BusinessCloseStore,
  type ClosableProject,
} from "../businessClose.ts";
import { BadInputError } from "../errors.ts";

describe("computeClosureDates", () => {
  it("schedules offline at the start of next UTC month and deletion 30 days after", () => {
    const { offlineAt, deleteAt } = computeClosureDates(new Date("2026-04-10T12:00:00Z"));
    expect(offlineAt.toISOString()).toBe("2026-05-01T00:00:00.000Z");
    expect(deleteAt.toISOString()).toBe("2026-05-31T00:00:00.000Z");
  });

  it("handles year rollover cleanly", () => {
    const { offlineAt, deleteAt } = computeClosureDates(new Date("2026-12-15T08:30:00Z"));
    expect(offlineAt.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(deleteAt.toISOString()).toBe("2027-01-31T00:00:00.000Z");
  });

  it("gives at least 14 days before going offline when less than a day remains in the month", () => {
    const now = new Date("2026-04-30T15:00:00Z");
    const { offlineAt, deleteAt } = computeClosureDates(now);
    expect(offlineAt.toISOString()).toBe("2026-05-14T15:00:00.000Z");
    expect(deleteAt.toISOString()).toBe("2026-06-13T15:00:00.000Z");
  });
});

describe("forgejo.deleteOrg", () => {
  it("calls DELETE /api/v1/orgs/<org> and ignores 404", async () => {
    const calls: { readonly method: string; readonly url: string }[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      calls.push({ method: init?.method ?? "GET", url: String(input) });
      return new Response(null, { status: calls.length === 1 ? 204 : 404 });
    };
    const forgejo = createForgejo({
      url: "http://forgejo.test",
      sshUrl: "ssh://git@forgejo.test",
      token: "secret",
      fetch: fakeFetch,
    });

    await forgejo.deleteOrg("t42");
    await forgejo.deleteOrg("t99");

    expect(calls).toEqual([
      { method: "DELETE", url: "http://forgejo.test/api/v1/orgs/t42" },
      { method: "DELETE", url: "http://forgejo.test/api/v1/orgs/t99" },
    ]);
  });

  it("throws ForgejoError when Forgejo returns a server error", async () => {
    const fakeFetch: typeof fetch = async () => new Response("boom", { status: 500 });
    const forgejo = createForgejo({
      url: "http://forgejo.test",
      sshUrl: "ssh://git@forgejo.test",
      token: "secret",
      fetch: fakeFetch,
    });

    await expect(forgejo.deleteOrg("t42")).rejects.toThrow(ForgejoError);
  });
});

describe("fileStore.removeTenant", () => {
  it("removes only the given tenant directory in local mode", async () => {
    const dir = await mkdtemp(join(tmpdir(), "schmeide-tenant-files-"));
    const store = createLocalFileStore(dir);
    await mkdir(join(dir, "files", "7", "10"), { recursive: true });
    await writeFile(join(dir, "files", "7", "10", "1"), "secret");
    await mkdir(join(dir, "files", "8", "20"), { recursive: true });
    await writeFile(join(dir, "files", "8", "20", "1"), "keep");

    await store.removeTenant?.(7);

    await expect(access(join(dir, "files", "7"))).rejects.toThrow();
    await expect(access(join(dir, "files", "8", "20", "1"))).resolves.toBeUndefined();
  });

  it("removes the tenant prefix in blob mode", async () => {
    const removePrefix = vi.fn(async () => 2);
    const store = createBlobFileStore({
      account: "testacct",
      endpoint: "http://blob.test",
      put: vi.fn(),
      append: vi.fn(),
      get: vi.fn(),
      remove: vi.fn(),
      removePrefix,
      list: vi.fn(),
      sasUrl: vi.fn(),
      check: vi.fn(),
    });

    await store.removeTenant?.(19);

    expect(removePrefix).toHaveBeenCalledWith("files", "19/");
  });
});

const createMemoryStore = (seed: {
  readonly tenantName: string;
  readonly projects?: readonly ClosableProject[];
  readonly owners?: readonly {
    readonly userId: string;
    readonly email: string;
    readonly name: string;
  }[];
}) => {
  let closureState: BusinessClosureState | null = null;
  let lastError: string | null = null;
  const deletedProjectIds: number[] = [];
  const removedLocalFiles: number[] = [];
  let tenantDeleted = false;
  const savedFeedback: {
    readonly reason: string | null;
    readonly feedback: string | null;
    readonly closedImmediately: boolean;
  }[] = [];

  const store: BusinessCloseStore = {
    findTenant: async (tenantId) => ({ id: tenantId, name: seed.tenantName }),
    findOwners: async () =>
      seed.owners ?? [{ userId: "owner-1", email: "owner@example.com", name: "Ada" }],
    listProjects: async () => seed.projects ?? [],
    markDeleting: async ({ reason, feedback }) => {
      closureState = "deleting";
      lastError = null;
      if (reason || feedback) {
        savedFeedback.push({
          reason: reason ?? null,
          feedback: feedback ?? null,
          closedImmediately: true,
        });
      }
    },
    recordDeleteError: async (_tenantId, error) => {
      lastError = error;
    },
    deleteProjectRows: async (projectId) => {
      deletedProjectIds.push(projectId);
    },
    removeLocalProjectFiles: async (_dataDir, project) => {
      removedLocalFiles.push(project.id);
    },
    deleteTenantAndAudit: async () => {
      tenantDeleted = true;
    },
  };

  return {
    store,
    get state() {
      return closureState;
    },
    get lastError() {
      return lastError;
    },
    get tenantDeleted() {
      return tenantDeleted;
    },
    deletedProjectIds,
    removedLocalFiles,
    savedFeedback,
  };
};

describe("deleteBusinessEverythingWithStore", () => {
  it("refuses a mismatched confirmation name without touching any cloud resource", async () => {
    const mem = createMemoryStore({
      tenantName: "Ada's bakery",
      projects: [{ id: 10, tenantId: 42, slug: "orders" }],
    });
    const clusterRemove = vi.fn(async () => undefined);
    const deleteOrg = vi.fn(async () => undefined);

    await expect(
      deleteBusinessEverythingWithStore(
        mem.store,
        {
          cluster: { remove: clusterRemove },
          forgejo: { deleteOrg },
        },
        {
          tenantId: 42,
          userId: "owner-1",
          userEmail: "owner@example.com",
          confirmName: "Wrong name",
        }
      )
    ).rejects.toThrow(BadInputError);

    expect(mem.state).toBeNull();
    expect(clusterRemove).not.toHaveBeenCalled();
    expect(deleteOrg).not.toHaveBeenCalled();
    expect(mem.tenantDeleted).toBe(false);
  });

  it("removes every project, K8s namespace, Forgejo org, ACR images, app DBs, and files, then emails owners", async () => {
    const mem = createMemoryStore({
      tenantName: "Ada's bakery",
      projects: [
        { id: 10, tenantId: 42, slug: "orders" },
        { id: 11, tenantId: 42, slug: "roster" },
      ],
      owners: [
        { userId: "owner-1", email: "ada@example.com", name: "Ada" },
        { userId: "owner-2", email: "bob@example.com", name: "Bob" },
      ],
    });
    const clusterRemove = vi.fn(async () => undefined);
    const dbDrop = vi.fn(async () => undefined);
    const deleteRepo = vi.fn(async () => undefined);
    const deleteOrg = vi.fn(async () => undefined);
    const deleteImages = vi.fn(async () => undefined);
    const removeProject = vi.fn(async () => undefined);
    const removeTenant = vi.fn(async () => undefined);
    const sendEmail = vi.fn(async () => ({ status: "sent" as const, rendered: {} as never }));

    const result = await deleteBusinessEverythingWithStore(
      mem.store,
      {
        cluster: { remove: clusterRemove },
        databases: { drop: dbDrop },
        forgejo: { deleteRepo, deleteOrg },
        acr: { deleteImages },
        files: { removeProject, removeTenant },
        dataDir: "/tmp/schmeide-test",
        email: { send: sendEmail },
        publicUrl: "https://schmeide.test",
      },
      {
        tenantId: 42,
        userId: "owner-1",
        userEmail: "ada@example.com",
        confirmName: "  Ada's bakery  ",
        reason: "not_needed",
        feedback: "Closing shop for retirement",
      }
    );

    expect(result).toEqual({
      deleted: true,
      tenantId: 42,
      businessName: "Ada's bakery",
      deletedProjects: 2,
    });
    expect(mem.state).toBe("deleting");
    expect(mem.lastError).toBeNull();
    expect(mem.deletedProjectIds).toEqual([10, 11]);
    expect(mem.removedLocalFiles).toEqual([10, 11]);
    expect(mem.savedFeedback).toEqual([
      { reason: "not_needed", feedback: "Closing shop for retirement", closedImmediately: true },
    ]);
    expect(dbDrop).toHaveBeenCalledWith("app_10", { role: true });
    expect(dbDrop).toHaveBeenCalledWith("app_10_staging", { role: true });
    expect(dbDrop).toHaveBeenCalledWith("app_11", { role: true });
    expect(dbDrop).toHaveBeenCalledWith("app_11_staging", { role: true });
    expect(deleteRepo).toHaveBeenCalledWith("t42", "orders");
    expect(deleteRepo).toHaveBeenCalledWith("t42", "roster");
    expect(deleteImages).toHaveBeenCalledWith(42, "orders");
    expect(deleteImages).toHaveBeenCalledWith(42, "roster");
    expect(removeProject).toHaveBeenCalledWith({ tenantId: 42, projectId: 10 });
    expect(removeProject).toHaveBeenCalledWith({ tenantId: 42, projectId: 11 });
    expect(clusterRemove).toHaveBeenCalledWith("/api/v1/namespaces/tenant-42");
    expect(deleteOrg).toHaveBeenCalledWith("t42");
    expect(removeTenant).toHaveBeenCalledWith(42);
    expect(mem.tenantDeleted).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        emailId: "businessClosed",
        to: "ada@example.com",
        params: { businessName: "Ada's bakery", helpUrl: "https://schmeide.test/help" },
      })
    );
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        emailId: "businessClosed",
        to: "bob@example.com",
      })
    );
  });

  it("keeps the business in deleting state and records lastError when a cloud step fails", async () => {
    const mem = createMemoryStore({
      tenantName: "Ada's bakery",
      projects: [{ id: 10, tenantId: 42, slug: "orders" }],
    });
    const sendEmail = vi.fn(async () => ({ status: "sent" as const, rendered: {} as never }));

    await expect(
      deleteBusinessEverythingWithStore(
        mem.store,
        {
          cluster: {
            remove: vi.fn(async (path: string) => {
              if (path === "/api/v1/namespaces/tenant-42") {
                throw new Error("Kube API unavailable");
              }
            }),
          },
          forgejo: {
            deleteRepo: vi.fn(async () => undefined),
            deleteOrg: vi.fn(async () => undefined),
          },
          email: { send: sendEmail },
        },
        {
          tenantId: 42,
          userId: "owner-1",
          confirmName: "Ada's bakery",
        }
      )
    ).rejects.toThrow("Kube API unavailable");

    expect(mem.state).toBe("deleting");
    expect(mem.lastError).toBe("Kube API unavailable");
    expect(mem.tenantDeleted).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
