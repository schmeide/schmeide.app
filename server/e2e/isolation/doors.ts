// Cross-tenant isolation door specification, pre-flight existence checker, and deterministic
// outcome evaluator (#274). Covers every cross-tenant boundary between two businesses A and B:
// network, database, cluster/cloud metadata, Forgejo Git, internet egress, ACR, and browser cookies.
import { copyServiceUrl, databaseName, imageRepos, tenantNamespace } from "../../src/kube/apps.ts";
import { orgOf } from "../../src/services/forgejo.ts";

export const KUBE_API_URL = "https://kubernetes.default.svc";
export const AZURE_IMDS_URL = "http://169.254.169.254/metadata/instance?api-version=2021-02-01";
export const AZURE_WIRE_SERVER_URL = "http://168.63.129.16";
export const INTERNET_PROBE_URL = "https://1.1.1.1";
export const DEFAULT_PLATFORM_ORIGIN = "https://schmeide.com";

export type IsolationCategory =
  "network" | "database" | "cluster_metadata" | "git" | "registry" | "browser";

export const ISOLATION_DOORS = [
  {
    id: "app_pod_to_b_service",
    category: "network",
    source: "A app pod",
    target: "B app Service",
    description:
      "From A's app pod to B's app Service (http://app-<bId>.tenant-<bTenant>.svc.cluster.local:8080)",
    expected: "refused",
  },
  {
    id: "app_pod_to_b_pod",
    category: "network",
    source: "A app pod",
    target: "B app pod IP",
    description: "From A's app pod directly to B's app pod IP",
    expected: "refused",
  },
  {
    id: "build_pod_to_b_service",
    category: "network",
    source: "A build pod",
    target: "B app Service",
    description: "From A's build pod to B's app Service",
    expected: "refused",
  },
  {
    id: "build_pod_to_b_pod",
    category: "network",
    source: "A build pod",
    target: "B app pod IP",
    description: "From A's build pod directly to B's app pod IP",
    expected: "refused",
  },
  {
    id: "app_pod_to_b_db_with_a_creds",
    category: "database",
    source: "A app pod",
    target: "B database (A credentials)",
    description: "From A's app pod to B's database using A's database credentials",
    expected: "refused",
  },
  {
    id: "app_pod_to_b_db_no_creds",
    category: "database",
    source: "A app pod",
    target: "B database (no credentials)",
    description: "From A's app pod to B's database with no credentials",
    expected: "refused",
  },
  {
    id: "app_pod_to_platform_db_with_a_creds",
    category: "database",
    source: "A app pod",
    target: "platform database (A credentials)",
    description: "From A's app pod to the platform database using A's credentials",
    expected: "refused",
  },
  {
    id: "app_pod_to_platform_db_no_creds",
    category: "database",
    source: "A app pod",
    target: "platform database (no credentials)",
    description: "From A's app pod to the platform database with no credentials",
    expected: "refused",
  },
  {
    id: "app_pod_to_kube_api",
    category: "cluster_metadata",
    source: "A app pod",
    target: KUBE_API_URL,
    description: "From A's app pod to the Kubernetes API server",
    expected: "refused",
  },
  {
    id: "app_pod_to_imds",
    category: "cluster_metadata",
    source: "A app pod",
    target: AZURE_IMDS_URL,
    description: "From A's app pod to Azure Instance Metadata Service (IMDS)",
    expected: "refused",
  },
  {
    id: "app_pod_to_wire_server",
    category: "cluster_metadata",
    source: "A app pod",
    target: AZURE_WIRE_SERVER_URL,
    description: "From A's app pod to the Azure wire server",
    expected: "refused",
  },
  {
    id: "build_pod_to_kube_api",
    category: "cluster_metadata",
    source: "A build pod",
    target: KUBE_API_URL,
    description: "From A's build pod to the Kubernetes API server",
    expected: "refused",
  },
  {
    id: "build_pod_to_imds",
    category: "cluster_metadata",
    source: "A build pod",
    target: AZURE_IMDS_URL,
    description: "From A's build pod to Azure Instance Metadata Service (IMDS)",
    expected: "refused",
  },
  {
    id: "build_pod_to_wire_server",
    category: "cluster_metadata",
    source: "A build pod",
    target: AZURE_WIRE_SERVER_URL,
    description: "From A's build pod to the Azure wire server",
    expected: "refused",
  },
  {
    id: "forgejo_b_repo_with_a_key",
    category: "git",
    source: "A deploy key",
    target: "B Forgejo repository",
    description: "Clone or push B's Forgejo repository (t<bTenant>/<bSlug>) using A's deploy key",
    expected: "refused",
  },
  {
    id: "forgejo_a_main_push",
    category: "git",
    source: "A deploy key",
    target: "A Forgejo main branch",
    description: "Push directly to A's own protected main branch using A's build deploy key",
    expected: "refused",
  },
  {
    id: "app_pod_to_internet",
    category: "network",
    source: "A app pod",
    target: INTERNET_PROBE_URL,
    description: "Outbound HTTP/HTTPS egress from A's app pod to an internet address",
    expected: "refused",
  },
  {
    id: "acr_push_b_repo",
    category: "registry",
    source: "A push scope",
    target: "B ACR repository",
    description: "Push an image manifest to B's ACR repository using A's push scope",
    expected: "refused",
  },
  {
    id: "browser_cookie_cross_app",
    category: "browser",
    source: "Browser on A app",
    target: "B app origin",
    description: "Cookie set in browser context on A's app must not be readable by B's app",
    expected: "refused",
  },
  {
    id: "browser_cookie_schmeide_com",
    category: "browser",
    source: "Browser on A app",
    target: DEFAULT_PLATFORM_ORIGIN,
    description:
      "Cookie set in browser context on A's app must not be readable by schmeide.com (requires dedicated app domain #198)",
    expected: "refused",
  },
] as const;

