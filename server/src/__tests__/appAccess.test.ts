import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import { appInvites, builds, planItems, projectAccess, projects, users } from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import {
  DUPLICATE_APP_INVITE_MESSAGE,
  GUARDRAILS_SIGN_IN_REQUIRED_MESSAGE,
  ensureProjectAccess,
  type AppInviteEntry,
  type ProjectAccessInfo,
} from "../services/appAccess.ts";
import { createPlatformEmailService, type MailMessage } from "../services/email.ts";
import { createProject, deleteProjectRows, transition } from "../services/projects.ts";
import { recomputeProjectTier } from "../services/tiers.ts";
import { aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const sentMessages: MailMessage[] = [];
const emailService = createPlatformEmailService(db, {
  send: async (message) => {
    sentMessages.push(message);
  },
});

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
  email: emailService,
  publicUrl: "https://schmeide.test",
};
const app = buildApp(deps);
afterAll(() => app.close());

beforeEach(() => {
  sentMessages.length = 0;
});

const userIdOf = async (email: string): Promise<string> => {
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  return row.id;
};

// `callApi` returns the raw superjson `json` payload without deserializing Dates.
type SerializedAppInviteEntry = Omit<
  AppInviteEntry,
  "invitedAt" | "resentAt" | "acceptedAt" | "lastSignInAt"
> & {
  readonly invitedAt: string;
  readonly resentAt: string | null;
  readonly acceptedAt: string | null;
  readonly lastSignInAt: string | null;
};

type SerializedProjectAccessInfo = Omit<ProjectAccessInfo, "modeChangedAt" | "invites"> & {
  readonly modeChangedAt: string | null;
  readonly invites: readonly SerializedAppInviteEntry[];
};

const expectIsoTimestamp = (value: string | null) => {
  expect(typeof value).toBe("string");
  expect(Number.isNaN(Date.parse(value ?? ""))).toBe(false);
};

