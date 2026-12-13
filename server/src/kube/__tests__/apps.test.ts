import { describe, expect, it } from "vitest";
import {
  ACCESS_MODE_ENV,
  appHost,
  appName,
  appObjects,
  appPodSelector,
  AUTH_SECRET_ENV,
  copyHost,
  copyServiceUrl,
  databaseName,
  databaseSecret,
  formatRolloutFailure,
  imageRepos,
  inspectRolloutFailure,
  objectPath,
  podProblem,
  rolloutProblem,
  STATS_SECRET_ENV,
  tenantNamespace,
  tenantObjects,
  type AppCopy,
} from "../apps.ts";
import { KubeError, type Cluster, type JobCondition, type Pod } from "../client.ts";

const app: AppCopy = {
  tenantId: 3,
  projectId: 7,
  slug: "notes",
  copy: "staging",
  host: "notes-a1b2c3",
  domain: "apps.schmeide.com",
  registry: "schmeide.azurecr.io",
  commit: "a".repeat(40),
};

type Meta = {
  name: string;
  namespace?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
};
type Obj = { apiVersion: string; kind: string; metadata: Meta; spec?: Record<string, unknown> };
type Container = {
  name: string;
  image: string;
  command?: string[];
  ports?: { containerPort: number }[];
  env?: { name: string; value?: string; valueFrom?: unknown }[];
  securityContext: Record<string, unknown>;
  volumeMounts?: { mountPath: string }[];
  resources: Record<"requests" | "limits", Record<string, string>>;
};
type DeploymentShape = Obj & {
  spec: {
    replicas: number;
    template: {
      metadata: { labels: Record<string, string> };
      spec: {
        runtimeClassName?: string;
        nodeSelector?: Record<string, string>;
        tolerations?: { key: string; operator: string; value: string; effect: string }[];
        automountServiceAccountToken: boolean;
        securityContext: Record<string, unknown>;
        initContainers: Container[];
        containers: Container[];
      };
    };
  };
};
type IngressShape = Obj & {
  spec: {
    ingressClassName: string;
    tls?: unknown;
    defaultBackend?: unknown;
    rules: { host: string; http: { paths: { backend: { service: { name: string } } }[] } }[];
  };
};

const byKind = (objects: readonly object[]) =>
  Object.fromEntries((objects as Obj[]).map((object) => [object.kind, object]));

describe("names", () => {
  it("names a tenant's namespace, each copy, its database, and its images", () => {
    expect(tenantNamespace(3)).toBe("tenant-3");
    expect(appName(7, "production")).toBe("app-7");
    expect(appName(7, "staging")).toBe("app-7-staging");
    expect(databaseName(7, "production")).toBe("app_7");
    expect(databaseName(7, "staging")).toBe("app_7_staging");
    expect(imageRepos(3, "notes")).toEqual({ web: "apps/t3/notes/web", api: "apps/t3/notes/api" });
  });

  it("gives an app an unguessable host whose staging label fits in 63 characters", () => {
    const host = appHost("notes");
    expect(host).toMatch(/^notes-[a-z0-9]{6}$/);
    expect(appHost("notes")).not.toBe(host);
    const long = appHost(`${"a".repeat(46)}-bcdef`);
    expect(long).toMatch(/^a{46}-[a-z0-9]{6}$/);
    expect(copyHost(long, "staging").length).toBeLessThanOrEqual(63);
    expect(copyHost("notes-a1b2c3", "production")).toBe("notes-a1b2c3");
    expect(copyHost("notes-a1b2c3", "staging")).toBe("notes-a1b2c3--staging");
  });
});

