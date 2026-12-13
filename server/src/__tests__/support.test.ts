import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import {
  adminActions,
  appReports,
  builds,
  helpMessages,
  projects,
  supportNotice,
  unbuildableRequests,
  users,
} from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import { createProject, deleteProjectRows } from "../services/projects.ts";
import { APP_REPORT_LIMITS, type HelpMessageNotification } from "../services/support.ts";
import {
  aSignedInAdmin,
  aSignedInPerson,
  adminPaths,
  anEmail,
  callApi,
  testAuth,
} from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const dataDir = mkdtempSync(join(tmpdir(), "schmeide-support-api-"));
const notifyHelpMessage = vi.fn<(notification: HelpMessageNotification) => void>();

const deps: AppContext = {
  db,
  dataDir,
  workflows: { start: vi.fn(), getHandle: vi.fn() as never },
  taskQueue: "test",
  interviewer: vi.fn(),
  siteFetcher: vi.fn(),
  websiteReader: vi.fn(),
  files: {} as never,
  reader: vi.fn(),
  resources: {} as never,
  auth: testAuth(db),
  providers: [],
  notifyHelpMessage,
};
const app = buildApp(deps);
afterAll(() => app.close());

beforeEach(() => {
  notifyHelpMessage.mockClear();
});

let ipCounter = 0;
const nextIp = () => `203.0.113.${(ipCounter += 1)}-${randomUUID()}`;

describe("support.sendHelp", () => {
  it("requires sign-in and rejects a project belonging to another business", async () => {
    const signedOut = await callApi(app, "support.sendHelp", {
      subject: "Need help",
      message: "Signed out attempt",
    });
    expect(signedOut.code).toBe("UNAUTHORIZED");

    const owner = await aSignedInPerson(app, deps);
    const other = await aSignedInPerson(app, deps, { name: "Mallory" });
    const project = await createProject(db, { name: "Invoices", tenantId: owner.tenantId });

    const crossTenant = await callApi(
      app,
      "support.sendHelp",
      { subject: "Peek", message: "Other business app", projectId: project.id },
      other.cookie
    );
    expect(crossTenant.code).toBe("NOT_FOUND");
    expect(notifyHelpMessage).not.toHaveBeenCalled();
  });

  it("attaches account, tenant, project, and latest build server-side, notifies, and survives project deletion", async () => {
    const owner = await aSignedInPerson(app, deps);
    const [user] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, owner.email));
    const project = await createProject(db, { name: "Orders", tenantId: owner.tenantId });
    await db.insert(builds).values({
      projectId: project.id,
      kind: "initial",
      request: "first",
      status: "passed",
      startedAt: new Date("2026-05-01T10:00:00.000Z"),
    });
    const [latest] = await db
      .insert(builds)
      .values({
        projectId: project.id,
        kind: "change",
        request: "add export",
        status: "failed",
        startedAt: new Date("2026-05-02T10:00:00.000Z"),
      })
      .returning();

    const response = await callApi(
      app,
      "support.sendHelp",
      {
        subject: "Export build failed",
        message: "Please take a look.",
        projectId: project.id,
        // Extra fields must be ignored by the server.
        userId: "spoofed",
        email: "spoofed@example.com",
        tenantId: 999_999,
        buildId: 1,
        buildStatus: "passed",
      },
      owner.cookie
    );

    expect(response.status).toBe(200);
    const id = response.data.id as number;
    const [row] = await db.select().from(helpMessages).where(eq(helpMessages.id, id));
    expect(row).toMatchObject({
      userId: user.id,
      email: owner.email,
      tenantId: owner.tenantId,
      projectId: project.id,
      buildId: latest.id,
      buildStatus: "failed",
      subject: "Export build failed",
      message: "Please take a look.",
    });
    expect(notifyHelpMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        id,
        userId: user.id,
        email: owner.email,
        tenantId: owner.tenantId,
        projectId: project.id,
        buildId: latest.id,
        buildStatus: "failed",
      })
    );

    await deleteProjectRows(db, project.id);
    const [afterDelete] = await db.select().from(helpMessages).where(eq(helpMessages.id, id));
    expect(afterDelete).toMatchObject({
      id,
      email: owner.email,
      projectId: null,
      buildId: null,
      buildStatus: "failed",
    });
  });
});

describe("support.recordUnbuildable", () => {
  it("requires sign-in and stores the request with server-attached tenant and user ids", async () => {
    expect(
      (await callApi(app, "support.recordUnbuildable", { description: "A 3D game" })).code
    ).toBe("UNAUTHORIZED");

    const owner = await aSignedInPerson(app, deps);
    const [user] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, owner.email));

    const response = await callApi(
      app,
      "support.recordUnbuildable",
      { description: "Store customer card numbers", source: "heads_up" },
      owner.cookie
    );
    expect(response.status).toBe(200);
    const [row] = await db
      .select()
      .from(unbuildableRequests)
      .where(eq(unbuildableRequests.id, response.data.id as number));
    expect(row).toMatchObject({
      description: "Store customer card numbers",
      source: "heads_up",
      tenantId: owner.tenantId,
      userId: user.id,
    });
  });
});

