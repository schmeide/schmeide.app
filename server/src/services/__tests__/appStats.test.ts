import { ScheduleAlreadyRunning } from "@temporalio/client";
import { describe, expect, it, vi } from "vitest";
import { appObjects, databaseSecret, STATS_SECRET_ENV, type AppCopy } from "../../kube/apps.ts";
import {
  APP_STATS_REFRESH_COOLDOWN_MS,
  APP_STATS_SCHEDULE_ID,
  APP_STATS_UNSUPPORTED_MESSAGE,
  appStatsBaseUrl,
  appStatsPayloadSchema,
  collectAllLiveAppStatsWithStore,
  collectStatsForProjectWithStore,
  ensureAppStatsSchedule,
  fetchAppStats,
  generateStatsSecret,
  getProjectStatsWithStore,
  normalizeStatsPayload,
  statsQuerySchema,
  type AppStatsDayData,
  type AppStatsProjectRecord,
  type AppStatsStateRecord,
  type AppStatsStore,
  type AppTrafficDayRecord,
  type StoredAppStatsRow,
} from "../appStats.ts";

const jsonResponse = (status: number, body: unknown): Response =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const createMemoryStore = (
  initial: {
    readonly projects?: readonly AppStatsProjectRecord[];
    readonly states?: readonly AppStatsStateRecord[];
    readonly days?: readonly StoredAppStatsRow[];
    readonly traffic?: readonly (AppTrafficDayRecord & { readonly projectId: number })[];
  } = {}
) => {
  const projectMap = new Map(
    (initial.projects ?? []).map((project) => [project.id, { ...project }])
  );
  const stateMap = new Map((initial.states ?? []).map((state) => [state.projectId, { ...state }]));
  const dayMap = new Map(
    (initial.days ?? []).map((row) => [`${row.projectId}:${row.day}`, { ...row }])
  );

  const store: AppStatsStore = {
    findProject: async (projectId) => projectMap.get(projectId) ?? null,
    listLiveProjects: async () =>
      [...projectMap.values()].filter(
        (project) =>
          project.status === "live" &&
          (project.previewUrl !== null || project.productionCommit !== null)
      ),
    getState: async (projectId) => stateMap.get(projectId) ?? null,
    ensureSecret: async (projectId) => {
      const existing = stateMap.get(projectId);
      if (existing) return existing.statsSecret;
      const created: AppStatsStateRecord = {
        projectId,
        statsSecret: generateStatsSecret(),
        status: "unknown",
        lastRefreshedAt: null,
        lastError: null,
        updatedAt: new Date("2026-12-13T00:00:00Z"),
      };
      stateMap.set(projectId, created);
      return created.statsSecret;
    },
    saveState: async (projectId, patch) => {
      const existing = stateMap.get(projectId);
      const next: AppStatsStateRecord = {
        projectId,
        statsSecret: existing?.statsSecret ?? generateStatsSecret(),
        status: patch.status,
        lastRefreshedAt: patch.lastRefreshedAt,
        lastError: patch.lastError,
        updatedAt: patch.updatedAt,
      };
      stateMap.set(projectId, next);
      return next;
    },
    upsertDays: async (projectId, entries, fetchedAt) => {
      for (const { day, ...data } of entries) {
        const key = `${projectId}:${day}`;
        const existing = dayMap.get(key);
        const merged: AppStatsDayData =
          data.visits === undefined && existing?.data.visits !== undefined
            ? { ...data, visits: existing.data.visits }
            : data;
        dayMap.set(key, { projectId, day, data: merged, fetchedAt });
      }
    },
    listDays: async (projectId, from, to) =>
      [...dayMap.values()]
        .filter((row) => row.projectId === projectId && row.day >= from && row.day <= to)
        .sort((left, right) => left.day.localeCompare(right.day)),
    listProductionTraffic: async (projectId, from, to) =>
      (initial.traffic ?? [])
        .filter((row) => row.projectId === projectId && row.day >= from && row.day <= to)
        .sort((left, right) => left.day.localeCompare(right.day)),
  };

  return { store, projectMap, stateMap, dayMap };
};

