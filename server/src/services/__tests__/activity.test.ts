import { ScheduleAlreadyRunning } from "@temporalio/client";
import { describe, expect, it, vi } from "vitest";
import {
  APP_TRAFFIC_SCHEDULE_ID,
  buildProjectHostMap,
  ensureAppTrafficSchedule,
  hashVisitor,
  isKnownBot,
  isProbeOrPlatformCheck,
  parseTraefikAccessLogs,
  type HostTarget,
} from "../activity.ts";

const CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SAFARI_MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

describe("isProbeOrPlatformCheck", () => {
  it("detects health probe paths, kube-probe, Schmeide checks, and check headers", () => {
    expect(isProbeOrPlatformCheck({ RequestPath: "/healthz" })).toBe(true);
    expect(isProbeOrPlatformCheck({ RequestPath: "/readyz" })).toBe(true);
    expect(isProbeOrPlatformCheck({ RequestPath: "/livez" })).toBe(true);
    expect(isProbeOrPlatformCheck({ RequestPath: "/api/healthz" })).toBe(true);
    expect(isProbeOrPlatformCheck({ RequestPath: "/api/healthz?verbose=1" })).toBe(true);
    expect(isProbeOrPlatformCheck({ RequestPath: "/api/_schmeide/stats?from=2026-12-01" })).toBe(
      true
    );
    expect(
      isProbeOrPlatformCheck({ RequestPath: "/", "request_User-Agent": "kube-probe/1.31" })
    ).toBe(true);
    expect(
      isProbeOrPlatformCheck({ RequestPath: "/", "request_User-Agent": "Schmeide-Health/1.0" })
    ).toBe(true);
    expect(
      isProbeOrPlatformCheck({
        RequestPath: "/",
        "request_User-Agent": "Mozilla/5.0 HeadlessChrome/131.0.0.0 Safari/537.36",
      })
    ).toBe(true);
    expect(
      isProbeOrPlatformCheck({
        RequestPath: "/",
        "request_User-Agent": "Mozilla/5.0 Playwright/1.49",
      })
    ).toBe(true);
    expect(
      isProbeOrPlatformCheck({
        RequestPath: "/",
        "request_User-Agent": CHROME_UA,
        "request_X-Schmeide-Check": "1",
      })
    ).toBe(true);
  });

  it("allows normal human requests", () => {
    expect(
      isProbeOrPlatformCheck({
        RequestPath: "/invoices/42",
        "request_User-Agent": CHROME_UA,
      })
    ).toBe(false);
    expect(
      isProbeOrPlatformCheck({
        RequestPath: "/api/orders",
        "request_User-Agent": SAFARI_MOBILE_UA,
      })
    ).toBe(false);
  });
});

describe("isKnownBot", () => {
  it.each([
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "Mozilla/5.0 (compatible; Baiduspider/2.0)",
    "DuckDuckBot/1.0",
    "Slackbot-LinkExpanding 1.0",
    "Twitterbot/1.0",
    "facebookexternalhit/1.1",
    "Mozilla/5.0 (compatible; AhrefsBot/7.0)",
    "Mozilla/5.0 (compatible; SemrushBot/7~bl)",
    "curl/8.7.1",
    "python-requests/2.32.3",
    "Mozilla/5.0 (compatible; UptimeRobot/2.0)",
  ])("identifies %s as a known bot", (ua) => {
    expect(isKnownBot(ua)).toBe(true);
  });

  it.each([CHROME_UA, SAFARI_MOBILE_UA, "", undefined])(
    "does not flag human or empty user-agent %j as a bot",
    (ua) => {
      expect(isKnownBot(ua)).toBe(false);
    }
  );
});

describe("hashVisitor", () => {
  it("produces deterministic per-day salted hashes that never contain the raw IP", () => {
    const ip = "203.0.113.42";
    const first = hashVisitor(ip, "2026-12-12", "salt-a");
    const repeat = hashVisitor(ip, "2026-12-12", "salt-a");
    const otherIp = hashVisitor("203.0.113.99", "2026-12-12", "salt-a");
    const otherDay = hashVisitor(ip, "2026-12-13", "salt-a");
    const otherSalt = hashVisitor(ip, "2026-12-12", "salt-b");

    expect(first).toBe(repeat);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toContain(ip);
    expect(first).not.toBe(otherIp);
    expect(first).not.toBe(otherDay);
    expect(first).not.toBe(otherSalt);
  });
});