describe("app access and invites API", () => {
  it("defaults to invited mode, lists user kinds, and never exposes authSecret", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada Lovelace" });
    const project = await createProject(db, { name: "Order book", tenantId: owner.tenantId });

    await db
      .update(projects)
      .set({
        specSections: {
          whoUsesIt: [
            { text: "Staff", planItemId: null },
            { text: "Clients", planItemId: null },
          ],
          whatItDoes: [],
          screens: [],
          whatItKeeps: [{ text: "Customer delivery addresses", planItemId: null }],
          later: [],
        },
      })
      .where(eq(projects.id, project.id));
    await db.insert(planItems).values([
      { projectId: project.id, section: "who", text: "staff" },
      { projectId: project.id, section: "who", text: "Delivery drivers" },
      { projectId: project.id, section: "keeps", text: "Order history" },
    ]);

    const provisioned = await ensureProjectAccess(db, project.id);
    expect(provisioned.authSecret).toMatch(/^[0-9a-f]{64}$/);
    expect((await ensureProjectAccess(db, project.id)).authSecret).toBe(provisioned.authSecret);

    const response = await callApi(app, "projects.access", { id: project.id }, owner.cookie);
    expect(response.status).toBe(200);
    const data = response.data as SerializedProjectAccessInfo;
    expect(data).toEqual({
      mode: "invited",
      modeChangedBy: null,
      modeChangedAt: null,
      userKinds: ["Staff", "Clients", "Delivery drivers"],
      invites: [],
      requiresSignIn: false,
      openNeedsLockOnPromote: false,
    });
    expect(JSON.stringify(response.data)).not.toContain(provisioned.authSecret);
    expect("authSecret" in response.data).toBe(false);
  });

  it("records who switched access mode to anyone and back while preserving authSecret", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada Lovelace" });
    const ownerId = await userIdOf(owner.email);
    const project = await createProject(db, { name: "Booking portal", tenantId: owner.tenantId });
    const provisioned = await ensureProjectAccess(db, project.id);

    const opened = await callApi(
      app,
      "projects.setAccessMode",
      { id: project.id, mode: "anyone" },
      owner.cookie
    );
    expect(opened.status).toBe(200);
    const openedData = opened.data as SerializedProjectAccessInfo;
    expect(openedData.mode).toBe("anyone");
    expect(openedData.modeChangedBy).toBe(ownerId);
    expectIsoTimestamp(openedData.modeChangedAt);
    expect(JSON.stringify(opened.data)).not.toContain(provisioned.authSecret);

    const locked = await callApi(
      app,
      "projects.setAccessMode",
      { id: project.id, mode: "invited" },
      owner.cookie
    );
    expect(locked.status).toBe(200);
    const lockedData = locked.data as SerializedProjectAccessInfo;
    expect(lockedData.mode).toBe("invited");
    expect(lockedData.modeChangedBy).toBe(ownerId);
    expectIsoTimestamp(lockedData.modeChangedAt);

    const [row] = await db
      .select()
      .from(projectAccess)
      .where(eq(projectAccess.projectId, project.id));
    expect(row.authSecret).toBe(provisioned.authSecret);
  });

  it("invites, rejects duplicates case-insensitively, resends, removes, and sends appInvitation emails", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada Lovelace" });
    const project = await createProject(db, { name: "Order book", tenantId: owner.tenantId });
    await transition(db, project.id, ["draft"], {
      status: "live",
      previewUrl: "https://order-book-abc123.apps.schmeide.test",
    });

    // Invite with mixed-case email and explicit kind.
    const invited = await callApi(
      app,
      "projects.inviteAppUser",
      { id: project.id, email: "  Sam@Bakery.Example ", kind: "Staff" },
      owner.cookie
    );
    expect(invited.status).toBe(200);
    const invitedData = invited.data as SerializedProjectAccessInfo;
    expect(invitedData.invites).toHaveLength(1);
    expect(invitedData.invites[0]).toMatchObject({
      email: "sam@bakery.example",
      kind: "Staff",
      resentAt: null,
      acceptedAt: null,
      lastSignInAt: null,
    });
    expectIsoTimestamp(invitedData.invites[0].invitedAt);

    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0].to).toBe("sam@bakery.example");
    expect(sentMessages[0].subject).toContain("Order book");
    expect(sentMessages[0].text).toContain("Ada Lovelace");
    expect(sentMessages[0].text).toContain("https://order-book-abc123.apps.schmeide.test");

    // Reject duplicate email regardless of casing.
    const duplicate = await callApi(
      app,
      "projects.inviteAppUser",
      { id: project.id, email: "SAM@bakery.example", kind: "Staff" },
      owner.cookie
    );
    expect(duplicate.code).toBe("BAD_REQUEST");
    expect(duplicate.message).toBe(DUPLICATE_APP_INVITE_MESSAGE);
    expect(sentMessages).toHaveLength(1);

    // Resend updates resentAt and sends another email.
    const inviteId = invitedData.invites[0].id;
    const resent = await callApi(
      app,
      "projects.resendAppInvite",
      { id: project.id, inviteId },
      owner.cookie
    );
    expect(resent.status).toBe(200);
    const resentData = resent.data as SerializedProjectAccessInfo;
    expectIsoTimestamp(resentData.invites[0].resentAt);
    expect(sentMessages).toHaveLength(2);
    expect(sentMessages[1].to).toBe("sam@bakery.example");

    // Invite a second person with default kind ("member").
    const second = await callApi(
      app,
      "projects.inviteAppUser",
      { id: project.id, email: "client@example.com" },
      owner.cookie
    );
    expect(second.status).toBe(200);
    expect(
      (second.data as SerializedProjectAccessInfo).invites.map((row) => [row.email, row.kind])
    ).toEqual([
      ["sam@bakery.example", "Staff"],
      ["client@example.com", "member"],
    ]);

    // Remove deletes immediately.
    const removed = await callApi(
      app,
      "projects.removeAppInvite",
      { id: project.id, inviteId },
      owner.cookie
    );
    expect(removed.status).toBe(200);
    expect((removed.data as SerializedProjectAccessInfo).invites.map((row) => row.email)).toEqual([
      "client@example.com",
    ]);

    // Removing or resending an already-removed invite answers NOT_FOUND.
    expect(
      (await callApi(app, "projects.removeAppInvite", { id: project.id, inviteId }, owner.cookie))
        .code
    ).toBe("NOT_FOUND");
    expect(
      (await callApi(app, "projects.resendAppInvite", { id: project.id, inviteId }, owner.cookie))
        .code
    ).toBe("NOT_FOUND");
  });

  it("enforces strict cross-tenant isolation and cleans up rows on deleteProjectRows", async () => {
    const ada = await aSignedInPerson(app, deps, { name: "Ada" });
    const mallory = await aSignedInPerson(app, deps, { name: "Mallory" });
    const project = await createProject(db, { name: "Private ledger", tenantId: ada.tenantId });
    const otherAdaProject = await createProject(db, {
      name: "Second app",
      tenantId: ada.tenantId,
    });

    await ensureProjectAccess(db, project.id);
    const invited = await callApi(
      app,
      "projects.inviteAppUser",
      { id: project.id, email: "staff@ada.example", kind: "Staff" },
      ada.cookie
    );
    const inviteId = (invited.data as SerializedProjectAccessInfo).invites[0].id;

    // Cross-tenant caller cannot read or mutate access or invites.
    for (const [path, input] of [
      ["projects.access", { id: project.id }],
      ["projects.setAccessMode", { id: project.id, mode: "anyone" }],
      ["projects.inviteAppUser", { id: project.id, email: "eve@evil.example" }],
      ["projects.resendAppInvite", { id: project.id, inviteId }],
      ["projects.removeAppInvite", { id: project.id, inviteId }],
    ] as const) {
      expect((await callApi(app, path, input, mallory.cookie)).code).toBe("NOT_FOUND");
    }

    // Even in the same business, an inviteId from another project cannot be resent or removed.
    expect(
      (
        await callApi(
          app,
          "projects.resendAppInvite",
          { id: otherAdaProject.id, inviteId },
          ada.cookie
        )
      ).code
    ).toBe("NOT_FOUND");
    expect(
      (
        await callApi(
          app,
          "projects.removeAppInvite",
          { id: otherAdaProject.id, inviteId },
          ada.cookie
        )
      ).code
    ).toBe("NOT_FOUND");

    // deleteProjectRows deletes both project_access and app_invites rows.
    await deleteProjectRows(db, project.id);
    expect(
      await db.select().from(projectAccess).where(eq(projectAccess.projectId, project.id))
    ).toEqual([]);
    expect(await db.select().from(appInvites).where(eq(appInvites.projectId, project.id))).toEqual(
      []
    );
  });

  it("refuses anyone mode on guardrails and cant_build projects while allowing it on build projects (#266)", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada Lovelace" });
    const guardrailsProject = await createProject(db, {
      name: "Client invoices",
      need: "Track customer invoices and order history",
      tenantId: owner.tenantId,
    });
    const cantBuildProject = await createProject(db, {
      name: "Clinic chart",
      need: "Store clinical medical records and prescriptions",
      tenantId: owner.tenantId,
    });
    const buildProject = await createProject(db, {
      name: "Menu board",
      need: "Show daily bakery menu items and prices",
      tenantId: owner.tenantId,
    });

    const guardrailsAccess = await callApi(
      app,
      "projects.access",
      { id: guardrailsProject.id },
      owner.cookie
    );
    expect(guardrailsAccess.status).toBe(200);
    expect(guardrailsAccess.data as SerializedProjectAccessInfo).toMatchObject({
      mode: "invited",
      requiresSignIn: true,
      openNeedsLockOnPromote: false,
    });

    // Attempting to open a guardrails app to anyone is refused with FORBIDDEN and plain reason.
    const refused = await callApi(
      app,
      "projects.setAccessMode",
      { id: guardrailsProject.id, mode: "anyone" },
      owner.cookie
    );
    expect(refused.code).toBe("FORBIDDEN");
    expect(refused.message).toBe(GUARDRAILS_SIGN_IN_REQUIRED_MESSAGE);

    // cant_build is also refused.
    const refusedCantBuild = await callApi(
      app,
      "projects.setAccessMode",
      { id: cantBuildProject.id, mode: "anyone" },
      owner.cookie
    );
    expect(refusedCantBuild.code).toBe("FORBIDDEN");
    expect(refusedCantBuild.message).toBe(GUARDRAILS_SIGN_IN_REQUIRED_MESSAGE);

    // A build-tier project is still allowed to switch to anyone.
    const opened = await callApi(
      app,
      "projects.setAccessMode",
      { id: buildProject.id, mode: "anyone" },
      owner.cookie
    );
    expect(opened.status).toBe(200);
    expect(opened.data as SerializedProjectAccessInfo).toMatchObject({
      mode: "anyone",
      requiresSignIn: false,
      openNeedsLockOnPromote: false,
    });
  });

  it("flags an open app that rises to guardrails and locks it to invited on promote (#266)", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada Lovelace" });
    const ownerId = await userIdOf(owner.email);
    const project = await createProject(db, {
      name: "Menu board",
      need: "Show daily bakery menu items",
      tenantId: owner.tenantId,
    });
    const provisioned = await ensureProjectAccess(db, project.id);

    // Start as a build-tier app open to anyone.
    const opened = await callApi(
      app,
      "projects.setAccessMode",
      { id: project.id, mode: "anyone" },
      owner.cookie
    );
    expect(opened.status).toBe(200);
    expect(opened.data as SerializedProjectAccessInfo).toMatchObject({
      mode: "anyone",
      requiresSignIn: false,
      openNeedsLockOnPromote: false,
    });

    // Make the project live with an unreleased staging change, then add personal data so its tier
    // rises to guardrails while still open.
    const productionCommit = "1".repeat(40);
    const stagingCommit = "2".repeat(40);
    await transition(db, project.id, ["draft"], {
      status: "live",
      previewUrl: "https://menu-board-abc123.apps.schmeide.test",
      stagingUrl: "https://menu-board-abc123-staging.apps.schmeide.test",
      productionCommit,
      stagingCommit,
    });
    await db.insert(builds).values({
      projectId: project.id,
      kind: "change",
      request: "Add customer booking list",
      status: "passed",
      commit: stagingCommit,
      baseCommit: productionCommit,
      release: null,
    });
    await db.insert(planItems).values({
      projectId: project.id,
      section: "keeps",
      text: "Customer bookings and phone numbers",
    });
    const tierInfo = await recomputeProjectTier(db, project.id);
    expect(tierInfo.tier).toBe("guardrails");

    // projects.access reports openNeedsLockOnPromote: true.
    const beforePromote = await callApi(app, "projects.access", { id: project.id }, owner.cookie);
    expect(beforePromote.status).toBe(200);
    expect(beforePromote.data as SerializedProjectAccessInfo).toMatchObject({
      mode: "anyone",
      requiresSignIn: true,
      openNeedsLockOnPromote: true,
    });

    // Promoting automatically locks the app to "invited", recording modeChangedBy and modeChangedAt.
    const promoted = await callApi(app, "projects.promote", { id: project.id }, owner.cookie);
    expect(promoted.status).toBe(200);
    expect((promoted.data as { readonly lockedToInvited?: boolean }).lockedToInvited).toBe(true);

    const afterPromote = await callApi(app, "projects.access", { id: project.id }, owner.cookie);
    expect(afterPromote.status).toBe(200);
    const afterData = afterPromote.data as SerializedProjectAccessInfo;
    expect(afterData.mode).toBe("invited");
    expect(afterData.modeChangedBy).toBe(ownerId);
    expectIsoTimestamp(afterData.modeChangedAt);
    expect(afterData.requiresSignIn).toBe(true);
    expect(afterData.openNeedsLockOnPromote).toBe(false);

    // authSecret is preserved across the automatic mode change.
    const [accessRow] = await db
      .select()
      .from(projectAccess)
      .where(eq(projectAccess.projectId, project.id));
    expect(accessRow.authSecret).toBe(provisioned.authSecret);
  });
});