describe("appStatsPayloadSchema and statsQuerySchema", () => {
  it("accepts multi-day, single-day, and current-day summary payloads", () => {
    const now = new Date("2026-12-13T15:00:00Z");

    const multi = appStatsPayloadSchema.parse({
      hasAccounts: true,
      days: [
        {
          day: "2026-12-12",
          users: { total: 20, active: 8, new: 2, returning: 6 },
          events: { invoice_created: 14 },
          funnel: [
            { label: "Visited", count: 50 },
            { label: "Created invoice", count: 14 },
          ],
          cohorts: [{ week: "2026-W49", joined: 10, returned: 6 }],
        },
        {
          day: "2026-12-11",
          users: { total: 18, active: 6, new: 1, returning: 5 },
        },
      ],
    });
    expect(normalizeStatsPayload(multi, now)).toEqual([
      {
        day: "2026-12-11",
        users: { total: 18, active: 6, new: 1, returning: 5 },
        hasAccounts: true,
      },
      {
        day: "2026-12-12",
        users: { total: 20, active: 8, new: 2, returning: 6 },
        events: { invoice_created: 14 },
        funnel: [
          { label: "Visited", count: 50 },
          { label: "Created invoice", count: 14 },
        ],
        cohorts: [{ week: "2026-W49", joined: 10, returned: 6 }],
        hasAccounts: true,
      },
    ]);

    const single = appStatsPayloadSchema.parse({
      day: "2026-12-10",
      hasAccounts: false,
      visits: { total: 120, mobile: 80, desktop: 40 },
    });
    expect(normalizeStatsPayload(single, now)).toEqual([
      {
        day: "2026-12-10",
        hasAccounts: false,
        visits: { total: 120, mobile: 80, desktop: 40 },
      },
    ]);

    const summary = appStatsPayloadSchema.parse({
      users: { total: 5, active: 3, new: 1, returning: 2 },
      events: { booking_saved: 4 },
    });
    expect(normalizeStatsPayload(summary, now)).toEqual([
      {
        day: "2026-12-13",
        users: { total: 5, active: 3, new: 1, returning: 2 },
        events: { booking_saved: 4 },
      },
    ]);
  });

  it("rejects malformed stats payloads and reversed date ranges", () => {
    expect(appStatsPayloadSchema.safeParse({ days: "not-an-array" }).success).toBe(false);
    expect(appStatsPayloadSchema.safeParse({ error: "unexpected" }).success).toBe(false);
    expect(
      appStatsPayloadSchema.safeParse({ users: { total: -1, active: 0, new: 0, returning: 0 } })
        .success
    ).toBe(false);

    expect(
      statsQuerySchema.safeParse({ id: 7, from: "2026-12-01", to: "2026-12-13" }).success
    ).toBe(true);
    expect(
      statsQuerySchema.safeParse({ id: 7, from: "2026-12-14", to: "2026-12-13" }).success
    ).toBe(false);
    expect(statsQuerySchema.safeParse({ id: 7, from: "not-a-date" }).success).toBe(false);
  });
});

describe("fetchAppStats", () => {
  it("sends Bearer auth and date range params and parses a valid response", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse(200, {
        days: [{ day: "2026-12-12", users: { total: 12, active: 4, new: 1, returning: 3 } }],
      })
    );

    const result = await fetchAppStats({
      url: "https://bakery.apps.example/",
      secret: "top-secret-hex",
      from: "2026-12-01",
      to: "2026-12-12",
      fetchFn: fetchFn as unknown as typeof fetch,
      now: new Date("2026-12-13T00:00:00Z"),
    });

    expect(result).toEqual({
      kind: "ok",
      days: [{ day: "2026-12-12", users: { total: 12, active: 4, new: 1, returning: 3 } }],
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(calledUrl).toBe(
      "https://bakery.apps.example/api/_schmeide/stats?from=2026-12-01&to=2026-12-12"
    );
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer top-secret-hex");
  });

  it("treats 404 and 501 as unsupported without retrying", async () => {
    for (const status of [404, 501] as const) {
      const fetchFn = vi.fn(async () => new Response("Not Found", { status }));
      const result = await fetchAppStats({
        url: "https://old-app.apps.example",
        secret: "abc",
        fetchFn: fetchFn as unknown as typeof fetch,
      });
      expect(result).toEqual({ kind: "unsupported" });
      expect(fetchFn).toHaveBeenCalledTimes(1);
    }
  });

  it("retries once on transient 5xx or network errors and never throws", async () => {
    const transient500 = vi
      .fn()
      .mockResolvedValueOnce(new Response("Unavailable", { status: 503 }))
      .mockResolvedValueOnce(jsonResponse(200, { day: "2026-12-12", events: { order_placed: 9 } }));

    const recovered = await fetchAppStats({
      url: "https://flaky.apps.example",
      secret: "abc",
      fetchFn: transient500 as unknown as typeof fetch,
    });
    expect(recovered).toEqual({
      kind: "ok",
      days: [{ day: "2026-12-12", events: { order_placed: 9 } }],
    });
    expect(transient500).toHaveBeenCalledTimes(2);

    const networkFail = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const failed = await fetchAppStats({
      url: "https://down.apps.example",
      secret: "abc",
      fetchFn: networkFail as unknown as typeof fetch,
    });
    expect(failed).toEqual({ kind: "error", message: "ECONNREFUSED" });
    expect(networkFail).toHaveBeenCalledTimes(2);
  });

  it("returns error on invalid JSON or 401 without retrying", async () => {
    const badJson = vi.fn(async () => new Response("<html>oops</html>", { status: 200 }));
    const badJsonResult = await fetchAppStats({
      url: "https://broken.apps.example",
      secret: "abc",
      fetchFn: badJson as unknown as typeof fetch,
    });
    expect(badJsonResult.kind).toBe("error");
    expect(badJson).toHaveBeenCalledTimes(1);

    const unauthorized = vi.fn(async () => new Response("Unauthorized", { status: 401 }));
    const unauthResult = await fetchAppStats({
      url: "https://broken.apps.example",
      secret: "abc",
      fetchFn: unauthorized as unknown as typeof fetch,
    });
    expect(unauthResult).toEqual({
      kind: "error",
      message: "Stats endpoint rejected credentials (HTTP 401)",
    });
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });
});

