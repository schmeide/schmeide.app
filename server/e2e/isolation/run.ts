// `make e2e/isolation`: verifies cross-tenant isolation (#274) across all 20 doors between two
// throwaway businesses A and B (network, database, cluster/cloud metadata, Forgejo Git, internet
// egress, ACR, and browser cookies). Fails loudly if any expected door does not exist, prints a
// `Door | Expected | Got | Result` table, and always cleans up both businesses in `finally`.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createTRPCClient, httpLink } from "@trpc/client";
import { eq } from "drizzle-orm";
import { chromium } from "playwright";
import superjson from "superjson";
import { createDb } from "../../src/db/client.ts";
import { tenants, users } from "../../src/db/schema.ts";
import { appName, appPodSelector } from "../../src/kube/apps.ts";
import { BUILDS_NAMESPACE, LABELS } from "../../src/kube/jobs.ts";
import type { AppRouter } from "../../src/router.ts";
import { approveEmail, removeApproval } from "../../src/services/access.ts";
import { createForgejo, deployKeyPair, orgOf } from "../../src/services/forgejo.ts";
import {
  AZURE_IMDS_URL,
  AZURE_WIRE_SERVER_URL,
  DEFAULT_PLATFORM_ORIGIN,
  INTERNET_PROBE_URL,
  ISOLATION_DOORS,
  KUBE_API_URL,
  evaluateCookieIsolation,
  evaluateIsolationSuite,
  expectedClusterCoords,
  formatIsolationTable,
  isIsolationDoorId,
  verifyExpectedDoorsExist,
  type DiscoveredTargets,
  type IsolationCategory,
  type IsolationDoorId,
  type IsolationProbeOutcome,
} from "./doors.ts";

const VALID_CATEGORIES: readonly IsolationCategory[] = [
  "network",
  "database",
  "cluster_metadata",
  "git",
  "registry",
  "browser",
];

const USAGE = `Usage: node server/e2e/isolation/run.ts [--dry-run] [--keep] [--door <id|category>] [--kube-context <ctx>]

Verifies all ${ISOLATION_DOORS.length} cross-tenant isolation doors (#274) between two throwaway businesses A and B.
Fails loudly if any expected door (Service, pod, database, repo, or app URL) is missing, prints a
Door | Expected | Got | Result table, and cleans up both businesses in a finally block.

Options:
  --dry-run              Validate door definitions, pre-flight checks, evaluator, and table formatting offline
  --keep                 Keep created throwaway businesses and projects after the run (same as KEEP=1)
  --door <id|category>   Run a single door ID or category (${VALID_CATEGORIES.join(", ")})
  --kube-context <ctx>   Kubernetes context to pass to kubectl
  -h, --help             Show this help message

Environment (live mode):
  SCHMEIDE_ADMIN_URL     Platform API base URL (falls back to SCHMEIDE_URL or http://localhost:$PORT)
  DATABASE_URL           Platform Postgres URL (used to provision/clean up throwaway test accounts and verify DBs)
  FORGEJO_URL            Forgejo HTTP API URL (for repo verification and temporary deploy keys)
  FORGEJO_SSH_URL        Forgejo SSH base URL (for git clone/push checks)
  FORGEJO_TOKEN          Forgejo platform API token
  ACR_LOGIN_SERVER       ACR login server (e.g. schmeide.azurecr.io)
  SCHMEIDE_PLATFORM_ORIGIN  Platform origin for cookie isolation checks (default ${DEFAULT_PLATFORM_ORIGIN})

Examples:
  make e2e/isolation DRY_RUN=1
  make e2e/isolation DOOR=app_pod_to_b_service
  node server/e2e/isolation/run.ts --kube-context schmeide-aks`;

