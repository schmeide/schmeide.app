import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApplicationFailure } from "@temporalio/common";
import { MockActivityEnvironment } from "@temporalio/testing";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import {
  buildEvents,
  builds,
  projects,
  sentEmails,
  tenantSpending,
  usage,
  users,
  type NewUsage,
} from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import { finishBuild, listBuilds } from "../services/builds.ts";
import {
  createFolderMailSender,
  createPlatformEmailService,
  type FolderMailRecord,
} from "../services/email.ts";
import { ConflictError } from "../services/errors.ts";
import {
  SPENDING_LIMIT_ERROR_TYPE,
  checkAndSendUsageAlerts,
  createUsageAlertChecker,
  formatMonthUtc,
  runningBuildCost,
  setTenantSpendingLimits,
  type TenantUsageSummary,
} from "../services/metering.ts";
import {
  approveSpec,
  buildWaitingChanges,
  createProject,
  findProject,
  getProject,
  requestChange,
  startNextChange,
  transition,
} from "../services/projects.ts";
import { BUILDER_PLUGIN, createActivities, type Config } from "../temporal/activities.ts";
import { aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const startWorkflow = vi.fn(async () => ({}) as never);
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
};
const app = buildApp(deps);
afterAll(() => app.close());

beforeEach(() => {
  startWorkflow.mockClear();
});

const spend = (
  projectId: number,
  buildId: number,
  costUsd: number,
  runKind: NewUsage["runKind"] = "initial",
  at: Date = new Date()
) =>
  db.insert(usage).values({
    projectId,
    buildId,
    runKind,
    model: "claude-sonnet",
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costUsd,
    at,
  });

const userIdOf = async (email: string): Promise<string> => {
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  return user.id;
};

describe("frozen build charges", () => {
  it("freezes chargedUsd on passed and canceled builds, charges $0 on failed builds, and preserves frozen values on retry", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada Owner" });
    const project = await createProject(db, { name: "Invoices", tenantId: owner.tenantId });

    const [passedBuild, canceledBuild, failedBuild] = await db
      .insert(builds)
      .values([
        { projectId: project.id, kind: "initial", request: "spec", status: "running" },
        { projectId: project.id, kind: "change", request: "Add export", status: "running" },
        { projectId: project.id, kind: "change", request: "Broken change", status: "running" },
      ])
      .returning();

    await spend(project.id, passedBuild.id, 1.25, "initial");
    await spend(project.id, passedBuild.id, 0.5, "design");
    // Schmeide-owned summary and ask runs never count toward customer price.
    await spend(project.id, passedBuild.id, 9.99, "summary");
    await spend(project.id, passedBuild.id, 4.44, "ask");
    await spend(project.id, canceledBuild.id, 0.85, "change");
    await spend(project.id, failedBuild.id, 2.4, "change");

    expect(await runningBuildCost(db, passedBuild.id)).toBe(1.75);

    const passedFinished = await finishBuild(db, passedBuild.id);
    expect(passedFinished).toMatchObject({ status: "passed", charged: true, chargedUsd: 1.75 });

    const canceledFinished = await finishBuild(db, canceledBuild.id, undefined, "canceled");
    expect(canceledFinished).toMatchObject({ status: "canceled", charged: true, chargedUsd: 0.85 });

    const failedFinished = await finishBuild(db, failedBuild.id, "Checks failed");
    expect(failedFinished).toMatchObject({ status: "failed", charged: false, chargedUsd: 0 });

    // Adding usage after finish and retrying finishBuild never alters the frozen price.
    await spend(project.id, passedBuild.id, 5.0, "initial");
    const retried = await finishBuild(db, passedBuild.id);
    expect(retried).toMatchObject({ charged: true, chargedUsd: 1.75 });

    const listed = await listBuilds(db, { id: project.id, limit: 10 });
    expect(
      listed.builds.map((row) => ({
        id: row.id,
        charged: row.charged,
        chargedUsd: row.chargedUsd,
        runningCostUsd: row.runningCostUsd,
      }))
    ).toEqual([
      { id: failedBuild.id, charged: false, chargedUsd: 0, runningCostUsd: 0 },
      { id: canceledBuild.id, charged: true, chargedUsd: 0.85, runningCostUsd: 0 },
      { id: passedBuild.id, charged: true, chargedUsd: 1.75, runningCostUsd: 0 },
    ]);
  });

  it("reports live runningBuildCost on projects.get and builds.list while a build runs", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada Running" });
    const project = await createProject(db, { name: "Tracker", tenantId: owner.tenantId });
    await transition(db, project.id, ["draft"], { status: "spec_ready", spec: "## Features" });
    const { build } = await approveSpec(deps, project.id);

    try {
      await spend(project.id, build.id, 0.65, "initial");
      await spend(project.id, build.id, 0.15, "summary");

      const got = await getProject(db, project.id);
      expect(got.latestBuildCostUsd).toBe(0.65);

      const listed = await listBuilds(db, { id: project.id, limit: 10 });
      expect(listed.builds[0]).toMatchObject({
        id: build.id,
        charged: null,
        chargedUsd: null,
        runningCostUsd: 0.65,
      });
    } finally {
      await finishBuild(db, build.id);
    }
  });
});

