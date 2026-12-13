import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import { builds, projectLifecycle, projects } from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import { createPlatformEmailService, type MailMessage } from "../services/email.ts";
import { createProject, transition } from "../services/projects.ts";
import { aSignedInAdmin, aSignedInPerson, adminPaths, callApi, testAuth } from "./testAuth.ts";

const DAY_MS = 86_400_000;

const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const sent: MailMessage[] = [];
const startWorkflow = vi.fn(async () => ({ result: async () => undefined }) as never);

const deps: AppContext = {
  db,
  workflows: { start: startWorkflow, getHandle: vi.fn() as never },
  taskQueue: "test",
  interviewer: vi.fn(),
  siteFetcher: vi.fn(),
  websiteReader: vi.fn(),
  files: {} as never,
  reader: vi.fn(),
  resources: {} as never,
  auth: testAuth(db),
  providers: [],
  email: createPlatformEmailService(db, {
    send: async (message) => {
      sent.push(message);
    },
  }),
  publicUrl: "https://schmeide.test",
};
const app = buildApp(deps);
afterAll(() => app.close());

beforeEach(() => {
  sent.length = 0;
  startWorkflow.mockClear();
});

const makeOldLiveProject = async (tenantId: number, name: string, ageDays: number) => {
  const project = await createProject(db, { name, tenantId });
  const createdAt = new Date(Date.now() - ageDays * DAY_MS);
  await transition(db, project.id, ["draft"], {
    status: "live",
    previewUrl: `http://localhost:${project.webPort}`,
    stagingUrl: `http://localhost:${project.webPort + 10000}`,
  });
  await db.update(projects).set({ createdAt }).where(eq(projects.id, project.id));
  await db.insert(builds).values({
    projectId: project.id,
    kind: "initial",
    request: "Initial spec",
    status: "passed",
    startedAt: createdAt,
    finishedAt: createdAt,
  });
  return project;
};

