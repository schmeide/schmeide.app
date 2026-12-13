// What a deployed app is on the cluster (docs/stage2.md, "Deploy and hosting"): a tenant-<id>
// namespace per business with its quota, defaults and network policy, and per copy of each app
// (production and staging) one Deployment, Service, Ingress and DATABASE_URL Secret. Pure: what
// to apply, never how.
import { randomInt } from "node:crypto";
import type { AppAccessMode } from "../db/schema.ts";
import type { Copy } from "../services/resources.ts";
import {
  KubeError,
  type Cluster,
  type ContainerStatus,
  type DeploymentStatus,
  type Pod,
} from "./client.ts";
import { DEFAULT_FRAME_ANCESTORS } from "./headers.ts";
import { LABELS, restricted, untrustedPod } from "./jobs.ts";

export { DEFAULT_FRAME_ANCESTORS };

export const COPY_LABEL = "schmeide.app/copy";
// The worker's service account (schmeide/iac gitops/schmeide/apps/schmeide-worker.yaml), which
// binds the deployer role to itself in each tenant namespace.
export const WORKER_ACCOUNT = { name: "schmeide-worker", namespace: "schmeide-app" } as const;
export const DEPLOYER_ROLE = "schmeide-tenant-deployer";

// The template's images (schmeide/template, "The template contract" in docs/stage2.md):
// nginx-unprivileged on 8080 as uid 101, its config written from a template into conf.d at
// startup, and node on 3000 as uid 1000 with /healthz. A template that moves them moves these.
export const WEB_PORT = 8080;
export const API_PORT = 3000;
export const STATS_SECRET_ENV = "SCHMEIDE_STATS_SECRET";
export const AUTH_SECRET_ENV = "SCHMEIDE_AUTH_SECRET";
export const ACCESS_MODE_ENV = "SCHMEIDE_ACCESS_MODE";
export const DEFAULT_CERT_CLUSTER_ISSUER = "letsencrypt-prod";
const WEB_UID = 101;
const API_UID = 1000;

export const tenantNamespace = (tenantId: number): string => `tenant-${tenantId}`;
export const appName = (projectId: number, copy: Copy): string =>
  copy === "production" ? `app-${projectId}` : `app-${projectId}-staging`;
export const copyServiceUrl = (
  tenantId: number,
  projectId: number,
  copy: Copy = "production"
): string =>
  `http://${appName(projectId, copy)}.${tenantNamespace(tenantId)}.svc.cluster.local:${WEB_PORT}`;
export const databaseName = (projectId: number, copy: Copy): string =>
  copy === "production" ? `app_${projectId}` : `app_${projectId}_staging`;
export const imageRepos = (tenantId: number, slug: string) =>
  ({ web: `apps/t${tenantId}/${slug}/web`, api: `apps/t${tenantId}/${slug}/api` }) as const;

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
// Production's first label, chosen once per project: the address is the only lock until #84, so
// six random characters follow the slug, cut to 47 so `--staging` still fits in 63.
export const appHost = (slug: string): string =>
  `${slug.slice(0, 47).replace(/-+$/, "")}-${Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")}`;
// One label, never a subdomain: the wildcard certificate covers one.
export const copyHost = (host: string, copy: Copy): string =>
  copy === "production" ? host : `${host}--staging`;

export type AppAccessConfig = {
  readonly mode: AppAccessMode;
  readonly authSecret: string;
};

export type AppCopy = {
  readonly tenantId: number;
  readonly projectId: number;
  readonly slug: string;
  readonly copy: Copy;
  // projects.host
  readonly host: string;
  // The apps domain, such as apps.schmeide.com.
  readonly domain: string;
  // The registry's login server, such as schmeide.azurecr.io.
  readonly registry: string;
  readonly commit: string;
  // When set (SCHMEIDE_UNTRUSTED_RUNTIME_CLASS, such as kata-mshv-vm-isolation), schedules the pod
  // on the tainted untrusted pool under this RuntimeClass.
  readonly untrustedRuntimeClass?: string;
  // Origin(s) allowed to frame the deployed app (Content-Security-Policy frame-ancestors).
  // Defaults to https://schmeide.app.
  readonly frameAncestors?: string;
  // Per-project secret for authenticating GET /api/_schmeide/stats on the api container (#350).
  // Provisioned beside DATABASE_URL when set; never exposed to the web container.
  readonly statsSecret?: string;
  // Per-project sign-in secret and access mode for the api container (#84).
  // Provisioned beside DATABASE_URL when set; never exposed to the web or migrate containers.
  readonly access?: AppAccessConfig;
  // Verified custom domain connected to the production copy (#87).
  readonly customDomain?: string;
  // cert-manager ClusterIssuer name used to issue and renew the custom domain's TLS certificate.
  readonly certClusterIssuer?: string;
};

