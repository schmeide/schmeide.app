import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { BUSINESS_EXPORT_PATH } from "../businessExport.ts";
import { createDb } from "../db/client.ts";
import {
  adminActions,
  approvedEmails,
  businessClosures,
  businessExitFeedback,
  invites,
  memberships,
  projects,
  tenants,
} from "../db/schema.ts";
import { BUSINESS_HEADER, type AppContext } from "../router.ts";
import { createPlatformEmailService, type MailMessage } from "../services/email.ts";
import { createProject, transition } from "../services/projects.ts";
import { readZipEntry, writeZip, zipEntries } from "../services/zip.ts";
import {
  aSignedInAdmin,
  aSignedInPerson,
  anEmail,
  callApi,
  TEST_ORIGIN,
  testAuth,
} from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
afterAll(() => db.$client.end());

const dataDir = mkdtempSync(join(tmpdir(), "schmeide-business-close-"));
const sentMails: MailMessage[] = [];
const clusterRemove = vi.fn<(path: string) => Promise<void>>(async () => undefined);
const dbDrop = vi.fn<(name: string, options?: { readonly role?: boolean }) => Promise<void>>(
  async () => undefined
);
const forgejoArchiveZip = vi.fn<
  (org: string, repo: string, ref: string) => Promise<Buffer | undefined>
>(async () => writeZip([{ name: "index.html", data: Buffer.from("<h1>App</h1>", "utf8") }]));
const forgejoDeleteRepo = vi.fn<(org: string, repo: string) => Promise<void>>(
  async () => undefined
);
const forgejoDeleteOrg = vi.fn<(org: string) => Promise<void>>(async () => undefined);
const acrDeleteImages = vi.fn<(tenantId: number, slug: string) => Promise<void>>(
  async () => undefined
);
const filesRemoveProject = vi.fn(async () => undefined);
const filesRemoveTenant = vi.fn(async () => undefined);

const fakeAppDbConnector = vi.fn(async () => ({
  query: async <T extends Record<string, unknown>>(sqlText: string) => {
    if (sqlText.includes("information_schema.tables")) {
      return { rows: [{ table_name: "orders" }] as unknown as readonly T[] };
    }
    if (sqlText.includes("information_schema.columns")) {
      return {
        rows: [
          {
            table_name: "orders",
            column_name: "id",
            data_type: "integer",
            udt_schema: "pg_catalog",
            udt_name: "int4",
            is_nullable: "NO",
            column_default: "nextval('orders_id_seq'::regclass)",
            character_maximum_length: null,
            is_identity: "NO",
          },
          {
            table_name: "orders",
            column_name: "customer",
            data_type: "text",
            udt_schema: "pg_catalog",
            udt_name: "text",
            is_nullable: "NO",
            column_default: null,
            character_maximum_length: null,
            is_identity: "NO",
          },
        ] as unknown as readonly T[],
      };
    }
    if (sqlText.includes("table_constraints")) {
      return {
        rows: [{ table_name: "orders", column_name: "id" }] as unknown as readonly T[],
      };
    }
    if (sqlText.includes("pg_enum") || sqlText.includes("pg_constraint")) {
      return { rows: [] as readonly T[] };
    }
    if (sqlText.toLowerCase().includes("count(*)")) {
      return { rows: [{ count: 1 }] as unknown as readonly T[] };
    }
    return {
      rows: [{ id: 1, customer: "Ada" }] as unknown as readonly T[],
    };
  },
  withTransaction: async <T>(fn: (tx: never) => Promise<T>) => fn({} as never),
  close: async () => undefined,
}));

const deps: AppContext = {
  db,
  dataDir,
  workflows: { start: vi.fn(async () => ({}) as never), getHandle: vi.fn() as never },
  taskQueue: "test",
  interviewer: vi.fn(),
  siteFetcher: vi.fn(),
  websiteReader: vi.fn(),
  files: {
    put: vi.fn(),
    get: vi.fn(),
    remove: vi.fn(),
    removeProject: filesRemoveProject,
    removeTenant: filesRemoveTenant,
  },
  reader: vi.fn(),
  resources: {} as never,
  forgejo: {
    archiveZip: forgejoArchiveZip,
    deleteRepo: forgejoDeleteRepo,
    deleteOrg: forgejoDeleteOrg,
  },
  cluster: { remove: clusterRemove },
  appDatabases: { drop: dbDrop },
  acr: { deleteImages: acrDeleteImages },
  appDbConnector: fakeAppDbConnector,
  email: createPlatformEmailService(db, {
    send: async (message) => {
      sentMails.push(message);
    },
  }),
  publicUrl: "https://schmeide.test",
  auth: testAuth(db),
  providers: [],
};
const app = buildApp(deps);
afterAll(() => app.close());

