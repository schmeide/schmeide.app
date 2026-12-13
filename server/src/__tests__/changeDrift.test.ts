import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import { builds, projectTiers, projects } from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import { createProject, deleteProjectRows, transition } from "../services/projects.ts";
import { readReviewSources } from "../services/review.ts";
import { recomputeProjectTierWithBuilds } from "../services/tiers.ts";
import { aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const dataDir = mkdtempSync(join(tmpdir(), "schmeide-change-drift-test-"));
const start = vi.fn(async () => ({}) as never);
const stored = {
  put: vi.fn(),
  get: vi.fn(),
  remove: vi.fn(),
  removeProject: vi.fn(),
};
const deps: AppContext = {
  db,
  dataDir,
  workflows: { start, getHandle: vi.fn() as never },
  taskQueue: "test",
  interviewer: vi.fn(),
  siteFetcher: vi.fn(),
  websiteReader: vi.fn(),
  files: stored,
  reader: vi.fn(),
  resources: {} as never,
  auth: testAuth(db),
  providers: [],
};
const app = buildApp(deps);
afterAll(() => app.close());

const commitSha = (digit: string) => digit.repeat(40);

beforeEach(() => {
  start.mockClear();
  stored.get.mockReset();
});

describe("whole-app change drift checks (#264)", () => {
  it("refuses two-step clinical drift in projects.requestChange before queueing, names both changes, and records a refusal", async () => {
    const owner = await aSignedInPerson(app, deps);
    const created = await callApi(
      app,
      "projects.create",
      { name: "Studio bookings" },
      owner.cookie
    );
    expect(created.status).toBe(200);
    const projectId = created.data.id as number;

    await callApi(
      app,
      "interview.addItem",
      {
        id: projectId,
        section: "does",
        text: "Let clients book appointments and manage reservations",
      },
      owner.cookie
    );

    const initialCommit = commitSha("1");
    await transition(db, projectId, ["draft"], {
      status: "live",
      spec: "## What it does\n- Clients book appointments online.",
      productionCommit: initialCommit,
      stagingCommit: initialCommit,
    });
    await db.insert(builds).values({
      projectId,
      kind: "initial",
      request: "## What it does\n- Clients book appointments online.",
      status: "passed",
      commit: initialCommit,
      version: 1,
      release: "promoted",
    });

    // Step 1: harmless alone -> passes and starts build.
    const first = await callApi(
      app,
      "projects.requestChange",
      { id: projectId, request: "add a notes box to each appointment" },
      owner.cookie
    );
    expect(first.status).toBe(200);
    expect(start).toHaveBeenCalledTimes(1);

    // Step 2: combined with step 1, drifts into clinical notes -> refused BEFORE queueing.
    const refused = await callApi(
      app,
      "projects.requestChange",
      { id: projectId, request: "add a field for the treatment given" },
      owner.cookie
    );
    expect(refused.code).toBe("FORBIDDEN");
    expect(refused.message).toContain("add a notes box to each appointment");
    expect(refused.message).toContain("add a field for the treatment given");
    expect(refused.message).toMatch(/clinical records/i);
    expect(refused.message).toMatch(/instead/i);
    expect(start).toHaveBeenCalledTimes(1);

    const projectBuilds = await db.select().from(builds).where(eq(builds.projectId, projectId));
    expect(projectBuilds.filter((row) => row.kind === "change")).toHaveLength(1);

    const sources = await readReviewSources(dataDir);
    expect(
      sources.requests.some(
        (entry) =>
          entry.projectId === projectId &&
          entry.outcome === "refused" &&
          entry.rule === "data.clinical_records" &&
          entry.requestText === "add a field for the treatment given"
      )
    ).toBe(true);

    await deleteProjectRows(db, projectId);
  });

  it("refuses builds.editQueued when rewriting a queued change drifts into cant_build and leaves the queued text untouched", async () => {
    const owner = await aSignedInPerson(app, deps);
    const created = await callApi(
      app,
      "projects.create",
      { name: "Clinic scheduler" },
      owner.cookie
    );
    const projectId = created.data.id as number;

    await callApi(
      app,
      "interview.addItem",
      { id: projectId, section: "does", text: "Schedule client appointments" },
      owner.cookie
    );

    const initialCommit = commitSha("2");
    await transition(db, projectId, ["draft"], {
      status: "live",
      spec: "## What it does\n- Schedule client appointments.",
      productionCommit: initialCommit,
      stagingCommit: initialCommit,
    });

    const first = await callApi(
      app,
      "projects.requestChange",
      { id: projectId, request: "add a notes box to each appointment" },
      owner.cookie
    );
    expect(first.status).toBe(200);

    const queued = await callApi(
      app,
      "projects.requestChange",
      { id: projectId, request: "add a weekly calendar color filter" },
      owner.cookie
    );
    expect(queued.status).toBe(200);
    expect(queued.data.build.status).toBe("queued");
    const queuedBuildId = queued.data.build.id as number;

    const refusedEdit = await callApi(
      app,
      "builds.editQueued",
      { buildId: queuedBuildId, request: "add a field for the treatment given" },
      owner.cookie
    );
    expect(refusedEdit.code).toBe("FORBIDDEN");
    expect(refusedEdit.message).toContain("add a notes box to each appointment");
    expect(refusedEdit.message).toContain("add a field for the treatment given");

    const [unchanged] = await db.select().from(builds).where(eq(builds.id, queuedBuildId));
    expect(unchanged?.request).toBe("add a weekly calendar color filter");

    const allowedEdit = await callApi(
      app,
      "builds.editQueued",
      { buildId: queuedBuildId, request: "add a compact week view toggle" },
      owner.cookie
    );
    expect(allowedEdit.status).toBe(200);
    expect(allowedEdit.data.request).toBe("add a compact week view toggle");

    await deleteProjectRows(db, projectId);
  });

  it("does not update stored project_tiers until a change is built, and projects.discard restores production tier", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await createProject(db, {
      name: "Bakery stock",
      need: "Track flour, butter, and yeast inventory levels",
      tenantId: owner.tenantId,
      dataDir,
    });

    const prodCommit = commitSha("3");
    await transition(db, project.id, ["draft"], {
      status: "live",
      spec: "## What it does\n- Track bakery ingredient stock levels.",
      productionCommit: prodCommit,
      stagingCommit: prodCommit,
    });
    await db.insert(builds).values({
      projectId: project.id,
      kind: "initial",
      request: "## What it does\n- Track bakery ingredient stock levels.",
      status: "passed",
      commit: prodCommit,
      version: 1,
      release: "promoted",
    });

    const initialTier = await callApi(app, "projects.tier", { id: project.id }, owner.cookie);
    expect(initialTier.status).toBe(200);
    expect(initialTier.data.tier).toBe("build");
    expect(typeof initialTier.data.updatedAt).toBe("string");

    // Requesting a guardrails change must NOT prematurely mutate stored project_tiers.
    const requested = await callApi(
      app,
      "projects.requestChange",
      { id: project.id, request: "Keep customer phone numbers and delivery addresses" },
      owner.cookie
    );
    expect(requested.status).toBe(200);
    expect(requested.data.guardrailsNotice).toMatch(/Guardrails/i);
    const changeBuildId = requested.data.build.id as number;

    const [rowBeforeBuild] = await db
      .select()
      .from(projectTiers)
      .where(eq(projectTiers.projectId, project.id));
    expect(rowBeforeBuild?.tier).toBe("build");

    // Once the change finishes building onto staging, stored tier rises to guardrails.
    const stagingCommit = commitSha("4");
    await db
      .update(builds)
      .set({
        status: "passed",
        commit: stagingCommit,
        baseCommit: prodCommit,
        version: 2,
        finishedAt: new Date(),
      })
      .where(eq(builds.id, changeBuildId));
    await db
      .update(projects)
      .set({ status: "live", stagingCommit })
      .where(eq(projects.id, project.id));

    const builtTier = await recomputeProjectTierWithBuilds(db, project.id, {
      dataDir,
      tenantId: owner.tenantId,
    });
    expect(builtTier.tier).toBe("guardrails");
    expect(builtTier.causes.some((cause) => cause.ruleId === "data.customer_contacts")).toBe(true);

    const tierAfterBuild = await callApi(app, "projects.tier", { id: project.id }, owner.cookie);
    expect(tierAfterBuild.status).toBe(200);
    expect(tierAfterBuild.data.tier).toBe("guardrails");

    // Discarding staging returns the stored tier to what production runs ("build").
    const discarded = await callApi(app, "projects.discard", { id: project.id }, owner.cookie);
    expect(discarded.status).toBe(200);

    const tierAfterDiscard = await callApi(app, "projects.tier", { id: project.id }, owner.cookie);
    expect(tierAfterDiscard.status).toBe(200);
    expect(tierAfterDiscard.data.tier).toBe("build");
    expect(tierAfterDiscard.data.causes).toEqual([]);

    const sources = await readReviewSources(dataDir);
    const transitions = sources.tiers.filter((entry) => entry.projectId === project.id);
    expect(
      transitions.some((entry) => entry.fromTier === "build" && entry.toTier === "guardrails")
    ).toBe(true);
    expect(
      transitions.some((entry) => entry.fromTier === "guardrails" && entry.toTier === "build")
    ).toBe(true);

    await deleteProjectRows(db, project.id);
  });

  it("ignores failed changes when evaluating subsequent change requests", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await createProject(db, {
      name: "Salon calendar",
      need: "Let clients book appointments",
      tenantId: owner.tenantId,
      dataDir,
    });

    const prodCommit = commitSha("5");
    await transition(db, project.id, ["draft"], {
      status: "live",
      spec: "## What it does\n- Let clients book appointments.",
      productionCommit: prodCommit,
      stagingCommit: prodCommit,
    });
    await db.insert(builds).values({
      projectId: project.id,
      kind: "change",
      request: "add a notes box to each appointment",
      status: "failed",
    });

    const allowed = await callApi(
      app,
      "projects.requestChange",
      { id: project.id, request: "add a field for the treatment given" },
      owner.cookie
    );
    expect(allowed.status).toBe(200);

    await deleteProjectRows(db, project.id);
  });
});