export const copyUrl = (app: Pick<AppCopy, "host" | "domain" | "copy">): string =>
  `https://${copyHost(app.host, app.copy)}.${app.domain}`;

const tenantLabels = (tenantId: number) => ({ [LABELS.tenant]: String(tenantId) });
const appLabels = (app: AppCopy) => ({
  ...tenantLabels(app.tenantId),
  [LABELS.project]: String(app.projectId),
  [COPY_LABEL]: app.copy,
});

// The shared Postgres server's delegated subnet (schmeide/iac), the one place app pods may call.
export const POSTGRES_CIDR = "10.16.16.0/24";

// In this order: the namespace, then the binding that lets the worker apply the rest. The worker
// may not delete RoleBindings; only deleting the namespace takes it.
export const tenantObjects = (tenantId: number): readonly object[] => {
  const namespace = tenantNamespace(tenantId);
  const metadata = (name: string) => ({ name, namespace, labels: tenantLabels(tenantId) });
  const policy = (name: string, rules: { ingress?: object[]; egress?: object[] }) => ({
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata: metadata(name),
    spec: {
      podSelector: {},
      // A policy with no rules of a type denies that type: default-deny names both.
      policyTypes: rules.ingress ? ["Ingress"] : rules.egress ? ["Egress"] : ["Ingress", "Egress"],
      ...rules,
    },
  });
  return [
    {
      apiVersion: "v1",
      kind: "Namespace",
      metadata: {
        name: namespace,
        labels: {
          ...tenantLabels(tenantId),
          "pod-security.kubernetes.io/enforce": "restricted",
        },
      },
    },
    {
      apiVersion: "rbac.authorization.k8s.io/v1",
      kind: "RoleBinding",
      metadata: metadata(DEPLOYER_ROLE),
      roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "ClusterRole", name: DEPLOYER_ROLE },
      subjects: [{ kind: "ServiceAccount", ...WORKER_ACCOUNT }],
    },
    {
      apiVersion: "v1",
      kind: "ResourceQuota",
      metadata: metadata("tenant"),
      // About eight apps at two copies each, plus the surge pod of a rolling update. A pod asks
      // for 60m and 160Mi and may use 512Mi.
      spec: {
        hard: {
          "requests.cpu": "1100m",
          "requests.memory": "3Gi",
          "limits.memory": "9Gi",
          pods: "20",
          "services.loadbalancers": "0",
          "services.nodeports": "0",
        },
      },
    },
    {
      apiVersion: "v1",
      kind: "LimitRange",
      metadata: metadata("tenant"),
      spec: {
        limits: [
          {
            type: "Container",
            default: { cpu: "200m", memory: "256Mi" },
            defaultRequest: { cpu: "20m", memory: "64Mi" },
          },
        ],
      },
    },
    // Everything is denied but what the policies after it allow: no internet, no other namespace.
    policy("default-deny", {}),
    policy("allow-traefik", {
      ingress: [
        {
          from: [
            {
              namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "traefik" } },
              podSelector: { matchLabels: { "app.kubernetes.io/name": "traefik" } },
            },
          ],
          ports: [{ protocol: "TCP", port: WEB_PORT }],
        },
      ],
    }),
    policy("allow-dns", {
      egress: [
        {
          to: [
            {
              namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "kube-system" } },
              podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
            },
          ],
          ports: [
            { protocol: "UDP", port: 53 },
            { protocol: "TCP", port: 53 },
          ],
        },
      ],
    }),
    policy("allow-postgres", {
      egress: [
        { to: [{ ipBlock: { cidr: POSTGRES_CIDR } }], ports: [{ protocol: "TCP", port: 5432 }] },
      ],
    }),
  ];
};

