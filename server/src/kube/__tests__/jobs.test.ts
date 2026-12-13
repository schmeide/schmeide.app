import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  buildSelector,
  CHECK_TARGETS,
  checksMarker,
  journeysMarker,
  parseChecksMarker,
  parseJourneysMarker,
  parseRunName,
  parseSchemaMarker,
  runJob,
  runName,
  runSecret,
  schemaMarker,
  type RunJob,
} from "../jobs.ts";

const agent: RunJob = {
  kind: "agent",
  buildId: 12,
  round: 0,
  tenantId: 3,
  projectId: 7,
  image: "schmeide.azurecr.io/schmeide-app:abc",
  postgresImage: "schmeide.azurecr.io/mirror/postgres:18-alpine",
  repo: "ssh://git@forgejo-ssh.forgejo.svc.cluster.local/t3/notes.git",
  knownHosts: false,
  env: { SCHMEIDE_MODEL: "opus" },
};

type Container = {
  name: string;
  command: string[];
  env: { name: string; value?: string; valueFrom?: unknown }[];
  securityContext: Record<string, unknown>;
  restartPolicy?: string;
};
type PodSpec = {
  runtimeClassName?: string;
  nodeSelector?: Record<string, string>;
  tolerations?: { key: string; operator: string; value: string; effect: string }[];
  automountServiceAccountToken: boolean;
  enableServiceLinks: boolean;
  restartPolicy: string;
  securityContext: Record<string, unknown>;
  containers: Container[];
  initContainers: Container[];
  volumes: { name: string; secret?: { secretName: string } }[];
};
type JobShape = {
  metadata: { name: string; labels: Record<string, string> };
  spec: {
    backoffLimit: number;
    activeDeadlineSeconds: number;
    ttlSecondsAfterFinished: number;
    template: { metadata: { labels: Record<string, string> }; spec: PodSpec };
  };
};

const envOf = (container: Container) =>
  Object.fromEntries(container.env.map((entry) => [entry.name, entry.value ?? entry.valueFrom]));

describe("run names", () => {
  it("names a run by its kind, build, and round, and reads the name back", () => {
    expect(runName("agent", 12, 0)).toBe("agent-12-0");
    expect(runName("checks", 12, 3)).toBe("checks-12-3");
    expect(parseRunName("checks-12-3")).toEqual({ kind: "checks", buildId: 12, round: 3 });
    expect(runName("new-journeys", 12, 1)).toBe("new-journeys-12-1");
    expect(parseRunName("new-journeys-12-1")).toEqual({
      kind: "new-journeys",
      buildId: 12,
      round: 1,
    });
    expect(parseRunName("journeys-12-0")).toEqual({ kind: "journeys", buildId: 12, round: 0 });
    expect(parseRunName("something-else")).toBeUndefined();
    expect(buildSelector(12)).toBe("schmeide.app/build=12");
  });
});