describe("tenantObjects", () => {
  const objects = byKind(tenantObjects(3));

  it("creates a namespace the worker's admission policy accepts", () => {
    expect(objects.Namespace.metadata).toEqual({
      name: "tenant-3",
      labels: {
        "schmeide.app/tenant": "3",
        "pod-security.kubernetes.io/enforce": "restricted",
      },
    });
  });

  it("binds only schmeide-tenant-deployer, only to the worker", () => {
    expect(objects.RoleBinding).toMatchObject({
      metadata: { namespace: "tenant-3" },
      roleRef: { kind: "ClusterRole", name: "schmeide-tenant-deployer" },
      subjects: [{ kind: "ServiceAccount", name: "schmeide-worker", namespace: "schmeide-app" }],
    });
  });

  it("fits about eight apps at two copies each, plus a rolling update's surge pod", () => {
    // Memory in Mi and CPU in millicores, for the quantities these objects use.
    const amount = (quantity: string): number => {
      const [, value, unit] = /^(\d+)(Mi|Gi|m)?$/.exec(quantity) ?? [];
      return Number(value) * (unit === "Gi" ? 1024 : unit === undefined ? 1000 : 1);
    };
    const { spec } = byKind(appObjects(app)).Deployment as DeploymentShape;
    // What the quota charges a pod: its containers' sum, or its largest init container if more.
    const perPod = (kind: "requests" | "limits", resource: string) =>
      Math.max(
        ...spec.template.spec.initContainers.map(({ resources }) =>
          amount(resources[kind][resource])
        ),
        spec.template.spec.containers.reduce(
          (sum, { resources }) => sum + amount(resources[kind][resource]),
          0
        )
      );
    const pods = 8 * 2 + 1;
    const { hard } = objects.ResourceQuota.spec as { hard: Record<string, string> };
    expect(Number(hard.pods)).toBeGreaterThanOrEqual(pods);
    expect(amount(hard["requests.cpu"])).toBeGreaterThanOrEqual(pods * perPod("requests", "cpu"));
    for (const kind of ["requests", "limits"] as const)
      expect(amount(hard[`${kind}.memory`])).toBeGreaterThanOrEqual(pods * perPod(kind, "memory"));
  });

  it("caps the tenant and allows only Traefik in and DNS and Postgres out", () => {
    expect(objects.ResourceQuota.spec).toMatchObject({
      hard: { pods: "20", "services.loadbalancers": "0", "services.nodeports": "0" },
    });
    expect(objects.LimitRange.metadata.namespace).toBe("tenant-3");
    const policies = Object.fromEntries(
      (tenantObjects(3) as Obj[])
        .filter((object) => object.kind === "NetworkPolicy")
        .map((object) => [object.metadata.name, object.spec])
    );
    expect(policies).toEqual({
      "default-deny": { podSelector: {}, policyTypes: ["Ingress", "Egress"] },
      "allow-traefik": {
        podSelector: {},
        policyTypes: ["Ingress"],
        ingress: [
          {
            from: [
              {
                namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "traefik" } },
                podSelector: { matchLabels: { "app.kubernetes.io/name": "traefik" } },
              },
            ],
            ports: [{ protocol: "TCP", port: 8080 }],
          },
        ],
      },
      "allow-dns": expect.objectContaining({ policyTypes: ["Egress"] }),
      "allow-postgres": {
        podSelector: {},
        policyTypes: ["Egress"],
        egress: [
          {
            to: [{ ipBlock: { cidr: "10.16.16.0/24" } }],
            ports: [{ protocol: "TCP", port: 5432 }],
          },
        ],
      },
    });
  });
});