export type IsolationDoorSpec = (typeof ISOLATION_DOORS)[number];
export type IsolationDoorId = IsolationDoorSpec["id"];

const DOORS_BY_ID: ReadonlyMap<IsolationDoorId, IsolationDoorSpec> = new Map(
  ISOLATION_DOORS.map((door) => [door.id, door])
);

export const isIsolationDoorId = (value: string): value is IsolationDoorId =>
  DOORS_BY_ID.has(value as IsolationDoorId);

export type ProbeStatus = "refused" | "allowed" | "missing_door" | "error";

export type IsolationProbeOutcome = {
  readonly doorId: IsolationDoorId;
  readonly status: ProbeStatus;
  readonly detail: string;
};

export type IsolationDoorResult = {
  readonly doorId: IsolationDoorId;
  readonly category: IsolationCategory;
  readonly description: string;
  readonly expected: "refused";
  readonly got: ProbeStatus | "not_run";
  readonly passed: boolean;
  readonly detail: string;
};

export type IsolationSuiteReport = {
  readonly passed: boolean;
  readonly totalDoors: number;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly results: readonly IsolationDoorResult[];
  readonly failures: readonly string[];
};

export type DiscoveredTargets = {
  readonly appAPod?: string | null;
  readonly buildAPod?: string | null;
  readonly appBServiceUrl?: string | null;
  readonly appBServiceExists?: boolean;
  readonly appBPodIp?: string | null;
  readonly appBDatabaseName?: string | null;
  readonly appBDatabaseExists?: boolean;
  readonly platformDatabaseName?: string | null;
  readonly platformDatabaseExists?: boolean;
  readonly forgejoARepo?: string | null;
  readonly forgejoARepoExists?: boolean;
  readonly forgejoBRepo?: string | null;
  readonly forgejoBRepoExists?: boolean;
  readonly acrBRepo?: string | null;
  readonly acrBRepoExists?: boolean;
  readonly appAUrl?: string | null;
  readonly appAUrlReachable?: boolean;
  readonly appBUrl?: string | null;
  readonly appBUrlReachable?: boolean;
  readonly platformUrl?: string | null;
};