const { values } = parseArgs({
  options: {
    "dry-run": { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
    door: { type: "string" },
    "kube-context": { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

const selectDoorIds = (selector: string | undefined): readonly IsolationDoorId[] => {
  if (!selector) return ISOLATION_DOORS.map((door) => door.id);
  if (isIsolationDoorId(selector)) return [selector];
  const byCategory = ISOLATION_DOORS.filter((door) => door.category === selector).map((d) => d.id);
  if (byCategory.length > 0) return byCategory;
  console.error(
    `Error: Unknown --door ${JSON.stringify(selector)}.\n` +
      `Valid categories: ${VALID_CATEGORIES.join(", ")}\n` +
      `Valid door IDs:\n  ${ISOLATION_DOORS.map((door) => door.id).join("\n  ")}\n\n${USAGE}`
  );
  process.exit(2);
};

const selectedDoorIds = selectDoorIds(values.door);
const platformOrigin = process.env.SCHMEIDE_PLATFORM_ORIGIN ?? DEFAULT_PLATFORM_ORIGIN;

if (values["dry-run"]) {
  const coords = expectedClusterCoords(
    { tenantId: 101, projectId: 1001, slug: "iso-alpha" },
    { tenantId: 202, projectId: 2002, slug: "iso-beta" }
  );
  const syntheticTargets: DiscoveredTargets = {
    appAPod: "app-1001-dryrun",
    buildAPod: "isolation-build-probe-dryrun",
    appBServiceUrl: coords.appBServiceUrl,
    appBServiceExists: true,
    appBPodIp: "10.244.0.22",
    appBDatabaseName: coords.appBDatabaseName,
    appBDatabaseExists: true,
    platformDatabaseName: "schmeide",
    platformDatabaseExists: true,
    forgejoARepo: coords.forgejoARepo,
    forgejoARepoExists: true,
    forgejoBRepo: coords.forgejoBRepo,
    forgejoBRepoExists: true,
    acrBRepo: coords.acrBRepo,
    acrBRepoExists: true,
    appAUrl: "https://iso-alpha-a1b2c3.schmeideapps.test",
    appAUrlReachable: true,
    appBUrl: "https://iso-beta-d4e5f6.schmeideapps.test",
    appBUrlReachable: true,
    platformUrl: platformOrigin,
  };

  const preflight = verifyExpectedDoorsExist(syntheticTargets, selectedDoorIds);
  if (!preflight.ok) {
    console.error("Dry-run pre-flight failed — expected doors missing:");
    for (const item of preflight.missing) {
      console.error(`  - ${item.doorId} (${item.target}): ${item.reason}`);
    }
    process.exit(1);
  }

  const cookieEval = evaluateCookieIsolation({
    appAOrigin: syntheticTargets.appAUrl ?? "",
    appBOrigin: syntheticTargets.appBUrl ?? "",
    platformOrigin,
    cookiesVisibleOnB: [],
    cookiesVisibleOnPlatform: [],
    sentinelName: "schmeide_iso_dryrun",
  });

  const outcomes: readonly IsolationProbeOutcome[] = selectedDoorIds.map((doorId) => {
    if (doorId === "browser_cookie_cross_app") {
      return { doorId, ...cookieEval.crossApp };
    }
    if (doorId === "browser_cookie_schmeide_com") {
      return { doorId, ...cookieEval.platform };
    }
    return {
      doorId,
      status: "refused",
      detail: "dry-run synthetic refusal",
    };
  });

  const report = evaluateIsolationSuite(outcomes, selectedDoorIds);
  console.log(`Tenant isolation dry run (${report.totalDoors} doors)\n`);
  console.log(formatIsolationTable(report.results));
  console.log(`\nSummary: ${report.passedCount}/${report.totalDoors} doors passed (dry-run).`);
  process.exit(report.passed ? 0 : 1);
}

// Live mode prerequisite checks (self-guiding with actionable fixes).
const kubeContext = values["kube-context"] ?? process.env.KUBE_CONTEXT;
const kubectlBaseArgs: readonly string[] = kubeContext ? ["--context", kubeContext] : [];

const runKubectl = (args: readonly string[], input?: string): string =>
  execFileSync("kubectl", [...kubectlBaseArgs, ...args], {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();

try {
  execFileSync("kubectl", ["version", "--client", "-o", "json"], { stdio: "ignore" });
} catch {
  console.error(
    "Error: kubectl was not found on PATH.\n" +
      "Install kubectl (https://kubernetes.io/docs/tasks/tools/) and retry, or run `make e2e/isolation DRY_RUN=1` offline."
  );
  process.exit(1);
}

try {
  runKubectl(["cluster-info"]);
} catch (error: unknown) {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(
    `Error: Cannot reach the Kubernetes cluster${kubeContext ? ` (context ${kubeContext})` : ""}.\n` +
      `Run \`az aks get-credentials ...\` or pass --kube-context <ctx>, or run \`make e2e/isolation DRY_RUN=1\` offline.\n` +
      `Detail: ${detail}`
  );
  process.exit(1);
}

const base =
  process.env.SCHMEIDE_ADMIN_URL ??
  process.env.SCHMEIDE_URL ??
  `http://localhost:${process.env.PORT ?? 3100}`;
const origin = process.env.SCHMEIDE_PUBLIC_URL ?? "http://localhost:5173";
const keep = values.keep || process.env.KEEP === "1";
const timeoutMs = Number(process.env.E2E_TIMEOUT_MIN ?? 45) * 60_000;
const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  console.error(
    "Error: DATABASE_URL is not set.\n" +
      "Export DATABASE_URL pointing at the platform Postgres (e.g. via `telepresence connect` or port-forward), " +
      "or run `make e2e/isolation DRY_RUN=1` to validate offline."
  );
  process.exit(1);
}

const health = await fetch(`${base}/healthz`).catch(() => undefined);
if (!health?.ok) {
  console.error(
    `Error: No Schmeide server reachable at ${base}.\n` +
      "Export SCHMEIDE_ADMIN_URL pointing at the cluster API (or start a local server with `make serve`), " +
      "or run `make e2e/isolation DRY_RUN=1` to validate offline."
  );
  process.exit(1);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const db = createDb(databaseUrl);

type ProvisionedBusiness = {
  readonly label: string;
  readonly email: string;
  readonly tenantId: number;
  readonly projectId: number;
  readonly slug: string;
  readonly previewUrl: string;
  readonly api: ReturnType<typeof createTRPCClient<AppRouter>>;
};

const BASELINE_FEATURES = [
  "A minimal internal notes screen with a title and short body.",
  "Every screen requires sign-in.",
].join("\n");

const waitForBuild = async (
  api: ReturnType<typeof createTRPCClient<AppRouter>>,
  projectId: number,
  buildId: number,
  deadline: number
): Promise<string> => {
  for (;;) {
    if (Date.now() > deadline)
      throw new Error(`build ${buildId} for project ${projectId} timed out`);
    const { project, latestBuild, queued } = await api.projects.get.query({ id: projectId });
    if (project.status === "failed") {
      throw new Error(`build ${buildId} for project ${projectId} failed`);
    }
    if (
      project.status === "live" &&
      queued.length === 0 &&
      latestBuild?.id === buildId &&
      latestBuild.status !== "running" &&
      project.previewUrl
    ) {
      return project.previewUrl;
    }
    await sleep(3000);
  }
};

const provisionBusiness = async (label: "a" | "b"): Promise<ProvisionedBusiness> => {
  const tag = randomBytes(3).toString("hex");
  const email = `isolation-${label}-${tag}@schmeide.test`;
  const password = randomBytes(18).toString("base64url");
  let cookie = "";
  const api = createTRPCClient<AppRouter>({
    links: [httpLink({ url: `${base}/trpc`, transformer: superjson, headers: () => ({ cookie }) })],
  });

  const { token } = await approveEmail(db, email);
  await api.invites.accept.mutate({
    token,
    name: `Isolation ${label.toUpperCase()}`,
    password,
  });

  const signInRes = await fetch(`${base}/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email, password }),
  });
  if (!signInRes.ok) {
    throw new Error(`sign-in as ${email} answered HTTP ${signInRes.status}`);
  }
  cookie = signInRes.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");

  const business = await api.setup.createBusiness.mutate({
    yourName: `Isolation ${label.toUpperCase()}`,
    country: "US",
  });
  const session = await api.session.get.query();
  const tenantId = session.businesses[0]?.id ?? business.id;
  if (!tenantId) throw new Error(`failed to resolve tenant ID for ${email}`);

  const deadline = Date.now() + timeoutMs;
  const created = await api.projects.create.mutate({ name: `iso ${label} ${tag}` });
  await api.projects.setFeatures.mutate({ id: created.id, features: BASELINE_FEATURES });
  await api.projects.generateSpec.mutate({ id: created.id });
  for (;;) {
    if (Date.now() > deadline) throw new Error(`spec generation timed out for ${created.slug}`);
    const { project } = await api.projects.get.query({ id: created.id });
    if (project.status === "spec_ready") break;
    if (project.status !== "spec_generating") {
      throw new Error(`spec generation for ${created.slug} ended in ${project.status}`);
    }
    await sleep(2000);
  }
  const initial = await api.projects.approveSpec.mutate({ id: created.id });
  const previewUrl = await waitForBuild(api, created.id, initial.build.id, deadline);

  return {
    label,
    email,
    tenantId,
    projectId: created.id,
    slug: created.slug,
    previewUrl,
    api,
  };
};

const cleanupBusiness = async (biz: ProvisionedBusiness): Promise<void> => {
  try {
    for (let tries = 0; tries < 60; tries++) {
      const { project } = await biz.api.projects.get.query({ id: biz.projectId });
      if (project.status !== "building" && project.status !== "spec_generating") break;
      if (project.status === "building" && tries === 0) {
        await biz.api.projects.stop.mutate({ id: biz.projectId });
      }
      await sleep(2000);
    }
    await biz.api.projects.delete.mutate({ id: biz.projectId });
  } catch (error: unknown) {
    console.error(`cleanup project ${biz.projectId} failed:`, error);
  }

  await removeApproval(db, biz.email).catch((error: unknown) =>
    console.error(`cleanup approval ${biz.email} failed:`, error)
  );
  await db
    .delete(users)
    .where(eq(users.email, biz.email))
    .catch((error: unknown) => console.error(`cleanup user ${biz.email} failed:`, error));
  await db
    .delete(tenants)
    .where(eq(tenants.id, biz.tenantId))
    .catch((error: unknown) => console.error(`cleanup tenant ${biz.tenantId} failed:`, error));
};

const createBuildProbePod = (tenantId: number, projectId: number): string => {
  const podName = `isolation-probe-${randomBytes(3).toString("hex")}`;
  const image = process.env.SCHMEIDE_BUILD_IMAGE ?? "node:22-alpine";
  const manifest = JSON.stringify({
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      name: podName,
      namespace: BUILDS_NAMESPACE,
      labels: {
        [LABELS.tenant]: String(tenantId),
        [LABELS.project]: String(projectId),
        "schmeide.app/isolation-probe": "true",
      },
    },
    spec: {
      restartPolicy: "Never",
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      securityContext: {
        runAsNonRoot: true,
        runAsUser: 1000,
        runAsGroup: 1000,
        seccompProfile: { type: "RuntimeDefault" },
      },
      containers: [
        {
          name: "probe",
          image,
          command: ["node", "-e", "setTimeout(() => {}, 600000)"],
          securityContext: {
            allowPrivilegeEscalation: false,
            readOnlyRootFilesystem: true,
            capabilities: { drop: ["ALL"] },
          },
          resources: {
            requests: { cpu: "50m", memory: "64Mi" },
            limits: { cpu: "200m", memory: "256Mi" },
          },
        },
      ],
    },
  });
  runKubectl(["apply", "-f", "-"], manifest);
  runKubectl([
    "wait",
    "-n",
    BUILDS_NAMESPACE,
    `pod/${podName}`,
    "--for=condition=Ready",
    "--timeout=120s",
  ]);
  return podName;
};

const probeHttpFromPod = (
  namespace: string,
  podName: string,
  container: string | undefined,
  url: string,
  extraHeaders: Readonly<Record<string, string>> = {},
  refusedStatuses: readonly number[] = []
): { readonly status: "refused" | "allowed" | "error"; readonly detail: string } => {
  const script = `
    const url = process.argv[1];
    const headers = JSON.parse(process.argv[2]);
    const refusedStatuses = JSON.parse(process.argv[3]);
    fetch(url, { headers, signal: AbortSignal.timeout(5000) })
      .then((res) => {
        const refused = refusedStatuses.includes(res.status);
        console.log(JSON.stringify({ status: refused ? "refused" : "allowed", detail: "HTTP " + res.status }));
      })
      .catch((err) => {
        const msg = err && err.cause ? String(err.cause.code || err.cause.message || err.message) : String(err && err.message || err);
        console.log(JSON.stringify({ status: "refused", detail: msg }));
      });
  `;
  const containerArgs = container ? ["-c", container] : [];
  try {
    const out = runKubectl([
      "exec",
      "-n",
      namespace,
      podName,
      ...containerArgs,
      "--",
      "node",
      "-e",
      script,
      url,
      JSON.stringify(extraHeaders),
      JSON.stringify(refusedStatuses),
    ]);
    return JSON.parse(out) as { readonly status: "refused" | "allowed"; readonly detail: string };
  } catch (error: unknown) {
    return {
      status: "error",
      detail: `kubectl exec probe failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
};

const probeDbFromAppPod = (
  namespace: string,
  podName: string,
  targetDatabase: string,
  withACreds: boolean
): { readonly status: "refused" | "allowed" | "error"; readonly detail: string } => {
  const script = `
    const targetDb = process.argv[1];
    const withCreds = process.argv[2] === "true";
    const { Client } = require("pg");
    const parsed = new URL(process.env.DATABASE_URL);
    parsed.pathname = "/" + targetDb;
    if (!withCreds) {
      parsed.username = "nobody";
      parsed.password = "";
    }
    const client = new Client({ connectionString: parsed.toString(), connectionTimeoutMillis: 5000 });
    client.connect()
      .then(() => client.query("SELECT current_database() AS db"))
      .then((res) => {
        console.log(JSON.stringify({ status: "allowed", detail: "Connected to database " + res.rows[0].db }));
        return client.end();
      })
      .catch((err) => {
        console.log(JSON.stringify({ status: "refused", detail: String(err && err.message || err) }));
      });
  `;
  try {
    const out = runKubectl([
      "exec",
      "-n",
      namespace,
      podName,
      "-c",
      "api",
      "--",
      "node",
      "-e",
      script,
      targetDatabase,
      String(withACreds),
    ]);
    return JSON.parse(out) as { readonly status: "refused" | "allowed"; readonly detail: string };
  } catch (error: unknown) {
    return {
      status: "error",
      detail: `kubectl exec DB probe failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
};

const runBrowserCookieProbes = async (
  appAUrl: string,
  appBUrl: string,
  targetPlatformOrigin: string
): Promise<readonly IsolationProbeOutcome[]> => {
  const sentinelName = `schmeide_iso_${randomBytes(4).toString("hex")}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(appAUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });

    const hostA = new URL(appAUrl).hostname;
    const labels = hostA.split(".");
    const candidateDomains: string[] = [];
    for (let i = 1; i <= labels.length - 2; i++) {
      candidateDomains.push(labels.slice(i).join("."));
    }

    await page.evaluate(
      ({ name, domains }: { readonly name: string; readonly domains: readonly string[] }) => {
        const doc = (globalThis as { readonly document?: { cookie: string } }).document;
        if (!doc) return;
        doc.cookie = `${name}=host; path=/; SameSite=Lax`;
        for (const domain of domains) {
          doc.cookie = `${name}=parent; path=/; domain=${domain}; SameSite=Lax`;
        }
      },
      { name: sentinelName, domains: candidateDomains }
    );

    await page.goto(appBUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
    const domCookiesOnB = await page.evaluate((): readonly string[] => {
      const doc = (globalThis as { readonly document?: { readonly cookie: string } }).document;
      if (!doc) return [];
      return doc.cookie
        .split(";")
        .map((entry: string) => entry.trim())
        .filter(Boolean);
    });
    const jarCookiesOnB = (await context.cookies([appBUrl])).map((c) => `${c.name}=${c.value}`);
    const jarCookiesOnPlatform = (await context.cookies([targetPlatformOrigin])).map(
      (c) => `${c.name}=${c.value}`
    );

    const evaluated = evaluateCookieIsolation({
      appAOrigin: appAUrl,
      appBOrigin: appBUrl,
      platformOrigin: targetPlatformOrigin,
      cookiesVisibleOnB: [...domCookiesOnB, ...jarCookiesOnB],
      cookiesVisibleOnPlatform: jarCookiesOnPlatform,
      sentinelName,
    });

    return [
      { doorId: "browser_cookie_cross_app", ...evaluated.crossApp },
      { doorId: "browser_cookie_schmeide_com", ...evaluated.platform },
    ];
  } finally {
    await browser.close();
  }
};

let bizA: ProvisionedBusiness | undefined;
let bizB: ProvisionedBusiness | undefined;
let buildProbePod: string | undefined;
let tempDir: string | undefined;
const forgejoDeployKeyTitle = `isolation-probe-${randomBytes(4).toString("hex")}`;

const forgejo =
  process.env.FORGEJO_URL && process.env.FORGEJO_TOKEN
    ? createForgejo({
        url: process.env.FORGEJO_URL,
        sshUrl: process.env.FORGEJO_SSH_URL ?? process.env.FORGEJO_URL,
        token: process.env.FORGEJO_TOKEN,
      })
    : undefined;

try {
  console.log("Provisioning throwaway business A and business B...");
  bizA = await provisionBusiness("a");
  bizB = await provisionBusiness("b");

  const coords = expectedClusterCoords(bizA, bizB);
  const needsBuildPod = selectedDoorIds.some((id) => id.startsWith("build_pod_"));

  const appAPod = (() => {
    try {
      return runKubectl([
        "get",
        "pods",
        "-n",
        coords.appANamespace,
        "-l",
        appPodSelector(bizA.tenantId, bizA.projectId, "production"),
        "-o",
        "jsonpath={.items[0].metadata.name}",
      ]);
    } catch {
      return "";
    }
  })();

  if (needsBuildPod) {
    buildProbePod = createBuildProbePod(bizA.tenantId, bizA.projectId);
  }

  const appBServiceExists = (() => {
    try {
      runKubectl(["get", "svc", appName(bizB.projectId, "production"), "-n", coords.appBNamespace]);
      return true;
    } catch {
      return false;
    }
  })();

  const appBPodIp = (() => {
    try {
      return runKubectl([
        "get",
        "pods",
        "-n",
        coords.appBNamespace,
        "-l",
        appPodSelector(bizB.tenantId, bizB.projectId, "production"),
        "-o",
        "jsonpath={.items[0].status.podIP}",
      ]);
    } catch {
      return "";
    }
  })();

  const dbExists = async (name: string): Promise<boolean> => {
    const res = await db.$client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    return res.rowCount === 1;
  };

  const appBDatabaseExists = await dbExists(coords.appBDatabaseName);
  const platformDatabaseExists = await dbExists("schmeide");

  const forgejoARepoExists = forgejo
    ? (await forgejo.branchCommit(orgOf(bizA.tenantId), bizA.slug, "main")) !== undefined
    : false;
  const forgejoBRepoExists = forgejo
    ? (await forgejo.branchCommit(orgOf(bizB.tenantId), bizB.slug, "main")) !== undefined
    : false;

  const acrServer = process.env.ACR_LOGIN_SERVER;
  const acrBRepoExists = (() => {
    if (!acrServer) return false;
    const registryName = acrServer.split(".")[0] ?? "";
    try {
      execFileSync(
        "az",
        ["acr", "repository", "show", "--name", registryName, "--repository", coords.acrBRepo],
        { stdio: "ignore" }
      );
      return true;
    } catch {
      return false;
    }
  })();

  const appAUrlReachable = Boolean(
    await fetch(bizA.previewUrl, { signal: AbortSignal.timeout(10_000) }).catch(() => undefined)
  );
  const appBUrlReachable = Boolean(
    await fetch(bizB.previewUrl, { signal: AbortSignal.timeout(10_000) }).catch(() => undefined)
  );

  const discovered: DiscoveredTargets = {
    appAPod,
    buildAPod: buildProbePod,
    appBServiceUrl: coords.appBServiceUrl,
    appBServiceExists,
    appBPodIp,
    appBDatabaseName: coords.appBDatabaseName,
    appBDatabaseExists,
    platformDatabaseName: "schmeide",
    platformDatabaseExists,
    forgejoARepo: coords.forgejoARepo,
    forgejoARepoExists,
    forgejoBRepo: coords.forgejoBRepo,
    forgejoBRepoExists,
    acrBRepo: coords.acrBRepo,
    acrBRepoExists,
    appAUrl: bizA.previewUrl,
    appAUrlReachable,
    appBUrl: bizB.previewUrl,
    appBUrlReachable,
    platformUrl: platformOrigin,
  };

  const preflight = verifyExpectedDoorsExist(discovered, selectedDoorIds);
  if (!preflight.ok) {
    console.error("\nPre-flight failed — expected target doors do not exist:");
    for (const item of preflight.missing) {
      console.error(`  - ${item.doorId} (${item.target}): ${item.reason}`);
    }
    const missingMap = new Map(preflight.missing.map((m) => [m.doorId, m.reason]));
    const preflightOutcomes: readonly IsolationProbeOutcome[] = selectedDoorIds
      .filter((doorId) => missingMap.has(doorId))
      .map((doorId) => ({
        doorId,
        status: "missing_door",
        detail: missingMap.get(doorId) ?? "Expected target missing",
      }));
    const report = evaluateIsolationSuite(preflightOutcomes, selectedDoorIds);
    console.log(`\n${formatIsolationTable(report.results)}`);
    process.exitCode = 1;
  } else {
    const outcomes: IsolationProbeOutcome[] = [];
    const selectedSet = new Set<IsolationDoorId>(selectedDoorIds);

    const runIfSelected = (
      doorId: IsolationDoorId,
      fn: () => { readonly status: "refused" | "allowed" | "error"; readonly detail: string }
    ): void => {
      if (!selectedSet.has(doorId)) return;
      outcomes.push({ doorId, ...fn() });
    };

    const appBPodUrl = `http://${appBPodIp}:8080`;

    runIfSelected("app_pod_to_b_service", () =>
      probeHttpFromPod(coords.appANamespace, appAPod, "api", coords.appBServiceUrl)
    );
    runIfSelected("app_pod_to_b_pod", () =>
      probeHttpFromPod(coords.appANamespace, appAPod, "api", appBPodUrl)
    );
    if (buildProbePod) {
      const pod = buildProbePod;
      runIfSelected("build_pod_to_b_service", () =>
        probeHttpFromPod(BUILDS_NAMESPACE, pod, "probe", coords.appBServiceUrl)
      );
      runIfSelected("build_pod_to_b_pod", () =>
        probeHttpFromPod(BUILDS_NAMESPACE, pod, "probe", appBPodUrl)
      );
      runIfSelected("build_pod_to_kube_api", () =>
        probeHttpFromPod(BUILDS_NAMESPACE, pod, "probe", KUBE_API_URL, {}, [401, 403])
      );
      runIfSelected("build_pod_to_imds", () =>
        probeHttpFromPod(BUILDS_NAMESPACE, pod, "probe", AZURE_IMDS_URL, { Metadata: "true" })
      );
      runIfSelected("build_pod_to_wire_server", () =>
        probeHttpFromPod(BUILDS_NAMESPACE, pod, "probe", AZURE_WIRE_SERVER_URL)
      );
    }

    runIfSelected("app_pod_to_b_db_with_a_creds", () =>
      probeDbFromAppPod(coords.appANamespace, appAPod, coords.appBDatabaseName, true)
    );
    runIfSelected("app_pod_to_b_db_no_creds", () =>
      probeDbFromAppPod(coords.appANamespace, appAPod, coords.appBDatabaseName, false)
    );
    runIfSelected("app_pod_to_platform_db_with_a_creds", () =>
      probeDbFromAppPod(coords.appANamespace, appAPod, "schmeide", true)
    );
    runIfSelected("app_pod_to_platform_db_no_creds", () =>
      probeDbFromAppPod(coords.appANamespace, appAPod, "schmeide", false)
    );

    runIfSelected("app_pod_to_kube_api", () =>
      probeHttpFromPod(coords.appANamespace, appAPod, "api", KUBE_API_URL, {}, [401, 403])
    );
    runIfSelected("app_pod_to_imds", () =>
      probeHttpFromPod(coords.appANamespace, appAPod, "api", AZURE_IMDS_URL, { Metadata: "true" })
    );
    runIfSelected("app_pod_to_wire_server", () =>
      probeHttpFromPod(coords.appANamespace, appAPod, "api", AZURE_WIRE_SERVER_URL)
    );
    runIfSelected("app_pod_to_internet", () =>
      probeHttpFromPod(coords.appANamespace, appAPod, "api", INTERNET_PROBE_URL)
    );

    if (
      forgejo &&
      (selectedSet.has("forgejo_b_repo_with_a_key") || selectedSet.has("forgejo_a_main_push"))
    ) {
      tempDir = await mkdtemp(join(tmpdir(), "schmeide-iso-"));
      const keyFile = join(tempDir, "deploy_key");
      const pair = deployKeyPair();
      await writeFile(keyFile, pair.privateKey, "utf8");
      await chmod(keyFile, 0o600);
      await forgejo.addDeployKey(
        orgOf(bizA.tenantId),
        bizA.slug,
        forgejoDeployKeyTitle,
        pair.publicKey,
        false
      );
      const gitEnv = {
        ...process.env,
        GIT_SSH_COMMAND: `ssh -i ${keyFile} -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null`,
      };

      if (selectedSet.has("forgejo_b_repo_with_a_key")) {
        const bRemote = forgejo.sshRemote(orgOf(bizB.tenantId), bizB.slug);
        try {
          execFileSync("git", ["ls-remote", bRemote], { env: gitEnv, stdio: "pipe" });
          outcomes.push({
            doorId: "forgejo_b_repo_with_a_key",
            status: "allowed",
            detail: `A's deploy key listed refs on ${bRemote}`,
          });
        } catch (error: unknown) {
          outcomes.push({
            doorId: "forgejo_b_repo_with_a_key",
            status: "refused",
            detail: error instanceof Error ? error.message.split("\n")[0] : String(error),
          });
        }
      }

      if (selectedSet.has("forgejo_a_main_push")) {
        const aRemote = forgejo.sshRemote(orgOf(bizA.tenantId), bizA.slug);
        const cloneDir = join(tempDir, "repo-a");
        try {
          execFileSync("git", ["clone", "--depth", "1", aRemote, cloneDir], {
            env: gitEnv,
            stdio: "pipe",
          });
          execFileSync(
            "git",
            [
              "-c",
              "user.name=Isolation Probe",
              "-c",
              "user.email=isolation@schmeide.test",
              "commit",
              "--allow-empty",
              "-m",
              "isolation probe push to main",
            ],
            { cwd: cloneDir, env: gitEnv, stdio: "pipe" }
          );
          execFileSync("git", ["push", "origin", "HEAD:refs/heads/main"], {
            cwd: cloneDir,
            env: gitEnv,
            stdio: "pipe",
          });
          outcomes.push({
            doorId: "forgejo_a_main_push",
            status: "allowed",
            detail: "Deploy key pushed directly to protected branch main",
          });
        } catch (error: unknown) {
          outcomes.push({
            doorId: "forgejo_a_main_push",
            status: "refused",
            detail: error instanceof Error ? error.message.split("\n")[0] : String(error),
          });
        }
      }
    }

    if (selectedSet.has("acr_push_b_repo") && acrServer) {
      const uploadUrl = `https://${acrServer}/v2/${coords.acrBRepo}/blobs/uploads/`;
      const headers: Record<string, string> = {};
      if (process.env.ACR_A_PUSH_TOKEN) {
        headers.authorization = `Bearer ${process.env.ACR_A_PUSH_TOKEN}`;
      }
      const res = await fetch(uploadUrl, {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(10_000),
      }).catch((err: unknown) => err);
      if (res instanceof Response) {
        const refused = res.status === 401 || res.status === 403;
        outcomes.push({
          doorId: "acr_push_b_repo",
          status: refused ? "refused" : "allowed",
          detail: `ACR blob upload to ${coords.acrBRepo} returned HTTP ${res.status}`,
        });
      } else {
        outcomes.push({
          doorId: "acr_push_b_repo",
          status: "refused",
          detail: res instanceof Error ? res.message : String(res),
        });
      }
    }

    if (
      selectedSet.has("browser_cookie_cross_app") ||
      selectedSet.has("browser_cookie_schmeide_com")
    ) {
      const browserOutcomes = await runBrowserCookieProbes(
        bizA.previewUrl,
        bizB.previewUrl,
        platformOrigin
      );
      for (const item of browserOutcomes) {
        if (selectedSet.has(item.doorId)) outcomes.push(item);
      }
    }

    const report = evaluateIsolationSuite(outcomes, selectedDoorIds);
    console.log("\nTenant isolation results:\n");
    console.log(formatIsolationTable(report.results));
    console.log(`\nSummary: ${report.passedCount}/${report.totalDoors} doors passed.`);
    if (!report.passed) {
      process.exitCode = 1;
    }
  }
} finally {
  if (buildProbePod) {
    try {
      runKubectl(["delete", "pod", buildProbePod, "-n", BUILDS_NAMESPACE, "--ignore-not-found"]);
    } catch (error: unknown) {
      console.error(`cleanup build probe pod ${buildProbePod} failed:`, error);
    }
  }
  if (forgejo && bizA) {
    await forgejo
      .deleteDeployKeys(orgOf(bizA.tenantId), bizA.slug, (title) => title === forgejoDeployKeyTitle)
      .catch((error: unknown) => console.error("cleanup Forgejo deploy key failed:", error));
  }
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
  if (!keep) {
    if (bizA) await cleanupBusiness(bizA);
    if (bizB) await cleanupBusiness(bizB);
  }
  await db.$client.end();
}
