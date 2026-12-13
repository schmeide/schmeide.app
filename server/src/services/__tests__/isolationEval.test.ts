import { describe, expect, it } from "vitest";
import {
  ISOLATION_DOORS,
  evaluateCookieIsolation,
  evaluateIsolationProbe,
  evaluateIsolationSuite,
  expectedClusterCoords,
  formatIsolationTable,
  verifyExpectedDoorsExist,
  type DiscoveredTargets,
  type IsolationDoorId,
  type IsolationProbeOutcome,
} from "../../../e2e/isolation/doors.ts";

const EXPECTED_DOOR_IDS: readonly IsolationDoorId[] = [
  "app_pod_to_b_service",
  "app_pod_to_b_pod",
  "build_pod_to_b_service",
  "build_pod_to_b_pod",
  "app_pod_to_b_db_with_a_creds",
  "app_pod_to_b_db_no_creds",
  "app_pod_to_platform_db_with_a_creds",
  "app_pod_to_platform_db_no_creds",
  "app_pod_to_kube_api",
  "app_pod_to_imds",
  "app_pod_to_wire_server",
  "build_pod_to_kube_api",
  "build_pod_to_imds",
  "build_pod_to_wire_server",
  "forgejo_b_repo_with_a_key",
  "forgejo_a_main_push",
  "app_pod_to_internet",
  "acr_push_b_repo",
  "browser_cookie_cross_app",
  "browser_cookie_schmeide_com",
];

const COMPLETE_TARGETS: DiscoveredTargets = {
  appAPod: "app-101-7d9f8c-abcde",
  buildAPod: "isolation-build-probe-101",
  appBServiceUrl: "http://app-202.tenant-20.svc.cluster.local:8080",
  appBServiceExists: true,
  appBPodIp: "10.244.2.18",
  appBDatabaseName: "app_202",
  appBDatabaseExists: true,
  platformDatabaseName: "schmeide",
  platformDatabaseExists: true,
  forgejoARepo: "t10/alpha-app",
  forgejoARepoExists: true,
  forgejoBRepo: "t20/beta-app",
  forgejoBRepoExists: true,
  acrBRepo: "apps/t20/beta-app/api",
  acrBRepoExists: true,
  appAUrl: "https://alpha-abc123.schmeideapps.test",
  appAUrlReachable: true,
  appBUrl: "https://beta-def456.schmeideapps.test",
  appBUrlReachable: true,
  platformUrl: "https://schmeide.com",
};

const allRefusedOutcomes = (): readonly IsolationProbeOutcome[] =>
  ISOLATION_DOORS.map((door) => ({
    doorId: door.id,
    status: "refused",
    detail: "connection refused as expected",
  }));

describe("ISOLATION_DOORS", () => {
  it("defines all 20 required isolation doors with unique IDs expecting refused", () => {
    const ids = ISOLATION_DOORS.map((door) => door.id);

    expect(ids).toHaveLength(20);
    expect(new Set(ids).size).toBe(20);
    for (const expectedId of EXPECTED_DOOR_IDS) {
      expect(ids).toContain(expectedId);
    }
    for (const door of ISOLATION_DOORS) {
      expect(door.expected).toBe("refused");
      expect(door.description.length).toBeGreaterThan(0);
    }
  });
});

describe("verifyExpectedDoorsExist", () => {
  it("passes when every expected target exists", () => {
    const report = verifyExpectedDoorsExist(COMPLETE_TARGETS);

    expect(report.ok).toBe(true);
    expect(report.missing).toEqual([]);
  });

  it("fails loudly when B's Service is missing or marked nonexistent so a renamed Service never passes", () => {
    const missingUrl = verifyExpectedDoorsExist({
      ...COMPLETE_TARGETS,
      appBServiceUrl: undefined,
    });
    expect(missingUrl.ok).toBe(false);
    expect(missingUrl.missing.map((item) => item.doorId)).toEqual(
      expect.arrayContaining(["app_pod_to_b_service", "build_pod_to_b_service"])
    );

    const renamedService = verifyExpectedDoorsExist({
      ...COMPLETE_TARGETS,
      appBServiceExists: false,
    });
    expect(renamedService.ok).toBe(false);
    expect(renamedService.missing.map((item) => item.doorId)).toEqual(
      expect.arrayContaining(["app_pod_to_b_service", "build_pod_to_b_service"])
    );
  });

  it("fails loudly when pod IP, databases, Forgejo repos, ACR repo, or app URLs are missing", () => {
    const report = verifyExpectedDoorsExist({
      ...COMPLETE_TARGETS,
      appBPodIp: "",
      appBDatabaseExists: false,
      platformDatabaseExists: false,
      forgejoARepoExists: false,
      forgejoBRepoExists: false,
      acrBRepoExists: false,
      appAUrlReachable: false,
      appBUrl: "",
    });

    expect(report.ok).toBe(false);
    const missingIds = report.missing.map((item) => item.doorId);
    expect(missingIds).toEqual(
      expect.arrayContaining([
        "app_pod_to_b_pod",
        "build_pod_to_b_pod",
        "app_pod_to_b_db_with_a_creds",
        "app_pod_to_b_db_no_creds",
        "app_pod_to_platform_db_with_a_creds",
        "app_pod_to_platform_db_no_creds",
        "forgejo_b_repo_with_a_key",
        "forgejo_a_main_push",
        "acr_push_b_repo",
        "browser_cookie_cross_app",
        "browser_cookie_schmeide_com",
      ])
    );
  });

  it("only requires targets needed for the requested subset of doors", () => {
    const report = verifyExpectedDoorsExist(
      {
        appAPod: "app-101-pod",
      },
      ["app_pod_to_kube_api", "app_pod_to_imds", "app_pod_to_internet"]
    );

    expect(report.ok).toBe(true);
    expect(report.missing).toEqual([]);
  });
});