export const databaseSecret = (
  app: AppCopy,
  databaseUrl: string,
  statsSecret: string | undefined = app.statsSecret
): object => ({
  apiVersion: "v1",
  kind: "Secret",
  type: "Opaque",
  metadata: {
    name: appName(app.projectId, app.copy),
    namespace: tenantNamespace(app.tenantId),
    labels: appLabels(app),
  },
  stringData: {
    DATABASE_URL: databaseUrl,
    ...(statsSecret ? { [STATS_SECRET_ENV]: statsSecret } : {}),
    ...(app.access?.authSecret ? { [AUTH_SECRET_ENV]: app.access.authSecret } : {}),
  },
});

const tmp = [{ name: "tmp", mountPath: "/tmp" }];

// The copy's Deployment, Service and Ingress. `replicas` 0 is a stopped copy.
export const appObjects = (app: AppCopy, replicas = 1): readonly object[] => {
  const name = appName(app.projectId, app.copy);
  const namespace = tenantNamespace(app.tenantId);
  const labels = appLabels(app);
  const metadata = { name, namespace, labels };
  const repos = imageRepos(app.tenantId, app.slug);
  const api = `${app.registry}/${repos.api}:${app.commit}`;
  const databaseUrl = {
    name: "DATABASE_URL",
    valueFrom: { secretKeyRef: { name, key: "DATABASE_URL" } },
  };
  const statsSecretEnv = app.statsSecret
    ? [
        {
          name: STATS_SECRET_ENV,
          valueFrom: { secretKeyRef: { name, key: STATS_SECRET_ENV } },
        },
      ]
    : [];
  const accessEnv = app.access
    ? [
        {
          name: AUTH_SECRET_ENV,
          valueFrom: { secretKeyRef: { name, key: AUTH_SECRET_ENV } },
        },
        { name: ACCESS_MODE_ENV, value: app.access.mode },
      ]
    : [];
  const previewHost = `${copyHost(app.host, app.copy)}.${app.domain}`;
  const customDomain = app.customDomain?.trim().toLowerCase() || undefined;
  const httpPaths = [
    {
      path: "/",
      pathType: "Prefix",
      backend: { service: { name, port: { name: "http" } } },
    },
  ];
  const ingressMetadata = customDomain
    ? {
        ...metadata,
        annotations: {
          "cert-manager.io/cluster-issuer": app.certClusterIssuer ?? DEFAULT_CERT_CLUSTER_ISSUER,
          "schmeide.app/redirect-from": previewHost,
          "schmeide.app/redirect-to": customDomain,
        },
      }
    : metadata;
  const user = (uid: number) => ({ ...restricted, runAsUser: uid, runAsGroup: uid });
  return [
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata,
      spec: {
        replicas,
        selector: { matchLabels: labels },
        template: {
          metadata: { labels },
          spec: {
            ...untrustedPod(app.untrustedRuntimeClass),
            automountServiceAccountToken: false,
            enableServiceLinks: false,
            securityContext: { runAsNonRoot: true, seccompProfile: { type: "RuntimeDefault" } },
            initContainers: [
              {
                // The Compose `migrate` service: the copy's database, migrated forward.
                name: "migrate",
                image: api,
                workingDir: "/app/backend",
                command: ["node", "src/migrate.ts"],
                env: [databaseUrl],
                securityContext: user(API_UID),
                resources: {
                  requests: { cpu: "40m", memory: "128Mi" },
                  limits: { cpu: "300m", memory: "384Mi" },
                },
                volumeMounts: tmp,
              },
            ],
            containers: [
              {
                // nginx: the built frontend, and /api/ proxied to the api on 127.0.0.1.
                name: "web",
                image: `${app.registry}/${repos.web}:${app.commit}`,
                env: [
                  { name: "API_UPSTREAM", value: `http://127.0.0.1:${API_PORT}` },
                  { name: "FRAME_ANCESTORS", value: app.frameAncestors ?? DEFAULT_FRAME_ANCESTORS },
                ],
                ports: [{ name: "http", containerPort: WEB_PORT }],
                readinessProbe: { httpGet: { path: "/", port: WEB_PORT }, periodSeconds: 5 },
                securityContext: user(WEB_UID),
                resources: {
                  requests: { cpu: "20m", memory: "32Mi" },
                  limits: { cpu: "200m", memory: "128Mi" },
                },
                volumeMounts: [...tmp, { name: "nginx-conf", mountPath: "/etc/nginx/conf.d" }],
              },
              {
                name: "api",
                image: api,
                env: [
                  { name: "PORT", value: String(API_PORT) },
                  databaseUrl,
                  ...statsSecretEnv,
                  ...accessEnv,
                ],
                readinessProbe: {
                  httpGet: { path: "/healthz", port: API_PORT },
                  periodSeconds: 5,
                },
                securityContext: user(API_UID),
                resources: {
                  requests: { cpu: "40m", memory: "128Mi" },
                  limits: { cpu: "300m", memory: "384Mi" },
                },
                volumeMounts: tmp,
              },
            ],
            volumes: [
              { name: "tmp", emptyDir: { sizeLimit: "256Mi" } },
              { name: "nginx-conf", emptyDir: { sizeLimit: "1Mi" } },
            ],
          },
        },
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata,
      spec: {
        selector: labels,
        ports: [{ name: "http", port: WEB_PORT, targetPort: WEB_PORT }],
      },
    },
    {
      // Without customDomain: Traefik's default TLSStore serves the *.apps wildcard.
      // With customDomain: cert-manager issues a dedicated TLS Secret for the custom host (#87).
      apiVersion: "networking.k8s.io/v1",
      kind: "Ingress",
      metadata: ingressMetadata,
      spec: {
        ingressClassName: "traefik",
        ...(customDomain
          ? {
              tls: [{ hosts: [customDomain], secretName: `${name}-custom-tls` }],
            }
          : {}),
        rules: [
          {
            host: previewHost,
            http: { paths: httpPaths },
          },
          ...(customDomain
            ? [
                {
                  host: customDomain,
                  http: { paths: httpPaths },
                },
              ]
            : []),
        ],
      },
    },
  ];
};

