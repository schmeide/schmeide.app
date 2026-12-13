import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import {
  builds,
  files,
  interviewQuestions,
  planItems,
  projectConfirmations,
} from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import { HEADS_UP_RULE_VERSION } from "../services/headsUpRules.ts";
import { createProject, deleteProjectRows, transition } from "../services/projects.ts";
import { readReviewSources } from "../services/review.ts";
import { aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
const dataDir = mkdtempSync(join(tmpdir(), "schmeide-heads-ups-test-"));

const start = vi.fn(async () => ({}) as never);
const interviewer = vi.fn();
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
  interviewer,
  siteFetcher: vi.fn(),
  websiteReader: vi.fn(),
  files: stored,
  reader: vi.fn(),
  resources: {} as never,
  auth: testAuth(db),
  providers: [],
};
const app = buildApp(deps);

afterAll(async () => {
  await app.close();
  await db.$client.end();
  rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  start.mockClear();
  interviewer.mockReset();
});

const commitSha = (digit: string) => digit.repeat(40);

describe("legal and compliance heads-ups and confirmations (#80)", () => {
  it("refuses cant_build interview answers, notes, and plan items before storage and records them in review", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await createProject(db, { name: "Shop helper", tenantId: owner.tenantId });

    const [question] = await db
      .insert(interviewQuestions)
      .values({
        projectId: project.id,
        text: "What should the app do?",
        kind: "text",
      })
      .returning();

    // 1. cant_build interview answer is refused before calling interviewer or saving.
    const refusedAnswer = await callApi(
      app,
      "interview.answer",
      {
        id: project.id,
        questionId: question.id,
        answer: { type: "text", value: "Make an exact copy of someone else's website" },
      },
      owner.cookie
    );
    expect(refusedAnswer.code).toBe("FORBIDDEN");
    expect(refusedAnswer.message).toMatch(/exact copy|clone/i);
    expect(refusedAnswer.message).toMatch(/what you like about how it works/i);
    expect(interviewer).not.toHaveBeenCalled();

    const [stillUnanswered] = await db
      .select()
      .from(interviewQuestions)
      .where(eq(interviewQuestions.id, question.id));
    expect(stillUnanswered?.answer).toBeNull();

    // 2. cant_build note is refused before saving.
    const refusedNote = await callApi(
      app,
      "interview.addNote",
      { id: project.id, text: "Scrape competitor websites and harvest emails from directories" },
      owner.cookie
    );
    expect(refusedNote.code).toBe("FORBIDDEN");
    expect(refusedNote.message).toMatch(/Upload a file of your own records/i);
    expect(interviewer).not.toHaveBeenCalled();

    // 3. cant_build plan item is refused before saving.
    const refusedItem = await callApi(
      app,
      "interview.addItem",
      {
        id: project.id,
        section: "keeps",
        text: "Store customer credit card numbers and CVV codes",
      },
      owner.cookie
    );
    expect(refusedItem.code).toBe("FORBIDDEN");
    expect(refusedItem.message).toMatch(/payment provider/i);

    const savedItems = await db.select().from(planItems).where(eq(planItems.projectId, project.id));
    expect(savedItems).toEqual([]);

    // 4. Harmless plan item succeeds, then updating it to a cant_build phrase is refused.
    const okItem = await callApi(
      app,
      "interview.addItem",
      { id: project.id, section: "does", text: "Track daily pastry orders" },
      owner.cookie
    );
    expect(okItem.status).toBe(200);
    const itemId = okItem.data.id as number;

    const refusedUpdate = await callApi(
      app,
      "interview.updateItem",
      {
        id: project.id,
        itemId,
        text: "Pretend to be another business and bypass paywall checks",
      },
      owner.cookie
    );
    expect(refusedUpdate.code).toBe("FORBIDDEN");
    expect(refusedUpdate.message).toMatch(/own business name/i);

    const [unchangedItem] = await db.select().from(planItems).where(eq(planItems.id, itemId));
    expect(unchangedItem?.text).toBe("Track daily pastry orders");

    // 5. All refusals were recorded in the operator review queue.
    const sources = await readReviewSources(dataDir);
    const flagged = sources.requests.filter((entry) => entry.projectId === project.id);
    expect(flagged.map((entry) => entry.rule)).toEqual(
      expect.arrayContaining([
        "cant_build.exact_copy",
        "cant_build.scrape_without_permission",
        "cant_build.stored_card_numbers",
        "cant_build.impersonation_or_bypass",
      ])
    );
    for (const entry of flagged) {
      expect(entry.outcome).toBe("refused");
      expect(entry.tenantId).toBe(owner.tenantId);
    }

    await deleteProjectRows(db, project.id);
  });

  it("refuses cant_build change requests and queued edits before queueing and records them in review", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await createProject(db, { name: "Order board", tenantId: owner.tenantId });
    const commit = commitSha("a");
    await transition(db, project.id, ["draft"], {
      status: "live",
      spec: "## What it does\n- Track orders.",
      productionCommit: commit,
      stagingCommit: commit,
    });

    const refusedChange = await callApi(
      app,
      "projects.requestChange",
      { id: project.id, request: "Scrape competitor sites for their customer emails" },
      owner.cookie
    );
    expect(refusedChange.code).toBe("FORBIDDEN");
    expect(refusedChange.message).toMatch(/Upload a file of your own records/i);
    expect(start).not.toHaveBeenCalled();

    const running = await callApi(
      app,
      "projects.requestChange",
      { id: project.id, request: "Add a status filter to the order list" },
      owner.cookie
    );
    expect(running.status).toBe(200);
    expect(start).toHaveBeenCalledTimes(1);

    const queued = await callApi(
      app,
      "projects.requestChange",
      { id: project.id, request: "Add a date column" },
      owner.cookie
    );
    expect(queued.status).toBe(200);
    expect(queued.data.build.status).toBe("queued");
    const queuedBuildId = queued.data.build.id as number;

    const refusedEdit = await callApi(
      app,
      "builds.editQueued",
      { buildId: queuedBuildId, request: "Make an exact copy of someone else's site" },
      owner.cookie
    );
    expect(refusedEdit.code).toBe("FORBIDDEN");
    expect(refusedEdit.message).toMatch(/what you like about how it works/i);

    const [unchangedBuild] = await db.select().from(builds).where(eq(builds.id, queuedBuildId));
    expect(unchangedBuild?.request).toBe("Add a date column");

    const sources = await readReviewSources(dataDir);
    const flagged = sources.requests.filter((entry) => entry.projectId === project.id);
    expect(flagged.map((entry) => entry.rule)).toEqual(
      expect.arrayContaining(["cant_build.scrape_without_permission", "cant_build.exact_copy"])
    );

    await deleteProjectRows(db, project.id);
  });

  it("blocks approveSpec while Checks are unconfirmed, surfaces checks_waiting in needsAttention, records immutable confirmations, and allows approveSpec once confirmed", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await createProject(db, { name: "Bakery portal", tenantId: owner.tenantId });

    // Upload both an in_app logo and an owner='mine' reference screenshot -> 2 Checks.
    await db.insert(files).values([
      {
        projectId: project.id,
        owner: "mine",
        purpose: "in_app",
        type: "png",
        size: 512,
        originalName: "logo.png",
        displayName: "logo.png",
      },
      {
        projectId: project.id,
        owner: "mine",
        purpose: "reference",
        type: "png",
        size: 1024,
        originalName: "old-site.png",
        displayName: "old-site.png",
      },
    ]);

    await transition(db, project.id, ["draft"], {
      status: "spec_ready",
      spec: "## What it does\n- Manage bakery orders like QuickBooks.",
    });

    // projects.headsUps reports both Checks unconfirmed + the Note + canApprove=false.
    const before = await callApi(app, "projects.headsUps", { id: project.id }, owner.cookie);
    expect(before.status).toBe(200);
    expect(before.data.ruleVersion).toBe(HEADS_UP_RULE_VERSION);
    expect(before.data.canApprove).toBe(false);
    expect(before.data.unconfirmedChecks).toHaveLength(2);
    expect(before.data.unconfirmedChecks.map((item: { ruleId: string }) => item.ruleId)).toEqual(
      expect.arrayContaining(["check.own_media_assets", "check.own_site_or_system"])
    );
    expect(
      before.data.headsUps.some(
        (item: { ruleId: string }) => item.ruleId === "note.named_product_model"
      )
    ).toBe(true);

    // projects.needsAttention reports checks_waiting for this spec_ready project.
    const attentionBefore = await callApi(app, "projects.needsAttention", undefined, owner.cookie);
    expect(attentionBefore.status).toBe(200);
    expect(attentionBefore.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "checks_waiting",
          projectId: project.id,
          count: 2,
        }),
      ])
    );

    // approveSpec refuses while Checks remain unconfirmed.
    const refused = await callApi(app, "projects.approveSpec", { id: project.id }, owner.cookie);
    expect(refused.code).toBe("FORBIDDEN");
    expect(refused.message).toContain("I own these or have permission to use them.");
    expect(refused.message).toContain("This is mine, or I have the right to rebuild it.");
    expect(start).not.toHaveBeenCalled();

    // Confirming a Note or unknown rule fails with BAD_REQUEST.
    const badConfirm = await callApi(
      app,
      "projects.confirmCheck",
      { id: project.id, ruleId: "note.named_product_model" },
      owner.cookie
    );
    expect(badConfirm.code).toBe("BAD_REQUEST");

    // Confirm first Check -> records who, ruleId, ruleVersion, exact wording, ISO timestamp.
    const confirmedFirst = await callApi(
      app,
      "projects.confirmCheck",
      { id: project.id, ruleId: "check.own_media_assets" },
      owner.cookie
    );
    expect(confirmedFirst.status).toBe(200);
    expect(confirmedFirst.data.canApprove).toBe(false);
    expect(confirmedFirst.data.unconfirmedChecks).toHaveLength(1);
    expect(confirmedFirst.data.confirmations).toHaveLength(1);
    const firstConfirmation = confirmedFirst.data.confirmations[0];
    expect(firstConfirmation).toMatchObject({
      ruleId: "check.own_media_assets",
      ruleVersion: HEADS_UP_RULE_VERSION,
      wording: "I own these or have permission to use them.",
    });
    expect(typeof firstConfirmation.confirmedBy).toBe("string");
    expect(firstConfirmation.confirmedBy.length).toBeGreaterThan(0);
    expect(typeof firstConfirmation.confirmedAt).toBe("string");
    expect(Number.isNaN(Date.parse(firstConfirmation.confirmedAt))).toBe(false);

    // Repeating confirmCheck is idempotent and keeps the original immutable row.
    const repeated = await callApi(
      app,
      "projects.confirmCheck",
      { id: project.id, ruleId: "check.own_media_assets" },
      owner.cookie
    );
    expect(repeated.status).toBe(200);
    expect(repeated.data.confirmations).toHaveLength(1);
    expect(repeated.data.confirmations[0]).toEqual(firstConfirmation);

    // Still refused until the second Check is confirmed.
    const stillRefused = await callApi(
      app,
      "projects.approveSpec",
      { id: project.id },
      owner.cookie
    );
    expect(stillRefused.code).toBe("FORBIDDEN");
    expect(stillRefused.message).toContain("This is mine, or I have the right to rebuild it.");
    expect(start).not.toHaveBeenCalled();

    // Confirm second Check -> canApprove becomes true, checks_waiting disappears, approveSpec succeeds!
    const confirmedAll = await callApi(
      app,
      "projects.confirmCheck",
      { id: project.id, ruleId: "check.own_site_or_system" },
      owner.cookie
    );
    expect(confirmedAll.status).toBe(200);
    expect(confirmedAll.data.canApprove).toBe(true);
    expect(confirmedAll.data.unconfirmedChecks).toEqual([]);
    expect(confirmedAll.data.confirmations).toHaveLength(2);

    const attentionAfter = await callApi(app, "projects.needsAttention", undefined, owner.cookie);
    expect(attentionAfter.status).toBe(200);
    expect(
      attentionAfter.data.some(
        (item: { kind: string; projectId?: number }) =>
          item.kind === "checks_waiting" && item.projectId === project.id
      )
    ).toBe(false);

    const approved = await callApi(app, "projects.approveSpec", { id: project.id }, owner.cookie);
    expect(approved.status).toBe(200);
    expect(start).toHaveBeenCalledTimes(1);

    // Confirmations remain stored while the project exists and clean up on deleteProjectRows.
    const rowsBeforeDelete = await db
      .select()
      .from(projectConfirmations)
      .where(eq(projectConfirmations.projectId, project.id));
    expect(rowsBeforeDelete).toHaveLength(2);

    await deleteProjectRows(db, project.id);
    const rowsAfterDelete = await db
      .select()
      .from(projectConfirmations)
      .where(eq(projectConfirmations.projectId, project.id));
    expect(rowsAfterDelete).toEqual([]);
  });

  it("checks drafts via projects.checkHeadsUp and enforces cross-tenant isolation", async () => {
    const owner = await aSignedInPerson(app, deps);
    const other = await aSignedInPerson(app, deps, { name: "Mallory" });
    const project = await createProject(db, { name: "Catalog", tenantId: owner.tenantId });

    const draftCheck = await callApi(
      app,
      "projects.checkHeadsUp",
      {
        id: project.id,
        text: "Build something like Shopify and send monthly newsletters",
        source: "interview",
      },
      owner.cookie
    );
    expect(draftCheck.status).toBe(200);
    expect(draftCheck.data.status).toBe("ok");
    expect(draftCheck.data.headsUps.map((item: { ruleId: string }) => item.ruleId)).toEqual(
      expect.arrayContaining(["note.named_product_model", "note.marketing_messages"])
    );

    // Cross-tenant calls return NOT_FOUND and create no confirmation rows.
    for (const [path, input] of [
      ["projects.headsUps", { id: project.id }],
      ["projects.checkHeadsUp", { id: project.id, text: "Hello", source: "change" }],
      ["projects.confirmCheck", { id: project.id, ruleId: "check.own_media_assets" }],
    ] as const) {
      const denied = await callApi(app, path, input, other.cookie);
      expect([path, denied.code]).toEqual([path, "NOT_FOUND"]);
    }

    const rows = await db
      .select()
      .from(projectConfirmations)
      .where(eq(projectConfirmations.projectId, project.id));
    expect(rows).toEqual([]);

    await deleteProjectRows(db, project.id);
  });
});
