import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import { adminActions, appReports, builds, projects, tenants } from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import { createPlatformEmailService, type MailMessage } from "../services/email.ts";
import { createProject, deleteProjectRows, transition } from "../services/projects.ts";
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

const dataDir = mkdtempSync(join(tmpdir(), "schmeide-moderation-api-"));
const sentMail: MailMessage[] = [];
const workflowsStart = vi.fn(async () => ({ result: async () => undefined }) as never);

const deps: AppContext = {
  db,
  dataDir,
  workflows: {
    start: workflowsStart,
    getHandle: vi.fn(() => ({ cancel: vi.fn(async () => undefined) })) as never,
  },
  taskQueue: "test",
  interviewer: vi.fn(),
  siteFetcher: vi.fn(),
  websiteReader: vi.fn(),
  files: {} as never,
  reader: vi.fn(),
  resources: {} as never,
  auth: testAuth(db),
  providers: [],
  email: createPlatformEmailService(db, {
    send: async (message) => {
      sentMail.push(message);
    },
  }),
  publicUrl: "https://schmeide.test",
};

const app = buildApp(deps);
afterAll(() => app.close());

beforeEach(() => {
  sentMail.length = 0;
  workflowsStart.mockClear();
});

const aLiveProject = async (tenantId: number, name: string) => {
  const project = await createProject(db, { name, tenantId });
  await db.insert(builds).values({
    projectId: project.id,
    kind: "initial",
    request: "Initial spec",
    status: "passed",
    commit: "a".repeat(40),
    version: 1,
    release: "promoted",
  });
  return transition(db, project.id, ["draft"], {
    status: "live",
    previewUrl: `https://${project.slug}.apps.test`,
    stagingUrl: `https://${project.slug}--staging.apps.test`,
    productionCommit: "a".repeat(40),
    stagingCommit: "a".repeat(40),
  });
};