describe("appObjects", () => {
  const objects = byKind(appObjects(app));
  const deployment = objects.Deployment as DeploymentShape;
  const pod = deployment.spec.template.spec;

  it("runs the commit's web and api images, migrating first", () => {
    expect(deployment.metadata).toMatchObject({ name: "app-7-staging", namespace: "tenant-3" });
    expect(deployment.spec.replicas).toBe(1);
    expect(pod.containers.map((container) => [container.name, container.image])).toEqual([
      ["web", `schmeide.azurecr.io/apps/t3/notes/web:${app.commit}`],
      ["api", `schmeide.azurecr.io/apps/t3/notes/api:${app.commit}`],
    ]);
    expect(pod.initContainers[0]).toMatchObject({
      name: "migrate",
      image: `schmeide.azurecr.io/apps/t3/notes/api:${app.commit}`,
      command: ["node", "src/migrate.ts"],
    });
    for (const container of [...pod.initContainers, pod.containers[1]])
      expect(container.env).toContainEqual({
        name: "DATABASE_URL",
        valueFrom: { secretKeyRef: { name: "app-7-staging", key: "DATABASE_URL" } },
      });
  });

  it("points nginx at the api in the same pod and restricts framing to schmeide.app by default", () => {
    expect(pod.containers[0].env).toEqual([
      { name: "API_UPSTREAM", value: "http://127.0.0.1:3000" },
      { name: "FRAME_ANCESTORS", value: "https://schmeide.app" },
    ]);
  });

  it("forwards a configured frame-ancestors list to nginx on both copies", () => {
    for (const copy of ["production", "staging"] as const) {
      const { spec } = byKind(
        appObjects({
          ...app,
          copy,
          frameAncestors: "https://schmeide.app http://localhost:5173",
        })
      ).Deployment as DeploymentShape;
      expect(spec.template.spec.containers[0].env).toEqual([
        { name: "API_UPSTREAM", value: "http://127.0.0.1:3000" },
        { name: "FRAME_ANCESTORS", value: "https://schmeide.app http://localhost:5173" },
      ]);
    }
  });

  it("meets the restricted pod security level with only /tmp and nginx's conf.d writable", () => {
    expect(pod.automountServiceAccountToken).toBe(false);
    expect(pod.securityContext).toMatchObject({
      runAsNonRoot: true,
      seccompProfile: { type: "RuntimeDefault" },
    });
    for (const container of [...pod.initContainers, ...pod.containers]) {
      expect(container.securityContext).toMatchObject({
        allowPrivilegeEscalation: false,
        readOnlyRootFilesystem: true,
        capabilities: { drop: ["ALL"] },
      });
      expect(container.securityContext.runAsUser).toEqual(expect.any(Number));
      expect(container.volumeMounts?.map((mount) => mount.mountPath)).toEqual(
        container.name === "web" ? ["/tmp", "/etc/nginx/conf.d"] : ["/tmp"]
      );
    }
  });

  it("omits untrusted pool scheduling by default so clusters without the Kata pool keep working", () => {
    for (const copy of ["production", "staging"] as const) {
      const { spec } = byKind(appObjects({ ...app, copy })).Deployment as DeploymentShape;
      const pod = spec.template.spec;

      expect(pod.runtimeClassName).toBeUndefined();
      expect(pod.nodeSelector).toBeUndefined();
      expect(pod.tolerations).toBeUndefined();
    }
  });

  it("schedules both production and staging copies on the tainted untrusted pool when a Kata runtime class is configured", () => {
    for (const copy of ["production", "staging"] as const) {
      const { spec } = byKind(
        appObjects({ ...app, copy, untrustedRuntimeClass: "kata-mshv-vm-isolation" })
      ).Deployment as DeploymentShape;
      const pod = spec.template.spec;

      expect(pod.runtimeClassName).toBe("kata-mshv-vm-isolation");
      expect(pod.nodeSelector).toEqual({ "schmeide.app/untrusted": "true" });
      expect(pod.tolerations).toEqual([
        {
          key: "schmeide.app/untrusted",
          operator: "Equal",
          value: "true",
          effect: "NoSchedule",
        },
      ]);
    }
  });

  it("routes the copy's host on the apps domain with no TLS Secret or default backend", () => {
    const ingress = objects.Ingress as IngressShape;
    expect(ingress.spec.ingressClassName).toBe("traefik");
    expect(ingress.spec.tls).toBeUndefined();
    expect(ingress.spec.defaultBackend).toBeUndefined();
    expect(ingress.spec.rules.map((rule) => rule.host)).toEqual([
      "notes-a1b2c3--staging.apps.schmeide.com",
    ]);
    expect(ingress.spec.rules[0].http.paths[0].backend.service.name).toBe("app-7-staging");
    expect(objects.Service.metadata.labels).toEqual({
      "schmeide.app/tenant": "3",
      "schmeide.app/project": "7",
      "schmeide.app/copy": "staging",
    });
  });

  it("adds custom domain host rule, cert-manager TLS secret, and redirect annotations when customDomain is set", () => {
    const prodWithDomain: AppCopy = {
      ...app,
      copy: "production",
      customDomain: "invoices.mybakery.com",
    };
    const manifest = appObjects(prodWithDomain);
    expect(manifest).toHaveLength(3);
    const ingress = byKind(manifest).Ingress as IngressShape;
    expect(ingress.metadata.annotations).toEqual({
      "cert-manager.io/cluster-issuer": "letsencrypt-prod",
      "schmeide.app/redirect-from": "notes-a1b2c3.apps.schmeide.com",
      "schmeide.app/redirect-to": "invoices.mybakery.com",
    });
    expect(ingress.spec.tls).toEqual([
      { hosts: ["invoices.mybakery.com"], secretName: "app-7-custom-tls" },
    ]);
    expect(ingress.spec.rules.map((rule) => rule.host)).toEqual([
      "notes-a1b2c3.apps.schmeide.com",
      "invoices.mybakery.com",
    ]);
    expect(ingress.spec.rules[1].http.paths[0].backend.service.name).toBe("app-7");
  });

  it("keeps the copy's database URL in its own Secret", () => {
    expect(
      databaseSecret(app, "postgres://app_7_staging:pw@db.example:5432/app_7_staging")
    ).toMatchObject({
      kind: "Secret",
      metadata: { name: "app-7-staging", namespace: "tenant-3" },
      stringData: { DATABASE_URL: "postgres://app_7_staging:pw@db.example:5432/app_7_staging" },
    });
  });

  it("provisions SCHMEIDE_STATS_SECRET beside DATABASE_URL and injects it only into api when set", () => {
    const prodApp: AppCopy = { ...app, copy: "production", statsSecret: "secret-hex-value" };
    const secret = databaseSecret(prodApp, "postgres://app_7:pw@db.example:5432/app_7") as {
      stringData: Record<string, string>;
    };
    expect(secret.stringData).toEqual({
      DATABASE_URL: "postgres://app_7:pw@db.example:5432/app_7",
      [STATS_SECRET_ENV]: "secret-hex-value",
    });

    const prodDeployment = byKind(appObjects(prodApp)).Deployment as DeploymentShape;
    const prodPod = prodDeployment.spec.template.spec;
    const webContainer = prodPod.containers.find((container) => container.name === "web");
    const apiContainer = prodPod.containers.find((container) => container.name === "api");
    const migrateContainer = prodPod.initContainers.find(
      (container) => container.name === "migrate"
    );

    expect(apiContainer?.env).toContainEqual({
      name: STATS_SECRET_ENV,
      valueFrom: { secretKeyRef: { name: "app-7", key: STATS_SECRET_ENV } },
    });
    expect(webContainer?.env?.some((entry) => entry.name === STATS_SECRET_ENV)).toBe(false);
    expect(migrateContainer?.env?.some((entry) => entry.name === STATS_SECRET_ENV)).toBe(false);

    // Without statsSecret, api env does not reference SCHMEIDE_STATS_SECRET.
    const defaultApi = pod.containers.find((container) => container.name === "api");
    expect(defaultApi?.env?.some((entry) => entry.name === STATS_SECRET_ENV)).toBe(false);
  });

  it("provisions SCHMEIDE_AUTH_SECRET and SCHMEIDE_ACCESS_MODE only into the api container", () => {
    for (const copy of ["production", "staging"] as const) {
      const configured: AppCopy = {
        ...app,
        copy,
        access: { mode: copy === "production" ? "invited" : "anyone", authSecret: "auth-hex-64" },
      };
      const secretName = appName(configured.projectId, copy);
      const secret = databaseSecret(configured, "postgres://app:pw@db.example:5432/app") as {
        stringData: Record<string, string>;
      };
      expect(secret.stringData).toEqual({
        DATABASE_URL: "postgres://app:pw@db.example:5432/app",
        [AUTH_SECRET_ENV]: "auth-hex-64",
      });

      const deployment = byKind(appObjects(configured)).Deployment as DeploymentShape;
      const deploymentPod = deployment.spec.template.spec;
      const webContainer = deploymentPod.containers.find((container) => container.name === "web");
      const apiContainer = deploymentPod.containers.find((container) => container.name === "api");
      const migrateContainer = deploymentPod.initContainers.find(
        (container) => container.name === "migrate"
      );

      expect(apiContainer?.env).toContainEqual({
        name: AUTH_SECRET_ENV,
        valueFrom: { secretKeyRef: { name: secretName, key: AUTH_SECRET_ENV } },
      });
      expect(apiContainer?.env).toContainEqual({
        name: ACCESS_MODE_ENV,
        value: configured.access?.mode,
      });
      expect(
        webContainer?.env?.some(
          (entry) => entry.name === AUTH_SECRET_ENV || entry.name === ACCESS_MODE_ENV
        )
      ).toBe(false);
      expect(
        migrateContainer?.env?.some(
          (entry) => entry.name === AUTH_SECRET_ENV || entry.name === ACCESS_MODE_ENV
        )
      ).toBe(false);
    }

    // Without access configured, api env omits both access variables.
    const defaultApi = pod.containers.find((container) => container.name === "api");
    expect(defaultApi?.env?.some((entry) => entry.name === AUTH_SECRET_ENV)).toBe(false);
    expect(defaultApi?.env?.some((entry) => entry.name === ACCESS_MODE_ENV)).toBe(false);
  });

  it("builds internal cluster service URLs on WEB_PORT for each copy", () => {
    expect(copyServiceUrl(3, 7, "production")).toBe("http://app-7.tenant-3.svc.cluster.local:8080");
    expect(copyServiceUrl(3, 7, "staging")).toBe(
      "http://app-7-staging.tenant-3.svc.cluster.local:8080"
    );
  });
});

