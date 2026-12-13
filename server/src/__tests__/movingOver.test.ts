import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import { builds, projectMovingOver } from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import { createProject, deleteProjectRows, transition } from "../services/projects.ts";
import { aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const deps: AppContext = {
  db,
  workflows: { start: vi.fn(async () => ({}) as never), getHandle: vi.fn() as never },
  taskQueue: "test",
  interviewer: vi.fn(),
  siteFetcher: vi.fn(),
  websiteReader: vi.fn(),
  files: { put: vi.fn(), get: vi.fn(), remove: vi.fn(), removeProject: vi.fn() },
  reader: vi.fn(),
  resources: {} as never,
  auth: testAuth(db),
  providers: [],
};
const app = buildApp(deps);
afterAll(() => app.close());

const makeLiveProject = async (
  tenantId: number,
  options: { readonly replacing?: readonly string[] } = {}
) => {
  const project = await createProject(db, {
    name: `App ${randomUUID().slice(0, 6)}`,
    tenantId,
    ...(options.replacing
      ? { today: { uses: [...options.replacing], fix: "Too slow and cluttered." } }
      : { need: "Track daily bookings." }),
  });
  await db.insert(builds).values({
    projectId: project.id,
    kind: "initial",
    request: "",
    status: "passed",
    finishedAt: new Date(),
  });
  return transition(db, project.id, ["draft"], {
    status: "live",
    previewUrl: `https://${project.slug}.apps.example`,
  });
};

describe("moving over checklist API", () => {
  it("shows all six steps for a project replacing something, tracks done/skipped/pending, and supports dismiss/restore", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await makeLiveProject(owner.tenantId, { replacing: ["A product I pay for"] });

    const initial = await callApi(app, "projects.movingOver", { id: project.id }, owner.cookie);
    expect(initial.status).toBe(200);
    expect(initial.data).toMatchObject({
      applicableSteps: [
        "try_app",
        "import_data",
        "choose_users",
        "run_alongside",
        "switch_over",
        "connect_domain",
      ],
      replaces: ["A product I pay for"],
      completedCount: 0,
      totalCount: 6,
      status: "just_built",
      dismissed: false,
    });

    const tried = await callApi(
      app,
      "projects.setMovingOverStep",
      { id: project.id, step: "try_app", status: "done" },
      owner.cookie
    );
    expect(tried.status).toBe(200);
    expect(tried.data).toMatchObject({ completedCount: 1, totalCount: 6, status: "part_done" });

    const skipped = await callApi(
      app,
      "projects.setMovingOverStep",
      { id: project.id, step: "import_data", status: "skipped" },
      owner.cookie
    );
    expect(skipped.data).toMatchObject({ completedCount: 2, totalCount: 6, status: "part_done" });

    const reopened = await callApi(
      app,
      "projects.setMovingOverStep",
      { id: project.id, step: "try_app", status: "pending" },
      owner.cookie
    );
    expect(reopened.data).toMatchObject({ completedCount: 1, totalCount: 6, status: "part_done" });

    const dismissed = await callApi(
      app,
      "projects.setMovingOverDismissed",
      { id: project.id, dismissed: true },
      owner.cookie
    );
    expect(dismissed.data).toMatchObject({
      completedCount: 1,
      totalCount: 6,
      status: "dismissed",
      dismissed: true,
    });

    const restored = await callApi(
      app,
      "projects.setMovingOverDismissed",
      { id: project.id, dismissed: false },
      owner.cookie
    );
    expect(restored.data).toMatchObject({
      completedCount: 1,
      totalCount: 6,
      status: "part_done",
      dismissed: false,
    });
  });

  it("shows only three steps for a project started from a new idea and rejects inapplicable steps", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await makeLiveProject(owner.tenantId);

    const initial = await callApi(app, "projects.movingOver", { id: project.id }, owner.cookie);
    expect(initial.data).toMatchObject({
      applicableSteps: ["try_app", "choose_users", "connect_domain"],
      replaces: [],
      completedCount: 0,
      totalCount: 3,
      status: "just_built",
    });

    const invalid = await callApi(
      app,
      "projects.setMovingOverStep",
      { id: project.id, step: "import_data", status: "done" },
      owner.cookie
    );
    expect(invalid.code).toBe("BAD_REQUEST");

    for (const [step, status] of [
      ["try_app", "done"],
      ["choose_users", "done"],
      ["connect_domain", "skipped"],
    ] as const) {
      await callApi(
        app,
        "projects.setMovingOverStep",
        { id: project.id, step, status },
        owner.cookie
      );
    }

    const finished = await callApi(app, "projects.movingOver", { id: project.id }, owner.cookie);
    expect(finished.data).toMatchObject({
      completedCount: 3,
      totalCount: 3,
      status: "all_done",
      dismissed: false,
    });
  });

  it("includes moving-over summary on built apps in projects.list and omits it on unbuilt apps", async () => {
    const owner = await aSignedInPerson(app, deps);
    const built = await makeLiveProject(owner.tenantId, { replacing: ["A spreadsheet"] });
    const unbuilt = await createProject(db, {
      name: `Draft ${randomUUID().slice(0, 6)}`,
      need: "Draft app",
      tenantId: owner.tenantId,
    });

    await callApi(
      app,
      "projects.setMovingOverStep",
      { id: built.id, step: "try_app", status: "done" },
      owner.cookie
    );

    const listed = await callApi(app, "projects.list", undefined, owner.cookie);
    expect(listed.status).toBe(200);
    const rows = listed.data as readonly { readonly id: number; readonly movingOver: unknown }[];
    expect(rows.find((row) => row.id === built.id)?.movingOver).toEqual({
      completedCount: 1,
      totalCount: 6,
      status: "part_done",
      dismissed: false,
    });
    expect(rows.find((row) => row.id === unbuilt.id)?.movingOver).toBeNull();
  });

  it("enforces business scoping and removes checklist rows when a project is deleted", async () => {
    const owner = await aSignedInPerson(app, deps);
    const stranger = await aSignedInPerson(app, deps, { name: "Mallory" });
    const project = await makeLiveProject(owner.tenantId);

    await callApi(
      app,
      "projects.setMovingOverStep",
      { id: project.id, step: "try_app", status: "done" },
      owner.cookie
    );

    expect(
      (await callApi(app, "projects.movingOver", { id: project.id }, stranger.cookie)).code
    ).toBe("NOT_FOUND");
    expect(
      (
        await callApi(
          app,
          "projects.setMovingOverStep",
          { id: project.id, step: "try_app", status: "skipped" },
          stranger.cookie
        )
      ).code
    ).toBe("NOT_FOUND");
    expect(
      (
        await callApi(
          app,
          "projects.setMovingOverDismissed",
          { id: project.id, dismissed: true },
          stranger.cookie
        )
      ).code
    ).toBe("NOT_FOUND");

    await deleteProjectRows(db, project.id);
    expect(
      await db.select().from(projectMovingOver).where(eq(projectMovingOver.projectId, project.id))
    ).toEqual([]);
  });
});