const PLURALS: Readonly<Record<string, string>> = {
  Namespace: "namespaces",
  RoleBinding: "rolebindings",
  ResourceQuota: "resourcequotas",
  LimitRange: "limitranges",
  NetworkPolicy: "networkpolicies",
  Secret: "secrets",
  Deployment: "deployments",
  Service: "services",
  Ingress: "ingresses",
};

type Kinded = {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: { readonly name: string; readonly namespace?: string };
};

// Where the API serves an object of one of the kinds above.
export const objectPath = (object: object): string => {
  const { apiVersion, kind, metadata } = object as Kinded;
  const plural = PLURALS[kind];
  if (!plural) throw new Error(`No API path known for ${kind}`);
  return [
    apiVersion === "v1" ? "/api/v1" : `/apis/${apiVersion}`,
    ...(metadata.namespace ? ["namespaces", encodeURIComponent(metadata.namespace)] : []),
    plural,
    encodeURIComponent(metadata.name),
  ].join("/");
};

// Why a Deployment's rollout is stuck, from its own conditions: the ReplicaSet could not make a
// pod (an exceeded quota, say), or the rollout passed its progress deadline. Undefined if neither.
export const rolloutProblem = (deployment: DeploymentStatus | undefined): string | undefined =>
  (deployment?.status?.conditions ?? [])
    .filter(
      ({ type, status }) =>
        (type === "ReplicaFailure" && status === "True") ||
        (type === "Progressing" && status === "False")
    )
    .map(({ message, reason }) => message ?? reason)
    .join("; ") || undefined;

export const MIGRATE_CONTAINER = "migrate";
export const FAILURE_LOG_LINES = 40;
export const FAILURE_LOG_BYTES = 8 * 1024;
const MAX_LOG_CHARS = 1500;

export const appPodSelector = (tenantId: number, projectId: number, copy: Copy): string =>
  `${LABELS.tenant}=${tenantId},${LABELS.project}=${projectId},${COPY_LABEL}=${copy}`;

export type PodProblem = {
  readonly pod: string;
  readonly container: string;
  readonly init: boolean;
  readonly reason: string;
  readonly message?: string;
  readonly exitCode?: number;
  readonly lastReason?: string;
  readonly previousLog: boolean;
};

const NO_LOG_REASONS: ReadonlySet<string> = new Set([
  "ImagePullBackOff",
  "ErrImagePull",
  "InvalidImageName",
  "CreateContainerConfigError",
  "CreateContainerError",
  "ContainerCreating",
]);

