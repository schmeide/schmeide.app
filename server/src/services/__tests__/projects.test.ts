import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createDb } from "../../db/client.ts";
import {
  agentRuns,
  buildSummaries,
  builds,
  databaseCopies,
  planItems,
  projects,
  tenants,
  usage,
  users,
} from "../../db/schema.ts";
import { appendEvent, finishBuild, getBuild, listEvents, recordUsage } from "../builds.ts";
import { ConflictError, NotFoundError } from "../errors.ts";
import { estimateChangeRequest } from "../estimate.ts";
import {
  approveSpec,
  bringBackVersion,
  builtChanges,
  buildWaitingChanges,
  createProject,
  deleteProject,
  deleteProjectRows,
  discardStaging,
  editQueuedChange,
  failOrphanedBuilds,
  findProject,
  getProject,
  generateSpec,
  listProjects,
  promoteStaging,
  removeProjectFiles,
  removeQueuedChange,
  requestChange,
  rollBackProduction,
  RollBackRefusedError,
  setFeatures,
  setSite,
  startNextChange,
  slugify,
  stopProject,
  suggestName,
  TEMPLATE_UPDATE_REQUEST,
  testDbPort,
  transcriptsDir,
  transition,
  updateProjectTemplate,
  workFromVersion,
  type Deps,
} from "../projects.ts";
import { copyOf } from "../resources.ts";
import { planItemsOf } from "../interview.ts";
import { DEMO_TENANT_ID } from "../../__tests__/testAuth.ts";

// Tests share one database, so they assert only on rows they created.
const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const fakeWorkflows = () => {
  const cancel = vi.fn(async () => undefined);
  const workflows = {
    start: vi.fn(async () => ({ result: async () => undefined }) as never),
    getHandle: vi.fn(() => ({ cancel }) as never),
  } satisfies Deps["workflows"];
  return { deps: { db, workflows, taskQueue: "test" } satisfies Deps, workflows, cancel };
};

const startArgs = (workflows: ReturnType<typeof fakeWorkflows>["workflows"]) =>
  workflows.start.mock.calls.map((call: readonly unknown[]) => call[0]);

const specReady = async () => {
  const project = await createProject(db, { name: `p ${randomUUID()}`, tenantId: DEMO_TENANT_ID });
  await setFeatures(db, { id: project.id, features: "a list of to-dos" });
  return transition(db, project.id, ["draft"], { status: "spec_ready", spec: "## Features" });
};

describe("slugify", () => {
  it.each([
    ["Invoice Tracker", "invoice-tracker"],
    ["  Hello, World!  ", "hello-world"],
    ["Ünïcode Café", "unicode-cafe"],
    ["!!!", "project"],
    ["x".repeat(60), "x".repeat(40)],
  ])("turns %j into %j", (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });
});

describe("createProject", () => {
  it("gives repeated names distinct slugs and each project its own ports", async () => {
    const name = `Same ${randomUUID()}`;

    const first = await createProject(db, { name, tenantId: DEMO_TENANT_ID });
    const second = await createProject(db, { name, tenantId: DEMO_TENANT_ID });

    expect(first.slug).toBe(slugify(name));
    expect(second.slug).toBe(`${slugify(name)}-2`);
    expect(first.status).toBe("draft");
    expect(second.webPort).toBeGreaterThan(first.webPort);
    expect(first.webPort).toBeGreaterThanOrEqual(8100);
    expect(testDbPort(first)).toBe(5600 + first.webPort - 8100);
  });

  it("survives concurrent creates racing for the same slug and port", async () => {
    const name = `Race ${randomUUID()}`;

    const created = await Promise.all(
      Array.from({ length: 4 }, () => createProject(db, { name, tenantId: DEMO_TENANT_ID }))
    );

    expect(new Set(created.map((project) => project.slug)).size).toBe(4);
    expect(new Set(created.map((project) => project.webPort)).size).toBe(4);
  });
});

describe("suggestName", () => {
  it.each([
    ["I need to send invoices to my clients and see who has paid.", "Send invoices to my clients"],
    ["i want a way to track jobs", "Track jobs"],
    ["We need an app for booking appointments. It should text people.", "Booking appointments"],
    ["Stock list", "Stock list"],
    ["   ", "My app"],
    [
      "Keep a record of every delivery we make to every wholesale customer each week",
      "Keep a record of every delivery we make",
    ],
  ])("names %j %j", (need, name) => {
    expect(suggestName(need)).toBe(name);
  });
});

describe("createProject from a first answer", () => {
  it("keeps what the person said they need and names the app from it", async () => {
    const need = `I need to track jobs ${randomUUID()}`;

    const project = await createProject(db, { need, tenantId: DEMO_TENANT_ID });

    expect(project.need).toBe(need);
    expect(project.name).toMatch(/^Track jobs/);
    expect(project.features).toBe("");
  });

  it("uses a name that came with the answer", async () => {
    const project = await createProject(db, {
      need: "Send invoices and see who has paid",
      name: "Invoices",
      tenantId: DEMO_TENANT_ID,
    });

    expect(project.name).toBe("Invoices");
    expect(project.need).toBe("Send invoices and see who has paid");
  });
});

describe("createProject from what the person has today", () => {
  it("writes the answers down for the interview and starts the plan with what it replaces", async () => {
    const project = await createProject(db, {
      name: "In place of a spreadsheet",
      today: {
        uses: ["A spreadsheet", "Paper"],
        keep: "The monthly totals",
        fix: "I can never see who has paid",
      },
      tenantId: DEMO_TENANT_ID,
    });

    expect(project.need).toBe(
      [
        "They already have something that does this job today. They want it kept, improved, or replaced without losing anything.",
        "What they use today: A spreadsheet; Paper",
        "What works well and must not change: The monthly totals",
        "What gets in their way today: I can never see who has paid",
      ].join("\n")
    );
    const items = await planItemsOf(db, project.id);
    expect(items.map((item) => [item.section, item.text, item.source, item.phase])).toEqual([
      ["replaces", "A spreadsheet", "you", "day_one"],
      ["replaces", "Paper", "you", "day_one"],
    ]);
  });

  it("says when what must stay was left to Schmeide, and names the app from what gets in the way", async () => {
    const project = await createProject(db, {
      today: { uses: ["A product I pay for"], keepDecided: true, fix: "It costs too much" },
      tenantId: DEMO_TENANT_ID,
    });

    expect(project.need).toContain("What must not change: left for you to decide");
    expect(project.name).toBe("It costs too much");
  });
});