describe("usage.summary and usage.setLimits", () => {
  it("summarizes current and earlier months with allowance, hosting, and per-project builds", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada Usage" });
    const now = new Date();
    const currentMonth = formatMonthUtc(now);
    const earlierDate = new Date(Date.UTC(2025, 2, 15, 12, 0, 0));

    const liveApp = await createProject(db, { name: "Order book", tenantId: owner.tenantId });
    await db
      .update(projects)
      .set({
        status: "live",
        previewUrl: "http://localhost:8101",
        createdAt: new Date(Date.UTC(2025, 0, 1)),
      })
      .where(eq(projects.id, liveApp.id));

    const pausedApp = await createProject(db, { name: "Draft notes", tenantId: owner.tenantId });

    // Current-month builds: one passed ($12), one failed ($4 -> $0 charged), one running ($18).
    const [passedCurrent, failedCurrent, runningCurrent, pastBuild] = await db
      .insert(builds)
      .values([
        {
          projectId: liveApp.id,
          kind: "initial",
          request: "Build order book",
          status: "passed",
          startedAt: now,
          finishedAt: now,
          charged: true,
          chargedUsd: 12,
        },
        {
          projectId: liveApp.id,
          kind: "change",
          request: "Broken chart",
          status: "failed",
          startedAt: now,
          finishedAt: now,
          charged: false,
          chargedUsd: 0,
        },
        {
          projectId: pausedApp.id,
          kind: "change",
          request: "Add search",
          status: "running",
          startedAt: now,
        },
        {
          projectId: liveApp.id,
          kind: "initial",
          request: "Earlier build",
          status: "passed",
          startedAt: earlierDate,
          finishedAt: earlierDate,
          charged: true,
          chargedUsd: 6.5,
        },
      ])
      .returning();

    try {
      await spend(liveApp.id, failedCurrent.id, 4, "change", now);
      await spend(pausedApp.id, runningCurrent.id, 18, "change", now);
      await spend(pausedApp.id, runningCurrent.id, 3, "summary", now);

      const currentResponse = await callApi(app, "usage.summary", undefined, owner.cookie);
      expect(currentResponse.status).toBe(200);
      const current = currentResponse.data as TenantUsageSummary;

      expect(current).toMatchObject({
        month: currentMonth,
        allowanceUsd: 25,
        monthlyLimitUsd: null,
        confirmAboveUsd: null,
        hostingUsdPerApp: 5,
        buildingUsedUsd: 30,
        allowanceRemainingUsd: 0,
        overAllowanceUsd: 5,
        limitRemainingUsd: null,
        atLimit: false,
        hostingTotalUsd: 5,
        totalUsd: 10,
      });
      expect(current.availableMonths).toEqual(expect.arrayContaining([currentMonth, "2025-03"]));
      expect(current.byProject).toHaveLength(2);

      const liveRow = current.byProject.find((entry) => entry.projectId === liveApp.id);
      expect(liveRow).toMatchObject({
        name: "Order book",
        live: true,
        hostingUsd: 5,
        buildingUsd: 12,
      });
      expect(liveRow?.builds.map((b) => [b.buildId, b.charged, b.chargedUsd])).toEqual([
        [failedCurrent.id, false, 0],
        [passedCurrent.id, true, 12],
      ]);

      const runningRow = current.byProject.find((entry) => entry.projectId === pausedApp.id);
      expect(runningRow).toMatchObject({
        name: "Draft notes",
        live: false,
        hostingUsd: 0,
        buildingUsd: 18,
      });
      expect(runningRow?.builds).toEqual([
        expect.objectContaining({
          buildId: runningCurrent.id,
          charged: null,
          chargedUsd: null,
          runningCostUsd: 18,
        }),
      ]);

      // Earlier month view shows only the March 2025 build.
      const earlierResponse = await callApi(
        app,
        "usage.summary",
        { month: "2025-03" },
        owner.cookie
      );
      expect(earlierResponse.status).toBe(200);
      const earlier = earlierResponse.data as TenantUsageSummary;
      expect(earlier.month).toBe("2025-03");
      expect(earlier.buildingUsedUsd).toBe(6.5);
      expect(earlier.allowanceRemainingUsd).toBe(18.5);
      expect(earlier.overAllowanceUsd).toBe(0);
      expect(earlier.byProject.flatMap((entry) => entry.builds).map((b) => b.buildId)).toEqual([
        pastBuild.id,
      ]);
    } finally {
      await finishBuild(db, runningCurrent.id);
    }
  });

  it("restricts usage.setLimits to business owners and validates dollar bounds", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Olive Owner" });
    const editor = await aSignedInPerson(app, deps, {
      name: "Eddie Editor",
      joins: owner.tenantId,
    });

    const refused = await callApi(
      app,
      "usage.setLimits",
      { monthlyLimitUsd: 50, confirmAboveUsd: 5 },
      editor.cookie
    );
    expect(refused.code).toBe("FORBIDDEN");

    const invalid = await callApi(
      app,
      "usage.setLimits",
      { monthlyLimitUsd: -10, confirmAboveUsd: null },
      owner.cookie
    );
    expect(invalid.code).toBe("BAD_REQUEST");

    const saved = await callApi(
      app,
      "usage.setLimits",
      { monthlyLimitUsd: 40, confirmAboveUsd: 3.5 },
      owner.cookie
    );
    expect(saved.status).toBe(200);
    expect(saved.data).toMatchObject({ monthlyLimitUsd: 40, confirmAboveUsd: 3.5 });

    const summary = (await callApi(app, "usage.summary", undefined, editor.cookie))
      .data as TenantUsageSummary;
    expect(summary.monthlyLimitUsd).toBe(40);
    expect(summary.confirmAboveUsd).toBe(3.5);
    expect(summary.limitRemainingUsd).toBe(40);

    const cleared = await callApi(
      app,
      "usage.setLimits",
      { monthlyLimitUsd: null, confirmAboveUsd: null },
      owner.cookie
    );
    expect(cleared.status).toBe(200);
    expect(cleared.data).toMatchObject({ monthlyLimitUsd: null, confirmAboveUsd: null });
  });
});

