import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import { appStats, appTrafficDaily, builds, userActivity, users } from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import {
  APP_TRAFFIC_RETENTION_DAYS,
  ingestTraefikAccessLogs,
  recordUserSignIn,
  utcDay,
} from "../services/activity.ts";
import { createProject, deleteProjectRows, transition } from "../services/projects.ts";
import { sweepExpired } from "../services/retention.ts";
import { aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const deps: AppContext = {
  db,
  workflows: { start: vi.fn(async () => ({}) as never), getHandle: vi.fn() as never },
  taskQueue: "test",
  interviewer: vi.fn(),
  siteFetcher: vi.fn(),
  websiteReader: vi.fn(),
  files: { put: vi.fn(), get: vi.fn(), remove: vi.fn(), removeProject: vi.fn() },
  reader: vi.fn(),
  resources: {} as never,
  auth: testAuth(db),
  providers: [],
};
const app = buildApp(deps);
afterAll(() => app.close());

const CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const makeLiveProject = async (tenantId: number, suffix: string) => {
  const project = await createProject(db, { name: `App ${suffix}`, tenantId });
  const host = `app-${suffix}`;
  return transition(db, project.id, ["draft"], {
    status: "live",
    host,
    previewUrl: `https://${host}.apps.test`,
    stagingUrl: `https://${host}--staging.apps.test`,
    productionCommit: "a".repeat(40),
  });
};

describe("app traffic ingestion, projects.get, and projects.stats (#334)", () => {
  it("ingests production + staging logs, records zero-traffic days, and surfaces traffic on projects.get and projects.stats", async () => {
    const owner = await aSignedInPerson(app, deps);
    const suffix = randomUUID().slice(0, 8);
    const active = await makeLiveProject(owner.tenantId, `busy-${suffix}`);
    const quiet = await makeLiveProject(owner.tenantId, `quiet-${suffix}`);

    const today = utcDay(new Date());
    const firstVisit = `${today}T08:00:00.000Z`;
    const latestVisit = `${today}T14:30:00.000Z`;
    const stagingVisit = `${today}T16:00:00.000Z`;

    const lines = [
      JSON.stringify({
        RequestHost: `${active.host}.apps.test`,
        RequestPath: "/",
        ClientHost: "198.51.100.11",
        "request_User-Agent": CHROME_UA,
        StartUTC: firstVisit,
      }),
      JSON.stringify({
        RequestHost: `${active.host}.apps.test`,
        RequestPath: "/invoices",
        ClientHost: "198.51.100.12",
        "request_User-Agent": CHROME_UA,
        StartUTC: latestVisit,
      }),
      // Health probe excluded.
      JSON.stringify({
        RequestHost: `${active.host}.apps.test`,
        RequestPath: "/api/healthz",
        ClientHost: "10.0.0.1",
        "request_User-Agent": "kube-probe/1.31",
        StartUTC: `${today}T17:00:00.000Z`,
      }),
      // Bot counted separately.
      JSON.stringify({
        RequestHost: `${active.host}.apps.test`,
        RequestPath: "/",
        ClientHost: "66.249.66.1",
        "request_User-Agent": "Googlebot/2.1",
        StartUTC: `${today}T18:00:00.000Z`,
      }),
      // Staging traffic tracked separately from production.
      JSON.stringify({
        RequestHost: `${active.host}--staging.apps.test`,
        RequestPath: "/",
        ClientHost: "198.51.100.11",
        "request_User-Agent": CHROME_UA,
        StartUTC: stagingVisit,
      }),
    ];

    await ingestTraefikAccessLogs(db, lines, { day: today, salt: "test-salt" });

    // An empty follow-up run must not wipe already-recorded traffic for the same day.
    await ingestTraefikAccessLogs(db, [], { day: today, salt: "test-salt" });

    const activeRows = await db
      .select()
      .from(appTrafficDaily)
      .where(eq(appTrafficDaily.projectId, active.id));
    const prodRow = activeRows.find((row) => row.copy === "production" && row.day === today);
    const stagingRow = activeRows.find((row) => row.copy === "staging" && row.day === today);
    expect(prodRow).toMatchObject({
      requests: 2,
      distinctVisitors: 2,
      botRequests: 1,
      lastRequestAt: new Date(latestVisit),
    });
    expect(stagingRow).toMatchObject({
      requests: 1,
      distinctVisitors: 1,
      botRequests: 0,
      lastRequestAt: new Date(stagingVisit),
    });

    // Quiet app gets an explicit zero-traffic row.
    const quietRows = await db
      .select()
      .from(appTrafficDaily)
      .where(eq(appTrafficDaily.projectId, quiet.id));
    expect(quietRows.find((row) => row.copy === "production" && row.day === today)).toMatchObject({
      requests: 0,
      distinctVisitors: 0,
      botRequests: 0,
      lastRequestAt: null,
    });

    // projects.get returns production lastVisitAt (ISO string over callApi) and visitsLast30Days.
    const gotActive = await callApi(app, "projects.get", { id: active.id }, owner.cookie);
    expect(gotActive.status).toBe(200);
    expect(gotActive.data.lastVisitAt).toBe(latestVisit);
    expect(gotActive.data.visitsLast30Days).toBe(2);

    const gotQuiet = await callApi(app, "projects.get", { id: quiet.id }, owner.cookie);
    expect(gotQuiet.status).toBe(200);
    expect(gotQuiet.data.lastVisitAt).toBeNull();
    expect(gotQuiet.data.visitsLast30Days).toBe(0);

    // projects.stats joins ingress traffic into visits when app_stats lacks data.visits.
    await db.insert(appStats).values({
      projectId: active.id,
      day: today,
      data: { users: { total: 5, active: 2, new: 1, returning: 1 } },
    });
    const statsResp = await callApi(
      app,
      "projects.stats",
      { id: active.id, from: today, to: today },
      owner.cookie
    );
    expect(statsResp.status).toBe(200);
    expect(statsResp.data.status).toBe("available");
    expect(statsResp.data.days).toEqual([
      expect.objectContaining({
        day: today,
        data: {
          users: { total: 5, active: 2, new: 1, returning: 1 },
          visits: { total: 2, mobile: 0, desktop: 0 },
        },
      }),
    ]);

    // deleteProjectRows cleans up app_traffic_daily for the deleted project only.
    await deleteProjectRows(db, active.id);
    expect(
      await db.select().from(appTrafficDaily).where(eq(appTrafficDaily.projectId, active.id))
    ).toEqual([]);
    expect(
      await db.select().from(appTrafficDaily).where(eq(appTrafficDaily.projectId, quiet.id))
    ).not.toEqual([]);
  });
});

describe("sign-in activity and business.activity (#334)", () => {
  it("records sign-in timestamps and returns tenant-isolated business activity", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Olive Owner" });
    const editor = await aSignedInPerson(app, deps, { name: "Ed Editor", joins: owner.tenantId });
    const outsider = await aSignedInPerson(app, deps, { name: "Mallory Outsider" });

    const [ownerRow] = await db.select().from(users).where(eq(users.email, owner.email));
    const [editorRow] = await db.select().from(users).where(eq(users.email, editor.email));

    // Sign-in hook already recorded activity rows for both users.
    const [ownerAct] = await db
      .select()
      .from(userActivity)
      .where(eq(userActivity.userId, ownerRow.id));
    expect(ownerAct).toBeDefined();

    // Advance to deterministic timestamps ahead of the sign-in hook; older timestamps must not win.
    const baseMs = Date.now() + 3_600_000;
    const ownerSignIn = new Date(baseMs);
    const olderOwnerSignIn = new Date(baseMs - 86_400_000);
    const editorSignIn = new Date(baseMs + 60_000);
    await recordUserSignIn(db, ownerRow.id, ownerSignIn);
    await recordUserSignIn(db, ownerRow.id, olderOwnerSignIn);
    await recordUserSignIn(db, editorRow.id, editorSignIn);

    const project = await createProject(db, { name: "Shop", tenantId: owner.tenantId });
    const buildFinishedAt = new Date("2026-12-11T12:30:00.000Z");
    await db.insert(builds).values({
      projectId: project.id,
      kind: "initial",
      request: "Build shop",
      status: "passed",
      startedAt: new Date("2026-12-11T12:00:00.000Z"),
      finishedAt: buildFinishedAt,
    });

    const resp = await callApi(app, "business.activity", undefined, owner.cookie);
    expect(resp.status).toBe(200);
    expect(resp.data).toEqual({
      members: [
        {
          userId: ownerRow.id,
          email: owner.email,
          name: "Olive Owner",
          role: "owner",
          lastSignInAt: ownerSignIn.toISOString(),
        },
        {
          userId: editorRow.id,
          email: editor.email,
          name: "Ed Editor",
          role: "editor",
          lastSignInAt: editorSignIn.toISOString(),
        },
      ],
      lastOwnerSignInAt: ownerSignIn.toISOString(),
      lastMemberSignInAt: editorSignIn.toISOString(),
      lastAppChangeAt: buildFinishedAt.toISOString(),
    });

    // Tenant isolation: outsider sees only their own business (no builds, no Olive/Ed).
    const outsiderResp = await callApi(app, "business.activity", undefined, outsider.cookie);
    expect(outsiderResp.status).toBe(200);
    expect(outsiderResp.data.members.map((m: { email: string }) => m.email)).toEqual([
      outsider.email,
    ]);
    expect(outsiderResp.data.lastAppChangeAt).toBeNull();
    expect(Number.isNaN(Date.parse(outsiderResp.data.lastOwnerSignInAt))).toBe(false);
  });
});

