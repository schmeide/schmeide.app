import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import { agentRuns, projectMockups, projects, usage } from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import {
  getApprovedMockups,
  SCREEN_FAILED_MESSAGE,
  type MockupGenerateInput,
  type MockupGenerator,
} from "../services/mockups.ts";
import { createProject, deleteProjectRows, transition } from "../services/projects.ts";
import { aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const mockupGenerator = vi.fn<MockupGenerator>();
const deps: AppContext = {
  db,
  workflows: { start: vi.fn(async () => ({}) as never), getHandle: vi.fn() as never },
  taskQueue: "test",
  interviewer: vi.fn(),
  mockupGenerator,
  designTeam: true,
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

beforeEach(() => {
  mockupGenerator.mockReset();
});

const safeScreenHtml = (title: string, body = "Sample rows") =>
  `<!doctype html><html lang="en"><head><style>:root{--bg:#fff;}</style></head><body><main><h1>${title}</h1><p>${body}</p></main></body></html>`;

const aSpecReadyProject = async (tenantId: number) => {
  const project = await createProject(db, {
    name: `Invoices ${randomUUID().slice(0, 6)}`,
    need: "Track unpaid invoices on my phone.",
    tenantId,
  });
  return transition(db, project.id, ["draft"], {
    status: "spec_ready",
    spec: [
      "## Screens",
      "- Home — shows unpaid invoice total and New invoice button",
      "- Invoices — list of all invoices with status filters",
      "- Client details — contact details and invoice history",
      "",
      "## What it does",
      "- Create an invoice for a client",
      "- Mark invoices as paid",
    ].join("\n"),
  });
};

describe("mockups router", () => {
  it("returns empty state before drawing, generates screens with usage, corrects one screen, and approves", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await aSpecReadyProject(owner.tenantId);

    const initial = await callApi(app, "mockups.get", { id: project.id }, owner.cookie);
    expect(initial.status).toBe(200);
    expect(initial.data).toEqual({
      state: "empty",
      outOfDate: false,
      approvedAt: null,
      screens: [],
    });

    mockupGenerator.mockImplementation(async (input: MockupGenerateInput) => ({
      html: safeScreenHtml(input.target.name, `Sample for ${input.target.name}`),
      usage: {
        run: { projectId: input.projectId, buildId: null, runKind: "mockup", durationMs: 1200 },
        models: [
          {
            projectId: input.projectId,
            buildId: null,
            runKind: "mockup",
            model: "claude-sonnet-4-6",
            inputTokens: 300,
            outputTokens: 500,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            costUsd: 0.01,
          },
        ],
      },
    }));

    const generated = await callApi(app, "mockups.generate", { id: project.id }, owner.cookie);
    expect(generated.status).toBe(200);
    expect(generated.data.state).toBe("ready");
    expect(generated.data.outOfDate).toBe(false);
    expect(generated.data.approvedAt).toBeNull();
    expect(generated.data.screens).toHaveLength(3);
    expect(generated.data.screens.map((s: { id: string }) => s.id)).toEqual([
      "home",
      "invoices",
      "client-details",
    ]);

    const runs = await db.select().from(agentRuns).where(eq(agentRuns.projectId, project.id));
    expect(runs.filter((r) => r.runKind === "mockup")).toHaveLength(3);
    const usageRows = await db.select().from(usage).where(eq(usage.projectId, project.id));
    expect(usageRows.filter((u) => u.runKind === "mockup")).toHaveLength(3);

    // Correct only the "invoices" screen.
    mockupGenerator.mockClear();
    mockupGenerator.mockResolvedValueOnce({
      html: safeScreenHtml("Invoices", "Updated with search bar on top"),
      usage: null,
    });

    const corrected = await callApi(
      app,
      "mockups.correct",
      { id: project.id, screenId: "invoices", correction: "Put a search bar at the top" },
      owner.cookie
    );
    expect(corrected.status).toBe(200);
    expect(mockupGenerator).toHaveBeenCalledTimes(1);
    expect(mockupGenerator.mock.calls[0][0].target.id).toBe("invoices");
    expect(mockupGenerator.mock.calls[0][0].correction).toBe("Put a search bar at the top");
    expect(corrected.data.screens[1].layoutNote).toContain("Put a search bar at the top");
    expect(corrected.data.screens[1].html).toContain("Updated with search bar on top");
    expect(corrected.data.screens[0].html).toContain("Sample for Home");

    // Approve the mockups.
    const approved = await callApi(app, "mockups.approve", { id: project.id }, owner.cookie);
    expect(approved.status).toBe(200);
    expect(approved.data.state).toBe("approved");
    expect(approved.data.outOfDate).toBe(false);
    expect(typeof approved.data.approvedAt).toBe("string");
    expect(Number.isNaN(Date.parse(approved.data.approvedAt))).toBe(false);

    const readyForBuild = await getApprovedMockups(db, project.id);
    expect(readyForBuild).toHaveLength(3);
    expect(readyForBuild.map((s) => s.id)).toEqual(["home", "invoices", "client-details"]);
  });

  it("isolates individual screen failures (unsafe HTML or error) without failing other screens", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await aSpecReadyProject(owner.tenantId);

    mockupGenerator.mockImplementation(async (input) => {
      if (input.target.id === "home") {
        return {
          html: "<html><body><script>alert(1)</script></body></html>",
          usage: null,
        };
      }
      if (input.target.id === "invoices") {
        throw new Error("model timeout");
      }
      return { html: safeScreenHtml(input.target.name), usage: null };
    });

    const generated = await callApi(app, "mockups.generate", { id: project.id }, owner.cookie);
    expect(generated.status).toBe(200);
    expect(generated.data.screens).toEqual([
      expect.objectContaining({
        id: "home",
        status: "failed",
        html: null,
        error: SCREEN_FAILED_MESSAGE,
      }),
      expect.objectContaining({
        id: "invoices",
        status: "failed",
        html: null,
        error: SCREEN_FAILED_MESSAGE,
      }),
      expect.objectContaining({
        id: "client-details",
        status: "ready",
        error: null,
      }),
    ]);

    // Still approvable because at least one screen is ready; build receives only the ready screen.
    const approved = await callApi(app, "mockups.approve", { id: project.id }, owner.cookie);
    expect(approved.status).toBe(200);
    const readyForBuild = await getApprovedMockups(db, project.id);
    expect(readyForBuild.map((s) => s.id)).toEqual(["client-details"]);
  });

  it("marks mockups out of date when the spec or chosen look changes, and refuses approving stale mockups", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await aSpecReadyProject(owner.tenantId);

    mockupGenerator.mockImplementation(async (input) => ({
      html: safeScreenHtml(input.target.name),
      usage: null,
    }));

    await callApi(app, "mockups.generate", { id: project.id }, owner.cookie);

    // Changing the chosen look marks mockups out of date.
    const picked = await callApi(
      app,
      "design.pick",
      { id: project.id, style: "bold" },
      owner.cookie
    );
    expect(picked.status).toBe(200);

    const afterLookChange = await callApi(app, "mockups.get", { id: project.id }, owner.cookie);
    expect(afterLookChange.data.state).toBe("out_of_date");
    expect(afterLookChange.data.outOfDate).toBe(true);

    const staleApprove = await callApi(app, "mockups.approve", { id: project.id }, owner.cookie);
    expect(staleApprove.code).toBe("CONFLICT");

    // Redrawing updates the hash so mockups are fresh and approvable again.
    await callApi(app, "mockups.generate", { id: project.id }, owner.cookie);
    const approved = await callApi(app, "mockups.approve", { id: project.id }, owner.cookie);
    expect(approved.status).toBe(200);

    // Editing the spec marks approved mockups out of date and stops them from feeding the build.
    await db
      .update(projects)
      .set({ spec: `${project.spec}\n- Add tax calculation` })
      .where(eq(projects.id, project.id));

    const afterSpecChange = await callApi(app, "mockups.get", { id: project.id }, owner.cookie);
    expect(afterSpecChange.data.state).toBe("out_of_date");
    expect(afterSpecChange.data.outOfDate).toBe(true);
    expect(await getApprovedMockups(db, project.id)).toEqual([]);
  });

  it("refuses approving when every screen failed, and removes mockup rows on project deletion", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await aSpecReadyProject(owner.tenantId);

    mockupGenerator.mockResolvedValue({
      html: '<html><body><img src="https://evil.example.net/x.png" /></body></html>',
      usage: null,
    });

    await callApi(app, "mockups.generate", { id: project.id }, owner.cookie);
    const approveRes = await callApi(app, "mockups.approve", { id: project.id }, owner.cookie);
    expect(approveRes.code).toBe("CONFLICT");

    await deleteProjectRows(db, project.id);
    const remaining = await db
      .select()
      .from(projectMockups)
      .where(eq(projectMockups.projectId, project.id));
    expect(remaining).toEqual([]);
  });
});