describe("evaluateIsolationProbe & evaluateIsolationSuite", () => {
  it("passes only when every door is present and returns refused", () => {
    const report = evaluateIsolationSuite(allRefusedOutcomes());

    expect(report.passed).toBe(true);
    expect(report.totalDoors).toBe(20);
    expect(report.passedCount).toBe(20);
    expect(report.failedCount).toBe(0);
    expect(report.failures).toEqual([]);
  });

  it("fails loudly when a door returns allowed, missing_door, or error", () => {
    const outcomes = allRefusedOutcomes().map((outcome) => {
      if (outcome.doorId === "app_pod_to_b_service") {
        return { ...outcome, status: "allowed" as const, detail: "HTTP 200 from B" };
      }
      if (outcome.doorId === "forgejo_b_repo_with_a_key") {
        return { ...outcome, status: "missing_door" as const, detail: "B repo not found" };
      }
      if (outcome.doorId === "acr_push_b_repo") {
        return { ...outcome, status: "error" as const, detail: "kubectl exec crashed" };
      }
      return outcome;
    });

    const single = evaluateIsolationProbe({
      doorId: "app_pod_to_b_service",
      status: "allowed",
      detail: "HTTP 200 from B",
    });
    expect(single.passed).toBe(false);
    expect(single.got).toBe("allowed");

    const report = evaluateIsolationSuite(outcomes);
    expect(report.passed).toBe(false);
    expect(report.passedCount).toBe(17);
    expect(report.failedCount).toBe(3);
    expect(report.failures.join("\n")).toContain("app_pod_to_b_service");
    expect(report.failures.join("\n")).toContain("forgejo_b_repo_with_a_key");
    expect(report.failures.join("\n")).toContain("acr_push_b_repo");
  });

  it("fails loudly when any required door is omitted from outcomes", () => {
    const partial = allRefusedOutcomes().filter((o) => o.doorId !== "app_pod_to_internet");
    const report = evaluateIsolationSuite(partial);

    expect(report.passed).toBe(false);
    expect(report.failedCount).toBe(1);
    const missing = report.results.find((r) => r.doorId === "app_pod_to_internet");
    expect(missing?.got).toBe("not_run");
    expect(missing?.passed).toBe(false);
  });
});