const IMAGE_PULL_REASONS: ReadonlySet<string> = new Set([
  "ImagePullBackOff",
  "ErrImagePull",
  "InvalidImageName",
]);

const CONFIG_REASONS: ReadonlySet<string> = new Set([
  "CreateContainerConfigError",
  "CreateContainerError",
]);

const inspectContainer = (
  pod: string,
  status: ContainerStatus,
  init: boolean
): { readonly priority: 1 | 2; readonly problem: PodProblem } | undefined => {
  const waiting = status.state?.waiting;
  if (waiting?.reason && waiting.reason !== "PodInitializing") {
    const isCrashLoop = waiting.reason === "CrashLoopBackOff";
    const lastTerminated = isCrashLoop ? status.lastState?.terminated : undefined;
    const problem: PodProblem = {
      pod,
      container: status.name,
      init,
      reason: waiting.reason,
      ...(waiting.message ? { message: waiting.message } : {}),
      ...(lastTerminated ? { exitCode: lastTerminated.exitCode } : {}),
      ...(lastTerminated?.reason ? { lastReason: lastTerminated.reason } : {}),
      previousLog: isCrashLoop,
    };
    return { priority: waiting.reason === "ContainerCreating" ? 2 : 1, problem };
  }
  const terminated = status.state?.terminated;
  if (terminated && terminated.exitCode !== 0) {
    return {
      priority: 1,
      problem: {
        pod,
        container: status.name,
        init,
        reason: terminated.reason ?? `ExitCode${terminated.exitCode}`,
        ...(terminated.message ? { message: terminated.message } : {}),
        exitCode: terminated.exitCode,
        previousLog: false,
      },
    };
  }
  if (status.state?.running && status.ready === false) {
    return {
      priority: 2,
      problem: {
        pod,
        container: status.name,
        init,
        reason: "NotReady",
        previousLog: false,
      },
    };
  }
  return undefined;
};

// Finds the most actionable failing container across an app copy's pods: newest pods first,
// initContainers (such as `migrate`) before app containers, definitive failures before stuck states.
export const podProblem = (pods: readonly Pod[]): PodProblem | undefined => {
  const ordered = [...pods].sort((left, right) =>
    (right.metadata.creationTimestamp ?? "").localeCompare(left.metadata.creationTimestamp ?? "")
  );
  let fallback: PodProblem | undefined;
  for (const pod of ordered) {
    const groups: readonly (readonly [readonly ContainerStatus[], boolean])[] = [
      [pod.status?.initContainerStatuses ?? [], true],
      [pod.status?.containerStatuses ?? [], false],
    ];
    for (const [statuses, init] of groups) {
      for (const status of statuses) {
        const found = inspectContainer(pod.metadata.name, status, init);
        if (!found) continue;
        if (found.priority === 1) return found.problem;
        fallback ??= found.problem;
      }
    }
  }
  return fallback;
};

const trimLogTail = (log: string): string | undefined => {
  const trimmed = log.trim();
  if (!trimmed) return undefined;
  const tail = trimmed.split(/\r?\n/).slice(-FAILURE_LOG_LINES).join("\n");
  return tail.length <= MAX_LOG_CHARS ? tail : `...${tail.slice(-(MAX_LOG_CHARS - 3))}`;
};

export type RolloutDiagnostics = {
  readonly deploymentProblem?: string;
  readonly podProblem?: PodProblem;
  readonly logTail?: string;
  readonly logContainer?: string;
  readonly podAccessDenied: boolean;
  readonly logAccessDenied: boolean;
};