describe("support.reportApp", () => {
  it("accepts public reports, resolves matching projects, feeds admin.review, and survives project deletion", async () => {
    const owner = await aSignedInPerson(app, deps);
    const admin = await aSignedInAdmin(app, deps);
    const host = `bakery-${randomUUID().slice(0, 6)}`;
    const project = await createProject(db, { name: "Bakery", tenantId: owner.tenantId });
    await db
      .update(projects)
      .set({
        host,
        previewUrl: `https://${host}.apps.example`,
        stagingUrl: `https://${host}--staging.apps.example`,
      })
      .where(eq(projects.id, project.id));

    const replyEmail = anEmail();
    const reported = await callApi(
      app,
      "support.reportApp",
      {
        appUrl: `https://${host}--staging.apps.example/photos`,
        reason: "copies_my_work",
        details: "Those photos are from our website.",
        replyEmail,
      },
      "",
      { "x-forwarded-for": nextIp() }
    );
    expect(reported.status).toBe(200);
    expect(reported.data).toEqual({ accepted: true });

    const [stored] = await db
      .select()
      .from(appReports)
      .where(eq(appReports.replyEmail, replyEmail));
    expect(stored).toMatchObject({
      appUrl: `https://${host}--staging.apps.example/photos`,
      reason: "copies_my_work",
      projectId: project.id,
      tenantId: owner.tenantId,
    });

    const review = await callApi(app, "admin.review.list", {}, admin.cookie);
    expect(
      review.data.entries.some(
        (entry: { readonly kind: string; readonly replyEmail: string | null }) =>
          entry.kind === "report" && entry.replyEmail === replyEmail
      )
    ).toBe(true);

    // Deleting the reported project keeps the abuse report intact with projectId cleared.
    await deleteProjectRows(db, project.id);
    const [afterDelete] = await db.select().from(appReports).where(eq(appReports.id, stored.id));
    expect(afterDelete).toMatchObject({
      id: stored.id,
      projectId: null,
      tenantId: owner.tenantId,
      replyEmail,
    });
  });

  it("silently drops honeypot submissions and rate-limits repeated reports", async () => {
    const decoyEmail = anEmail();
    const decoy = await callApi(
      app,
      "support.reportApp",
      {
        appUrl: "https://unknown.example",
        reason: "other",
        details: "Bot submission",
        replyEmail: decoyEmail,
        website: "https://bot.example",
      },
      "",
      { "x-forwarded-for": nextIp() }
    );
    expect(decoy.status).toBe(200);
    expect(decoy.data).toEqual({ accepted: true });
    expect(await db.select().from(appReports).where(eq(appReports.replyEmail, decoyEmail))).toEqual(
      []
    );

    const sharedIp = nextIp();
    for (let i = 0; i < APP_REPORT_LIMITS.perAddress; i += 1) {
      const ok = await callApi(
        app,
        "support.reportApp",
        {
          appUrl: "https://unknown.example",
          reason: "harmful",
          details: `Report ${i}`,
          replyEmail: anEmail(),
        },
        "",
        { "x-forwarded-for": sharedIp }
      );
      expect(ok.status).toBe(200);
    }
    const limited = await callApi(
      app,
      "support.reportApp",
      {
        appUrl: "https://unknown.example",
        reason: "harmful",
        details: "One too many",
        replyEmail: anEmail(),
      },
      "",
      { "x-forwarded-for": sharedIp }
    );
    expect(limited.code).toBe("TOO_MANY_REQUESTS");
  });
});

describe("support.notice and admin.support.setNotice", () => {
  it("is only writable by platform admins, audited, and readable publicly", async () => {
    expect(adminPaths).toContain("admin.support.setNotice");
    await db.delete(supportNotice);

    const initial = await callApi(app, "support.notice");
    expect(initial.status).toBe(200);
    expect(initial.data).toBeNull();

    const admin = await aSignedInAdmin(app, deps);
    const [adminRow] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, admin.email));

    const set = await callApi(
      app,
      "admin.support.setNotice",
      { message: "Builds are taking longer than usual today." },
      admin.cookie
    );
    expect(set.status).toBe(200);
    expect(set.data.message).toBe("Builds are taking longer than usual today.");

    const publicRead = await callApi(app, "support.notice");
    expect(publicRead.status).toBe(200);
    expect(publicRead.data.message).toBe("Builds are taking longer than usual today.");

    const cleared = await callApi(app, "admin.support.setNotice", { message: null }, admin.cookie);
    expect(cleared.status).toBe(200);
    expect(cleared.data).toBeNull();
    expect((await callApi(app, "support.notice")).data).toBeNull();

    const audits = await db
      .select()
      .from(adminActions)
      .where(eq(adminActions.adminId, adminRow.id));
    expect(audits.map((row) => [row.action, row.detail])).toEqual(
      expect.arrayContaining([
        ["support.notice.set", "set: Builds are taking longer than usual today."],
        ["support.notice.set", "cleared"],
      ])
    );
  });
});