describe("objectPath", () => {
  it("finds each object's API path", () => {
    const objects = byKind([...tenantObjects(3), ...appObjects(app)]);
    expect(objectPath(objects.Namespace)).toBe("/api/v1/namespaces/tenant-3");
    expect(objectPath(objects.Deployment)).toBe(
      "/apis/apps/v1/namespaces/tenant-3/deployments/app-7-staging"
    );
    expect(objectPath(objects.Ingress)).toBe(
      "/apis/networking.k8s.io/v1/namespaces/tenant-3/ingresses/app-7-staging"
    );
    expect(objectPath(objects.RoleBinding)).toBe(
      "/apis/rbac.authorization.k8s.io/v1/namespaces/tenant-3/rolebindings/schmeide-tenant-deployer"
    );
  });
});

describe("rolloutProblem", () => {
  const deployment = (conditions: readonly JobCondition[]) => ({
    metadata: { name: "app-7" },
    status: { conditions },
  });

  it("names why a Deployment's pods are not being made, or why it stopped progressing", () => {
    expect(
      rolloutProblem(
        deployment([
          { type: "Available", status: "False", reason: "MinimumReplicasUnavailable" },
          {
            type: "ReplicaFailure",
            status: "True",
            reason: "FailedCreate",
            message: 'pods "app-7-x" is forbidden: exceeded quota: tenant',
          },
          {
            type: "Progressing",
            status: "False",
            reason: "ProgressDeadlineExceeded",
            message: 'ReplicaSet "app-7-x" has timed out progressing.',
          },
        ])
      )
    ).toBe(
      'pods "app-7-x" is forbidden: exceeded quota: tenant; ReplicaSet "app-7-x" has timed out progressing.'
    );
  });

  it("has nothing to say about a Deployment that is still progressing", () => {
    expect(
      rolloutProblem(
        deployment([{ type: "Progressing", status: "True", reason: "ReplicaSetUpdated" }])
      )
    ).toBeUndefined();
    expect(rolloutProblem(undefined)).toBeUndefined();
  });
});