beforeEach(() => {
  sentMails.length = 0;
  clusterRemove.mockReset().mockResolvedValue(undefined);
  dbDrop.mockReset().mockResolvedValue(undefined);
  forgejoArchiveZip
    .mockReset()
    .mockResolvedValue(
      writeZip([{ name: "index.html", data: Buffer.from("<h1>App</h1>", "utf8") }])
    );
  forgejoDeleteRepo.mockReset().mockResolvedValue(undefined);
  forgejoDeleteOrg.mockReset().mockResolvedValue(undefined);
  acrDeleteImages.mockReset().mockResolvedValue(undefined);
  filesRemoveProject.mockReset().mockResolvedValue(undefined);
  filesRemoveTenant.mockReset().mockResolvedValue(undefined);
});

const inBusiness = (tenantId: number) => ({ [BUSINESS_HEADER]: String(tenantId) });

describe("business closure workflow (#336)", () => {
  it("lets an owner schedule closure with exact name match, refuses mismatches/editors/impersonation, and lets them reopen", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Olive Owner" });
    const editor = await aSignedInPerson(app, deps, {
      name: "Eddie Editor",
      joins: owner.tenantId,
    });
    const businessName = "Olive Owner’s business";
    await createProject(db, { name: "Orders", tenantId: owner.tenantId });

    const initial = await callApi(app, "business.closure", undefined, owner.cookie);
    expect(initial.status).toBe(200);
    expect(initial.data).toEqual({
      state: "open",
      closure: null,
      projectCount: 1,
      hasLiveApps: false,
    });

    // Mismatched name is refused.
    const wrongName = await callApi(
      app,
      "business.close",
      { confirmName: "Not the business" },
      owner.cookie
    );
    expect(wrongName.code).toBe("BAD_REQUEST");

    // Editor cannot close.
    const asEditor = await callApi(
      app,
      "business.close",
      { confirmName: businessName },
      editor.cookie,
      inBusiness(owner.tenantId)
    );
    expect(asEditor.code).toBe("FORBIDDEN");

    // Impersonating admin is refused.
    const admin = await aSignedInAdmin(app, deps);
    const imp = await app.inject({
      method: "POST",
      url: "/trpc/admin.impersonation.start",
      headers: { cookie: admin.cookie, origin: TEST_ORIGIN },
      payload: { json: { email: owner.email, reason: "Checking closure guard" } },
    });
    expect(imp.statusCode).toBe(200);
    const impCookie = imp.cookies
      .filter((c) => c.value !== "" && c.maxAge !== 0)
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
    const asImp = await callApi(app, "business.close", { confirmName: businessName }, impCookie);
    expect(asImp.code).toBe("FORBIDDEN");

    // Owner closes with exact name + optional exit feedback.
    const closed = await callApi(
      app,
      "business.close",
      {
        confirmName: businessName,
        reason: "switching",
        feedback: "Moving to a custom in-house tool.",
      },
      owner.cookie
    );
    expect(closed.status).toBe(200);
    expect(closed.data.state).toBe("closing");
    expect(typeof closed.data.closure.offlineAt).toBe("string");
    expect(typeof closed.data.closure.deleteAt).toBe("string");
    expect(new Date(closed.data.closure.deleteAt).getTime()).toBeGreaterThan(
      new Date(closed.data.closure.offlineAt).getTime()
    );
    expect(closed.data.closure.reason).toBe("switching");
    expect(closed.data.closure.feedback).toBe("Moving to a custom in-house tool.");
    expect(
      sentMails.some(
        (mail) => mail.to === owner.email && mail.subject.includes("scheduled to close")
      )
    ).toBe(true);

    // Owner reopens before deletion.
    const reopened = await callApi(app, "business.reopen", undefined, owner.cookie);
    expect(reopened.status).toBe(200);
    expect(reopened.data).toMatchObject({ state: "open", closure: null });
    expect(
      sentMails.some((mail) => mail.to === owner.email && mail.subject.includes("staying open"))
    ).toBe(true);

    // Reopening again returns CONFLICT.
    expect((await callApi(app, "business.reopen", undefined, owner.cookie)).code).toBe("CONFLICT");
  });

  it("deletes every project, cloud resource, invite, membership, and tenant row on deleteNow while keeping exit feedback", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Dina Delete" });
    const businessName = "Dina Delete’s business";
    const invitedEmail = anEmail();
    await callApi(app, "business.invite", { email: invitedEmail }, owner.cookie);
    const project = await createProject(db, { name: "Invoices", tenantId: owner.tenantId });

    const res = await callApi(
      app,
      "business.deleteNow",
      {
        confirmName: businessName,
        reason: "not_needed",
        feedback: "Seasonal business ended.",
      },
      owner.cookie
    );
    expect(res.status).toBe(200);
    expect(res.data).toEqual({
      deleted: true,
      tenantId: owner.tenantId,
      businessName,
      deletedProjects: 1,
    });

    // Cloud cleanup happened for project and tenant.
    expect(clusterRemove).toHaveBeenCalledWith(`/api/v1/namespaces/tenant-${owner.tenantId}`);
    expect(dbDrop).toHaveBeenCalledWith(`app_${project.id}`, { role: true });
    expect(dbDrop).toHaveBeenCalledWith(`app_${project.id}_staging`, { role: true });
    expect(forgejoDeleteRepo).toHaveBeenCalledWith(`t${owner.tenantId}`, project.slug);
    expect(forgejoDeleteOrg).toHaveBeenCalledWith(`t${owner.tenantId}`);
    expect(acrDeleteImages).toHaveBeenCalledWith(owner.tenantId, project.slug);
    expect(filesRemoveProject).toHaveBeenCalledWith({
      tenantId: owner.tenantId,
      projectId: project.id,
    });
    expect(filesRemoveTenant).toHaveBeenCalledWith(owner.tenantId);

    // DB rows are gone.
    expect(await db.select().from(projects).where(eq(projects.id, project.id))).toEqual([]);
    expect(
      await db.select().from(memberships).where(eq(memberships.tenantId, owner.tenantId))
    ).toEqual([]);
    expect(await db.select().from(invites).where(eq(invites.tenantId, owner.tenantId))).toEqual([]);
    expect(
      await db.select().from(approvedEmails).where(eq(approvedEmails.email, invitedEmail))
    ).toEqual([]);
    expect(await db.select().from(tenants).where(eq(tenants.id, owner.tenantId))).toEqual([]);

    // Exit feedback and audit log survived tenant deletion!
    const feedbackRows = await db
      .select()
      .from(businessExitFeedback)
      .where(eq(businessExitFeedback.tenantId, owner.tenantId));
    expect(feedbackRows).toHaveLength(1);
    expect(feedbackRows[0]).toMatchObject({
      reason: "not_needed",
      feedback: "Seasonal business ended.",
      closedImmediately: true,
    });

    const auditRows = await db
      .select()
      .from(adminActions)
      .where(eq(adminActions.action, "business.deleted"));
    expect(auditRows.some((row) => row.detail.includes(`tenant ${owner.tenantId}`))).toBe(true);

    expect(
      sentMails.some(
        (mail) => mail.to === owner.email && mail.subject.includes("closed and deleted")
      )
    ).toBe(true);
  });

  it("keeps the business in deleting state with lastError when cloud cleanup fails, allowing retry", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Rita Retry" });
    const businessName = "Rita Retry’s business";
    await createProject(db, { name: "Tasks", tenantId: owner.tenantId });

    forgejoDeleteOrg.mockRejectedValueOnce(new Error("Forgejo timeout"));
    const failed = await callApi(
      app,
      "business.deleteNow",
      { confirmName: businessName },
      owner.cookie
    );
    expect(failed.status).toBe(500);

    const [closureRow] = await db
      .select()
      .from(businessClosures)
      .where(eq(businessClosures.tenantId, owner.tenantId));
    expect(closureRow).toMatchObject({
      state: "deleting",
      lastError: "Forgejo timeout",
    });
    expect(await db.select().from(tenants).where(eq(tenants.id, owner.tenantId))).toHaveLength(1);

    // Retry succeeds now that Forgejo answers.
    forgejoDeleteOrg.mockResolvedValueOnce(undefined);
    const retried = await callApi(
      app,
      "business.deleteNow",
      { confirmName: businessName },
      owner.cookie
    );
    expect(retried.status).toBe(200);
    expect(await db.select().from(tenants).where(eq(tenants.id, owner.tenantId))).toEqual([]);
  });

  it("serves GET /business/export.zip with code + data zips for an owner and refuses editors and signed-out callers", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Eva Export" });
    const editor = await aSignedInPerson(app, deps, { name: "Ed Editor", joins: owner.tenantId });
    const project = await createProject(db, { name: "Orders", tenantId: owner.tenantId });
    await transition(db, project.id, ["draft"], {
      status: "live",
      productionCommit: "a".repeat(40),
    });

    // Signed-out refused with 401.
    const anon = await app.inject({ method: "GET", url: BUSINESS_EXPORT_PATH });
    expect(anon.statusCode).toBe(401);

    // Editor refused with 403.
    const asEditor = await app.inject({
      method: "GET",
      url: BUSINESS_EXPORT_PATH,
      headers: { cookie: editor.cookie, ...inBusiness(owner.tenantId) },
    });
    expect(asEditor.statusCode).toBe(403);

    // Owner gets a valid zip containing README.txt, <slug>/code.zip, and <slug>/data.zip.
    const res = await app.inject({
      method: "GET",
      url: BUSINESS_EXPORT_PATH,
      headers: { cookie: owner.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/zip");
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename=".*-export\.zip"/);

    const bytes = res.rawPayload;
    const entries = zipEntries(bytes);
    const names = entries.map((entry) => entry.name);
    expect(names).toContain("README.txt");
    expect(names).toContain(`${project.slug}/code.zip`);
    expect(names).toContain(`${project.slug}/data.zip`);

    const readmeEntry = entries.find((entry) => entry.name === "README.txt")!;
    const readmeText = (await readZipEntry(bytes, readmeEntry, 64_000)).toString("utf8");
    expect(readmeText).toContain("Orders");
    expect(readmeText).toContain(`${project.slug}/code.zip`);
    expect(readmeText).toContain(`${project.slug}/data.zip`);
  });
});