describe("moderation takedowns, owner blocking, and restoration (#278)", () => {
  it("hides admin.moderation procedures behind admin auth", () => {
    expect(adminPaths).toEqual(
      expect.arrayContaining([
        "admin.moderation.list",
        "admin.moderation.takeOffline",
        "admin.moderation.restore",
        "admin.moderation.upholdAppeal",
      ])
    );
  });

  it("takes an app offline, notifies owner and reporter without leaking owner info, blocks owner actions, and restores with data intact", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada Baker" });
    const admin = await aSignedInAdmin(app, deps);
    const project = await aLiveProject(owner.tenantId, "Bakery Store");
    const reporterEmail = anEmail();

    const [report] = await db
      .insert(appReports)
      .values({
        appUrl: `https://${project.slug}.apps.test`,
        reason: "copies_my_work",
        details: "Those cake photos are copied from our studio.",
        replyEmail: reporterEmail,
        projectId: project.id,
        tenantId: owner.tenantId,
      })
      .returning();

    const taken = await callApi(
      app,
      "admin.moderation.takeOffline",
      {
        projectId: project.id,
        reportId: report.id,
        reason: "copies_my_work",
        explanation: "Product photos match another studio's catalog without permission.",
      },
      admin.cookie
    );

    expect(taken.status).toBe(200);
    expect(taken.data.project.status).toBe("taken_offline");
    expect(taken.data.project.previewUrl).toBeNull();
    expect(taken.data.project.stagingUrl).toBeNull();
    expect(taken.data.takedown).toMatchObject({
      projectId: project.id,
      reason: "copies_my_work",
      status: "offline",
      canAppeal: true,
      isCopyingDispute: true,
    });
    expect(Number.isNaN(Date.parse(taken.data.takedown.takenOfflineAt as string))).toBe(false);

    // Owner receives takedown email; reporter receives decision with ZERO owner details.
    const ownerEmail = sentMail.find((mail) => mail.to === owner.email);
    const reporterMail = sentMail.find((mail) => mail.to === reporterEmail);
    expect(ownerEmail).toBeDefined();
    expect(ownerEmail?.subject).toContain("Bakery Store");
    expect(ownerEmail?.text).toContain("Product photos match");
    expect(reporterMail).toBeDefined();
    expect(reporterMail?.text).toContain("took the app offline");
    expect(reporterMail?.text).not.toContain(owner.email);
    expect(reporterMail?.text).not.toContain("Ada Baker");
    expect(reporterMail?.html).not.toContain(owner.email);
    expect(reporterMail?.html).not.toContain("Ada Baker");

    // Reporter notification timestamp recorded on report row.
    const [updatedReport] = await db.select().from(appReports).where(eq(appReports.id, report.id));
    expect(updatedReport.status).toBe("upheld");
    expect(updatedReport.reporterNotifiedAt).not.toBeNull();

    // Owner cannot start, promote, change, or alter site/look while taken offline.
    for (const [path, input] of [
      ["projects.start", { id: project.id }],
      ["projects.promote", { id: project.id }],
      ["projects.requestChange", { id: project.id, request: "Add a banner" }],
      ["projects.setSite", { id: project.id, title: "New Title" }],
    ] as const) {
      const blocked = await callApi(app, path, input, owner.cookie);
      expect([path, blocked.code]).toEqual([path, "FORBIDDEN"]);
    }

    // Owner sees the moderation notice on the app home.
    const moderationView = await callApi(
      app,
      "projects.moderation",
      { id: project.id },
      owner.cookie
    );
    expect(moderationView.status).toBe(200);
    expect(moderationView.data).toMatchObject({
      reason: "copies_my_work",
      status: "offline",
      canAppeal: true,
      isCopyingDispute: true,
    });

    // Restoring brings the app back with its commits/data intact and lets the owner use it again.
    sentMail.length = 0;
    const restored = await callApi(
      app,
      "admin.moderation.restore",
      {
        projectId: project.id,
        outcome: "Owner supplied licensing proof for all photos.",
      },
      admin.cookie
    );
    expect(restored.status).toBe(200);
    expect(restored.data.project.status).toBe("stopped");
    expect(restored.data.project.productionCommit).toBe("a".repeat(40));
    expect(restored.data.takedown).toMatchObject({
      status: "restored",
      appealOutcome: "Owner supplied licensing proof for all photos.",
      canAppeal: false,
    });

    const restoreMail = sentMail.find((mail) => mail.to === owner.email);
    expect(restoreMail?.text).toContain("Restored");
    expect(restoreMail?.text).toContain("licensing proof");

    // Owner can put the restored app back online again.
    const started = await callApi(app, "projects.start", { id: project.id }, owner.cookie);
    expect(started.status).toBe(200);

    // Deleting the project cleanly deletes its takedown rows.
    await deleteProjectRows(db, project.id);
    const [gone] = await db.select().from(projects).where(eq(projects.id, project.id));
    expect(gone).toBeUndefined();
  });

  it("lets an owner appeal, reopens the review queue, refuses non-owners, and records upheld outcomes", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Olive Owner" });
    const editor = await aSignedInPerson(app, deps, { name: "Ed Editor", joins: owner.tenantId });
    const admin = await aSignedInAdmin(app, deps);
    const project = await aLiveProject(owner.tenantId, "Appeal App");

    await callApi(
      app,
      "admin.moderation.takeOffline",
      {
        projectId: project.id,
        reason: "impersonation",
        explanation: "Uses another company's name.",
      },
      admin.cookie
    );

    const editorAttempt = await callApi(
      app,
      "projects.appealTakedown",
      { id: project.id, message: "Editor trying to appeal" },
      editor.cookie
    );
    expect(editorAttempt.code).toBe("FORBIDDEN");

    const appealed = await callApi(
      app,
      "projects.appealTakedown",
      { id: project.id, message: "We are the registered owner of this brand." },
      owner.cookie
    );
    expect(appealed.status).toBe(200);
    expect(appealed.data).toMatchObject({
      status: "appealed",
      appealText: "We are the registered owner of this brand.",
      canAppeal: false,
    });
    expect(Number.isNaN(Date.parse(appealed.data.appealedAt as string))).toBe(false);

    // Reopened in admin review queue.
    const review = await callApi(app, "admin.review.list", {}, admin.cookie);
    expect(
      review.data.entries.some(
        (entry: { readonly kind: string; readonly projectId: number | null }) =>
          entry.kind === "appeal" && entry.projectId === project.id
      )
    ).toBe(true);

    // Second appeal while already appealed is rejected.
    const duplicate = await callApi(
      app,
      "projects.appealTakedown",
      { id: project.id, message: "Sending a second appeal" },
      owner.cookie
    );
    expect(duplicate.code).toBe("CONFLICT");

    // Admin upholds the appeal and records the outcome shown to the owner.
    sentMail.length = 0;
    const upheld = await callApi(
      app,
      "admin.moderation.upholdAppeal",
      {
        projectId: project.id,
        outcome: "Brand registration did not match the reported trademark.",
      },
      admin.cookie
    );
    expect(upheld.status).toBe(200);
    expect(upheld.data.project.status).toBe("taken_offline");
    expect(upheld.data.takedown).toMatchObject({
      status: "upheld",
      appealOutcome: "Brand registration did not match the reported trademark.",
    });

    const outcomeMail = sentMail.find((mail) => mail.to === owner.email);
    expect(outcomeMail?.text).toContain("Kept offline");
    expect(outcomeMail?.text).toContain("Brand registration did not match");

    const audits = await db
      .select()
      .from(adminActions)
      .where(eq(adminActions.targetTenantId, owner.tenantId));
    expect(audits.map((row) => row.action)).toEqual(
      expect.arrayContaining(["moderation.takeOffline", "moderation.upholdAppeal"])
    );
  });

  it("warns the business on the 2nd upheld takedown and suspends it on the 3rd", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Repeat Owner" });
    const admin = await aSignedInAdmin(app, deps);
    const app1 = await aLiveProject(owner.tenantId, "App One");
    const app2 = await aLiveProject(owner.tenantId, "App Two");
    const app3 = await aLiveProject(owner.tenantId, "App Three");

    const first = await callApi(
      app,
      "admin.moderation.takeOffline",
      { projectId: app1.id, reason: "harmful", explanation: "First violation." },
      admin.cookie
    );
    expect(first.data.repeatAction).toBe("none");
    expect(first.data.strikes).toBe(1);

    sentMail.length = 0;
    const second = await callApi(
      app,
      "admin.moderation.takeOffline",
      { projectId: app2.id, reason: "harmful", explanation: "Second violation." },
      admin.cookie
    );
    expect(second.data.repeatAction).toBe("warn");
    expect(second.data.strikes).toBe(2);
    expect(sentMail.some((mail) => mail.to === owner.email && /warning/i.test(mail.subject))).toBe(
      true
    );

    const [afterSecond] = await db.select().from(tenants).where(eq(tenants.id, owner.tenantId));
    expect(afterSecond.state).toBe("active");

    sentMail.length = 0;
    const third = await callApi(
      app,
      "admin.moderation.takeOffline",
      { projectId: app3.id, reason: "harmful", explanation: "Third violation." },
      admin.cookie
    );
    expect(third.data.repeatAction).toBe("suspend");
    expect(third.data.strikes).toBe(3);
    expect(
      sentMail.some((mail) => mail.to === owner.email && /suspended/i.test(mail.subject))
    ).toBe(true);

    const [afterThird] = await db.select().from(tenants).where(eq(tenants.id, owner.tenantId));
    expect(afterThird.state).toBe("suspended");

    // Suspended business can no longer open projects or build.
    const blocked = await callApi(app, "projects.list", undefined, owner.cookie);
    expect(blocked.code).toBe("PRECONDITION_FAILED");
  });

  it("publishes accurate yearly report counts publicly via support.reportStats", async () => {
    const year = 2029;
    const inYear = (month: number) => new Date(Date.UTC(year, month, 15, 12, 0, 0));

    await db.insert(appReports).values([
      {
        appUrl: "https://one.apps.test",
        reason: "other",
        details: "Open report",
        replyEmail: anEmail(),
        status: "open",
        createdAt: inYear(1),
      },
      {
        appUrl: "https://two.apps.test",
        reason: "harmful",
        details: "Upheld report",
        replyEmail: anEmail(),
        status: "upheld",
        createdAt: inYear(2),
      },
      {
        appUrl: "https://three.apps.test",
        reason: "copies_my_work",
        details: "Appealed report",
        replyEmail: anEmail(),
        status: "appealed",
        appealedAt: inYear(3),
        createdAt: inYear(3),
      },
      {
        appUrl: "https://four.apps.test",
        reason: "impersonation",
        details: "Overturned report",
        replyEmail: anEmail(),
        status: "dismissed",
        appealedAt: inYear(4),
        createdAt: inYear(4),
      },
    ]);

    const stats = await callApi(app, "support.reportStats", { year });
    expect(stats.status).toBe(200);
    expect(stats.data).toEqual({
      year,
      received: 4,
      upheld: 2,
      appealed: 2,
    });
  });
});