describe("spending limit enforcement", () => {
  it("refuses approveSpec at limit, holds queued changes without touching live apps, and resumes once raised", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada Cap" });
    await setTenantSpendingLimits(db, owner.tenantId, {
      monthlyLimitUsd: 10,
      confirmAboveUsd: null,
    });

    const liveApp = await createProject(db, { name: "Shop", tenantId: owner.tenantId });
    await transition(db, liveApp.id, ["draft"], {
      status: "live",
      previewUrl: "http://localhost:8102",
    });

    const draftApp = await createProject(db, { name: "New app", tenantId: owner.tenantId });
    await transition(db, draftApp.id, ["draft"], { status: "spec_ready", spec: "## Features" });

    // Record $10.00 already charged this month -> at limit.
    await db.insert(builds).values({
      projectId: liveApp.id,
      kind: "initial",
      request: "initial",
      status: "passed",
      startedAt: new Date(),
      finishedAt: new Date(),
      charged: true,
      chargedUsd: 10,
    });

    // approveSpec throws ConflictError naming the monthly spending limit.
    await expect(approveSpec(deps, draftApp.id)).rejects.toThrow(ConflictError);
    await expect(approveSpec(deps, draftApp.id)).rejects.toThrow(/monthly spending limit/i);
    expect(startWorkflow).not.toHaveBeenCalled();

    // requestChange keeps the change queued with limitReason and leaves the live app untouched.
    const requested = await requestChange(deps, { id: liveApp.id, request: "Add coupon field" });
    expect(requested.build.status).toBe("queued");
    expect(requested.build.limitReason).toMatch(/monthly spending limit/i);
    expect(await findProject(db, liveApp.id)).toMatchObject({
      status: "live",
      previewUrl: "http://localhost:8102",
    });
    expect(startWorkflow).not.toHaveBeenCalled();

    // startNextChange also holds the queued change while at limit.
    expect(await startNextChange(deps, liveApp.id)).toBeUndefined();
    expect(startWorkflow).not.toHaveBeenCalled();

    // Raising the limit clears limitReason and allows building waiting changes.
    await setTenantSpendingLimits(db, owner.tenantId, {
      monthlyLimitUsd: 50,
      confirmAboveUsd: null,
    });
    const started = await buildWaitingChanges(deps, liveApp.id);
    try {
      expect(started.id).toBe(requested.build.id);
      expect(started.status).toBe("running");
      expect(started.limitReason).toBeNull();
      expect(startWorkflow).toHaveBeenCalledOnce();
    } finally {
      await finishBuild(db, started.id);
    }
  });

  it("stops a running build mid-flight with a warning event when the monthly limit is reached", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada MidBuild" });
    await setTenantSpendingLimits(db, owner.tenantId, {
      monthlyLimitUsd: 5,
      confirmAboveUsd: null,
    });

    const project = await createProject(db, { name: "MidCap", tenantId: owner.tenantId });
    await transition(db, project.id, ["draft"], { status: "spec_ready", spec: "## Features" });
    const [runningBuild] = await db
      .insert(builds)
      .values({ projectId: project.id, kind: "initial", request: "spec", status: "running" })
      .returning();

    try {
      await spend(project.id, runningBuild.id, 5.25, "initial");

      const dataDir = mkdtempSync(join(tmpdir(), "schmeide-limit-act-"));
      const config: Config = {
        dataDir,
        template: "",
        agentModels: { fallback: "sonnet", byKind: {} },
        claudeBin: undefined,
        makeBin: "make",
        builderPlugin: BUILDER_PLUGIN,
      };
      const activities = createActivities(deps, config);
      const env = new MockActivityEnvironment();

      const caught = await env
        .run(activities.runAgent, { buildId: runningBuild.id, round: 1 })
        .catch((error: unknown) => error);

      expect(caught).toBeInstanceOf(ApplicationFailure);
      expect((caught as ApplicationFailure).type).toBe(SPENDING_LIMIT_ERROR_TYPE);
      expect((caught as ApplicationFailure).nonRetryable).toBe(true);

      const events = await db
        .select()
        .from(buildEvents)
        .where(eq(buildEvents.buildId, runningBuild.id));
      expect(events).toEqual([
        expect.objectContaining({
          kind: "warning",
          message: expect.stringMatching(/monthly spending limit/i),
        }),
      ]);
    } finally {
      await finishBuild(db, runningBuild.id, undefined, "canceled");
    }
  });
});