describe("collectAllLiveAppStatsWithStore and getProjectStatsWithStore", () => {
  it("isolates failing apps so healthy live apps are still collected", async () => {
    const now = new Date("2026-12-13T12:00:00Z");
    const { store, dayMap, stateMap } = createMemoryStore({
      projects: [
        {
          id: 1,
          tenantId: 10,
          status: "live",
          previewUrl: "https://healthy.apps.example",
          productionCommit: "a".repeat(40),
        },
        {
          id: 2,
          tenantId: 10,
          status: "live",
          previewUrl: "https://failing.apps.example",
          productionCommit: "b".repeat(40),
        },
        {
          id: 3,
          tenantId: 20,
          status: "live",
          previewUrl: "https://legacy.apps.example",
          productionCommit: "c".repeat(40),
        },
        {
          id: 4,
          tenantId: 20,
          status: "stopped",
          previewUrl: null,
          productionCommit: "d".repeat(40),
        },
      ],
    });

    const fetchFn = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith("https://healthy.apps.example")) {
        return jsonResponse(200, {
          days: [{ day: "2026-12-12", users: { total: 42, active: 15, new: 3, returning: 12 } }],
        });
      }
      if (url.startsWith("https://failing.apps.example")) {
        throw new Error("socket hang up");
      }
      if (url.startsWith("https://legacy.apps.example")) {
        return new Response("Not Found", { status: 404 });
      }
      throw new Error(`Unexpected URL ${url}`);
    });

    const summary = await collectAllLiveAppStatsWithStore(store, {
      fetchFn: fetchFn as unknown as typeof fetch,
      now,
    });

    expect(summary).toEqual({
      total: 3,
      collected: 1,
      unsupported: 1,
      failed: 1,
      errors: [{ projectId: 2, message: "socket hang up" }],
    });
    expect(dayMap.get("1:2026-12-12")?.data).toEqual({
      users: { total: 42, active: 15, new: 3, returning: 12 },
    });
    expect(stateMap.get(1)?.status).toBe("available");
    expect(stateMap.get(2)?.status).toBe("error");
    expect(stateMap.get(3)?.status).toBe("unsupported");
  });

  it("uses internal cluster Service URL in Kubernetes mode and previewUrl in host mode", async () => {
    const project: AppStatsProjectRecord = {
      id: 7,
      tenantId: 3,
      status: "live",
      previewUrl: "http://localhost:8100",
      productionCommit: "a".repeat(40),
    };
    expect(appStatsBaseUrl(project, { kubernetes: true })).toBe(
      "http://app-7.tenant-3.svc.cluster.local:8080"
    );
    expect(appStatsBaseUrl(project, { kubernetes: false })).toBe("http://localhost:8100");

    const { store } = createMemoryStore({ projects: [project] });
    const fetchFn = vi.fn(async () =>
      jsonResponse(200, { day: "2026-12-13", events: { sign_in: 5 } })
    );
    await collectStatsForProjectWithStore(store, project, {
      fetchFn: fetchFn as unknown as typeof fetch,
      kubernetes: true,
      now: new Date("2026-12-13T10:00:00Z"),
    });
    expect(String((fetchFn.mock.calls[0] as unknown as [string])[0])).toBe(
      "http://app-7.tenant-3.svc.cluster.local:8080/api/_schmeide/stats"
    );
  });

  it("enforces at-most-once-per-hour on-demand refresh and returns unsupported message on 404", async () => {
    const project: AppStatsProjectRecord = {
      id: 11,
      tenantId: 5,
      status: "live",
      previewUrl: "https://shop.apps.example",
      productionCommit: "e".repeat(40),
    };
    const { store } = createMemoryStore({ projects: [project] });
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(200, {
          days: [{ day: "2026-12-13", users: { total: 10, active: 4, new: 2, returning: 2 } }],
        })
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          days: [{ day: "2026-12-13", users: { total: 15, active: 7, new: 5, returning: 2 } }],
        })
      );

    const t0 = new Date("2026-12-13T10:00:00Z");
    const first = await getProjectStatsWithStore(
      store,
      project.id,
      { refresh: true },
      { fetchFn: fetchFn as unknown as typeof fetch, now: t0 }
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(first.status).toBe("available");
    expect(first.canRefresh).toBe(false);
    expect(first.lastRefreshedAt).toEqual(t0);
    expect(first.days).toHaveLength(1);
    expect(first.days[0].data.users?.total).toBe(10);
    expect("statsSecret" in first).toBe(false);

    // 30 minutes later: refresh is throttled; stored data still returned without fetching.
    const t30 = new Date(t0.getTime() + APP_STATS_REFRESH_COOLDOWN_MS / 2);
    const throttled = await getProjectStatsWithStore(
      store,
      project.id,
      { refresh: true },
      { fetchFn: fetchFn as unknown as typeof fetch, now: t30 }
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(throttled.canRefresh).toBe(false);
    expect(throttled.days[0].data.users?.total).toBe(10);

    // 60 minutes later: refresh is allowed again.
    const t60 = new Date(t0.getTime() + APP_STATS_REFRESH_COOLDOWN_MS);
    const refreshed = await getProjectStatsWithStore(
      store,
      project.id,
      { refresh: true },
      { fetchFn: fetchFn as unknown as typeof fetch, now: t60 }
    );
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(refreshed.days[0].data.users?.total).toBe(15);
    expect(refreshed.lastRefreshedAt).toEqual(t60);

    // 404 project returns unsupported status and plain-language message.
    const legacyProject: AppStatsProjectRecord = {
      id: 12,
      tenantId: 5,
      status: "live",
      previewUrl: "https://legacy.apps.example",
      productionCommit: "f".repeat(40),
    };
    const legacy = createMemoryStore({ projects: [legacyProject] });
    const fetch404 = vi.fn(async () => new Response("Not Found", { status: 404 }));
    const unsupported = await getProjectStatsWithStore(
      legacy.store,
      legacyProject.id,
      { refresh: true },
      { fetchFn: fetch404 as unknown as typeof fetch, now: t0 }
    );
    expect(unsupported).toMatchObject({
      status: "unsupported",
      message: APP_STATS_UNSUPPORTED_MESSAGE,
      days: [],
    });
  });

  it("preserves previously stored days when an on-demand refresh hits a transient error", async () => {
    const t0 = new Date("2026-12-13T10:00:00Z");
    const project: AppStatsProjectRecord = {
      id: 15,
      tenantId: 5,
      status: "live",
      previewUrl: "https://shop.apps.example",
      productionCommit: "1".repeat(40),
    };
    const { store } = createMemoryStore({
      projects: [project],
      days: [
        {
          projectId: 15,
          day: "2026-12-12",
          data: { users: { total: 9, active: 3, new: 1, returning: 2 } },
          fetchedAt: new Date("2026-12-12T23:00:00Z"),
        },
      ],
    });
    const fetchFail = vi.fn(async () => new Response("Bad Gateway", { status: 502 }));

    const result = await getProjectStatsWithStore(
      store,
      15,
      { refresh: true },
      { fetchFn: fetchFail as unknown as typeof fetch, now: t0 }
    );

    expect(result.status).toBe("available");
    expect(result.days).toHaveLength(1);
    expect(result.days[0].day).toBe("2026-12-12");
  });

  it("joins ingress app_traffic_daily visits for days without data.visits and preserves explicit visits", async () => {
    const t0 = new Date("2026-12-13T10:00:00Z");
    const project: AppStatsProjectRecord = {
      id: 16,
      tenantId: 5,
      status: "live",
      previewUrl: "https://shop.apps.example",
      productionCommit: "2".repeat(40),
    };
    const { store } = createMemoryStore({
      projects: [project],
      days: [
        {
          projectId: 16,
          day: "2026-12-11",
          data: { users: { total: 10, active: 4, new: 1, returning: 3 } },
          fetchedAt: new Date("2026-12-11T23:00:00Z"),
        },
        {
          projectId: 16,
          day: "2026-12-12",
          data: { visits: { total: 50, mobile: 30, desktop: 20 } },
          fetchedAt: new Date("2026-12-12T23:00:00Z"),
        },
      ],
      traffic: [
        { projectId: 16, day: "2026-12-10", requests: 0, updatedAt: t0 },
        { projectId: 16, day: "2026-12-11", requests: 22, updatedAt: t0 },
        { projectId: 16, day: "2026-12-12", requests: 99, updatedAt: t0 },
        { projectId: 16, day: "2026-12-13", requests: 14, updatedAt: t0 },
      ],
    });

    const result = await getProjectStatsWithStore(
      store,
      16,
      { from: "2026-12-10", to: "2026-12-13" },
      { now: t0 }
    );

    expect(result.status).toBe("available");
    expect(result.days.map((d) => ({ day: d.day, visits: d.data.visits }))).toEqual([
      { day: "2026-12-11", visits: { total: 22, mobile: 0, desktop: 0 } },
      { day: "2026-12-12", visits: { total: 50, mobile: 30, desktop: 20 } },
      { day: "2026-12-13", visits: { total: 14, mobile: 0, desktop: 0 } },
    ]);
  });
});

