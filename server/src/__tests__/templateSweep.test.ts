import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import { adminActions, builds, tenants } from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import { finishBuild } from "../services/builds.ts";
import {
  createProject,
  findProject,
  requestChange,
  transition,
  updateProjectTemplate,
} from "../services/projects.ts";
import { listProjectsBehindTemplate } from "../services/templateSweep.ts";
import { aSignedInAdmin, aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const OLD_SHA = "1".repeat(40);
const LATEST_SHA = "9".repeat(40);
let currentTemplateSha: string | null = LATEST_SHA;

const start = vi.fn(async () => ({}) as never);
const deps: AppContext = {
  db,
  workflows: { start, getHandle: vi.fn() as never },
  taskQueue: "test",
  interviewer: vi.fn(),
  siteFetcher: vi.fn(),
  websiteReader: vi.fn(),
  files: {} as never,
  reader: vi.fn(),
  resources: {} as never,
  auth: testAuth(db),
  providers: [],
  latestTemplateSha: async () => currentTemplateSha,
};
const app = buildApp(deps);
afterAll(() => app.close());

beforeEach(() => {
  currentTemplateSha = LATEST_SHA;
  start.mockClear();
});

const cleanupRunningBuilds = async (projectIds: readonly number[]) => {
  if (projectIds.length === 0) return;
  const running = await db
    .select({ id: builds.id })
    .from(builds)
    .where(and(inArray(builds.projectId, [...projectIds]), eq(builds.status, "running")));
  for (const row of running) {
    await finishBuild(db, row.id, "test cleanup");
  }
};

describe("admin.templates", () => {
  it("lists built apps behind the template with failed reasons and excludes draft and up-to-date apps", async () => {
    const admin = await aSignedInAdmin(app, deps);
    const owner = await aSignedInPerson(app, deps);

    const liveBehind = await createProject(db, {
      name: `Sweep Live ${randomUUID().slice(0, 6)}`,
      tenantId: owner.tenantId,
    });
    await transition(db, liveBehind.id, ["draft"], {
      status: "live",
      templateSha: OLD_SHA,
      productionCommit: "a".repeat(40),
    });

    const failedBehind = await createProject(db, {
      name: `Sweep Failed ${randomUUID().slice(0, 6)}`,
      tenantId: owner.tenantId,
    });
    await transition(db, failedBehind.id, ["draft"], { status: "live", templateSha: null });
    const failedRun = await updateProjectTemplate(deps, {
      id: failedBehind.id,
      latestTemplateSha: LATEST_SHA,
    });
    await finishBuild(db, failedRun.build.id, "make test failed on migrations");
    await transition(db, failedBehind.id, ["building"], { status: "failed" });

    const upToDate = await createProject(db, {
      name: `Sweep Current ${randomUUID().slice(0, 6)}`,
      tenantId: owner.tenantId,
    });
    await transition(db, upToDate.id, ["draft"], { status: "live", templateSha: LATEST_SHA });

    const draftApp = await createProject(db, {
      name: `Sweep Draft ${randomUUID().slice(0, 6)}`,
      tenantId: owner.tenantId,
    });

    const specReadyApp = await createProject(db, {
      name: `Sweep Spec ${randomUUID().slice(0, 6)}`,
      tenantId: owner.tenantId,
    });
    await transition(db, specReadyApp.id, ["draft"], { status: "spec_ready", spec: "## Spec" });

    const response = await callApi(app, "admin.templates.behind", undefined, admin.cookie);
    expect(response.status).toBe(200);
    expect(response.data.latestTemplateSha).toBe(LATEST_SHA);

    const behind: readonly {
      readonly id: number;
      readonly templateSha: string | null;
      readonly pendingTemplateBuildId: number | null;
      readonly lastFailedTemplateError: string | null;
      readonly lastFailedTemplateAt: string | null;
    }[] = response.data.behind;

    const liveRow = behind.find((entry) => entry.id === liveBehind.id);
    expect(liveRow).toMatchObject({
      id: liveBehind.id,
      templateSha: OLD_SHA,
      pendingTemplateBuildId: null,
      lastFailedTemplateError: null,
      lastFailedTemplateAt: null,
    });

    const failedRow = behind.find((entry) => entry.id === failedBehind.id);
    expect(failedRow).toMatchObject({
      id: failedBehind.id,
      templateSha: null,
      pendingTemplateBuildId: null,
      lastFailedTemplateError: "make test failed on migrations",
      lastFailedTemplateAt: expect.any(String),
    });
    expect(Number.isNaN(Date.parse(failedRow?.lastFailedTemplateAt ?? ""))).toBe(false);

    const direct = await listProjectsBehindTemplate(db, LATEST_SHA);
    expect(
      direct.behind.find((entry) => entry.id === failedBehind.id)?.lastFailedTemplateAt
    ).toBeInstanceOf(Date);

    const ids = new Set(behind.map((entry) => entry.id));
    expect(ids.has(upToDate.id)).toBe(false);
    expect(ids.has(draftApp.id)).toBe(false);
    expect(ids.has(specReadyApp.id)).toBe(false);
  });

  it("queues template upgrades once per eligible project, skips suspended tenants, and audits the sweep", async () => {
    const admin = await aSignedInAdmin(app, deps);
    const activeOwner = await aSignedInPerson(app, deps);
    const suspendedOwner = await aSignedInPerson(app, deps);

    const liveApp = await createProject(db, {
      name: `Sweep Eligible ${randomUUID().slice(0, 6)}`,
      tenantId: activeOwner.tenantId,
    });
    await transition(db, liveApp.id, ["draft"], {
      status: "live",
      templateSha: OLD_SHA,
      productionCommit: "c".repeat(40),
    });

    const busyApp = await createProject(db, {
      name: `Sweep Busy ${randomUUID().slice(0, 6)}`,
      tenantId: activeOwner.tenantId,
    });
    await transition(db, busyApp.id, ["draft"], { status: "live", templateSha: OLD_SHA });
    const activeChange = await requestChange(deps, { id: busyApp.id, request: "Add a filter" });

    const suspendedApp = await createProject(db, {
      name: `Sweep Suspended ${randomUUID().slice(0, 6)}`,
      tenantId: suspendedOwner.tenantId,
    });
    await transition(db, suspendedApp.id, ["draft"], { status: "live", templateSha: OLD_SHA });
    await db
      .update(tenants)
      .set({ state: "suspended", stateReason: "unpaid", stateChangedAt: new Date() })
      .where(eq(tenants.id, suspendedOwner.tenantId));

    const sweptIds: number[] = [];
    try {
      const first = await callApi(app, "admin.templates.upgradeAll", undefined, admin.cookie);
      expect(first.status).toBe(200);
      sweptIds.push(...first.data.projectIds);

      expect(first.data.latestTemplateSha).toBe(LATEST_SHA);
      expect(first.data.projectIds).toContain(liveApp.id);
      expect(first.data.projectIds).toContain(busyApp.id);
      expect(first.data.projectIds).not.toContain(suspendedApp.id);
      expect(first.data.skipped).toBeGreaterThanOrEqual(1);

      // Production commit and templateSha are untouched until checks pass and owner promotes.
      expect(await findProject(db, liveApp.id)).toMatchObject({
        status: "building",
        templateSha: OLD_SHA,
        productionCommit: "c".repeat(40),
      });

      // The busy app received a queued template build behind its running change.
      const busyTemplates = await db
        .select()
        .from(builds)
        .where(and(eq(builds.projectId, busyApp.id), eq(builds.kind, "template")));
      expect(busyTemplates).toHaveLength(1);
      expect(busyTemplates[0]).toMatchObject({ status: "queued", templateSha: LATEST_SHA });

      // Suspended tenant's app got no build at all.
      const suspendedTemplates = await db
        .select()
        .from(builds)
        .where(and(eq(builds.projectId, suspendedApp.id), eq(builds.kind, "template")));
      expect(suspendedTemplates).toEqual([]);

      // Calling upgradeAll a second time never queues a duplicate template upgrade.
      const second = await callApi(app, "admin.templates.upgradeAll", undefined, admin.cookie);
      expect(second.status).toBe(200);
      expect(second.data.queued).toBe(0);
      expect(second.data.projectIds).toEqual([]);
      expect(second.data.skipped).toBeGreaterThanOrEqual(3);

      const liveTemplatesAfter = await db
        .select()
        .from(builds)
        .where(and(eq(builds.projectId, liveApp.id), eq(builds.kind, "template")));
      expect(liveTemplatesAfter).toHaveLength(1);

      const busyTemplatesAfter = await db
        .select()
        .from(builds)
        .where(and(eq(builds.projectId, busyApp.id), eq(builds.kind, "template")));
      expect(busyTemplatesAfter).toHaveLength(1);

      // Admin audit log recorded both sweeps with target SHA and counts.
      const audits = await db
        .select()
        .from(adminActions)
        .where(
          and(
            eq(adminActions.adminLabel, admin.email),
            eq(adminActions.action, "templates.upgradeAll")
          )
        )
        .orderBy(asc(adminActions.id));
      expect(audits).toHaveLength(2);
      expect(audits[0].detail).toContain(`sha=${LATEST_SHA.slice(0, 7)}`);
      expect(audits[0].detail).toContain(`queued=${first.data.queued}`);
    } finally {
      await finishBuild(db, activeChange.build.id, "test cleanup");
      await cleanupRunningBuilds([...new Set([liveApp.id, busyApp.id, ...sweptIds])]);
    }
  });

  it("returns empty behind list and refuses upgradeAll with CONFLICT when latest template SHA is unknown", async () => {
    const admin = await aSignedInAdmin(app, deps);
    currentTemplateSha = null;

    const behind = await callApi(app, "admin.templates.behind", undefined, admin.cookie);
    expect(behind.status).toBe(200);
    expect(behind.data).toEqual({ latestTemplateSha: null, behind: [] });

    const sweep = await callApi(app, "admin.templates.upgradeAll", undefined, admin.cookie);
    expect(sweep.code).toBe("CONFLICT");

    const audits = await db
      .select()
      .from(adminActions)
      .where(
        and(
          eq(adminActions.adminLabel, admin.email),
          eq(adminActions.action, "templates.upgradeAll")
        )
      );
    expect(audits).toEqual([]);
  });
});