describe("getProject", () => {
  it("reports zero usage and no build for a new project", async () => {
    const project = await createProject(db, {
      name: `g ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });

    const detail = await getProject(db, project.id);

    expect(detail.latestBuild).toBeNull();
    expect(detail.hasBeenLive).toBe(false);
    expect(detail.usage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      costUsd: 0,
    });
  });
});

describe("getProject time", () => {
  const at = (seconds: number) => new Date(Date.UTC(2020, 0, 1, 12, 0, seconds));

  it("sums building time per finished build, failed apart, and builder time per run", async () => {
    const project = await createProject(db, {
      name: `t ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });
    const [passed, failed] = await db
      .insert(builds)
      .values([
        {
          projectId: project.id,
          kind: "initial",
          request: "spec",
          status: "passed",
          startedAt: at(0),
          finishedAt: at(90),
        },
        {
          projectId: project.id,
          kind: "change",
          request: "x",
          status: "failed",
          startedAt: at(100),
          finishedAt: at(160),
        },
        {
          projectId: project.id,
          kind: "change",
          request: "stopped",
          status: "canceled",
          startedAt: at(300),
          finishedAt: at(310),
        },
        {
          projectId: project.id,
          kind: "change",
          request: "y",
          status: "running",
          startedAt: at(200),
        },
        { projectId: project.id, kind: "change", request: "z", status: "queued", startedAt: at(0) },
      ])
      .returning();
    await db.insert(agentRuns).values([
      { projectId: project.id, buildId: passed.id, runKind: "initial", durationMs: 30_000 },
      { projectId: project.id, buildId: failed.id, runKind: "change", durationMs: 20_000 },
      { projectId: project.id, runKind: "spec", durationMs: 4_000 },
    ]);

    const { time } = await getProject(db, project.id);

    expect(time).toEqual({
      buildingMs: 160_000,
      failedBuildingMs: 70_000,
      builderMs: 54_000,
      builderUnrecorded: false,
    });
  });

  it("says builder time is not recorded for runs from before it was, and still times their builds", async () => {
    const project = await createProject(db, {
      name: `t ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });
    const [build] = await db
      .insert(builds)
      .values({
        projectId: project.id,
        kind: "initial",
        request: "spec",
        status: "passed",
        startedAt: at(0),
        finishedAt: at(42),
      })
      .returning();
    await db.insert(usage).values({
      projectId: project.id,
      buildId: build.id,
      runKind: "initial",
      model: "m",
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      costUsd: 0,
    });

    const { time } = await getProject(db, project.id);

    expect(time).toEqual({
      buildingMs: 42_000,
      failedBuildingMs: 0,
      builderMs: 0,
      builderUnrecorded: true,
    });
  });

  it("counts putting a version live and throwing changes away as building time, with no builder time", async () => {
    const project = await createProject(db, {
      name: `t ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });
    await db.insert(builds).values([
      {
        projectId: project.id,
        kind: "promote",
        request: "promote",
        status: "passed",
        startedAt: at(0),
        finishedAt: at(20),
      },
      {
        projectId: project.id,
        kind: "discard",
        request: "discard",
        status: "failed",
        startedAt: at(30),
        finishedAt: at(40),
      },
    ]);

    const { time } = await getProject(db, project.id);

    expect(time).toEqual({
      buildingMs: 30_000,
      failedBuildingMs: 10_000,
      builderMs: 0,
      builderUnrecorded: false,
    });
  });
});