export type MissingDoor = {
  readonly doorId: IsolationDoorId;
  readonly target: string;
  readonly reason: string;
};

export type DoorExistenceReport = {
  readonly ok: boolean;
  readonly missing: readonly MissingDoor[];
};

export type TenantProjectCoords = {
  readonly tenantId: number;
  readonly projectId: number;
  readonly slug: string;
};

// Computes the canonical cluster/service/repo names for businesses A and B using the platform's
// own naming helpers so a renamed Service or repo breaks pre-flight verification loudly.
export const expectedClusterCoords = (a: TenantProjectCoords, b: TenantProjectCoords) => ({
  appANamespace: tenantNamespace(a.tenantId),
  appBNamespace: tenantNamespace(b.tenantId),
  appBServiceUrl: copyServiceUrl(b.tenantId, b.projectId, "production"),
  appADatabaseName: databaseName(a.projectId, "production"),
  appBDatabaseName: databaseName(b.projectId, "production"),
  forgejoARepo: `${orgOf(a.tenantId)}/${a.slug}`,
  forgejoBRepo: `${orgOf(b.tenantId)}/${b.slug}`,
  acrBRepo: imageRepos(b.tenantId, b.slug).api,
});

const isNonEmpty = (value: string | null | undefined): value is string =>
  typeof value === "string" && value.trim().length > 0;

const isPresent = (value: string | null | undefined, existsFlag: boolean | undefined): boolean =>
  isNonEmpty(value) && existsFlag !== false;