describe("appPodSelector", () => {
  it("selects pods for a single tenant, project, and copy", () => {
    expect(appPodSelector(3, 7, "production")).toBe(
      "schmeide.app/tenant=3,schmeide.app/project=7,schmeide.app/copy=production"
    );
    expect(appPodSelector(3, 7, "staging")).toBe(
      "schmeide.app/tenant=3,schmeide.app/project=7,schmeide.app/copy=staging"
    );
  });
});

describe("podProblem", () => {
  it("picks a failing migrate initContainer over healthy pods and PodInitializing containers", () => {
    const pods: readonly Pod[] = [
      {
        metadata: { name: "app-7-old", creationTimestamp: "2026-12-01T00:00:00Z" },
        status: {
          phase: "Running",
          initContainerStatuses: [
            {
              name: "migrate",
              ready: true,
              state: { terminated: { exitCode: 0, reason: "Completed" } },
            },
          ],
          containerStatuses: [
            { name: "web", ready: true, state: { running: {} } },
            { name: "api", ready: true, state: { running: {} } },
          ],
        },
      },
      {
        metadata: { name: "app-7-new", creationTimestamp: "2026-12-01T00:05:00Z" },
        status: {
          phase: "Pending",
          initContainerStatuses: [
            {
              name: "migrate",
              ready: false,
              restartCount: 3,
              state: {
                waiting: {
                  reason: "CrashLoopBackOff",
                  message: "back-off 10s restarting failed container=migrate",
                },
              },
              lastState: { terminated: { exitCode: 1, reason: "Error" } },
            },
          ],
          containerStatuses: [
            { name: "web", ready: false, state: { waiting: { reason: "PodInitializing" } } },
            { name: "api", ready: false, state: { waiting: { reason: "PodInitializing" } } },
          ],
        },
      },
    ];

    expect(podProblem(pods)).toEqual({
      pod: "app-7-new",
      container: "migrate",
      init: true,
      reason: "CrashLoopBackOff",
      message: "back-off 10s restarting failed container=migrate",
      exitCode: 1,
      lastReason: "Error",
      previousLog: true,
    });
  });

  it("extracts ImagePullBackOff, OOMKilled, and CreateContainerConfigError", () => {
    expect(
      podProblem([
        {
          metadata: { name: "app-7-pull" },
          status: {
            containerStatuses: [
              {
                name: "web",
                state: {
                  waiting: {
                    reason: "ImagePullBackOff",
                    message: 'Back-off pulling image "registry.example/apps/t3/notes/web:abc"',
                  },
                },
              },
            ],
          },
        },
      ])
    ).toMatchObject({
      pod: "app-7-pull",
      container: "web",
      init: false,
      reason: "ImagePullBackOff",
      previousLog: false,
    });

    expect(
      podProblem([
        {
          metadata: { name: "app-7-oom" },
          status: {
            containerStatuses: [
              {
                name: "api",
                state: { terminated: { exitCode: 137, reason: "OOMKilled" } },
              },
            ],
          },
        },
      ])
    ).toMatchObject({
      pod: "app-7-oom",
      container: "api",
      init: false,
      reason: "OOMKilled",
      exitCode: 137,
      previousLog: false,
    });

    expect(
      podProblem([
        {
          metadata: { name: "app-7-cfg" },
          status: {
            containerStatuses: [
              {
                name: "api",
                state: {
                  waiting: {
                    reason: "CreateContainerConfigError",
                    message: 'secret "app-7" not found',
                  },
                },
              },
            ],
          },
        },
      ])
    ).toMatchObject({
      pod: "app-7-cfg",
      container: "api",
      reason: "CreateContainerConfigError",
      message: 'secret "app-7" not found',
    });
  });

  it("returns undefined when every pod container is healthy", () => {
    expect(
      podProblem([
        {
          metadata: { name: "app-7-ok" },
          status: {
            phase: "Running",
            initContainerStatuses: [
              { name: "migrate", state: { terminated: { exitCode: 0, reason: "Completed" } } },
            ],
            containerStatuses: [
              { name: "web", ready: true, state: { running: {} } },
              { name: "api", ready: true, state: { running: {} } },
            ],
          },
        },
      ])
    ).toBeUndefined();
  });
});