describe("app_traffic retention sweep (#334)", () => {
  it("deletes rows older than retention while keeping recent rows", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await createProject(db, {
      name: `Retention ${randomUUID().slice(0, 6)}`,
      tenantId: owner.tenantId,
    });
    const now = new Date();
    const dayMs = 86_400_000;
    const expiredDay = utcDay(new Date(now.getTime() - (APP_TRAFFIC_RETENTION_DAYS + 2) * dayMs));
    const recentDay = utcDay(new Date(now.getTime() - 5 * dayMs));

    await db.insert(appTrafficDaily).values([
      {
        projectId: project.id,
        copy: "production",
        day: expiredDay,
        requests: 40,
        distinctVisitors: 12,
        botRequests: 3,
        lastRequestAt: new Date(`${expiredDay}T10:00:00.000Z`),
      },
      {
        projectId: project.id,
        copy: "production",
        day: recentDay,
        requests: 15,
        distinctVisitors: 6,
        botRequests: 1,
        lastRequestAt: new Date(`${recentDay}T10:00:00.000Z`),
      },
    ]);

    const dataDir = mkdtempSync(join(tmpdir(), "schmeide-activity-retention-"));
    try {
      const removed = await sweepExpired(db, dataDir, now, join(dataDir, "claude"));
      expect(removed.app_traffic).toBeGreaterThanOrEqual(1);

      const remaining = await db
        .select()
        .from(appTrafficDaily)
        .where(eq(appTrafficDaily.projectId, project.id));
      expect(remaining.map((row) => row.day)).toEqual([recentDay]);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
