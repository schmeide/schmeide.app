import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import {
  agentRuns,
  builds,
  buildSummaries,
  planItems,
  projectQuestions,
  readBacks,
  usage,
} from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import type { Asker, AskPromptInput } from "../services/ask.ts";
import { AskUnavailableError } from "../services/errors.ts";
import { createProject, deleteProjectRows, transition } from "../services/projects.ts";
import { aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const asker = vi.fn<Asker>();
const deps: AppContext = {
  db,
  workflows: { start: vi.fn(async () => ({}) as never), getHandle: vi.fn() as never },
  taskQueue: "test",
  interviewer: vi.fn(),
  asker,
  askDailyLimit: 2,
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
  asker.mockReset();
});

const aProjectWithSpec = async (tenantId: number) => {
  const project = await createProject(db, {
    name: `Contacts ${randomUUID().slice(0, 6)}`,
    need: "Keep customer phone numbers and emails handy.",
    tenantId,
  });
  return transition(db, project.id, ["draft"], {
    status: "live",
    spec: "## Screens\n- Contact list\n- Contact details\n\n## What it does\n- Add a contact with a name, phone number, and email\n- Search contacts by name",
    productionCommit: "1111111111111111111111111111111111111111",
    stagingCommit: "2222222222222222222222222222222222222222",
  });
};