describe("daily app lifecycle sweeper API (#335)", () => {
  it("registers lifecycle endpoints under admin so non-admins cannot discover them", () => {
    expect(adminPaths).toEqual(
      expect.arrayContaining([
        "admin.lifecycle.preview",
        "admin.lifecycle.run",
        "admin.lifecycle.setExempt",
      ])
    );
  });

  it("toggles business exemption cleanly and skips exempt businesses in preview and run", async () => {
    const admin = await aSignedInAdmin(app, deps);
    const owner = await aSignedInPerson(app, deps, { name: "VIP Owner" });
    const oldApp = await makeOldLiveProject(owner.tenantId, "VIP Orders", 200);

    // Before exemption: preview plans warn_offline for this idle app.
    const beforePreview = await callApi(app, "admin.lifecycle.preview", undefined, admin.cookie);
    expect(beforePreview.status).toBe(200);
    expect(beforePreview.data.dryRun).toBe(true);
    expect(beforePreview.data.planned).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          projectId: oldApp.id,
          action: "warn_offline",
          reason: "inactive",
        }),
      ])
    );

    // Exempt the business.
    const exempted = await callApi(
      app,
      "admin.lifecycle.setExempt",
      { tenantId: owner.tenantId, exempt: true, reason: "Enterprise contract" },
      admin.cookie
    );
    expect(exempted.status).toBe(200);
    expect(exempted.data).toMatchObject({
      tenantId: owner.tenantId,
      exempt: true,
      reason: "Enterprise contract",
    });
    expect(typeof exempted.data.createdAt).toBe("string");

    // Admin business detail surfaces the exemption.
    const businessPage = await callApi(
      app,
      "admin.businesses.get",
      { id: owner.tenantId },
      admin.cookie
    );
    expect(businessPage.data.lifecycleExemption).toMatchObject({
      reason: "Enterprise contract",
    });
    expect(typeof businessPage.data.lifecycleExemption.createdAt).toBe("string");

    // Preview and live run now skip the exempt business completely.
    const skippedPreview = await callApi(app, "admin.lifecycle.preview", undefined, admin.cookie);
    expect(
      skippedPreview.data.planned.filter(
        (item: { readonly projectId: number | null }) => item.projectId === oldApp.id
      )
    ).toEqual([]);

    // Remove the exemption and confirm it returns to standard policy.
    const unexempted = await callApi(
      app,
      "admin.lifecycle.setExempt",
      { tenantId: owner.tenantId, exempt: false, reason: "Contract ended" },
      admin.cookie
    );
    expect(unexempted.status).toBe(200);
    expect(unexempted.data).toMatchObject({
      tenantId: owner.tenantId,
      exempt: false,
      reason: null,
      createdAt: null,
    });
  });

  it("keeps DB unchanged on dry run, warns then takes offline on live run, surfaces lifecycle on projects.get, and clears on projects.start", async () => {
    const admin = await aSignedInAdmin(app, deps);
    const owner = await aSignedInPerson(app, deps, { name: "Quiet Owner" });
    const appRow = await makeOldLiveProject(owner.tenantId, "Quiet Ledger", 200);

    // Dry run plans warn_offline and leaves DB and mail untouched.
    const dryRun = await callApi(app, "admin.lifecycle.run", { dryRun: true }, admin.cookie);
    expect(dryRun.status).toBe(200);
    expect(dryRun.data.dryRun).toBe(true);
    expect(dryRun.data.executed).toEqual([]);
    expect(sent).toHaveLength(0);
    expect(
      await db.select().from(projectLifecycle).where(eq(projectLifecycle.projectId, appRow.id))
    ).toEqual([]);

    // First live run sends the inactivity warning email and records offlineWarnedAt.
    const warnRun = await callApi(app, "admin.lifecycle.run", { dryRun: false }, admin.cookie);
    expect(warnRun.status).toBe(200);
    expect(warnRun.data.executed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          projectId: appRow.id,
          action: "warn_offline",
          reason: "inactive",
        }),
      ])
    );
    expect(sent.some((msg) => msg.to === owner.email && msg.subject.includes("Quiet Ledger"))).toBe(
      true
    );

    const [warnedRow] = await db
      .select()
      .from(projectLifecycle)
      .where(eq(projectLifecycle.projectId, appRow.id));
    expect(warnedRow.state).toBe("warned_offline");
    expect(warnedRow.offlineWarnedAt).not.toBeNull();

    // Backdate offlineWarnedAt by 31 days to simulate the 30-day warning window elapsing.
    await db
      .update(projectLifecycle)
      .set({ offlineWarnedAt: new Date(Date.now() - 31 * DAY_MS) })
      .where(eq(projectLifecycle.projectId, appRow.id));
    sent.length = 0;

    // Second live run takes the app offline with offlineReason: "inactive".
    const offlineRun = await callApi(app, "admin.lifecycle.run", { dryRun: false }, admin.cookie);
    expect(offlineRun.status).toBe(200);
    expect(offlineRun.data.executed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          projectId: appRow.id,
          action: "take_offline",
          reason: "inactive",
        }),
      ])
    );
    expect(startWorkflow).toHaveBeenCalledWith(
      "stopWorkflow",
      expect.objectContaining({ args: [appRow.id] })
    );

    // projects.get surfaces lifecycle with offlineReason and ISO offlineSince string over callApi.
    const gotOffline = await callApi(app, "projects.get", { id: appRow.id }, owner.cookie);
    expect(gotOffline.status).toBe(200);
    expect(gotOffline.data.project.status).toBe("stopped");
    expect(gotOffline.data.lifecycle).toEqual({
      offlineReason: "inactive",
      offlineSince: expect.any(String),
    });

    // Owner clicks "Bring it back" (projects.start): clears lifecycle back to active!
    const broughtBack = await callApi(app, "projects.start", { id: appRow.id }, owner.cookie);
    expect(broughtBack.status).toBe(200);
    const [clearedRow] = await db
      .select()
      .from(projectLifecycle)
      .where(eq(projectLifecycle.projectId, appRow.id));
    expect(clearedRow).toMatchObject({
      state: "active",
      offlineReason: null,
      offlineSince: null,
      offlineWarnedAt: null,
      deleteWarnedAt: null,
    });

    const gotCleared = await callApi(app, "projects.get", { id: appRow.id }, owner.cookie);
    expect(gotCleared.data.lifecycle).toEqual({
      offlineReason: null,
      offlineSince: null,
    });
  });
});
