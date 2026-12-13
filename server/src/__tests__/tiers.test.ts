import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import { adminActions, files, projectTiers } from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import { createProject, deleteProjectRows, transition } from "../services/projects.ts";
import { readReviewSources } from "../services/review.ts";
import { aSignedInAdmin, aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const dataDir = mkdtempSync(join(tmpdir(), "schmeide-tiers-test-"));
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

beforeEach(() => {
  start.mockClear();
  stored.get.mockReset();
});

describe("project tier classification API and approval gate", () => {
  it("classifies a cant_build plan item, refuses approveSpec with reason and alternative, and allows approval once removed", async () => {
    const owner = await aSignedInPerson(app, deps);
    const created = await callApi(app, "projects.create", { name: "Bakery orders" }, owner.cookie);
    expect(created.status).toBe(200);
    const projectId = created.data.id as number;

    const harmless = await callApi(
      app,
      "interview.addItem",
      {
        id: projectId,
        section: "keeps",
        text: "Customer phone numbers and delivery addresses",
      },
      owner.cookie
    );
    expect(harmless.status).toBe(200);

    const guardrailsTier = await callApi(app, "projects.tier", { id: projectId }, owner.cookie);
    expect(guardrailsTier.status).toBe(200);
    expect(guardrailsTier.data.tier).toBe("guardrails");
    expect(typeof guardrailsTier.data.updatedAt).toBe("string");
    expect(Number.isNaN(Date.parse(guardrailsTier.data.updatedAt))).toBe(false);

    const blockedItem = await callApi(
      app,
      "interview.addItem",
      {
        id: projectId,
        section: "keeps",
        text: "Store clinical medical records and patient diagnoses",
      },
      owner.cookie
    );
    expect(blockedItem.status).toBe(200);
    const blockedItemId = blockedItem.data.id as number;

    const projectDetails = await callApi(app, "projects.get", { id: projectId }, owner.cookie);
    expect(projectDetails.status).toBe(200);
    expect(projectDetails.data.tier.tier).toBe("cant_build");
    expect(projectDetails.data.tier.causes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: "data.clinical_records",
          tier: "cant_build",
          planItemId: blockedItemId,
        }),
      ])
    );

    await transition(db, projectId, ["draft"], {
      status: "spec_ready",
      spec: "## Features\n- Store clinical medical records and patient diagnoses",
    });

    const refused = await callApi(app, "projects.approveSpec", { id: projectId }, owner.cookie);
    expect(refused.code).toBe("FORBIDDEN");
    expect(refused.message).toMatch(/clinical|medical/i);
    expect(refused.message).toMatch(/instead|appointment|scheduler/i);
    expect(start).not.toHaveBeenCalled();

    // Removing the offending item returns the project to guardrails and clears the block.
    const removed = await callApi(
      app,
      "interview.removeItem",
      { id: projectId, itemId: blockedItemId },
      owner.cookie
    );
    expect(removed.status).toBe(200);

    const lowered = await callApi(app, "projects.tier", { id: projectId }, owner.cookie);
    expect(lowered.status).toBe(200);
    expect(lowered.data.tier).toBe("guardrails");

    await transition(db, projectId, ["draft"], {
      status: "spec_ready",
      spec: "## Features\n- Keep customer phone numbers and delivery addresses",
    });

    const approved = await callApi(app, "projects.approveSpec", { id: projectId }, owner.cookie);
    expect(approved.status).toBe(200);
    expect(start).toHaveBeenCalledTimes(1);

    const sources = await readReviewSources(dataDir);
    expect(sources.tiers.some((entry) => entry.projectId === projectId)).toBe(true);
    expect(
      sources.requests.some((entry) => entry.projectId === projectId && entry.outcome === "refused")
    ).toBe(true);

    await deleteProjectRows(db, projectId);
    const remaining = await db
      .select()
      .from(projectTiers)
      .where(eq(projectTiers.projectId, projectId));
    expect(remaining).toEqual([]);
  });

  it("classifies uploaded spreadsheet column headers via files.read without row contents", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await createProject(db, { name: "Sheet import", tenantId: owner.tenantId });
    const [csvFile] = await db
      .insert(files)
      .values({
        projectId: project.id,
        owner: "mine",
        purpose: "reference",
        type: "csv",
        size: 64,
        originalName: "members.csv",
        displayName: "members.csv",
      })
      .returning();

    stored.get.mockResolvedValueOnce(
      Buffer.from("name,ssn,passport_number\nAda,000-00-0000,X123\n")
    );

    const readResult = await callApi(
      app,
      "files.read",
      { id: project.id, fileId: csvFile.id },
      owner.cookie
    );
    expect(readResult.status).toBe(200);

    const tierAfterRead = await callApi(app, "projects.tier", { id: project.id }, owner.cookie);
    expect(tierAfterRead.status).toBe(200);
    expect(tierAfterRead.data.tier).toBe("cant_build");
    expect(tierAfterRead.data.causes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: "data.government_ids_and_biometrics",
          source: "spreadsheet_column",
          matchedText: "ssn",
        }),
      ])
    );

    await deleteProjectRows(db, project.id);
  });

  it("lets an admin override a project tier with a reason and records an audit row", async () => {
    const owner = await aSignedInPerson(app, deps);
    const admin = await aSignedInAdmin(app, deps);
    const project = await createProject(db, { name: "Menu board", tenantId: owner.tenantId });

    const overridden = await callApi(
      app,
      "admin.projects.setTier",
      {
        projectId: project.id,
        tier: "guardrails",
        reason: "Owner confirmed private customer notes will be added",
      },
      admin.cookie
    );
    expect(overridden.status).toBe(200);
    expect(overridden.data.tier).toBe("guardrails");
    expect(overridden.data.overrideReason).toBe(
      "Owner confirmed private customer notes will be added"
    );
    expect(typeof overridden.data.updatedAt).toBe("string");
    expect(Number.isNaN(Date.parse(overridden.data.updatedAt))).toBe(false);

    const actions = await db
      .select()
      .from(adminActions)
      .where(
        and(
          eq(adminActions.action, "project.setTier"),
          eq(adminActions.targetTenantId, owner.tenantId)
        )
      );
    expect(actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          adminLabel: admin.email,
          detail: expect.stringContaining("guardrails"),
        }),
      ])
    );

    await deleteProjectRows(db, project.id);
  });
});