describe("parseTraefikAccessLogs", () => {
  const hostMap = new Map<string, HostTarget>([
    ["bakery-abc123.apps.example", { projectId: 10, copy: "production" }],
    ["bakery-abc123--staging.apps.example", { projectId: 10, copy: "staging" }],
    ["quiet-def456.apps.example", { projectId: 20, copy: "production" }],
  ]);

  it("counts human requests and distinct visitors while excluding probes and separating bots", () => {
    const lines = [
      // Human visitor A visits twice (production).
      JSON.stringify({
        RequestHost: "bakery-abc123.apps.example",
        RequestPath: "/",
        ClientHost: "198.51.100.10",
        "request_User-Agent": CHROME_UA,
        StartUTC: "2026-12-12T09:15:00Z",
      }),
      JSON.stringify({
        RequestHost: "BAKERY-ABC123.APPS.EXAMPLE:443",
        RequestPath: "/orders",
        ClientHost: "198.51.100.10",
        "request_User-Agent": CHROME_UA,
        StartUTC: "2026-12-12T10:30:00Z",
      }),
      // Human visitor B visits via X-Forwarded-For (production).
      JSON.stringify({
        RequestHost: "bakery-abc123.apps.example",
        RequestPath: "/menu",
        ClientHost: "10.0.0.5",
        "request_X-Forwarded-For": "198.51.100.25, 10.0.0.5",
        "request_User-Agent": SAFARI_MOBILE_UA,
        StartUTC: "2026-12-12T14:45:00Z",
      }),
      // Health probes & platform checks must be completely excluded.
      JSON.stringify({
        RequestHost: "bakery-abc123.apps.example",
        RequestPath: "/api/healthz",
        ClientHost: "10.0.0.1",
        "request_User-Agent": "kube-probe/1.30",
        StartUTC: "2026-12-12T18:00:00Z",
      }),
      JSON.stringify({
        RequestHost: "bakery-abc123.apps.example",
        RequestPath: "/",
        ClientHost: "10.0.0.2",
        "request_User-Agent": "Schmeide-Deploy/1.0",
        StartUTC: "2026-12-12T19:00:00Z",
      }),
      // Known bots counted in botRequests, not human requests or lastRequestAt.
      JSON.stringify({
        RequestHost: "bakery-abc123.apps.example",
        RequestPath: "/",
        ClientHost: "66.249.66.1",
        "request_User-Agent": "Googlebot/2.1",
        StartUTC: "2026-12-12T22:00:00Z",
      }),
      JSON.stringify({
        RequestHost: "bakery-abc123.apps.example",
        RequestPath: "/robots.txt",
        ClientHost: "203.0.113.7",
        "request_User-Agent": "curl/8.7.1",
        StartUTC: "2026-12-12T23:00:00Z",
      }),
      // Staging traffic tracked independently from production.
      JSON.stringify({
        RequestHost: "bakery-abc123--staging.apps.example",
        RequestPath: "/",
        ClientHost: "198.51.100.10",
        "request_User-Agent": CHROME_UA,
        StartUTC: "2026-12-12T11:00:00Z",
      }),
      // Malformed lines and unknown hosts are safely ignored.
      "not-valid-json",
      "",
      JSON.stringify({
        RequestHost: "unknown.apps.example",
        RequestPath: "/",
        ClientHost: "198.51.100.99",
        "request_User-Agent": CHROME_UA,
        StartUTC: "2026-12-12T12:00:00Z",
      }),
    ];

    const rows = parseTraefikAccessLogs(lines, hostMap, {
      day: "2026-12-12",
      salt: "unit-test-salt",
    });

    expect(rows).toEqual([
      {
        projectId: 10,
        copy: "production",
        day: "2026-12-12",
        requests: 3,
        distinctVisitors: 2,
        botRequests: 2,
        lastRequestAt: new Date("2026-12-12T14:45:00Z"),
      },
      {
        projectId: 10,
        copy: "staging",
        day: "2026-12-12",
        requests: 1,
        distinctVisitors: 1,
        botRequests: 0,
        lastRequestAt: new Date("2026-12-12T11:00:00Z"),
      },
      // Active app with no traffic on this day is explicitly recorded as zero.
      {
        projectId: 20,
        copy: "production",
        day: "2026-12-12",
        requests: 0,
        distinctVisitors: 0,
        botRequests: 0,
        lastRequestAt: null,
      },
    ]);

    // Raw visitor IPs never appear anywhere in the parsed output.
    const serialized = JSON.stringify(rows);
    expect(serialized).not.toContain("198.51.100.10");
    expect(serialized).not.toContain("198.51.100.25");
    expect(serialized).not.toContain("66.249.66.1");
  });

  it("records zero human traffic and null lastRequestAt when only bots visited", () => {
    const lines = [
      JSON.stringify({
        RequestHost: "quiet-def456.apps.example",
        RequestPath: "/",
        ClientHost: "66.249.66.1",
        "request_User-Agent": "Googlebot/2.1",
        StartUTC: "2026-12-12T16:00:00Z",
      }),
    ];

    const rows = parseTraefikAccessLogs(lines, hostMap, {
      day: "2026-12-12",
      salt: "unit-test-salt",
    });

    const quiet = rows.find((row) => row.projectId === 20 && row.copy === "production");
    expect(quiet).toEqual({
      projectId: 20,
      copy: "production",
      day: "2026-12-12",
      requests: 0,
      distinctVisitors: 0,
      botRequests: 1,
      lastRequestAt: null,
    });
  });
});