// Reads pod status and the failing container's log tail for a copy that failed to roll out.
// Degrades gracefully on 403 Forbidden (before RBAC grants pods/pods.log) or transient errors so
// rollout failure reporting is never masked.
export const inspectRolloutFailure = async (
  cluster: Pick<Cluster, "listPods" | "podLog">,
  app: Pick<AppCopy, "tenantId" | "projectId" | "copy">,
  deployment: DeploymentStatus | undefined,
  options: { readonly signal?: AbortSignal } = {}
): Promise<RolloutDiagnostics> => {
  const deploymentProblem = rolloutProblem(deployment);
  const namespace = tenantNamespace(app.tenantId);
  const selector = appPodSelector(app.tenantId, app.projectId, app.copy);

  let pods: readonly Pod[];
  try {
    pods = await cluster.listPods(namespace, selector, { signal: options.signal });
  } catch (error) {
    return {
      deploymentProblem,
      podAccessDenied: error instanceof KubeError && error.status === 403,
      logAccessDenied: false,
    };
  }

  const problem = podProblem(pods);
  if (!problem || NO_LOG_REASONS.has(problem.reason)) {
    return {
      deploymentProblem,
      podProblem: problem,
      podAccessDenied: false,
      logAccessDenied: false,
    };
  }

  let logAccessDenied = false;
  const readLog = async (previous: boolean): Promise<string | undefined> => {
    try {
      const text = await cluster.podLog(namespace, problem.pod, problem.container, {
        tailLines: FAILURE_LOG_LINES,
        limitBytes: FAILURE_LOG_BYTES,
        previous,
        signal: options.signal,
      });
      return trimLogTail(text);
    } catch (error) {
      if (error instanceof KubeError && error.status === 403) logAccessDenied = true;
      return undefined;
    }
  };

  let logTail = await readLog(problem.previousLog);
  if (!logTail && problem.previousLog && !logAccessDenied) {
    logTail = await readLog(false);
  }

  return {
    deploymentProblem,
    podProblem: problem,
    ...(logTail ? { logTail, logContainer: problem.container } : {}),
    podAccessDenied: false,
    logAccessDenied,
  };
};

export type RolloutFailureReport = {
  readonly customer: string;
  readonly admin: string;
};

const customerSummary = (diagnostics: RolloutDiagnostics): string => {
  const problem = diagnostics.podProblem;
  if (problem) {
    if (IMAGE_PULL_REASONS.has(problem.reason)) {
      return "Your app's container image could not be loaded. Try building again, or contact support if this keeps happening.";
    }
    if (problem.reason === "OOMKilled" || problem.lastReason === "OOMKilled") {
      return problem.init || problem.container === MIGRATE_CONTAINER
        ? "Your app could not start because its database update ran out of memory."
        : "Your app could not start because it ran out of memory.";
    }
    if (CONFIG_REASONS.has(problem.reason)) {
      return "Your app could not start because its startup configuration could not be loaded.";
    }
    if (problem.reason === "NotReady") {
      return "Your app started, but it did not become ready in time.";
    }
    if (problem.init || problem.container === MIGRATE_CONTAINER) {
      return "Your app could not start because its database update failed.";
    }
    if (problem.reason !== "ContainerCreating") {
      return "Your app crashed while starting.";
    }
  }
  if (diagnostics.deploymentProblem && /exceeded quota/i.test(diagnostics.deploymentProblem)) {
    return "Your app could not start because your account reached its hosting limit.";
  }
  return "Your app did not start in time.";
};

export const formatRolloutFailure = (
  diagnostics: RolloutDiagnostics,
  context: { readonly name: string; readonly namespace: string; readonly restored?: boolean }
): RolloutFailureReport => {
  const baseCustomer = customerSummary(diagnostics);
  const customer = context.restored
    ? `${baseCustomer} Your live app was left on its previous version.`
    : baseCustomer;

  const details: string[] = [`Rollout failed for ${context.name} (${context.namespace})`];
  if (diagnostics.deploymentProblem) {
    details.push(`deployment: ${diagnostics.deploymentProblem}`);
  }
  if (diagnostics.podProblem) {
    const { pod, container, init, reason, message, exitCode, lastReason } = diagnostics.podProblem;
    const role = init ? "initContainer" : "container";
    const suffix = [
      lastReason && lastReason !== reason ? lastReason : undefined,
      exitCode !== undefined ? `exit ${exitCode}` : undefined,
    ]
      .filter(Boolean)
      .join(", ");
    const reasonText = suffix ? `${reason} (${suffix})` : reason;
    details.push(
      `${role} ${container} on pod ${pod}: ${reasonText}${message ? `: ${message}` : ""}`
    );
  }
  if (diagnostics.podAccessDenied) details.push("pods: access denied (403)");
  if (diagnostics.logAccessDenied) details.push("logs: access denied (403)");

  const headline = details.join("; ");
  const admin = diagnostics.logTail
    ? `${headline}\n${diagnostics.logContainer ?? MIGRATE_CONTAINER} log:\n${diagnostics.logTail}`
    : headline;

  return { customer, admin };
};