describe("runJob", () => {
  it("runs the agent as a restricted pod with no token, a deadline, and the builds model key", () => {
    const job = runJob(agent) as JobShape;
    const pod = job.spec.template.spec;
    const [container] = pod.containers;

    expect(job.metadata.name).toBe("agent-12-0");
    expect(job.metadata.labels).toEqual({
      "schmeide.app/tenant": "3",
      "schmeide.app/project": "7",
      "schmeide.app/build": "12",
      "schmeide.app/run": "agent",
    });
    expect(job.spec.template.metadata.labels).toEqual(job.metadata.labels);
    expect(job.spec).toMatchObject({
      backoffLimit: 0,
      activeDeadlineSeconds: 5400,
      ttlSecondsAfterFinished: 3600,
    });
    expect(pod).toMatchObject({
      restartPolicy: "Never",
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      securityContext: {
        runAsNonRoot: true,
        runAsUser: 1000,
        fsGroup: 1000,
        seccompProfile: { type: "RuntimeDefault" },
      },
    });
    for (const each of [...pod.containers, ...pod.initContainers])
      expect(each.securityContext).toMatchObject({
        allowPrivilegeEscalation: false,
        readOnlyRootFilesystem: true,
        capabilities: { drop: ["ALL"] },
      });
    expect(container.command.join(" ")).toContain("node /app/server/src/sandbox/agent.ts");
    expect(envOf(container)).toMatchObject({
      ANTHROPIC_API_KEY: { secretKeyRef: { name: "anthropic-builds", key: "key" } },
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      TEST_DATABASE_URL: "postgres://postgres:postgres@localhost:5432/app",
      SCHMEIDE_REPO: agent.repo,
      SCHMEIDE_MODEL: "opus",
    });

    const capped = runJob({
      ...agent,
      env: { SCHMEIDE_MODEL: "opus", SCHMEIDE_MAX_BUDGET_USD: "12.5" },
    }) as JobShape;
    expect(envOf(capped.spec.template.spec.containers[0])).toMatchObject({
      SCHMEIDE_MODEL: "opus",
      SCHMEIDE_MAX_BUDGET_USD: "12.5",
    });
    expect(pod.volumes).toContainEqual(
      expect.objectContaining({ secret: expect.objectContaining({ secretName: "agent-12-0" }) })
    );
  });

  it("starts a Postgres sidecar that stops with the run", () => {
    const [postgres] = (runJob(agent) as JobShape).spec.template.spec.initContainers;

    expect(postgres).toMatchObject({
      name: "postgres",
      image: agent.postgresImage,
      restartPolicy: "Always",
    });
  });

  it("gives the checks no model key and a shorter deadline, and clones the exact commit", () => {
    const job = runJob({
      ...agent,
      kind: "checks",
      round: 1,
      env: { SCHMEIDE_COMMIT: "a".repeat(40) },
    }) as JobShape;
    const [container] = job.spec.template.spec.containers;

    expect(job.metadata.name).toBe("checks-12-1");
    expect(job.spec.activeDeadlineSeconds).toBe(1800);
    expect(envOf(container).ANTHROPIC_API_KEY).toBeUndefined();
    expect(envOf(container).SCHMEIDE_COMMIT).toBe("a".repeat(40));
    const script = container.command.join(" ");
    expect(script).toContain('git checkout -q --detach "$SCHMEIDE_COMMIT"');
    for (const { target } of CHECK_TARGETS) expect(script).toContain(checksMarker("start", target));
    // The template's migrations check starts at the build's base when there is one.
    expect(script).toContain(
      'make check ${SCHMEIDE_MIGRATIONS_BASE:+BASE="$SCHMEIDE_MIGRATIONS_BASE"}'
    );
    // The phone check runs after make build, on what it built (#219), then the secrets and
    // outside-calls check (#271), then the packages check (#270), then the journeys check (#358),
    // then the database schema tier check (#265).
    expect(CHECK_TARGETS.map(({ target }) => target)).toEqual([
      "check",
      "test",
      "build",
      "phones",
      "files",
      "packages",
      "journeys",
      "schema",
    ]);
  });

  it("checks Forgejo's host key when it is known, and trusts the first one otherwise", () => {
    const commandOf = (knownHosts: boolean) =>
      envOf((runJob({ ...agent, knownHosts }) as JobShape).spec.template.spec.containers[0])
        .GIT_SSH_COMMAND;

    expect(commandOf(true)).toContain("StrictHostKeyChecking=yes");
    expect(commandOf(false)).toContain("StrictHostKeyChecking=accept-new");
  });

  it("runs the journeys on a clone of the exact commit, with no database, no model key, and the image's Chromium", () => {
    for (const kind of ["journeys", "new-journeys"] as const) {
      const job = runJob({
        ...agent,
        kind,
        env: {
          SCHMEIDE_COMMIT: "a".repeat(40),
          SCHMEIDE_BASE_URL: "https://h1.apps.example",
          SCHMEIDE_JOURNEYS: "F1.1.spec.ts",
        },
      }) as JobShape;
      const pod = job.spec.template.spec;
      const [container] = pod.containers;

      expect(job.metadata.name).toBe(`${kind}-12-0`);
      expect(job.metadata.labels["schmeide.app/run"]).toBe(kind);
      expect(container.name).toBe(kind);
      expect(job.spec.activeDeadlineSeconds).toBe(1200);
      expect(pod.initContainers).toEqual([]);
      expect(pod.volumes.map(({ name }) => name)).toEqual(["home", "work", "tmp", "run"]);
      const env = envOf(container);
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.TEST_DATABASE_URL).toBeUndefined();
      expect(env).toMatchObject({
        SCHMEIDE_COMMIT: "a".repeat(40),
        SCHMEIDE_BASE_URL: "https://h1.apps.example",
        SCHMEIDE_JOURNEYS: "F1.1.spec.ts",
      });
      expect(container.securityContext).toMatchObject({ readOnlyRootFilesystem: true });
      const script = container.command.join(" ");
      expect(script).toContain('git checkout -q --detach "$SCHMEIDE_COMMIT"');
      // Playwright writes a lock and links where its browsers are: a folder in the pod's home.
      expect(script).toContain("export PLAYWRIGHT_BROWSERS_PATH=/home/build/browsers");
      expect(script).toContain("exec node /app/server/src/sandbox/runJourneys.ts");
    }
  });

  it("omits untrusted pool scheduling by default so clusters without the Kata pool keep working", () => {
    for (const kind of ["agent", "checks", "journeys", "new-journeys"] as const) {
      const pod = (runJob({ ...agent, kind }) as JobShape).spec.template.spec;

      expect(pod.runtimeClassName).toBeUndefined();
      expect(pod.nodeSelector).toBeUndefined();
      expect(pod.tolerations).toBeUndefined();
    }
  });

  it("schedules every run kind on the tainted untrusted pool when a Kata runtime class is configured", () => {
    for (const kind of ["agent", "checks", "journeys", "new-journeys"] as const) {
      const pod = (
        runJob({ ...agent, kind, untrustedRuntimeClass: "kata-mshv-vm-isolation" }) as JobShape
      ).spec.template.spec;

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

  it("hands sh scripts it can parse", () => {
    for (const kind of ["agent", "checks", "journeys", "new-journeys"] as const) {
      const [, flag, script] = (runJob({ ...agent, kind }) as JobShape).spec.template.spec
        .containers[0].command;
      expect(() => execFileSync("sh", ["-n", flag, script])).not.toThrow();
    }
  });
});

describe("runSecret", () => {
  it("is owned by its Job so it goes when the Job does", () => {
    const secret = runSecret(agent, { name: "agent-12-0", uid: "u1" }, { prompt: "build it" });

    expect(secret).toMatchObject({
      metadata: {
        name: "agent-12-0",
        labels: { "schmeide.app/build": "12" },
        ownerReferences: [{ apiVersion: "batch/v1", kind: "Job", name: "agent-12-0", uid: "u1" }],
      },
      stringData: { prompt: "build it" },
    });
  });
});

describe("journeys markers", () => {
  it("reads back the journeys that passed, and only names a journey can have", () => {
    expect(parseJourneysMarker(journeysMarker(["F1.1.spec.ts", "F2.3.spec.ts"]))).toEqual([
      "F1.1.spec.ts",
      "F2.3.spec.ts",
    ]);
    expect(parseJourneysMarker(journeysMarker([]))).toEqual([]);
    expect(parseJourneysMarker("::schmeide:: journeys passed ../etc/passwd")).toBeUndefined();
    expect(parseJourneysMarker("::schmeide:: journeys passedF1.1.spec.ts")).toBeUndefined();
    expect(parseJourneysMarker("  1 passed (2.1s)")).toBeUndefined();
  });
});

describe("checks markers", () => {
  it("reads back the lines the checks script prints around each target", () => {
    expect(parseChecksMarker(checksMarker("start", "test"))).toEqual({
      step: "start",
      target: "test",
    });
    expect(parseChecksMarker(checksMarker("passed", "check"))).toEqual({
      step: "passed",
      target: "check",
    });
    expect(parseChecksMarker("::schmeide:: failed build 2")).toEqual({
      step: "failed",
      target: "build",
      code: 2,
    });
    expect(parseChecksMarker("::schmeide:: failed phones 3")).toEqual({
      step: "failed",
      target: "phones",
      code: 3,
    });
    expect(parseChecksMarker("::schmeide:: failed files 1")).toEqual({
      step: "failed",
      target: "files",
      code: 1,
    });
    expect(parseChecksMarker("::schmeide:: failed schema 2")).toEqual({
      step: "failed",
      target: "schema",
      code: 2,
    });
    expect(parseChecksMarker("npm ERR! ::schmeide:: start check")).toBeUndefined();
    expect(parseChecksMarker("::schmeide:: start rm")).toBeUndefined();
  });
});

describe("schema markers", () => {
  it("reads back extracted schema tables and rejects malformed payloads", () => {
    const tables = [{ name: "items", columns: [{ name: "id", dataType: "serial" }] }] as const;
    expect(parseSchemaMarker(schemaMarker(tables))).toEqual(tables);
    expect(parseSchemaMarker(schemaMarker([]))).toEqual([]);
    expect(parseSchemaMarker("::schmeide:: schema tables not-json")).toBeUndefined();
    expect(parseSchemaMarker('::schmeide:: schema tables [{"bad":1}]')).toBeUndefined();
    expect(parseSchemaMarker("regular log line")).toBeUndefined();
  });
});