describe("buildProjectHostMap", () => {
  it("maps production and staging hosts from URLs and host + appsDomain", () => {
    const map = buildProjectHostMap(
      [
        {
          id: 1,
          host: "salon-abc123",
          previewUrl: "https://salon-abc123.apps.example",
          stagingUrl: "https://salon-abc123--staging.apps.example",
        },
        {
          id: 2,
          host: "local-xyz",
          previewUrl: "http://localhost:8100",
          stagingUrl: "http://localhost:18100",
        },
        {
          id: 3,
          host: "hosted-789abc",
          previewUrl: null,
          stagingUrl: null,
        },
      ],
      { appsDomain: "apps.example" }
    );

    expect(map.get("salon-abc123.apps.example")).toEqual({ projectId: 1, copy: "production" });
    expect(map.get("salon-abc123--staging.apps.example")).toEqual({
      projectId: 1,
      copy: "staging",
    });
    expect(map.get("localhost:8100")).toEqual({ projectId: 2, copy: "production" });
    expect(map.get("localhost:18100")).toEqual({ projectId: 2, copy: "staging" });
    expect(map.get("hosted-789abc.apps.example")).toEqual({ projectId: 3, copy: "production" });
    expect(map.get("hosted-789abc--staging.apps.example")).toEqual({
      projectId: 3,
      copy: "staging",
    });
  });
});

describe("ensureAppTrafficSchedule", () => {
  it("registers a daily collectAppTrafficWorkflow schedule and tolerates ScheduleAlreadyRunning", async () => {
    const create = vi.fn(async () => ({}));
    await expect(ensureAppTrafficSchedule({ create }, "schmeide")).resolves.toBe("created");
    expect(create).toHaveBeenCalledWith({
      scheduleId: APP_TRAFFIC_SCHEDULE_ID,
      spec: { intervals: [{ every: "24 hours" }] },
      action: {
        type: "startWorkflow",
        workflowType: "collectAppTrafficWorkflow",
        taskQueue: "schmeide",
      },
    });

    const alreadyRunning = vi.fn(async () => {
      throw new ScheduleAlreadyRunning("already exists", APP_TRAFFIC_SCHEDULE_ID);
    });
    await expect(ensureAppTrafficSchedule({ create: alreadyRunning }, "schmeide")).resolves.toBe(
      "exists"
    );
  });
});