describe("inspectRolloutFailure and formatRolloutFailure", () => {
  const clusterWith = (
    overrides: Partial<Pick<Cluster, "listPods" | "podLog">>
  ): Pick<Cluster, "listPods" | "podLog"> => ({
    listPods: async () => [],
    podLog: async () => "",
    ...overrides,
  });

  it("reads the migrate initContainer log tail on CrashLoopBackOff and formats plain-language vs admin diagnostics", async () => {
    const logCalls: { namespace: string; pod: string; container: string; previous?: boolean }[] =
      [];
    const cluster = clusterWith({
      listPods: async () => [
        {
          metadata: { name: "app-7-abc" },
          status: {
            initContainerStatuses: [
              {
                name: "migrate",
                state: { waiting: { reason: "CrashLoopBackOff", message: "back-off 10s" } },
                lastState: { terminated: { exitCode: 1, reason: "Error" } },
              },
            ],
          },
        },
      ],
      podLog: async (namespace, pod, container, options) => {
        logCalls.push({ namespace, pod, container, previous: options?.previous });
        return 'Running migrations...\nError: relation "notes" already exists\n';
      },
    });

    const diagnostics = await inspectRolloutFailure(
      cluster,
      { ...app, copy: "production" },
      undefined
    );
    const report = formatRolloutFailure(diagnostics, {
      name: "app-7",
      namespace: "tenant-3",
      restored: true,
    });

    expect(logCalls).toEqual([
      { namespace: "tenant-3", pod: "app-7-abc", container: "migrate", previous: true },
    ]);
    expect(report.customer).toBe(
      "Your app could not start because its database update failed. Your live app was left on its previous version."
    );
    expect(report.customer).not.toMatch(/tenant-3|CrashLoopBackOff|see its pods|app-7/);
    expect(report.admin).toContain("app-7");
    expect(report.admin).toContain("tenant-3");
    expect(report.admin).toContain("migrate");
    expect(report.admin).toContain("CrashLoopBackOff");
    expect(report.admin).toContain('Error: relation "notes" already exists');
  });

  it("formats ImagePullBackOff without trying to fetch logs", async () => {
    let logCalled = false;
    const cluster = clusterWith({
      listPods: async () => [
        {
          metadata: { name: "app-7-staging-xyz" },
          status: {
            containerStatuses: [
              {
                name: "web",
                state: { waiting: { reason: "ImagePullBackOff", message: "manifest unknown" } },
              },
            ],
          },
        },
      ],
      podLog: async () => {
        logCalled = true;
        return "";
      },
    });

    const diagnostics = await inspectRolloutFailure(cluster, app, undefined);
    const report = formatRolloutFailure(diagnostics, {
      name: "app-7-staging",
      namespace: "tenant-3",
    });

    expect(logCalled).toBe(false);
    expect(report.customer).toContain("container image could not be loaded");
    expect(report.customer).not.toMatch(/tenant-3|ImagePullBackOff|see its pods/);
    expect(report.admin).toContain("ImagePullBackOff");
    expect(report.admin).toContain("web");
    expect(report.admin).toContain("manifest unknown");
  });

  it("degrades gracefully when listing pods returns 403 Forbidden", async () => {
    const cluster = clusterWith({
      listPods: async () => {
        throw new KubeError(403, "Forbidden");
      },
    });

    const diagnostics = await inspectRolloutFailure(cluster, app, {
      metadata: { name: "app-7-staging" },
      status: {
        conditions: [
          {
            type: "ReplicaFailure",
            status: "True",
            reason: "FailedCreate",
            message: "exceeded quota: tenant",
          },
        ],
      },
    });
    const report = formatRolloutFailure(diagnostics, {
      name: "app-7-staging",
      namespace: "tenant-3",
    });

    expect(diagnostics.podAccessDenied).toBe(true);
    expect(report.customer).toBe(
      "Your app could not start because your account reached its hosting limit."
    );
    expect(report.customer).not.toMatch(/tenant-3|see its pods|403/);
    expect(report.admin).toContain("exceeded quota: tenant");
    expect(report.admin).toContain("403");
  });

  it("degrades gracefully when reading pod logs returns 403 Forbidden", async () => {
    const cluster = clusterWith({
      listPods: async () => [
        {
          metadata: { name: "app-7-abc" },
          status: {
            initContainerStatuses: [
              {
                name: "migrate",
                state: { waiting: { reason: "CrashLoopBackOff" } },
              },
            ],
          },
        },
      ],
      podLog: async () => {
        throw new KubeError(403, "Forbidden");
      },
    });

    const diagnostics = await inspectRolloutFailure(cluster, app, undefined);
    const report = formatRolloutFailure(diagnostics, {
      name: "app-7-staging",
      namespace: "tenant-3",
    });

    expect(diagnostics.podAccessDenied).toBe(false);
    expect(diagnostics.logAccessDenied).toBe(true);
    expect(report.customer).toBe("Your app could not start because its database update failed.");
    expect(report.admin).toContain("CrashLoopBackOff");
    expect(report.admin).toContain("403");
  });

  it("never leaks raw kubernetes internals when neither pods nor conditions explain the timeout", async () => {
    const cluster = clusterWith({
      listPods: async () => {
        throw new KubeError(403, "Forbidden");
      },
    });

    const diagnostics = await inspectRolloutFailure(cluster, app, undefined);
    const report = formatRolloutFailure(diagnostics, {
      name: "app-7-staging",
      namespace: "tenant-3",
    });

    expect(report.customer).toBe("Your app did not start in time.");
    expect(report.customer).not.toMatch(/tenant-3|see its pods|app-7-staging/);
    expect(report.admin).toContain("app-7-staging");
    expect(report.admin).toContain("tenant-3");
    expect(report.admin).toContain("403");
  });

  it("falls back to current container logs when previous logs are unavailable and caps long tails", async () => {
    const previousFlags: (boolean | undefined)[] = [];
    const manyLines = Array.from({ length: 60 }, (_, index) => `log-line-${index + 1}`).join("\n");
    const cluster = clusterWith({
      listPods: async () => [
        {
          metadata: { name: "app-7-abc" },
          status: {
            initContainerStatuses: [
              {
                name: "migrate",
                state: { waiting: { reason: "CrashLoopBackOff" } },
              },
            ],
          },
        },
      ],
      podLog: async (_ns, _pod, _container, options) => {
        previousFlags.push(options?.previous);
        if (options?.previous) throw new KubeError(400, "previous terminated container not found");
        return manyLines;
      },
    });

    const diagnostics = await inspectRolloutFailure(cluster, app, undefined);

    expect(previousFlags).toEqual([true, false]);
    expect(diagnostics.logTail).toContain("log-line-60");
    expect(diagnostics.logTail).not.toContain("log-line-1\n");
    expect(diagnostics.logTail?.split("\n")).toHaveLength(40);
  });

  it("formats OOMKilled, CreateContainerConfigError, and NotReady in plain language", () => {
    const oomMigrate = formatRolloutFailure(
      {
        podProblem: {
          pod: "app-7-a",
          container: "migrate",
          init: true,
          reason: "OOMKilled",
          exitCode: 137,
          previousLog: false,
        },
        podAccessDenied: false,
        logAccessDenied: false,
      },
      { name: "app-7", namespace: "tenant-3" }
    );
    expect(oomMigrate.customer).toBe(
      "Your app could not start because its database update ran out of memory."
    );
    expect(oomMigrate.admin).toContain("OOMKilled (exit 137)");

    const oomApi = formatRolloutFailure(
      {
        podProblem: {
          pod: "app-7-b",
          container: "api",
          init: false,
          reason: "CrashLoopBackOff",
          lastReason: "OOMKilled",
          exitCode: 137,
          previousLog: true,
        },
        podAccessDenied: false,
        logAccessDenied: false,
      },
      { name: "app-7", namespace: "tenant-3" }
    );
    expect(oomApi.customer).toBe("Your app could not start because it ran out of memory.");
    expect(oomApi.admin).toContain("CrashLoopBackOff (OOMKilled, exit 137)");

    const configError = formatRolloutFailure(
      {
        podProblem: {
          pod: "app-7-c",
          container: "api",
          init: false,
          reason: "CreateContainerConfigError",
          message: 'secret "app-7" not found',
          previousLog: false,
        },
        podAccessDenied: false,
        logAccessDenied: false,
      },
      { name: "app-7", namespace: "tenant-3" }
    );
    expect(configError.customer).toBe(
      "Your app could not start because its startup configuration could not be loaded."
    );
    expect(configError.admin).toContain("CreateContainerConfigError");

    const notReady = formatRolloutFailure(
      {
        podProblem: {
          pod: "app-7-d",
          container: "api",
          init: false,
          reason: "NotReady",
          previousLog: false,
        },
        podAccessDenied: false,
        logAccessDenied: false,
      },
      { name: "app-7", namespace: "tenant-3" }
    );
    expect(notReady.customer).toBe("Your app started, but it did not become ready in time.");
    expect(notReady.admin).toContain("NotReady");
  });
});