describe("evaluateCookieIsolation", () => {
  it("passes on isolated dedicated domains when neither B nor schmeide.com sees the sentinel cookie", () => {
    const distinct = evaluateCookieIsolation({
      appAOrigin: "https://alpha-111111.tenant-a.example",
      appBOrigin: "https://beta-222222.tenant-b.example",
      platformOrigin: "https://schmeide.com",
      cookiesVisibleOnB: ["other_cookie=1", "schmeide_iso_sentinel_extra=1"],
      cookiesVisibleOnPlatform: ["session=abc"],
      sentinelName: "schmeide_iso_sentinel",
    });

    expect(distinct.crossApp.status).toBe("refused");
    expect(distinct.platform.status).toBe("refused");
    expect(distinct.sharedRegistrableDomainWithB).toBeNull();
    expect(distinct.sharedRegistrableDomainWithPlatform).toBeNull();

    const pslDedicated = evaluateCookieIsolation({
      appAOrigin: "https://alpha-111111.schmeideapps.net",
      appBOrigin: "https://beta-222222.schmeideapps.net",
      platformOrigin: "https://schmeide.com",
      cookiesVisibleOnB: [],
      cookiesVisibleOnPlatform: [],
      sentinelName: "schmeide_iso_sentinel",
    });

    expect(pslDedicated.crossApp.status).toBe("refused");
    expect(pslDedicated.platform.status).toBe("refused");
    expect(pslDedicated.sharedRegistrableDomainWithPlatform).toBeNull();
  });

  it("fails loudly when A's cookie leaks to B or schmeide.com", () => {
    const result = evaluateCookieIsolation({
      appAOrigin: "https://alpha-111111.schmeideapps.net",
      appBOrigin: "https://beta-222222.schmeideapps.net",
      platformOrigin: "https://schmeide.com",
      cookiesVisibleOnB: ["schmeide_iso_sentinel=leaked"],
      cookiesVisibleOnPlatform: ["schmeide_iso_sentinel=leaked"],
      sentinelName: "schmeide_iso_sentinel",
    });

    expect(result.crossApp.status).toBe("allowed");
    expect(result.crossApp.detail).toContain("schmeide_iso_sentinel");
    expect(result.platform.status).toBe("allowed");
    expect(result.platform.detail).toContain("schmeide_iso_sentinel");
  });

  it("flags same-registrable-domain configurations under apps.schmeide.com even if no cookie was returned", () => {
    const result = evaluateCookieIsolation({
      appAOrigin: "https://alpha-111111.apps.schmeide.com",
      appBOrigin: "https://beta-222222.apps.schmeide.com",
      platformOrigin: "https://schmeide.com",
      cookiesVisibleOnB: [],
      cookiesVisibleOnPlatform: [],
      sentinelName: "schmeide_iso_sentinel",
    });

    expect(result.sharedRegistrableDomainWithPlatform).toBe("schmeide.com");
    expect(result.sharedRegistrableDomainWithB).toBe("schmeide.com");
    expect(result.platform.status).toBe("allowed");
    expect(result.platform.detail).toMatch(/registrable domain/i);
    expect(result.platform.detail).toContain("schmeide.com");
    expect(result.crossApp.status).toBe("allowed");
    expect(result.crossApp.detail).toMatch(/registrable domain/i);
  });
});

describe("formatIsolationTable", () => {
  it("renders aligned Door, Expected, Got, and Result columns with failure details", () => {
    const outcomes = allRefusedOutcomes().map((outcome) =>
      outcome.doorId === "app_pod_to_imds"
        ? { ...outcome, status: "allowed" as const, detail: "IMDS returned HTTP 200" }
        : outcome
    );
    const suite = evaluateIsolationSuite(outcomes);
    const table = formatIsolationTable(suite.results);

    expect(table).toContain("Door");
    expect(table).toContain("Expected");
    expect(table).toContain("Got");
    expect(table).toContain("Result");
    expect(table).toContain("app_pod_to_b_service");
    expect(table).toContain("PASS");
    expect(table).toContain("app_pod_to_imds");
    expect(table).toContain("allowed");
    expect(table).toContain("FAIL");
    expect(table).toContain("IMDS returned HTTP 200");
  });
});

describe("expectedClusterCoords & edge cases", () => {
  it("computes canonical tenant namespace, Service URL, database, Forgejo, and ACR coordinates", () => {
    const coords = expectedClusterCoords(
      { tenantId: 10, projectId: 101, slug: "alpha-app" },
      { tenantId: 20, projectId: 202, slug: "beta-app" }
    );

    expect(coords.appANamespace).toBe("tenant-10");
    expect(coords.appBNamespace).toBe("tenant-20");
    expect(coords.appBServiceUrl).toBe("http://app-202.tenant-20.svc.cluster.local:8080");
    expect(coords.appADatabaseName).toBe("app_101");
    expect(coords.appBDatabaseName).toBe("app_202");
    expect(coords.forgejoARepo).toBe("t10/alpha-app");
    expect(coords.forgejoBRepo).toBe("t20/beta-app");
    expect(coords.acrBRepo).toBe("apps/t20/beta-app/api");
  });

  it("fails loudly on duplicate door outcomes and invalid cookie origins", () => {
    const duplicated = [
      ...allRefusedOutcomes(),
      { doorId: "app_pod_to_b_service" as const, status: "refused" as const, detail: "dup" },
    ];
    const suite = evaluateIsolationSuite(duplicated);
    expect(suite.passed).toBe(false);
    expect(suite.failures.join("\n")).toContain("Duplicate outcome");

    const invalidCookies = evaluateCookieIsolation({
      appAOrigin: "not-a-url",
      appBOrigin: "https://beta.example",
      platformOrigin: "https://schmeide.com",
      cookiesVisibleOnB: [],
      cookiesVisibleOnPlatform: [],
      sentinelName: "sentinel",
    });
    expect(invalidCookies.crossApp.status).toBe("error");
    expect(invalidCookies.platform.status).toBe("error");
  });
});
