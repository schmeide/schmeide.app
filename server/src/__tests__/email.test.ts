import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { emailTemplates } from "../../../data/emails.ts";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import { builds, emailPreferences, sentEmails, users } from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import {
  createFolderMailSender,
  createPlatformEmailService,
  type FolderMailRecord,
  type MailMessage,
  type MailSender,
} from "../services/email.ts";
import { approveSpec, createProject, transition } from "../services/projects.ts";
import { BUILDER_PLUGIN, createActivities, type Config } from "../temporal/activities.ts";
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
  files: {} as never,
  reader: vi.fn(),
  resources: {} as never,
  auth: testAuth(db),
  providers: [],
};
const app = buildApp(deps);
afterAll(() => app.close());

const userIdOf = async (email: string) => {
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  return user.id;
};

describe("account email notification preferences", () => {
  it("returns defaults from data/emails.ts and persists per-person updates", async () => {
    const ada = await aSignedInPerson(app, deps, { name: "Ada Example" });
    const bob = await aSignedInPerson(app, deps, { name: "Bob Example" });

    const initial = await callApi(app, "account.getEmailPreferences", undefined, ada.cookie);
    expect(initial.status).toBe(200);
    const items = initial.data.preferences as readonly {
      readonly id: string;
      readonly enabled: boolean;
      readonly defaultEnabled: boolean;
    }[];
    expect(items.find((item) => item.id === "changeFinished")).toMatchObject({
      enabled: false,
      defaultEnabled: false,
    });
    expect(items.find((item) => item.id === "appReady")).toMatchObject({
      enabled: true,
      defaultEnabled: true,
    });

    const updated = await callApi(
      app,
      "account.setEmailPreferences",
      { preferences: { changeFinished: true, appReady: false } },
      ada.cookie
    );
    expect(updated.status).toBe(200);
    expect(
      (updated.data.preferences as typeof items).find((item) => item.id === "changeFinished")
        ?.enabled
    ).toBe(true);
    expect(
      (updated.data.preferences as typeof items).find((item) => item.id === "appReady")?.enabled
    ).toBe(false);

    // Partial update preserves previous settings and never affects another person.
    const partial = await callApi(
      app,
      "account.setEmailPreferences",
      { preferences: { usage50: false } },
      ada.cookie
    );
    expect(partial.status).toBe(200);
    expect(
      (partial.data.preferences as typeof items).find((item) => item.id === "changeFinished")
        ?.enabled
    ).toBe(true);
    expect(
      (partial.data.preferences as typeof items).find((item) => item.id === "usage50")?.enabled
    ).toBe(false);

    const bobs = await callApi(app, "account.getEmailPreferences", undefined, bob.cookie);
    expect(
      (bobs.data.preferences as typeof items).find((item) => item.id === "changeFinished")?.enabled
    ).toBe(false);
    expect(
      (bobs.data.preferences as typeof items).find((item) => item.id === "appReady")?.enabled
    ).toBe(true);
  });

  it("rejects toggling always-sent emails or unknown keys", async () => {
    const ada = await aSignedInPerson(app, deps);
    for (const key of ["receipt", "signInCode", "paymentFailed", "termsUpdated", "notAnEmail"]) {
      const answer = await callApi(
        app,
        "account.setEmailPreferences",
        { preferences: { [key]: false } },
        ada.cookie
      );
      expect(answer.code).toBe("BAD_REQUEST");
    }
  });

  it("removes stored email preferences when the person deletes their account", async () => {
    const ada = await aSignedInPerson(app, deps);
    const userId = await userIdOf(ada.email);
    await callApi(
      app,
      "account.setEmailPreferences",
      { preferences: { changeFinished: true } },
      ada.cookie
    );
    expect(
      await db.select().from(emailPreferences).where(eq(emailPreferences.userId, userId))
    ).toHaveLength(1);

    const deleted = await callApi(app, "account.delete", { email: ada.email }, ada.cookie);
    expect(deleted.status).toBe(200);
    expect(
      await db.select().from(emailPreferences).where(eq(emailPreferences.userId, userId))
    ).toEqual([]);
  });
});

