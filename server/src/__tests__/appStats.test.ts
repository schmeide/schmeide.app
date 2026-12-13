import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import { appStats, projectStatsState } from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import {
  APP_STATS_ENDPOINT,
  APP_STATS_REFRESH_COOLDOWN_MS,
  APP_STATS_UNSUPPORTED_MESSAGE,
  collectAllLiveAppStats,
  ensureProjectStatsSecret,
  rotateProjectStatsSecret,
} from "../services/appStats.ts";
import { createProject, deleteProjectRows, transition } from "../services/projects.ts";
import { aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

let activeStatsFetch: typeof fetch | undefined;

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
  statsFetch: (input, init) =>
    activeStatsFetch ? activeStatsFetch(input, init) : fetch(input, init),
  auth: testAuth(db),
  providers: [],
};
const app = buildApp(deps);
afterAll(() => app.close());

beforeEach(() => {
  activeStatsFetch = undefined;
});

const makeLiveProject = async (tenantId: number, previewUrl: string) => {
  const project = await createProject(db, {
    name: `Stats ${randomUUID().slice(0, 6)}`,
    tenantId,
  });
  return transition(db, project.id, ["draft"], {
    status: "live",
    previewUrl,
    productionCommit: "a".repeat(40),
  });
};

const startFakeApp = async (
  handler: (req: IncomingMessage, res: ServerResponse) => void
): Promise<{ readonly url: string; readonly close: () => Promise<void> }> => {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      ),
  };
};