describe("ask router", () => {
  it("lists empty questions with spec-derived examples and stores answers newest first", async () => {
    const owner = await aSignedInPerson(app, deps);
    const member = await aSignedInPerson(app, deps, { name: "Sam Member", joins: owner.tenantId });
    const project = await aProjectWithSpec(owner.tenantId);

    await db.insert(planItems).values({
      projectId: project.id,
      section: "rules",
      text: "Every contact must have a name",
      source: "you",
      phase: "day_one",
    });
    await db.insert(readBacks).values({
      projectId: project.id,
      business: [{ text: "You track client contact details.", ask: "Who uses this?" }],
      steps: [{ text: "Open Contact list and search.", ask: "How do you look up a client?" }],
    });
    const [b1, b2] = await db
      .insert(builds)
      .values([
        {
          projectId: project.id,
          kind: "initial",
          request: "",
          status: "passed",
          commit: "1111111111111111111111111111111111111111",
          version: 1,
        },
        {
          projectId: project.id,
          kind: "change",
          request: "Add delete confirmation",
          status: "passed",
          commit: "2222222222222222222222222222222222222222",
          version: 2,
        },
      ])
      .returning();
    await db.insert(buildSummaries).values([
      { buildId: b1.id, throughEventId: 1, final: true, text: "Built the contact list." },
      { buildId: b2.id, throughEventId: 2, final: true, text: "Added confirmation before delete." },
    ]);

    const initial = await callApi(app, "ask.list", { id: project.id }, owner.cookie);
    expect(initial.status).toBe(200);
    expect(initial.data.questions).toEqual([]);
    expect(initial.data.examples.length).toBeGreaterThanOrEqual(3);
    expect(initial.data.dailyLimit).toBe(2);
    expect(initial.data.usedToday).toBe(0);

    asker.mockResolvedValueOnce({
      result: {
        answer: "Open the Contact list and click Add contact.",
        couldAnswer: true,
        suggestedChange: null,
      },
      usage: {
        run: { projectId: project.id, buildId: null, runKind: "ask", durationMs: 900 },
        models: [
          {
            projectId: project.id,
            buildId: null,
            runKind: "ask",
            model: "claude-sonnet-4-6",
            inputTokens: 500,
            outputTokens: 60,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            costUsd: 0.003,
          },
        ],
      },
    });

    const first = await callApi(
      app,
      "ask.question",
      { id: project.id, text: "How do I add a contact?" },
      owner.cookie
    );
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({
      projectId: project.id,
      question: "How do I add a contact?",
      answer: "Open the Contact list and click Add contact.",
      couldAnswer: true,
      suggestedChange: null,
    });

    const received: AskPromptInput = asker.mock.calls[0][0];
    expect(received.liveVersion).toBe(1);
    expect(received.workingVersion).toBe(2);
    expect(received.planItems).toEqual([
      expect.objectContaining({ section: "rules", text: "Every contact must have a name" }),
    ]);
    expect(received.readBack?.business[0].text).toContain("client contact details");
    expect(received.history).toEqual([
      expect.objectContaining({ version: 1, summary: "Built the contact list." }),
      expect.objectContaining({ version: 2, summary: "Added confirmation before delete." }),
    ]);

    // Usage is recorded under kind "ask" in DB, and excluded from customer usage on projects.get.
    const usageRows = await db.select().from(usage).where(eq(usage.projectId, project.id));
    expect(usageRows).toEqual([expect.objectContaining({ runKind: "ask", costUsd: 0.003 })]);
    const runRows = await db.select().from(agentRuns).where(eq(agentRuns.projectId, project.id));
    expect(runRows).toEqual([expect.objectContaining({ runKind: "ask", durationMs: 900 })]);
    const got = await callApi(app, "projects.get", { id: project.id }, owner.cookie);
    expect(got.data.usage.costUsd).toBe(0);

    // Business member can also ask; daily limit (2) is shared across the business.
    asker.mockResolvedValueOnce({
      result: {
        answer: "Your app does not import spreadsheets yet.",
        couldAnswer: true,
        suggestedChange: "Add a way to import contacts from a spreadsheet.",
      },
      usage: null,
    });
    const second = await callApi(
      app,
      "ask.question",
      { id: project.id, text: "Can it import spreadsheets?" },
      member.cookie
    );
    expect(second.status).toBe(200);
    expect(second.data.suggestedChange).toBe("Add a way to import contacts from a spreadsheet.");

    const listed = await callApi(app, "ask.list", { id: project.id }, owner.cookie);
    expect(listed.data.usedToday).toBe(2);
    expect(listed.data.questions.map((q: { id: number }) => q.id)).toEqual([
      second.data.id,
      first.data.id,
    ]);

    // Third question hits the per-business daily cap.
    const limited = await callApi(
      app,
      "ask.question",
      { id: project.id, text: "One more question?" },
      owner.cookie
    );
    expect(limited.code).toBe("TOO_MANY_REQUESTS");
    expect(limited.message).toContain("limit of 2 questions");
  });

  it("refuses projects without a spec and maps assistant failures to SERVICE_UNAVAILABLE", async () => {
    const owner = await aSignedInPerson(app, deps);
    const noSpec = await createProject(db, { name: "Draft", tenantId: owner.tenantId });
    const refused = await callApi(
      app,
      "ask.question",
      { id: noSpec.id, text: "How does it work?" },
      owner.cookie
    );
    expect(refused.code).toBe("CONFLICT");

    const withSpec = await aProjectWithSpec(owner.tenantId);
    asker.mockRejectedValueOnce(new AskUnavailableError("Model timed out"));
    const failed = await callApi(
      app,
      "ask.question",
      { id: withSpec.id, text: "How does search work?" },
      owner.cookie
    );
    expect(failed.code).toBe("SERVICE_UNAVAILABLE");
    expect(
      await db.select().from(projectQuestions).where(eq(projectQuestions.projectId, withSpec.id))
    ).toEqual([]);
  });

  it("removes stored questions when the project is deleted", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await aProjectWithSpec(owner.tenantId);
    asker.mockResolvedValueOnce({
      result: { answer: "Use the search box.", couldAnswer: true, suggestedChange: null },
      usage: null,
    });
    const asked = await callApi(
      app,
      "ask.question",
      { id: project.id, text: "How do I search?" },
      owner.cookie
    );
    expect(asked.status).toBe(200);

    await deleteProjectRows(db, project.id);
    expect(
      await db.select().from(projectQuestions).where(eq(projectQuestions.projectId, project.id))
    ).toEqual([]);
  });
});