describe("platform email delivery and idempotency in Postgres", () => {
  it("writes to the dev folder sink, deduplicates by eventKey, and always sends mandatory emails", async () => {
    const ada = await aSignedInPerson(app, deps);
    const userId = await userIdOf(ada.email);
    const mailDir = mkdtempSync(join(tmpdir(), "schmeide-emails-db-"));
    const service = createPlatformEmailService(db, createFolderMailSender(mailDir));

    // Even if a database row explicitly stored `{ receipt: false }`, always-sent emails still send.
    await db
      .insert(emailPreferences)
      .values({ userId, preferences: { receipt: false, appReady: false } });

    const skipped = await service.send({
      eventKey: `pg-test:appReady:${userId}`,
      emailId: "appReady",
      to: ada.email,
      userId,
      params: emailTemplates.appReady.sample,
    });
    expect(skipped).toEqual({ status: "skipped", reason: "disabled" });

    const eventKey = `pg-test:receipt:${userId}`;
    const first = await service.send({
      eventKey,
      emailId: "receipt",
      to: ada.email,
      userId,
      params: emailTemplates.receipt.sample,
    });
    expect(first.status).toBe("sent");

    // Re-running with a fresh service instance (simulating a server restart) sends nothing.
    const restarted = createPlatformEmailService(db, createFolderMailSender(mailDir));
    const second = await restarted.send({
      eventKey,
      emailId: "receipt",
      to: ada.email,
      userId,
      params: emailTemplates.receipt.sample,
    });
    expect(second).toEqual({ status: "duplicate" });

    const jsonFiles = readdirSync(mailDir).filter((name) => name.endsWith(".json"));
    expect(jsonFiles).toHaveLength(1);
    const meta = JSON.parse(readFileSync(join(mailDir, jsonFiles[0]), "utf8")) as FolderMailRecord;
    expect(meta.to).toBe(ada.email);
    expect(meta.subject).toBe(
      emailTemplates.receipt.content(emailTemplates.receipt.sample).subject
    );

    const rows = await db.select().from(sentEmails).where(eq(sentEmails.eventKey, eventKey));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventKey,
      emailId: "receipt",
      recipient: ada.email,
      userId,
    });
  });

  it("routes build emails to the requester or owners, and billing emails to owners only", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada Owner" });
    const editor = await aSignedInPerson(app, deps, { name: "Bob Editor", joins: owner.tenantId });
    const ownerId = await userIdOf(owner.email);
    const editorId = await userIdOf(editor.email);

    const service = createPlatformEmailService(db, { send: async () => undefined });
    expect(await service.buildRecipients({ byUserId: editorId, tenantId: owner.tenantId })).toEqual(
      [{ userId: editorId, email: editor.email, name: "Bob Editor" }]
    );
    expect(await service.buildRecipients({ byUserId: null, tenantId: owner.tenantId })).toEqual([
      { userId: ownerId, email: owner.email, name: "Ada Owner" },
    ]);
    expect(await service.billingRecipients(owner.tenantId)).toEqual([
      { userId: ownerId, email: owner.email, name: "Ada Owner" },
    ]);
  });
});

describe("finishBuild email notifications", () => {
  const activityConfig = (dataDir: string, notifyBuild: Config["notifyBuild"]): Config => ({
    dataDir,
    template: "",
    agentModels: { fallback: "sonnet", byKind: {} },
    claudeBin: undefined,
    makeBin: "make",
    builderPlugin: BUILDER_PLUGIN,
    notifyBuild,
  });

  it("sends appReady once on initial build pass and buildFailed on failure without crashing on sender errors", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada Owner" });
    const ownerId = await userIdOf(owner.email);
    const project = await createProject(db, { name: "Order book", tenantId: owner.tenantId });
    await transition(db, project.id, ["draft"], { status: "spec_ready", spec: "## Features" });
    const { build: initialBuild } = await approveSpec(deps, project.id, ownerId);

    const sent: MailMessage[] = [];
    const sender: MailSender = {
      send: async (message) => {
        sent.push(message);
      },
    };
    const service = createPlatformEmailService(db, sender);
    const dataDir = mkdtempSync(join(tmpdir(), "schmeide-act-email-"));
    const activities = createActivities(
      deps,
      activityConfig(dataDir, service.notifyBuild("https://schmeide.app"))
    );

    // Calling finishBuild twice simulates a Temporal activity retry after restart.
    await activities.finishBuild(initialBuild.id);
    await activities.finishBuild(initialBuild.id);

    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(owner.email);
    expect(sent[0].subject).toBe("Order book is ready");

    // Failed change build sends buildFailed even if transport throws on another activity.
    const [failedBuild] = await db
      .insert(builds)
      .values({
        projectId: project.id,
        kind: "change",
        request: "Add export button",
        status: "running",
        byUserId: ownerId,
      })
      .returning();

    await activities.finishBuild(failedBuild.id, "Checks failed on export route");
    expect(sent).toHaveLength(2);
    expect(sent[1].subject).toBe("The build for Order book failed");
    expect(sent[1].text).toContain("Checks failed on export route");

    // A failing mail sender never crashes finishBuild.
    const [passingChange] = await db
      .insert(builds)
      .values({
        projectId: project.id,
        kind: "change",
        request: "Enable notifications test",
        status: "running",
        byUserId: ownerId,
      })
      .returning();
    await service.setPreferences(ownerId, { preferences: { changeFinished: true } });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const brokenService = createPlatformEmailService(db, {
        send: async () => {
          throw new Error("SMTP unreachable");
        },
      });
      const resilientActivities = createActivities(
        deps,
        activityConfig(dataDir, brokenService.notifyBuild("https://schmeide.app"))
      );
      await expect(resilientActivities.finishBuild(passingChange.id)).resolves.toBeUndefined();
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });
});