describe("idempotent 50%, 80%, and 100% usage alerts", () => {
  it("delivers usage50, usage80, and usage100 once per billing period to owners only via the folder sink", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada Alerts" });
    const editor = await aSignedInPerson(app, deps, { name: "Bob Editor", joins: owner.tenantId });
    const ownerId = await userIdOf(owner.email);
    const mailDir = mkdtempSync(join(tmpdir(), "schmeide-usage-alerts-"));
    const emailService = createPlatformEmailService(db, createFolderMailSender(mailDir));
    const project = await createProject(db, { name: "Bakery", tenantId: owner.tenantId });
    const month = formatMonthUtc(new Date());

    // Set a $20 monthly allowance so $10 = 50%, $16 = 80%, $20 = 100%.
    await db
      .insert(tenantSpending)
      .values({ tenantId: owner.tenantId, allowanceUsd: 20, hostingUsdPerApp: 5 });

    // Record $10 charged (50% crossed).
    await db.insert(builds).values({
      projectId: project.id,
      kind: "initial",
      request: "First build",
      status: "passed",
      startedAt: new Date(),
      finishedAt: new Date(),
      charged: true,
      chargedUsd: 10,
    });

    const at50 = await checkAndSendUsageAlerts(
      db,
      owner.tenantId,
      month,
      emailService,
      "https://schmeide.app"
    );
    expect(at50).toEqual([
      expect.objectContaining({
        threshold: 50,
        recipient: owner.email,
        result: expect.objectContaining({ status: "sent" }),
      }),
    ]);

    // Re-checking sends no duplicate (and never emails the editor).
    const repeat50 = await checkAndSendUsageAlerts(
      db,
      owner.tenantId,
      month,
      emailService,
      "https://schmeide.app"
    );
    expect(repeat50).toEqual([
      expect.objectContaining({
        threshold: 50,
        recipient: owner.email,
        result: { status: "duplicate" },
      }),
    ]);

    // Owner disables optional usage80, then spend reaches $20 (80% and 100% crossed).
    await emailService.setPreferences(ownerId, { preferences: { usage80: false } });
    const [secondBuild] = await db
      .insert(builds)
      .values({
        projectId: project.id,
        kind: "change",
        request: "Big change",
        status: "running",
        startedAt: new Date(),
      })
      .returning();
    await spend(project.id, secondBuild.id, 10, "change");

    // finishBuild triggers usage alert checks automatically via config.checkUsageAlerts.
    const dataDir = mkdtempSync(join(tmpdir(), "schmeide-alert-finish-"));
    const activities = createActivities(deps, {
      dataDir,
      template: "",
      agentModels: { fallback: "sonnet", byKind: {} },
      claudeBin: undefined,
      makeBin: "make",
      builderPlugin: BUILDER_PLUGIN,
      checkUsageAlerts: createUsageAlertChecker(db, emailService, "https://schmeide.app"),
    });
    await activities.finishBuild(secondBuild.id);
    // Retrying finishBuild sends nothing more.
    await activities.finishBuild(secondBuild.id);

    const jsonFiles = readdirSync(mailDir)
      .filter((name) => name.endsWith(".json"))
      .sort();
    expect(jsonFiles).toHaveLength(2);
    const records = jsonFiles.map(
      (file) => JSON.parse(readFileSync(join(mailDir, file), "utf8")) as FolderMailRecord
    );
    expect(records.every((record) => record.to === owner.email)).toBe(true);
    expect(records.some((record) => record.to === editor.email)).toBe(false);
    expect(records.map((record) => record.subject)).toEqual(
      expect.arrayContaining([expect.stringContaining("50%"), expect.stringContaining("100%")])
    );

    const storedEvents = await db.select().from(sentEmails).where(eq(sentEmails.userId, ownerId));
    expect(storedEvents.map((row) => row.emailId).sort()).toEqual(["usage100", "usage50"]);
  });
});