describe("app user stats collection and API", () => {
  it("collects a live app's stats with Bearer auth while isolating a failing app", async () => {
    const owner = await aSignedInPerson(app, deps);
    const seenAuth: string[] = [];

    const healthyServer = await startFakeApp((req, res) => {
      if (req.url?.startsWith(APP_STATS_ENDPOINT)) {
        seenAuth.push(req.headers.authorization ?? "");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            hasAccounts: true,
            days: [
              {
                day: "2026-12-12",
                users: { total: 25, active: 10, new: 3, returning: 7 },
                events: { appointment_booked: 12 },
              },
            ],
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const brokenServer = await startFakeApp((_req, res) => {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("boom");
    });

    try {
      const healthy = await makeLiveProject(owner.tenantId, healthyServer.url);
      const broken = await makeLiveProject(owner.tenantId, brokenServer.url);
      const expectedSecret = await ensureProjectStatsSecret(db, healthy.id);

      const summary = await collectAllLiveAppStats(db, {
        now: new Date("2026-12-13T12:00:00Z"),
      });

      expect(summary.collected).toBeGreaterThanOrEqual(1);
      expect(summary.failed).toBeGreaterThanOrEqual(1);
      expect(summary.errors.some((entry) => entry.projectId === broken.id)).toBe(true);
      expect(seenAuth).toEqual([`Bearer ${expectedSecret}`]);

      const stored = await db.select().from(appStats).where(eq(appStats.projectId, healthy.id));
      expect(stored).toHaveLength(1);
      expect(stored[0].day).toBe("2026-12-12");
      expect(stored[0].data).toEqual({
        hasAccounts: true,
        users: { total: 25, active: 10, new: 3, returning: 7 },
        events: { appointment_booked: 12 },
      });

      const [healthyState] = await db
        .select()
        .from(projectStatsState)
        .where(eq(projectStatsState.projectId, healthy.id));
      expect(healthyState.status).toBe("available");

      const [brokenState] = await db
        .select()
        .from(projectStatsState)
        .where(eq(projectStatsState.projectId, broken.id));
      expect(brokenState.status).toBe("error");
      expect(brokenState.lastError).toContain("HTTP 500");

      // Owner can read stats via tRPC and never sees statsSecret.
      const ownResponse = await callApi(
        app,
        "projects.stats",
        { id: healthy.id, from: "2026-12-01", to: "2026-12-13" },
        owner.cookie
      );
      expect(ownResponse.status).toBe(200);
      expect(ownResponse.data).toMatchObject({
        status: "available",
        days: [
          {
            day: "2026-12-12",
            data: {
              hasAccounts: true,
              users: { total: 25, active: 10, new: 3, returning: 7 },
              events: { appointment_booked: 12 },
            },
          },
        ],
      });
      expect(JSON.stringify(ownResponse.data)).not.toContain(expectedSecret);

      // Tenant isolation: another business gets NOT_FOUND.
      const other = await aSignedInPerson(app, deps, { name: "Mallory" });
      const forbidden = await callApi(app, "projects.stats", { id: healthy.id }, other.cookie);
      expect(forbidden.code).toBe("NOT_FOUND");
    } finally {
      await Promise.all([healthyServer.close(), brokenServer.close()]);
    }
  });

  it("enforces the 1-hour throttle on on-demand refresh and reports unsupported on 404", async () => {
    const owner = await aSignedInPerson(app, deps);
    const live = await makeLiveProject(owner.tenantId, "https://refresh-app.apps.example");
    const legacy = await makeLiveProject(owner.tenantId, "https://legacy-app.apps.example");

    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith("https://legacy-app.apps.example")) {
        return new Response("Not Found", { status: 404 });
      }
      return new Response(
        JSON.stringify({
          day: "2026-12-13",
          users: { total: 8, active: 3, new: 1, returning: 2 },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });
    activeStatsFetch = fetchMock as unknown as typeof fetch;

    const first = await callApi(
      app,
      "projects.stats",
      { id: live.id, from: "2026-12-01", to: "2026-12-13", refresh: true },
      owner.cookie
    );
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({ status: "available", canRefresh: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Immediate second refresh is throttled and does not hit the app again.
    const second = await callApi(
      app,
      "projects.stats",
      { id: live.id, from: "2026-12-01", to: "2026-12-13", refresh: true },
      owner.cookie
    );
    expect(second.status).toBe(200);
    expect(second.data).toMatchObject({ status: "available", canRefresh: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Once the last refresh is over an hour old, refresh runs again.
    await db
      .update(projectStatsState)
      .set({ lastRefreshedAt: new Date(Date.now() - APP_STATS_REFRESH_COOLDOWN_MS - 1000) })
      .where(eq(projectStatsState.projectId, live.id));
    const third = await callApi(
      app,
      "projects.stats",
      { id: live.id, from: "2026-12-01", to: "2026-12-13", refresh: true },
      owner.cookie
    );
    expect(third.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 404 sets unsupported status and plain-language message.
    const unsupported = await callApi(
      app,
      "projects.stats",
      { id: legacy.id, refresh: true },
      owner.cookie
    );
    expect(unsupported.status).toBe(200);
    expect(unsupported.data).toMatchObject({
      status: "unsupported",
      message: APP_STATS_UNSUPPORTED_MESSAGE,
      days: [],
    });
  });

  it("rotates per-project stats secrets and removes stats rows when deleteProjectRows runs", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await makeLiveProject(owner.tenantId, "https://cleanup.apps.example");

    const firstSecret = await ensureProjectStatsSecret(db, project.id);
    expect(firstSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(await ensureProjectStatsSecret(db, project.id)).toBe(firstSecret);

    const rotatedSecret = await rotateProjectStatsSecret(db, project.id);
    expect(rotatedSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(rotatedSecret).not.toBe(firstSecret);

    await db.insert(appStats).values({
      projectId: project.id,
      day: "2026-12-13",
      data: { users: { total: 4, active: 2, new: 1, returning: 1 } },
    });

    await deleteProjectRows(db, project.id);

    expect(await db.select().from(appStats).where(eq(appStats.projectId, project.id))).toEqual([]);
    expect(
      await db.select().from(projectStatsState).where(eq(projectStatsState.projectId, project.id))
    ).toEqual([]);
  });
});