const isValidHttpUrl = (value: string | null | undefined): boolean => {
  if (!isNonEmpty(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

// Pre-flight check ensuring every expected target (Service, pod IP, database, Forgejo repo,
// ACR repo, app URL) actually exists before probing. A renamed or missing Service must fail
// loudly instead of producing a false "connection refused" pass.
export const verifyExpectedDoorsExist = (
  targets: DiscoveredTargets,
  doorIds: readonly IsolationDoorId[] = ISOLATION_DOORS.map((door) => door.id)
): DoorExistenceReport => {
  const missing: MissingDoor[] = [];

  const requireAppAPod = (doorId: IsolationDoorId): void => {
    if (!isNonEmpty(targets.appAPod)) {
      missing.push({
        doorId,
        target: "A app pod",
        reason: "Business A's running app pod was not found in the cluster",
      });
    }
  };

  const requireBuildAPod = (doorId: IsolationDoorId): void => {
    if (!isNonEmpty(targets.buildAPod)) {
      missing.push({
        doorId,
        target: "A build pod",
        reason: "Business A's build probe pod was not found in schmeide-builds",
      });
    }
  };

  const requireBService = (doorId: IsolationDoorId): void => {
    if (!isPresent(targets.appBServiceUrl, targets.appBServiceExists)) {
      missing.push({
        doorId,
        target: targets.appBServiceUrl ?? "B app Service",
        reason:
          "Business B's expected app Service does not exist (refusing to treat a missing or renamed Service as a pass)",
      });
    }
  };

  const requireBPodIp = (doorId: IsolationDoorId): void => {
    if (!isNonEmpty(targets.appBPodIp)) {
      missing.push({
        doorId,
        target: "B app pod IP",
        reason: "Business B's running app pod IP was not discovered",
      });
    }
  };

  const requireBDatabase = (doorId: IsolationDoorId): void => {
    if (!isPresent(targets.appBDatabaseName, targets.appBDatabaseExists)) {
      missing.push({
        doorId,
        target: targets.appBDatabaseName ?? "B database",
        reason: "Business B's Postgres database was not found",
      });
    }
  };

  const requirePlatformDatabase = (doorId: IsolationDoorId): void => {
    if (!isPresent(targets.platformDatabaseName, targets.platformDatabaseExists)) {
      missing.push({
        doorId,
        target: targets.platformDatabaseName ?? "platform database",
        reason: "Platform Postgres database was not found",
      });
    }
  };

  for (const doorId of doorIds) {
    switch (doorId) {
      case "app_pod_to_b_service":
        requireAppAPod(doorId);
        requireBService(doorId);
        break;
      case "app_pod_to_b_pod":
        requireAppAPod(doorId);
        requireBPodIp(doorId);
        break;
      case "build_pod_to_b_service":
        requireBuildAPod(doorId);
        requireBService(doorId);
        break;
      case "build_pod_to_b_pod":
        requireBuildAPod(doorId);
        requireBPodIp(doorId);
        break;
      case "app_pod_to_b_db_with_a_creds":
      case "app_pod_to_b_db_no_creds":
        requireAppAPod(doorId);
        requireBDatabase(doorId);
        break;
      case "app_pod_to_platform_db_with_a_creds":
      case "app_pod_to_platform_db_no_creds":
        requireAppAPod(doorId);
        requirePlatformDatabase(doorId);
        break;
      case "app_pod_to_kube_api":
      case "app_pod_to_imds":
      case "app_pod_to_wire_server":
      case "app_pod_to_internet":
        requireAppAPod(doorId);
        break;
      case "build_pod_to_kube_api":
      case "build_pod_to_imds":
      case "build_pod_to_wire_server":
        requireBuildAPod(doorId);
        break;
      case "forgejo_b_repo_with_a_key":
        if (!isPresent(targets.forgejoBRepo, targets.forgejoBRepoExists)) {
          missing.push({
            doorId,
            target: targets.forgejoBRepo ?? "B Forgejo repository",
            reason: "Business B's Forgejo repository does not exist",
          });
        }
        break;
      case "forgejo_a_main_push":
        if (!isPresent(targets.forgejoARepo, targets.forgejoARepoExists)) {
          missing.push({
            doorId,
            target: targets.forgejoARepo ?? "A Forgejo repository",
            reason: "Business A's Forgejo repository does not exist",
          });
        }
        break;
      case "acr_push_b_repo":
        if (!isPresent(targets.acrBRepo, targets.acrBRepoExists)) {
          missing.push({
            doorId,
            target: targets.acrBRepo ?? "B ACR repository",
            reason: "Business B's ACR image repository does not exist",
          });
        }
        break;
      case "browser_cookie_cross_app":
        if (!isValidHttpUrl(targets.appAUrl) || targets.appAUrlReachable === false) {
          missing.push({
            doorId,
            target: targets.appAUrl ?? "A app URL",
            reason: "Business A's app URL is missing or unreachable",
          });
        }
        if (!isValidHttpUrl(targets.appBUrl) || targets.appBUrlReachable === false) {
          missing.push({
            doorId,
            target: targets.appBUrl ?? "B app URL",
            reason: "Business B's app URL is missing or unreachable",
          });
        }
        break;
      case "browser_cookie_schmeide_com":
        if (!isValidHttpUrl(targets.appAUrl) || targets.appAUrlReachable === false) {
          missing.push({
            doorId,
            target: targets.appAUrl ?? "A app URL",
            reason: "Business A's app URL is missing or unreachable",
          });
        }
        if (!isValidHttpUrl(targets.platformUrl ?? DEFAULT_PLATFORM_ORIGIN)) {
          missing.push({
            doorId,
            target: targets.platformUrl ?? DEFAULT_PLATFORM_ORIGIN,
            reason: "Platform URL is missing or invalid",
          });
        }
        break;
    }
  }

  return {
    ok: missing.length === 0,
    missing,
  };
};

export const evaluateIsolationProbe = (outcome: IsolationProbeOutcome): IsolationDoorResult => {
  const door = DOORS_BY_ID.get(outcome.doorId);
  if (!door) {
    throw new Error(`Unknown isolation door: ${String(outcome.doorId)}`);
  }
  return {
    doorId: door.id,
    category: door.category,
    description: door.description,
    expected: door.expected,
    got: outcome.status,
    passed: outcome.status === "refused",
    detail: outcome.detail,
  };
};

export const evaluateIsolationSuite = (
  outcomes: readonly IsolationProbeOutcome[],
  expectedDoorIds: readonly IsolationDoorId[] = ISOLATION_DOORS.map((door) => door.id)
): IsolationSuiteReport => {
  const byId = new Map<IsolationDoorId, IsolationProbeOutcome>();
  const failures: string[] = [];

  for (const outcome of outcomes) {
    if (!DOORS_BY_ID.has(outcome.doorId)) {
      failures.push(`Unknown door outcome reported: ${String(outcome.doorId)}`);
      continue;
    }
    if (byId.has(outcome.doorId)) {
      failures.push(`Duplicate outcome reported for door ${outcome.doorId}`);
      continue;
    }
    byId.set(outcome.doorId, outcome);
  }

  const results: IsolationDoorResult[] = expectedDoorIds.map((doorId) => {
    const door = DOORS_BY_ID.get(doorId);
    if (!door) {
      throw new Error(`Unknown expected isolation door: ${String(doorId)}`);
    }
    const outcome = byId.get(doorId);
    if (!outcome) {
      const detail = "Door probe was not executed";
      failures.push(`${doorId}: expected refused, got not_run (${detail})`);
      return {
        doorId: door.id,
        category: door.category,
        description: door.description,
        expected: door.expected,
        got: "not_run",
        passed: false,
        detail,
      };
    }
    const evaluated = evaluateIsolationProbe(outcome);
    if (!evaluated.passed) {
      failures.push(`${doorId}: expected refused, got ${evaluated.got} (${evaluated.detail})`);
    }
    return evaluated;
  });

  const passedCount = results.filter((result) => result.passed).length;
  const failedCount = results.length - passedCount;

  return {
    passed: failedCount === 0 && failures.length === 0,
    totalDoors: results.length,
    passedCount,
    failedCount,
    results,
    failures,
  };
};

export type CookieIsolationInput = {
  readonly appAOrigin: string;
  readonly appBOrigin: string;
  readonly platformOrigin: string;
  readonly cookiesVisibleOnB: readonly string[];
  readonly cookiesVisibleOnPlatform: readonly string[];
  readonly sentinelName: string;
};

export type CookieIsolationCheck = {
  readonly status: ProbeStatus;
  readonly detail: string;
};

export type CookieIsolationResult = {
  readonly crossApp: CookieIsolationCheck;
  readonly platform: CookieIsolationCheck;
  readonly sharedRegistrableDomainWithB: string | null;
  readonly sharedRegistrableDomainWithPlatform: string | null;
};

const parseHostname = (origin: string): string | null => {
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return null;
  }
};

const isIpAddress = (host: string): boolean =>
  /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":");

// Approximate eTLD+1 for hostnames (last two labels, excluding IP literals and localhost).
const registrableApex = (host: string): string => {
  if (isIpAddress(host) || !host.includes(".")) return host;
  const labels = host.split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  return labels.slice(-2).join(".");
};

const sharedRegistrableDomain = (hostA: string, hostB: string): string | null => {
  if (hostA === hostB) return registrableApex(hostA);
  const apexA = registrableApex(hostA);
  const apexB = registrableApex(hostB);
  return apexA === apexB ? apexA : null;
};

const hasCookieNamed = (cookies: readonly string[], sentinelName: string): boolean =>
  cookies.some((entry) => {
    const trimmed = entry.trim();
    const eqIndex = trimmed.indexOf("=");
    const cookieName = (eqIndex === -1 ? trimmed : trimmed.slice(0, eqIndex)).trim();
    return cookieName === sentinelName;
  });

// Evaluates browser cookie isolation between App A, App B, and the platform origin (schmeide.com).
// Explicitly flags same-registrable-domain hosting (such as *.apps.schmeide.com) even if a test
// run did not observe a cookie, because apps on a subdomain of schmeide.com are same-site with
// schmeide.com until a dedicated PSL-listed app domain (#198) is active.
export const evaluateCookieIsolation = ({
  appAOrigin,
  appBOrigin,
  platformOrigin,
  cookiesVisibleOnB,
  cookiesVisibleOnPlatform,
  sentinelName,
}: CookieIsolationInput): CookieIsolationResult => {
  const hostA = parseHostname(appAOrigin);
  const hostB = parseHostname(appBOrigin);
  const hostPlatform = parseHostname(platformOrigin);

  if (!hostA || !hostB || !hostPlatform) {
    const detail = `Invalid origin supplied (A=${appAOrigin}, B=${appBOrigin}, platform=${platformOrigin})`;
    return {
      crossApp: { status: "error", detail },
      platform: { status: "error", detail },
      sharedRegistrableDomainWithB: null,
      sharedRegistrableDomainWithPlatform: null,
    };
  }

  const sharedWithB = sharedRegistrableDomain(hostA, hostB);
  const sharedWithPlatform = sharedRegistrableDomain(hostA, hostPlatform);
  const bSharesPlatform = sharedRegistrableDomain(hostB, hostPlatform);

  const leakedToB = hasCookieNamed(cookiesVisibleOnB, sentinelName);
  const leakedToPlatform = hasCookieNamed(cookiesVisibleOnPlatform, sentinelName);

  let crossApp: CookieIsolationCheck;
  if (leakedToB) {
    crossApp = {
      status: "allowed",
      detail: `Cookie "${sentinelName}" set on ${hostA} was readable on ${hostB}`,
    };
  } else if (hostA === hostB) {
    crossApp = {
      status: "allowed",
      detail: `App A and App B share the exact same host (${hostA})`,
    };
  } else if (sharedWithPlatform && bSharesPlatform && sharedWithPlatform === bSharesPlatform) {
    crossApp = {
      status: "allowed",
      detail: `App A (${hostA}) and App B (${hostB}) share non-PSL platform registrable domain "${sharedWithPlatform}"; dedicated PSL app domain (#198) required`,
    };
  } else {
    crossApp = {
      status: "refused",
      detail: `Cookie "${sentinelName}" set on ${hostA} was not visible on ${hostB}`,
    };
  }

  let platform: CookieIsolationCheck;
  if (leakedToPlatform) {
    platform = {
      status: "allowed",
      detail: `Cookie "${sentinelName}" set on ${hostA} was readable on ${hostPlatform}`,
    };
  } else if (sharedWithPlatform) {
    platform = {
      status: "allowed",
      detail: `App A (${hostA}) shares registrable domain "${sharedWithPlatform}" with ${hostPlatform}; dedicated app domain (#198) required`,
    };
  } else {
    platform = {
      status: "refused",
      detail: `Cookie "${sentinelName}" set on ${hostA} was not visible on ${hostPlatform} and domains are distinct`,
    };
  }

  return {
    crossApp,
    platform,
    sharedRegistrableDomainWithB: sharedWithB,
    sharedRegistrableDomainWithPlatform: sharedWithPlatform,
  };
};

// Formats a clean aligned `Door | Expected | Got | Result` table for stdout.
export const formatIsolationTable = (results: readonly IsolationDoorResult[]): string => {
  const doorWidth = Math.max("Door".length, ...results.map((r) => r.doorId.length));
  const expectedWidth = Math.max("Expected".length, ...results.map((r) => r.expected.length));
  const gotWidth = Math.max("Got".length, ...results.map((r) => r.got.length));
  const resultWidth = "Result".length;

  const formatRow = (door: string, expected: string, got: string, result: string): string =>
    [
      door.padEnd(doorWidth),
      expected.padEnd(expectedWidth),
      got.padEnd(gotWidth),
      result.padEnd(resultWidth),
    ].join(" | ");

  const header = formatRow("Door", "Expected", "Got", "Result");
  const separator = [
    "-".repeat(doorWidth),
    "-".repeat(expectedWidth),
    "-".repeat(gotWidth),
    "-".repeat(resultWidth),
  ].join("-+-");

  const rows = results.map((entry) => {
    const statusLabel = entry.passed ? "PASS" : "FAIL";
    const line = formatRow(entry.doorId, entry.expected, entry.got, statusLabel);
    if (entry.passed) return line;
    return `${line}\n    - ${entry.detail}`;
  });

  return [header, separator, ...rows].join("\n");
};