describe("ensureAppStatsSchedule", () => {
  it("registers a daily collectAppStatsWorkflow schedule and tolerates ScheduleAlreadyRunning", async () => {
    const create = vi.fn(async () => ({}));
    await expect(ensureAppStatsSchedule({ create }, "schmeide")).resolves.toBe("created");
    expect(create).toHaveBeenCalledWith({
      scheduleId: APP_STATS_SCHEDULE_ID,
      spec: { intervals: [{ every: "24 hours" }] },
      action: {
        type: "startWorkflow",
        workflowType: "collectAppStatsWorkflow",
        taskQueue: "schmeide",
      },
    });

    const alreadyRunning = vi.fn(async () => {
      throw new ScheduleAlreadyRunning("already exists", APP_STATS_SCHEDULE_ID);
    });
    await expect(ensureAppStatsSchedule({ create: alreadyRunning }, "schmeide")).resolves.toBe(
      "exists"
    );
  });
});

describe("Kubernetes SCHMEIDE_STATS_SECRET provisioning", () => {
  it("injects SCHMEIDE_STATS_SECRET only into api secret and env, never web", () => {
    const app: AppCopy = {
      tenantId: 4,
      projectId: 9,
      slug: "bookings",
      copy: "production",
      host: "bookings-abc123",
      domain: "apps.schmeide.com",
      registry: "schmeide.azurecr.io",
      commit: "a".repeat(40),
      statsSecret: generateStatsSecret(),
    };
    expect(app.statsSecret).toMatch(/^[0-9a-f]{64}$/);

    const secret = databaseSecret(app, "postgres://app_9:pw@db:5432/app_9") as {
      stringData: Record<string, string>;
    };
    expect(secret.stringData[STATS_SECRET_ENV]).toBe(app.statsSecret);

    const deployment = appObjects(app).find(
      (obj) => (obj as { kind?: string }).kind === "Deployment"
    ) as {
      spec: {
        template: {
          spec: {
            containers: { name: string; env?: { name: string; valueFrom?: unknown }[] }[];
            initContainers: { name: string; env?: { name: string }[] }[];
          };
        };
      };
    };
    const api = deployment.spec.template.spec.containers.find((c) => c.name === "api");
    const web = deployment.spec.template.spec.containers.find((c) => c.name === "web");
    expect(api?.env).toContainEqual({
      name: STATS_SECRET_ENV,
      valueFrom: { secretKeyRef: { name: "app-9", key: STATS_SECRET_ENV } },
    });
    expect(web?.env?.some((e) => e.name === STATS_SECRET_ENV)).toBe(false);
  });
});