describe("listProjects", () => {
  it("reports a canceled build apart from a failed one, ignoring a change that is still waiting", async () => {
    const canceled = await createProject(db, {
      name: `c ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });
    const failed = await createProject(db, {
      name: `f ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });
    await db.insert(builds).values([
      { projectId: canceled.id, kind: "initial", request: "spec", status: "canceled" },
      { projectId: canceled.id, kind: "change", request: "later", status: "queued" },
      {
        projectId: failed.id,
        kind: "initial",
        request: "spec",
        status: "failed",
        error: "boom",
      },
    ]);

    const listed = await listProjects(db, DEMO_TENANT_ID);

    expect(listed.find((project) => project.id === canceled.id)?.latestBuildStatus).toBe(
      "canceled"
    );
    expect(listed.find((project) => project.id === failed.id)?.latestBuildStatus).toBe("failed");
  });

  it("includes the latest change request, timestamp, previewUrl, and this month's cost", async () => {
    const liveApp = await createProject(db, {
      name: `live ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });
    const firstBuildOnly = await createProject(db, {
      name: `first ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });
    const draftApp = await createProject(db, {
      name: `draft ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });
    const finishedAt = new Date();
    await db
      .update(projects)
      .set({ status: "live", previewUrl: `https://${liveApp.slug}.schmeide.app` })
      .where(eq(projects.id, liveApp.id));
    await db.insert(builds).values([
      {
        projectId: liveApp.id,
        kind: "initial",
        request: "# Long spec",
        status: "passed",
        charged: true,
        chargedUsd: 1.5,
        finishedAt,
      },
      {
        projectId: liveApp.id,
        kind: "change",
        request: "Add due dates to invoices",
        status: "passed",
        charged: true,
        chargedUsd: 0.75,
        finishedAt,
      },
      {
        projectId: liveApp.id,
        kind: "change",
        request: "Queued change should not appear",
        status: "queued",
      },
      {
        projectId: firstBuildOnly.id,
        kind: "initial",
        request: "# Full spec markdown",
        status: "passed",
        charged: true,
        chargedUsd: 0.5,
        finishedAt,
      },
    ]);

    const listed = await listProjects(db, DEMO_TENANT_ID);
    const foundLive = listed.find((project) => project.id === liveApp.id);
    const foundFirst = listed.find((project) => project.id === firstBuildOnly.id);
    const foundDraft = listed.find((project) => project.id === draftApp.id);

    expect(foundLive).toMatchObject({
      previewUrl: `https://${liveApp.slug}.schmeide.app`,
      lastChangeRequest: "Add due dates to invoices",
      monthCostUsd: 7.25,
    });
    expect(foundLive?.lastChangeAt).toBeInstanceOf(Date);
    expect(foundFirst).toMatchObject({
      lastChangeRequest: null,
      monthCostUsd: 0.5,
    });
    expect(foundFirst?.lastChangeAt).toBeInstanceOf(Date);
    expect(foundDraft).toMatchObject({
      previewUrl: null,
      lastChangeRequest: null,
      lastChangeAt: null,
      monthCostUsd: 0,
    });
  });
});

describe("getProject changes", () => {
  it("lists the changes built since the first build, oldest first", async () => {
    const project = await createProject(db, {
      name: `c ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });
    await db.insert(builds).values([
      { projectId: project.id, kind: "initial", request: "spec", status: "passed" },
      { projectId: project.id, kind: "change", request: "add due dates", status: "passed" },
      { projectId: project.id, kind: "change", request: "broke", status: "failed" },
      { projectId: project.id, kind: "site", request: "icon", status: "passed" },
      { projectId: project.id, kind: "change", request: "email invoices", status: "passed" },
      { projectId: project.id, kind: "change", request: "waiting", status: "queued" },
    ]);

    const { changes } = await getProject(db, project.id);

    expect(changes.map((change) => change.request)).toEqual(["add due dates", "email invoices"]);
  });
});

describe("project state machine", () => {
  it("generates a spec only from features", async () => {
    const { deps, workflows } = fakeWorkflows();
    const project = await createProject(db, {
      name: `p ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });

    await expect(generateSpec(deps, project.id)).rejects.toBeInstanceOf(ConflictError);
    await setFeatures(db, { id: project.id, features: "a list of to-dos" });
    await db.update(projects).set({ specError: "usage_limit" }).where(eq(projects.id, project.id));
    const generating = await generateSpec(deps, project.id);

    expect(generating).toMatchObject({ status: "spec_generating", specError: null });
    expect(startArgs(workflows)).toEqual(["specWorkflow"]);
    await expect(
      setFeatures(db, { id: project.id, features: "changed my mind" })
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("editing features after the spec drops the spec", async () => {
    const project = await specReady();

    const edited = await setFeatures(db, { id: project.id, features: "something else" });

    expect(edited).toMatchObject({ status: "draft", spec: null, features: "something else" });
  });

  it("approves only a ready spec, starts a build, and lets other projects build too", async () => {
    const { deps, workflows } = fakeWorkflows();
    const draft = await createProject(db, { name: `p ${randomUUID()}`, tenantId: DEMO_TENANT_ID });
    await expect(approveSpec(deps, draft.id)).rejects.toBeInstanceOf(ConflictError);
    // In the page's words for statuses, never the enum values or the project's id.
    await expect(approveSpec(deps, draft.id)).rejects.toThrow(
      "This page was out of date: the app is “Describing” now, and this needs it to be “Spec ready to review”."
    );

    const ready = await specReady();
    const other = await specReady();
    const { project, build } = await approveSpec(deps, ready.id);
    const second = await approveSpec(deps, other.id);
    try {
      expect(project.status).toBe("building");
      expect(build).toMatchObject({ kind: "initial", status: "running", request: "## Features" });
      expect(workflows.start).toHaveBeenCalledWith(
        "buildWorkflow",
        expect.objectContaining({
          workflowId: `build-${build.id}`,
          args: [ready.id, build.id, "initial"],
        })
      );
      expect(second.build.status).toBe("running");
    } finally {
      await finishBuild(db, build.id);
      await finishBuild(db, second.build.id);
    }
  });

  it("takes change requests on live, failed, and stopped projects only", async () => {
    const { deps } = fakeWorkflows();
    const ready = await specReady();
    await expect(
      requestChange(deps, { id: ready.id, request: "add due dates" })
    ).rejects.toBeInstanceOf(ConflictError);

    await transition(db, ready.id, ["spec_ready"], { status: "live" });
    const { build } = await requestChange(deps, { id: ready.id, request: "add due dates" });
    await finishBuild(db, build.id);

    expect(build).toMatchObject({ kind: "change", request: "add due dates" });
  });

  it("records who asked for a change", async () => {
    const { deps } = fakeWorkflows();
    const ready = await specReady();
    await transition(db, ready.id, ["spec_ready"], { status: "live" });
    const [person] = await db
      .insert(users)
      .values({ id: randomUUID(), name: "Ann", email: `${randomUUID()}@example.com` })
      .returning();

    const { build } = await requestChange(deps, {
      id: ready.id,
      request: "add due dates",
      byUserId: person.id,
    });
    await finishBuild(db, build.id);

    expect(build.byUserId).toBe(person.id);
  });

  it("stop cancels a running build, or takes a deployment down", async () => {
    const { deps, workflows, cancel } = fakeWorkflows();
    const ready = await specReady();
    const { build } = await approveSpec(deps, ready.id);
    try {
      await stopProject(deps, ready.id);
      expect(workflows.getHandle).toHaveBeenCalledWith(`build-${build.id}`);
      expect(cancel).toHaveBeenCalled();
    } finally {
      await finishBuild(db, build.id);
    }

    await transition(db, ready.id, ["building"], { status: "live" });
    await stopProject(deps, ready.id);
    expect(startArgs(workflows)).toContain("stopWorkflow");

    const draft = await createProject(db, { name: `p ${randomUUID()}`, tenantId: DEMO_TENANT_ID });
    await expect(stopProject(deps, draft.id)).rejects.toThrow(
      "There is nothing to take offline: the app is “Describing” now."
    );
  });
});

describe("the change queue", () => {
  // A project whose build is running, as after approving its spec.
  const building = async () => {
    const fake = fakeWorkflows();
    const { project, build } = await approveSpec(fake.deps, (await specReady()).id);
    return { ...fake, project, build };
  };
  const pass = async (buildId: number, projectId: number) => {
    await finishBuild(db, buildId);
    await db.update(projects).set({ status: "live" }).where(eq(projects.id, projectId));
  };

  it("queues changes behind the running build and starts them oldest first after each pass", async () => {
    const { deps, workflows, project, build } = await building();

    const first = await requestChange(deps, { id: project.id, request: "first" });
    const second = await requestChange(deps, { id: project.id, request: "second" });

    expect([first.build.status, second.build.status]).toEqual(["queued", "queued"]);
    expect(workflows.start).toHaveBeenCalledTimes(1);
    const detail = await getProject(db, project.id);
    expect(detail.latestBuild?.id).toBe(build.id);
    expect(detail.queued.map((queued) => queued.request)).toEqual(["first", "second"]);

    expect(detail.hasBeenLive).toBe(false);

    await pass(build.id, project.id);
    expect((await getProject(db, project.id)).hasBeenLive).toBe(true);
    expect((await startNextChange(deps, project.id))?.id).toBe(first.build.id);
    // Repeating it (an activity retry) does not start the second while the first runs.
    expect(await startNextChange(deps, project.id)).toBeUndefined();
    expect((await getBuild(db, first.build.id)).status).toBe("running");
    expect((await getBuild(db, second.build.id)).status).toBe("queued");
    expect((await findProject(db, project.id)).status).toBe("building");
    expect(workflows.start).toHaveBeenLastCalledWith(
      "buildWorkflow",
      expect.objectContaining({ workflowId: `build-${first.build.id}` })
    );

    await pass(first.build.id, project.id);
    expect((await startNextChange(deps, project.id))?.id).toBe(second.build.id);
    await pass(second.build.id, project.id);
    expect(await startNextChange(deps, project.id)).toBeUndefined();
  });

  it("starts at most one of many changes requested at once", async () => {
    const { deps } = fakeWorkflows();
    const ready = await specReady();
    await transition(db, ready.id, ["spec_ready"], { status: "live" });

    const results = await Promise.all(
      ["a", "b", "c", "d"].map((request) => requestChange(deps, { id: ready.id, request }))
    );

    expect(results.map((result) => result.build.status).sort()).toEqual([
      "queued",
      "queued",
      "queued",
      "running",
    ]);
    for (const { build } of results) await finishBuild(db, build.id);
  });

  it("starts at most one change when the queue is moved on twice at once", async () => {
    const { deps, project, build } = await building();
    await requestChange(deps, { id: project.id, request: "a" });
    await requestChange(deps, { id: project.id, request: "b" });
    await pass(build.id, project.id);

    const started = await Promise.all([
      startNextChange(deps, project.id),
      startNextChange(deps, project.id),
    ]);

    expect(started.filter(Boolean)).toHaveLength(1);
    await finishBuild(db, started.find(Boolean)!.id);
  });

  it("leaves the queue waiting after a failed or canceled build", async () => {
    const { deps, project, build } = await building();
    const queued = await requestChange(deps, { id: project.id, request: "later" });
    await finishBuild(db, build.id, undefined, "canceled");
    await transition(db, project.id, ["building"], { status: "failed" });

    expect(await getBuild(db, build.id)).toMatchObject({ status: "canceled", error: null });
    expect(await startNextChange(deps, project.id)).toBeUndefined();
    expect((await getBuild(db, queued.build.id)).status).toBe("queued");

    // A new change on the failed project is the retry: it starts now, ahead of the queue.
    const retry = await requestChange(deps, { id: project.id, request: "try again" });
    expect(retry.build.status).toBe("running");
    await pass(retry.build.id, project.id);
    expect((await startNextChange(deps, project.id))?.id).toBe(queued.build.id);
    await finishBuild(db, queued.build.id);
  });

  it("builds the oldest waiting change on request after a failed or canceled build", async () => {
    const { deps, workflows, project, build } = await building();
    const first = await requestChange(deps, { id: project.id, request: "first" });
    const second = await requestChange(deps, { id: project.id, request: "second" });

    // Refused while a build runs: the queue moves on by itself then.
    await expect(buildWaitingChanges(deps, project.id)).rejects.toBeInstanceOf(ConflictError);

    await finishBuild(db, build.id, undefined, "canceled");
    await transition(db, project.id, ["building"], { status: "stopped" });

    expect((await buildWaitingChanges(deps, project.id)).id).toBe(first.build.id);
    expect((await getBuild(db, first.build.id)).status).toBe("running");
    expect((await getBuild(db, second.build.id)).status).toBe("queued");
    expect((await findProject(db, project.id)).status).toBe("building");
    expect(workflows.start).toHaveBeenLastCalledWith(
      "buildWorkflow",
      expect.objectContaining({ workflowId: `build-${first.build.id}` })
    );
    await expect(buildWaitingChanges(deps, project.id)).rejects.toBeInstanceOf(ConflictError);

    await finishBuild(db, first.build.id, undefined, "failed");
    await transition(db, project.id, ["building"], { status: "failed" });
    expect((await buildWaitingChanges(deps, project.id)).id).toBe(second.build.id);
    await finishBuild(db, second.build.id);
    await transition(db, project.id, ["building"], { status: "failed" });

    // Nothing left waiting.
    await expect(buildWaitingChanges(deps, project.id)).rejects.toBeInstanceOf(ConflictError);
  });

  it("edits and removes a queued change, and refuses once it has started", async () => {
    const { deps, project, build } = await building();
    const kept = await requestChange(deps, { id: project.id, request: "tpyo" });
    const dropped = await requestChange(deps, { id: project.id, request: "never mind" });

    expect((await editQueuedChange(db, { buildId: kept.build.id, request: "typo" })).request).toBe(
      "typo"
    );
    await removeQueuedChange(db, dropped.build.id);
    expect((await getProject(db, project.id)).queued.map((queued) => queued.request)).toEqual([
      "typo",
    ]);

    await expect(editQueuedChange(db, { buildId: build.id, request: "x" })).rejects.toBeInstanceOf(
      ConflictError
    );
    await expect(removeQueuedChange(db, build.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(removeQueuedChange(db, dropped.build.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await getBuild(db, build.id)).request).toBe("## Features");
    await finishBuild(db, build.id);
  });
});

describe("building time of a queued change", () => {
  it("counts from when the change started, not from when it was asked for", async () => {
    const fake = fakeWorkflows();
    const { project, build } = await approveSpec(fake.deps, (await specReady()).id);
    const change = await requestChange(fake.deps, { id: project.id, request: "later" });
    // It waited an hour behind the running build.
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
    await db.update(builds).set({ startedAt: hourAgo }).where(eq(builds.id, change.build.id));
    await db.update(builds).set({ startedAt: hourAgo }).where(eq(builds.id, build.id));
    await finishBuild(db, build.id);
    await db.update(projects).set({ status: "live" }).where(eq(projects.id, project.id));
    const before = (await getProject(db, project.id)).time.buildingMs;

    await startNextChange(fake.deps, project.id);
    // A finished build's time does not grow while the next one runs.
    expect((await getProject(db, project.id)).time.buildingMs).toBe(before);
    await finishBuild(db, change.build.id);

    const added = (await getProject(db, project.id)).time.buildingMs - before;
    expect(added).toBeGreaterThanOrEqual(0);
    expect(added).toBeLessThan(60_000);
  });
});

describe("setSite", () => {
  const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").toString("base64");

  it("only stores the title and icon before the first build", async () => {
    const { deps, workflows } = fakeWorkflows();
    const ready = await specReady();

    const project = await setSite(deps, { id: ready.id, title: "My invoices", icon: PNG });

    expect(project.pageTitle).toBe("My invoices");
    expect((await getProject(db, ready.id)).hasIcon).toBe(true);
    expect(workflows.start).not.toHaveBeenCalled();

    await setSite(deps, { id: ready.id, title: "", icon: null });
    const detail = await getProject(db, ready.id);
    expect(detail.project.pageTitle).toBeNull();
    expect(detail.hasIcon).toBe(false);
  });

  it("redeploys a live app without the agent, and waits behind a running build", async () => {
    const { deps, workflows } = fakeWorkflows();
    const ready = await specReady();
    await transition(db, ready.id, ["spec_ready"], { status: "live" });

    await setSite(deps, { id: ready.id, title: "Mine" });
    const { latestBuild } = await getProject(db, ready.id);
    expect(latestBuild).toMatchObject({ kind: "site", status: "running" });
    expect(workflows.start).toHaveBeenLastCalledWith(
      "buildWorkflow",
      expect.objectContaining({ args: [ready.id, latestBuild!.id, "site"] })
    );

    // While it runs, one more site build waits; saving again does not add another.
    await setSite(deps, { id: ready.id, title: "Mine 2" });
    await setSite(deps, { id: ready.id, title: "Mine 3", icon: PNG });
    const { queued } = await getProject(db, ready.id);
    expect(queued.map((build) => build.kind)).toEqual(["site"]);
    expect(workflows.start).toHaveBeenCalledTimes(1);
    await expect(
      editQueuedChange(db, { buildId: queued[0].id, request: "something" })
    ).rejects.toBeInstanceOf(ConflictError);
    await finishBuild(db, latestBuild!.id);
    await removeQueuedChange(db, queued[0].id);
  });
});

describe("deleting a project", () => {
  it("is refused while a build runs and goes through the delete workflow otherwise", async () => {
    const { deps, workflows } = fakeWorkflows();
    const ready = await specReady();
    const { build } = await approveSpec(deps, ready.id);
    try {
      await expect(deleteProject(deps, ready.id)).rejects.toThrow(
        "The app cannot be deleted while it is “Building”. Stop the build first, then delete it."
      );
    } finally {
      await finishBuild(db, build.id);
    }
    await transition(db, ready.id, ["building"], { status: "failed" });

    await deleteProject(deps, ready.id);

    expect(startArgs(workflows)).toContain("deleteWorkflow");
  });

  it("removes the project with its builds, events, and usage", async () => {
    const { deps } = fakeWorkflows();
    const ready = await specReady();
    const { build } = await approveSpec(deps, ready.id);
    await finishBuild(db, build.id);
    const event = await appendEvent(db, build.id, "step", "hello");
    await db
      .insert(buildSummaries)
      .values({ buildId: build.id, throughEventId: event.id, text: "Getting ready." });
    await recordUsage(db, {
      run: { projectId: ready.id, buildId: build.id, runKind: "initial", durationMs: 1000 },
      models: [
        {
          projectId: ready.id,
          buildId: build.id,
          runKind: "initial",
          model: "m",
          inputTokens: 1,
          outputTokens: 1,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          costUsd: 0,
        },
      ],
    });

    await deleteProjectRows(db, ready.id);

    await expect(findProject(db, ready.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("removes the project's build logs, attachments, and agent transcripts, and no one else's", async () => {
    const { deps } = fakeWorkflows();
    const dataDir = await mkdtemp(join(tmpdir(), "schmeide-delete-"));
    const claude = join(dataDir, "claude");
    const files = async (projectId: number) => {
      const project = await findProject(db, projectId);
      const { build } = await approveSpec(deps, projectId);
      await finishBuild(db, build.id);
      const transcripts = transcriptsDir(claude, copyOf(dataDir, project.slug, "staging").dir);
      await mkdir(join(dataDir, "logs"), { recursive: true });
      await writeFile(join(dataDir, "logs", `build-${build.id}.log`), "a request");
      await mkdir(join(dataDir, "attachments", `build-${build.id}`), { recursive: true });
      await writeFile(join(dataDir, "attachments", `build-${build.id}`, "1.pdf"), "an upload");
      // Staged attachments are read-only (temporal/activities.ts).
      await chmod(join(dataDir, "attachments", `build-${build.id}`), 0o555);
      await mkdir(transcripts, { recursive: true });
      await writeFile(join(transcripts, "session.jsonl"), "every message");
      return project;
    };
    const gone = await files((await specReady()).id);
    const kept = await files((await specReady()).id);

    await removeProjectFiles(db, dataDir, gone, claude);

    const left = (await readdir(dataDir, { recursive: true })).join("\n");
    expect(left).not.toContain(gone.slug);
    expect(left).toContain(kept.slug);
    expect(await readdir(join(dataDir, "logs"))).toHaveLength(1);
    expect(await readdir(join(dataDir, "attachments"))).toHaveLength(1);
  });
});

describe("failOrphanedBuilds", () => {
  it("fails running builds whose workflow is gone and leaves live workflows alone", async () => {
    const { deps } = fakeWorkflows();
    const orphan = await approveSpec(deps, (await specReady()).id);
    await finishBuild(db, orphan.build.id);
    const alive = await approveSpec(deps, (await specReady()).id);
    await db.update(builds).set({ status: "running" }).where(eq(builds.id, orphan.build.id));
    const workflows = {
      ...deps.workflows,
      // Every other workflow (other test files share the database) reports as running.
      getHandle: vi.fn((id: string) => ({
        describe: async () => {
          if (id === `build-${orphan.build.id}`) throw new Error("workflow not found");
          return { status: { name: "RUNNING" } };
        },
      })) as never,
    };
    try {
      await failOrphanedBuilds({ ...deps, workflows });

      const failed = await getBuild(db, orphan.build.id);
      expect(failed.status).toBe("failed");
      expect(failed.error).toMatch(/server stopped/);
      expect((await findProject(db, orphan.project.id)).status).toBe("failed");
      expect((await listEvents(db, orphan.build.id, 0)).at(-1)?.message).toMatch(/server stopped/);
      expect((await getBuild(db, alive.build.id)).status).toBe("running");
      expect((await findProject(db, alive.project.id)).status).toBe("building");
    } finally {
      await finishBuild(db, alive.build.id);
    }
  });
});

describe("the version being worked on", () => {
  const aPerson = async () =>
    (
      await db
        .insert(users)
        .values({ id: randomUUID(), name: "Owner", email: `${randomUUID()}@example.com` })
        .returning()
    )[0];
  const STAGING = "a".repeat(40);
  const PRODUCTION = "b".repeat(40);
  // A live app whose staging runs `stagingCommit` with `ahead` passed changes not yet promoted.
  const anApp = async (
    set: Partial<typeof projects.$inferInsert> = {},
    ahead = 1,
    tenantId = DEMO_TENANT_ID
  ) => {
    const project = await createProject(db, { name: `v ${randomUUID()}`, tenantId });
    await db
      .update(projects)
      .set({
        status: "live",
        spec: "## Features",
        previewUrl: `http://localhost:${project.webPort}`,
        stagingUrl: `http://localhost:${project.webPort + 10_000}`,
        productionCommit: PRODUCTION,
        stagingCommit: ahead > 0 ? STAGING : PRODUCTION,
        ...set,
      })
      .where(eq(projects.id, project.id));
    await db.insert(builds).values([
      {
        projectId: project.id,
        kind: "initial",
        request: "spec",
        status: "passed",
        release: "promoted",
      },
      ...Array.from({ length: ahead }, (_, index) => ({
        projectId: project.id,
        kind: "change" as const,
        request: `change ${index + 1}`,
        status: "passed" as const,
      })),
    ]);
    return findProject(db, project.id);
  };

  it("returns the version number of what is live and what is being worked on", async () => {
    const project = await createProject(db, {
      name: `n ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });
    const live = "c".repeat(40);
    const working = "d".repeat(40);
    await db
      .update(projects)
      .set({ productionCommit: live, stagingCommit: working })
      .where(eq(projects.id, project.id));
    await db.insert(builds).values([
      {
        projectId: project.id,
        kind: "initial",
        request: "spec",
        status: "passed",
        commit: live,
        version: 1,
      },
      {
        projectId: project.id,
        kind: "change",
        request: "x",
        status: "passed",
        commit: working,
        version: 4,
      },
      {
        projectId: project.id,
        kind: "promote",
        request: "",
        status: "passed",
        commit: working,
      },
    ]);

    expect(await getProject(db, project.id)).toMatchObject({ liveVersion: 1, workingVersion: 4 });

    await db
      .update(projects)
      .set({ productionCommit: "e".repeat(40), stagingCommit: null })
      .where(eq(projects.id, project.id));
    expect(await getProject(db, project.id)).toMatchObject({
      liveVersion: null,
      workingVersion: null,
    });
  });

  it("counts the changes customers do not see yet", async () => {
    expect((await getProject(db, (await anApp({}, 2)).id)).unreleased).toBe(2);
    expect((await getProject(db, (await anApp({}, 0)).id)).unreleased).toBe(0);
  });

  it("promotes staging's commit as a build of its own, recording who asked", async () => {
    const { deps, workflows } = fakeWorkflows();
    const person = await aPerson();
    const project = await anApp();

    const { build } = await promoteStaging(deps, { id: project.id, byUserId: person.id });

    expect(build).toMatchObject({
      kind: "promote",
      status: "running",
      commit: STAGING,
      byUserId: person.id,
    });
    expect((await findProject(db, project.id)).status).toBe("building");
    expect(workflows.start).toHaveBeenCalledWith(
      "buildWorkflow",
      expect.objectContaining({ args: [project.id, build.id, "promote"] })
    );
    const { latestBuild, latestBuildBy } = await getProject(db, project.id);
    expect(latestBuild?.id).toBe(build.id);
    expect(latestBuildBy).toBe("Owner");
  });

  it("refuses to promote with a plain reason, and starts nothing", async () => {
    const { deps, workflows } = fakeWorkflows();
    const person = await aPerson();
    const [suspended] = await db
      .insert(tenants)
      .values({ slug: `s-${randomUUID()}`, state: "suspended", stateReason: "test" })
      .returning();
    const cases = [
      [await anApp({}, 0), "Nothing to put live"],
      [await anApp({ stagingCommit: null, stagingUrl: null }, 0), "Nothing to put live"],
      [await anApp({ status: "building" }), "is being built"],
      [await anApp({}, 1, suspended.id), "This business is suspended"],
    ] as const;
    for (const [project, reason] of cases)
      await expect(promoteStaging(deps, { id: project.id, byUserId: person.id })).rejects.toThrow(
        reason
      );
    expect(workflows.start).not.toHaveBeenCalled();
  });

  it("puts an offline app back up from staging even when nothing changed", async () => {
    const { deps } = fakeWorkflows();
    const person = await aPerson();
    const project = await anApp({ status: "stopped", previewUrl: null, stagingUrl: null }, 0);

    const { build } = await promoteStaging(deps, { id: project.id, byUserId: person.id });

    expect(build.commit).toBe(PRODUCTION);
  });

  it("discards back to production's commit, and refuses when there is nothing to go back to", async () => {
    const { deps, workflows } = fakeWorkflows();
    const person = await aPerson();
    const project = await anApp();

    const { build } = await discardStaging(deps, { id: project.id, byUserId: person.id });

    expect(build).toMatchObject({ kind: "discard", commit: PRODUCTION, byUserId: person.id });
    expect(workflows.start).toHaveBeenCalledTimes(1);
    for (const [refused, reason] of [
      [await anApp({}, 0), "Nothing to throw away"],
      [await anApp({ productionCommit: null }), "no recorded version"],
      [await anApp({ status: "building" }), "is being built"],
    ] as const)
      await expect(discardStaging(deps, { id: refused.id, byUserId: person.id })).rejects.toThrow(
        reason
      );
    expect(workflows.start).toHaveBeenCalledTimes(1);
  });

  it("leaves discarded changes out of what the app has been built with", async () => {
    const project = await anApp({}, 2);
    await db.insert(builds).values({
      projectId: project.id,
      kind: "change",
      request: "thrown away",
      status: "passed",
      release: "discarded",
    });

    const { changes } = await getProject(db, project.id);

    expect(changes.map((change) => change.request)).toEqual(["change 1", "change 2"]);
  });

  it("keeps every app's web port below the staging ports", async () => {
    const project = await createProject(db, {
      name: `p ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });
    await expect(
      db.update(projects).set({ webPort: 18_100 }).where(eq(projects.id, project.id))
    ).rejects.toThrow();
  });
});

describe("putting an earlier version live", () => {
  const commit = (version: number) => String(version).padStart(40, "0");
  const aPerson = async () =>
    (
      await db
        .insert(users)
        .values({ id: randomUUID(), name: "Owner", email: `${randomUUID()}@example.com` })
        .returning()
    )[0];
  // A live app with one numbered version per entry, each built on the one before, staging on the
  // last and production on `live`. A version is additive unless its entry says otherwise.
  const anApp = async (
    versions: readonly { readonly additive?: boolean | null }[],
    live: number,
    set: Partial<typeof projects.$inferInsert> = {},
    tenantId = DEMO_TENANT_ID
  ) => {
    const project = await createProject(db, { name: `r ${randomUUID()}`, tenantId });
    await db
      .update(projects)
      .set({
        status: "live",
        spec: "## Features",
        previewUrl: `http://localhost:${project.webPort}`,
        stagingUrl: `http://localhost:${project.webPort + 10_000}`,
        productionCommit: commit(live),
        stagingCommit: commit(versions.length),
        ...set,
      })
      .where(eq(projects.id, project.id));
    await db.insert(builds).values(
      versions.map(({ additive = true }, index) => ({
        projectId: project.id,
        kind: index === 0 ? ("initial" as const) : ("change" as const),
        request: `version ${index + 1}`,
        status: "passed" as const,
        commit: commit(index + 1),
        baseCommit: index === 0 ? null : commit(index),
        version: index + 1,
        additive,
        release: index + 1 <= live ? ("promoted" as const) : null,
      }))
    );
    return findProject(db, project.id);
  };
  const aCopy = async (projectId: number, version: number, takenAt: Date) => {
    const [build] = await db
      .insert(builds)
      .values({ projectId, kind: "promote", request: "", status: "passed", commit: commit(1) })
      .returning();
    return (
      await db
        .insert(databaseCopies)
        .values({ projectId, buildId: build.id, version, takenAt, path: "/nowhere", bytes: 1 })
        .returning()
    )[0];
  };

  it("puts an earlier version live with today's information, leaving staging alone", async () => {
    const { deps, workflows } = fakeWorkflows();
    const person = await aPerson();
    const project = await anApp([{}, {}, {}], 3);

    const { build } = await rollBackProduction(deps, {
      id: project.id,
      version: 1,
      byUserId: person.id,
    });

    expect(build).toMatchObject({
      kind: "rollback",
      status: "running",
      commit: commit(1),
      request: "Put version 1 live",
      byUserId: person.id,
      fromCopyId: null,
    });
    expect(workflows.start).toHaveBeenCalledWith(
      "buildWorkflow",
      expect.objectContaining({ args: [project.id, build.id, "rollback"] })
    );
    expect(await findProject(db, project.id)).toMatchObject({
      status: "building",
      stagingCommit: commit(3),
    });
  });

  it("refuses to keep today's information when a version live since changed how it is stored, and offers the copies that qualify", async () => {
    const { deps, workflows } = fakeWorkflows();
    const person = await aPerson();
    const project = await anApp([{}, { additive: false }, {}], 3);
    const older = await aCopy(project.id, 1, new Date("2026-11-10T09:00:00Z"));
    const newest = await aCopy(project.id, 1, new Date("2026-11-12T14:02:00Z"));
    await aCopy(project.id, 3, new Date("2026-11-13T08:00:00Z"));

    const refused = await rollBackProduction(deps, {
      id: project.id,
      version: 1,
      byUserId: person.id,
    }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(RollBackRefusedError);
    expect(refused).toBeInstanceOf(ConflictError);
    expect((refused as RollBackRefusedError).message).toBe(
      "Version 2 changed how your app stores its information, so version 1 cannot read it. You can go back to version 1 with the information from 12 November, 14:02 UTC."
    );
    expect((refused as RollBackRefusedError).copies).toEqual([
      { id: newest.id, version: 1, takenAt: newest.takenAt },
      { id: older.id, version: 1, takenAt: older.takenAt },
    ]);
    expect(workflows.start).not.toHaveBeenCalled();
  });

  it("counts a version whose template could not check its database changes as one that may have changed them", async () => {
    const { deps } = fakeWorkflows();
    const person = await aPerson();
    const project = await anApp([{}, { additive: null }], 2);

    await expect(
      rollBackProduction(deps, { id: project.id, version: 1, byUserId: person.id })
    ).rejects.toThrow(
      "Version 2 may have changed how your app stores its information, so version 1 may not read it. No copy of the information from then was kept."
    );
  });

  it("goes back with the information from a copy taken while that version or an earlier one was live", async () => {
    const { deps } = fakeWorkflows();
    const person = await aPerson();
    const project = await anApp([{}, { additive: false }, {}], 3);
    const then = await aCopy(project.id, 1, new Date("2026-11-12T14:02:00Z"));
    const later = await aCopy(project.id, 3, new Date("2026-11-13T08:00:00Z"));

    const { build } = await rollBackProduction(deps, {
      id: project.id,
      version: 1,
      withInformationFrom: then.id,
      byUserId: person.id,
    });

    expect(build).toMatchObject({ kind: "rollback", commit: commit(1), fromCopyId: then.id });
    const other = await anApp([{}, {}, {}], 3);
    await expect(
      rollBackProduction(deps, {
        id: other.id,
        version: 1,
        withInformationFrom: later.id,
        byUserId: person.id,
      })
    ).rejects.toThrow("not taken while version 1 or an earlier one was live");
  });

  it("goes forward again to a version that was live, whose changes the database already holds", async () => {
    const { deps } = fakeWorkflows();
    const person = await aPerson();
    // Version 3 was live, then the app went back to version 1.
    const project = await anApp([{}, { additive: false }, {}], 1);
    await db.insert(builds).values({
      projectId: project.id,
      kind: "promote",
      request: "",
      status: "passed",
      commit: commit(3),
    });

    const { build } = await rollBackProduction(deps, {
      id: project.id,
      version: 3,
      byUserId: person.id,
    });

    expect(build.commit).toBe(commit(3));
  });

  it("refuses with a plain reason, and starts nothing", async () => {
    const { deps, workflows } = fakeWorkflows();
    const person = await aPerson();
    const [suspended] = await db
      .insert(tenants)
      .values({ slug: `s-${randomUUID()}`, state: "suspended", stateReason: "test" })
      .returning();
    const cases = [
      [await anApp([{}, {}], 2, { status: "building" }), 1, "is being built"],
      [await anApp([{}, {}], 2), 2, "Version 2 is already live"],
      [await anApp([{}, {}], 2), 7, "Version 7 is not a version of this app"],
      [await anApp([{}, {}], 2, {}, suspended.id), 1, "This business is suspended"],
      [await anApp([{}, {}], 2, { productionCommit: "e".repeat(40) }), 1, "before Schmeide"],
    ] as const;
    for (const [project, version, reason] of cases)
      await expect(
        rollBackProduction(deps, { id: project.id, version, byUserId: person.id })
      ).rejects.toThrow(reason);
    expect(workflows.start).not.toHaveBeenCalled();
  });

  it("counts the versions on staging's line that live does not hold, whatever was promoted", async () => {
    // Every version was promoted once; live has since gone back to version 1.
    const project = await anApp([{}, {}, {}], 3, { productionCommit: commit(1) });

    expect((await getProject(db, project.id)).unreleased).toBe(2);
  });

  it("starts a branch build for workFrom and refuses when changes are queued or version is already working", async () => {
    const { deps, workflows } = fakeWorkflows();
    const person = await aPerson();
    const project = await anApp([{}, {}, {}], 3);

    await expect(
      workFromVersion(deps, { id: project.id, version: 3, byUserId: person.id })
    ).rejects.toThrow("already being worked on");

    const [queued] = await db
      .insert(builds)
      .values({ projectId: project.id, kind: "change", request: "Queued change", status: "queued" })
      .returning();
    await expect(
      workFromVersion(deps, { id: project.id, version: 2, byUserId: person.id })
    ).rejects.toThrow(/remove them first/i);
    await db.delete(builds).where(eq(builds.id, queued.id));

    const { build } = await workFromVersion(deps, {
      id: project.id,
      version: 2,
      byUserId: person.id,
    });
    expect(build).toMatchObject({
      kind: "branch",
      commit: commit(2),
      byUserId: person.id,
      request: "Work from version 2",
    });
    expect(workflows.start).toHaveBeenCalledWith(
      "buildWorkflow",
      expect.objectContaining({ args: [project.id, build.id, "branch"] })
    );
  });

  it("walks only branch ancestors in builtChanges, reports leftOut versions, and queues bringBack", async () => {
    const { deps } = fakeWorkflows();
    const person = await aPerson();
    // 1 -> 2 -> 3 -> 4 -> 5 (live = 5), and 3 -> 6 (staging = 6).
    const project = await anApp([{}, {}, {}, {}, {}], 5, { stagingCommit: commit(6) });
    await db.insert(builds).values({
      projectId: project.id,
      kind: "change",
      request: "version 6",
      status: "passed",
      commit: commit(6),
      baseCommit: commit(3),
      version: 6,
      additive: true,
    });

    const onBranch = await builtChanges(db, project.id, { baseCommit: commit(6) });
    expect(onBranch.map((change) => change.request)).toEqual([
      "version 2",
      "version 3",
      "version 6",
    ]);

    const fetched = await getProject(db, project.id);
    expect(fetched.changes.map((change) => change.request)).toEqual([
      "version 2",
      "version 3",
      "version 6",
    ]);
    expect(fetched.leftOut).toEqual([
      { version: 4, kind: "change", request: "version 4" },
      { version: 5, kind: "change", request: "version 5" },
    ]);

    await expect(
      bringBackVersion(deps, { id: project.id, version: 3, byUserId: person.id })
    ).rejects.toThrow("already part of");

    const { build } = await bringBackVersion(deps, {
      id: project.id,
      version: 4,
      byUserId: person.id,
    });
    expect(build).toMatchObject({
      kind: "change",
      request: "version 4",
      fromVersion: 4,
      byUserId: person.id,
    });
  });
});

describe("structured spec sections and build estimates (#81)", () => {
  it("returns specSections, specError, and an estimate on spec_ready projects, and parses legacy markdown", async () => {
    const project = await createProject(db, {
      name: `spec-est ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });
    const draft = await getProject(db, project.id);
    expect(draft.specSections).toBeNull();
    expect(draft.specError).toBeNull();
    expect(draft.estimate).toBeNull();

    const [dayOne, later] = await db
      .insert(planItems)
      .values([
        { projectId: project.id, section: "does", text: "Track customer orders", phase: "day_one" },
        { projectId: project.id, section: "does", text: "Email receipts", phase: "later" },
      ])
      .returning();

    // Legacy spec: plain markdown with specSections = null.
    await transition(db, project.id, ["draft"], {
      status: "spec_ready",
      spec: "## Features\n- Track customer orders\n- Mark orders shipped\n\n## Screens\n- Orders list",
    });
    const ready = await getProject(db, project.id);
    expect(ready.specSections).toEqual({
      whoUsesIt: [],
      whatItDoes: [
        { text: "Track customer orders", planItemId: dayOne.id },
        { text: "Mark orders shipped", planItemId: null },
      ],
      screens: [{ text: "Orders list", planItemId: null }],
      whatItKeeps: [],
      later: [{ text: "Email receipts", planItemId: later.id }],
    });
    expect(ready.specError).toBeNull();
    expect(ready.estimate).toEqual(
      expect.objectContaining({
        minutesLow: expect.any(Number),
        minutesHigh: expect.any(Number),
        costLowUsd: expect.any(Number),
        costHighUsd: expect.any(Number),
        sampleSize: expect.any(Number),
      })
    );
    expect(ready.estimate!.minutesHigh).toBeGreaterThan(ready.estimate!.minutesLow);
    expect(ready.estimate!.costHighUsd).toBeGreaterThan(ready.estimate!.costLowUsd);
  });

  it("persists the estimate on initial and change builds and estimates change requests", async () => {
    const { deps } = fakeWorkflows();
    const project = await createProject(db, {
      name: `build-est ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });
    await transition(db, project.id, ["draft"], {
      status: "spec_ready",
      spec: "## What it does\n- Create invoices\n- Track payments",
      specSections: {
        whoUsesIt: [],
        whatItDoes: [
          { text: "Create invoices", planItemId: null },
          { text: "Track payments", planItemId: null },
        ],
        screens: [],
        whatItKeeps: [],
        later: [],
      },
    });

    const { build: initial } = await approveSpec(deps, project.id);
    try {
      expect(initial.estimate).not.toBeNull();
      expect(initial.estimate!.minutesLow).toBeGreaterThanOrEqual(1);
      expect(initial.estimate!.costHighUsd).toBeGreaterThan(initial.estimate!.costLowUsd);
    } finally {
      await finishBuild(db, initial.id);
    }

    await transition(db, project.id, ["building"], { status: "live" });
    const preview = await estimateChangeRequest(db, "Add a search box to the invoice list");
    expect(preview.minutesLow).toBeGreaterThanOrEqual(1);
    expect(preview.costHighUsd).toBeGreaterThan(preview.costLowUsd);

    const { build: change } = await requestChange(deps, {
      id: project.id,
      request: "Add a search box to the invoice list",
    });
    try {
      expect(change.estimate).not.toBeNull();
      expect(change.estimate!.costLowUsd).toBeGreaterThan(0);
    } finally {
      await finishBuild(db, change.id);
    }
  });

  it("updates an app to the latest template, moving templateSha only when the build passes (#213)", async () => {
    const { deps, workflows } = fakeWorkflows();
    const oldSha = "1".repeat(40);
    const newSha = "2".repeat(40);
    const project = await createProject(db, {
      name: `tpl-update ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });
    await transition(db, project.id, ["draft"], { status: "live", templateSha: oldSha });

    // Behind: available for owner/admin, hidden for non-owner (`canUpdateTemplate: false`).
    const behind = await getProject(db, project.id, {
      latestTemplateSha: newSha,
      canUpdateTemplate: true,
    });
    expect(behind.templateUpdateAvailable).toBe(true);
    expect(behind.latestTemplateSha).toBe(newSha);

    const hiddenForEditor = await getProject(db, project.id, {
      latestTemplateSha: newSha,
      canUpdateTemplate: false,
    });
    expect(hiddenForEditor.templateUpdateAvailable).toBe(false);

    // Up to date: not available and updateProjectTemplate refuses with ConflictError.
    const current = await getProject(db, project.id, { latestTemplateSha: oldSha });
    expect(current.templateUpdateAvailable).toBe(false);
    await expect(
      updateProjectTemplate(deps, { id: project.id, latestTemplateSha: oldSha })
    ).rejects.toBeInstanceOf(ConflictError);

    // Failed template update leaves templateSha on oldSha.
    const failedRun = await updateProjectTemplate(deps, {
      id: project.id,
      latestTemplateSha: newSha,
    });
    expect(failedRun.build).toMatchObject({
      kind: "template",
      status: "running",
      request: TEMPLATE_UPDATE_REQUEST,
      templateSha: newSha,
    });
    expect(workflows.start).toHaveBeenCalledWith(
      "buildWorkflow",
      expect.objectContaining({ args: [project.id, failedRun.build.id, "template"] })
    );
    // Refuses a duplicate template update while one is already running.
    await expect(
      updateProjectTemplate(deps, { id: project.id, latestTemplateSha: newSha })
    ).rejects.toBeInstanceOf(ConflictError);

    await finishBuild(db, failedRun.build.id, "make test failed");
    await transition(db, project.id, ["building"], { status: "failed" });
    expect((await findProject(db, project.id)).templateSha).toBe(oldSha);

    // Passing template update moves templateSha to newSha.
    const passedRun = await updateProjectTemplate(deps, {
      id: project.id,
      latestTemplateSha: newSha,
    });
    try {
      await finishBuild(db, passedRun.build.id);
      await transition(db, project.id, ["building"], { status: "live" });
    } finally {
      if ((await getBuild(db, passedRun.build.id)).status === "running") {
        await finishBuild(db, passedRun.build.id, "cleanup");
      }
    }
    expect((await findProject(db, project.id)).templateSha).toBe(newSha);
    expect(
      (await getProject(db, project.id, { latestTemplateSha: newSha })).templateUpdateAvailable
    ).toBe(false);
  });

  it("queues a template update behind a running change and refuses duplicate queued updates (#213)", async () => {
    const { deps } = fakeWorkflows();
    const newSha = "3".repeat(40);
    const project = await createProject(db, {
      name: `tpl-queue ${randomUUID()}`,
      tenantId: DEMO_TENANT_ID,
    });
    await transition(db, project.id, ["draft"], { status: "live", templateSha: null });

    const active = await requestChange(deps, { id: project.id, request: "Add a search box" });
    try {
      const queued = await updateProjectTemplate(deps, {
        id: project.id,
        latestTemplateSha: newSha,
      });
      expect(queued.build).toMatchObject({
        kind: "template",
        status: "queued",
        templateSha: newSha,
      });
      await expect(
        updateProjectTemplate(deps, { id: project.id, latestTemplateSha: newSha })
      ).rejects.toBeInstanceOf(ConflictError);
    } finally {
      await finishBuild(db, active.build.id);
    }
  });
});
