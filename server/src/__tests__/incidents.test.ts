import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import {
  adminActions,
  builds,
  planItems,
  projects,
  securityIncidents,
  securityIncidentTargets,
  type SecurityIncidentTarget,
} from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import { recordDependencies } from "../services/builds.ts";
import { createPlatformEmailService, type MailMessage } from "../services/email.ts";
import type { AffectedProjectMatch, TenantSecurityNotice } from "../services/incidents.ts";
import { createProject, deleteProjectRows } from "../services/projects.ts";
import { aSignedInAdmin, aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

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
  email: emailService,
  publicUrl: "https://schmeide.test",
};
const app = buildApp(deps);
afterAll(() => app.close());

beforeEach(() => {
  sentMessages.length = 0;
});

const sha = (digit: string) => digit.repeat(40);

const addLiveBuild = async (
  projectId: number,
  commit: string | null,
  dependencies: readonly {
    readonly name: string;
    readonly version: string;
    readonly dir?: string;
  }[],
  options: { readonly setProductionCommit?: boolean; readonly status?: "passed" | "failed" } = {}
) => {
  const status = options.status ?? "passed";
  const [build] = await db
    .insert(builds)
    .values({
      projectId,
      kind: "change",
      request: "Test build",
      status,
      commit,
      finishedAt: new Date(),
    })
    .returning();

  await recordDependencies(
    db,
    build.id,
    dependencies.map((dep) => ({
      dir: dep.dir ?? "server",
      name: dep.name,
      version: dep.version,
      license: "MIT",
    }))
  );

  if (options.setProductionCommit ?? commit !== null) {
    await db
      .update(projects)
      .set({ status: "live", productionCommit: commit })
      .where(eq(projects.id, projectId));
  }
  return build;
};

describe("security incidents", () => {
  it("selects affected projects accurately by package name and version on the live build", async () => {
    const admin = await aSignedInAdmin(app, deps);
    const ada = await aSignedInPerson(app, deps, { name: "Ada" });
    const bob = await aSignedInPerson(app, deps, { name: "Bob" });

    const pkg = `vuln-pkg-${randomUUID().slice(0, 8)}`;

    // 1. Live on vulnerable version (should match).
    const hitLive = await createProject(db, { name: "Ada Orders", tenantId: ada.tenantId });
    await addLiveBuild(hitLive.id, sha("1"), [{ name: pkg, version: "1.2.3" }]);

    // 2. Upgraded live build to patched version, even though an older build had 1.2.3 (must NOT match 1.2.3).
    const upgraded = await createProject(db, { name: "Ada Upgraded", tenantId: ada.tenantId });
    await addLiveBuild(upgraded.id, sha("2"), [{ name: pkg, version: "1.2.3" }]);
    await addLiveBuild(upgraded.id, sha("3"), [{ name: pkg, version: "1.2.4" }]);

    // 3. Vulnerable version only on unpromoted staging build; live is clean (must NOT match).
    const stagingOnly = await createProject(db, {
      name: "Bob Staging Only",
      tenantId: bob.tenantId,
    });
    await addLiveBuild(stagingOnly.id, sha("4"), [{ name: "other-pkg", version: "2.0.0" }]);
    await addLiveBuild(stagingOnly.id, sha("5"), [{ name: pkg, version: "1.2.3" }], {
      setProductionCommit: false,
    });

    // 4. Live build with no productionCommit yet, latest passed build has 1.2.3 (should match).
    const legacyLive = await createProject(db, { name: "Bob Legacy", tenantId: bob.tenantId });
    await addLiveBuild(legacyLive.id, null, [{ name: pkg, version: "1.2.3" }], {
      setProductionCommit: false,
    });

    // 5. No matching package at all (must NOT match).
    const clean = await createProject(db, { name: "Bob Clean", tenantId: bob.tenantId });
    await addLiveBuild(clean.id, sha("6"), [{ name: "safe-pkg", version: "3.0.0" }]);

    const exactVersion = await callApi(
      app,
      "admin.incidents.previewAffected",
      { packageName: pkg, packageVersion: "1.2.3" },
      admin.cookie
    );
    expect(exactVersion.status).toBe(200);
    expect(
      (exactVersion.data as readonly AffectedProjectMatch[]).map((match) => match.projectId).sort()
    ).toEqual([hitLive.id, legacyLive.id].sort());

    const anyVersion = await callApi(
      app,
      "admin.incidents.previewAffected",
      { packageName: pkg },
      admin.cookie
    );
    expect(anyVersion.status).toBe(200);
    expect(
      (anyVersion.data as readonly AffectedProjectMatch[]).map((match) => match.projectId).sort()
    ).toEqual([hitLive.id, upgraded.id, legacyLive.id].sort());
  });

  it("selects by templateSha, tenantIds, and projectIds and snapshots kept data", async () => {
    const admin = await aSignedInAdmin(app, deps);
    const ada = await aSignedInPerson(app, deps, { name: "Ada" });
    const bob = await aSignedInPerson(app, deps, { name: "Bob" });
    const targetSha = `${randomUUID().replace(/-/g, "").slice(0, 32)}12345678`;

    const adaApp = await createProject(db, { name: "Ada Booking", tenantId: ada.tenantId });
    await db
      .update(projects)
      .set({
        templateSha: targetSha,
        specSections: {
          whoUsesIt: [],
          whatItDoes: [],
          screens: [],
          whatItKeeps: [{ text: "Customer phone numbers", planItemId: null }],
          later: [],
        },
      })
      .where(eq(projects.id, adaApp.id));
    await db.insert(planItems).values([
      { projectId: adaApp.id, section: "keeps", text: "Appointment notes" },
      { projectId: adaApp.id, section: "keeps", text: "customer phone numbers" },
      { projectId: adaApp.id, section: "does", text: "Send reminders" },
    ]);

    const bobApp = await createProject(db, { name: "Bob Ledger", tenantId: bob.tenantId });

    const byTemplate = await callApi(
      app,
      "admin.incidents.previewAffected",
      { templateSha: targetSha },
      admin.cookie
    );
    expect(byTemplate.status).toBe(200);
    expect(byTemplate.data).toEqual([
      expect.objectContaining({
        projectId: adaApp.id,
        projectName: "Ada Booking",
        tenantId: ada.tenantId,
        templateSha: targetSha,
        keptData: ["Customer phone numbers", "Appointment notes"],
      }),
    ]);

    const byTenant = await callApi(
      app,
      "admin.incidents.previewAffected",
      { tenantIds: [bob.tenantId] },
      admin.cookie
    );
    expect(
      (byTenant.data as readonly AffectedProjectMatch[]).map((match) => match.projectId)
    ).toEqual([bobApp.id]);

    const byProject = await callApi(
      app,
      "admin.incidents.previewAffected",
      { projectIds: [adaApp.id, bobApp.id] },
      admin.cookie
    );
    expect(
      (byProject.data as readonly AffectedProjectMatch[]).map((match) => match.projectId).sort()
    ).toEqual([adaApp.id, bobApp.id].sort());
  });

  it("records, audits, notifies each owner with only their apps, is idempotent, isolates notices, and survives project deletion", async () => {
    const admin = await aSignedInAdmin(app, deps);
    const ada = await aSignedInPerson(app, deps, { name: "Ada" });
    const bob = await aSignedInPerson(app, deps, { name: "Bob" });
    const carol = await aSignedInPerson(app, deps, { name: "Carol" });

    const adaOrders = await createProject(db, { name: "Ada Orders", tenantId: ada.tenantId });
    await db.insert(planItems).values({
      projectId: adaOrders.id,
      section: "keeps",
      text: "Customer delivery addresses",
    });
    const bobInvoices = await createProject(db, { name: "Bob Invoices", tenantId: bob.tenantId });
    await db.insert(planItems).values({
      projectId: bobInvoices.id,
      section: "keeps",
      text: "Client tax IDs",
    });
    await createProject(db, { name: "Carol Notes", tenantId: carol.tenantId });

    const startedAt = new Date("2026-04-02T10:00:00Z");
    const discoveredAt = new Date("2026-04-03T08:30:00Z");

    const recorded = await callApi(
      app,
      "admin.incidents.record",
      {
        title: "Dependency file exposure",
        summary: "An uploaded file handler allowed unauthenticated reads for 12 hours.",
        startedAt,
        discoveredAt,
        dataAffected: "Uploaded customer files.",
        actionsTaken: "Patched the library and restarted affected apps.",
        ownerGuidance: "Check your stored files and tell affected customers if needed.",
        selection: { projectIds: [adaOrders.id, bobInvoices.id] },
      },
      admin.cookie
    );
    expect(recorded.status).toBe(200);
    const incidentId = recorded.data.id as number;
    expect(recorded.data.targetCount).toBe(2);
    expect(recorded.data.tenantCount).toBe(2);
    expect(recorded.data.notifiedAt).toBeNull();

    // Audit log has an incident.record entry.
    const recordAudit = await db
      .select()
      .from(adminActions)
      .where(
        and(eq(adminActions.adminLabel, admin.email), eq(adminActions.action, "incident.record"))
      );
    expect(recordAudit.length).toBeGreaterThanOrEqual(1);

    // Draft incident MUST NOT appear on customer dashboards before notify.
    expect((await callApi(app, "projects.securityNotices", undefined, ada.cookie)).data).toEqual(
      []
    );
    expect((await callApi(app, "projects.securityNotices", undefined, bob.cookie)).data).toEqual(
      []
    );

    // Notify affected owners.
    const notified = await callApi(app, "admin.incidents.notify", { id: incidentId }, admin.cookie);
    expect(notified.status).toBe(200);
    expect(notified.data).toMatchObject({
      incidentId,
      tenantsNotified: 2,
      emailsSent: 2,
      emailsDuplicate: 0,
    });

    // Each owner received exactly one email containing ONLY their own affected apps.
    expect(sentMessages).toHaveLength(2);
    const adaEmail = sentMessages.find((msg) => msg.to === ada.email);
    const bobEmail = sentMessages.find((msg) => msg.to === bob.email);
    expect(adaEmail).toBeDefined();
    expect(bobEmail).toBeDefined();
    expect(sentMessages.find((msg) => msg.to === carol.email)).toBeUndefined();

    expect(adaEmail?.text).toContain("Ada Orders");
    expect(adaEmail?.text).toContain("Customer delivery addresses");
    expect(adaEmail?.text).not.toContain("Bob Invoices");
    expect(adaEmail?.text).not.toContain("Client tax IDs");

    expect(bobEmail?.text).toContain("Bob Invoices");
    expect(bobEmail?.text).toContain("Client tax IDs");
    expect(bobEmail?.text).not.toContain("Ada Orders");
    expect(bobEmail?.text).not.toContain("Customer delivery addresses");

    // Repeating notify is idempotent and sends zero duplicate emails.
    const repeat = await callApi(app, "admin.incidents.notify", { id: incidentId }, admin.cookie);
    expect(repeat.status).toBe(200);
    expect(repeat.data).toMatchObject({
      incidentId,
      emailsSent: 0,
      emailsDuplicate: 2,
    });
    expect(sentMessages).toHaveLength(2);

    // Audit log recorded incident.notify.
    const notifyAudit = await db
      .select()
      .from(adminActions)
      .where(
        and(eq(adminActions.adminLabel, admin.email), eq(adminActions.action, "incident.notify"))
      );
    expect(notifyAudit.length).toBeGreaterThanOrEqual(1);

    // Customer dashboard notices are strictly isolated per tenant.
    const adaNotices = (await callApi(app, "projects.securityNotices", undefined, ada.cookie))
      .data as readonly TenantSecurityNotice[];
    const bobNotices = (await callApi(app, "projects.securityNotices", undefined, bob.cookie))
      .data as readonly TenantSecurityNotice[];
    const carolNotices = (await callApi(app, "projects.securityNotices", undefined, carol.cookie))
      .data as readonly TenantSecurityNotice[];

    expect(adaNotices).toHaveLength(1);
    expect(adaNotices[0].affectedApps).toEqual([
      {
        projectId: adaOrders.id,
        projectName: "Ada Orders",
        keptData: ["Customer delivery addresses"],
      },
    ]);
    expect(JSON.stringify(adaNotices)).not.toContain("Bob Invoices");

    expect(bobNotices).toHaveLength(1);
    expect(bobNotices[0].affectedApps).toEqual([
      {
        projectId: bobInvoices.id,
        projectName: "Bob Invoices",
        keptData: ["Client tax IDs"],
      },
    ]);
    expect(JSON.stringify(bobNotices)).not.toContain("Ada Orders");

    expect(carolNotices).toEqual([]);

    // Deleting an affected project preserves the incident and target snapshot.
    await deleteProjectRows(db, adaOrders.id);
    const [incidentRow] = await db
      .select()
      .from(securityIncidents)
      .where(eq(securityIncidents.id, incidentId));
    expect(incidentRow).toBeDefined();

    const targetRows: readonly SecurityIncidentTarget[] = await db
      .select()
      .from(securityIncidentTargets)
      .where(eq(securityIncidentTargets.incidentId, incidentId));
    expect(targetRows).toHaveLength(2);
    const preservedAda = targetRows.find((row) => row.projectName === "Ada Orders");
    expect(preservedAda).toMatchObject({
      projectId: null,
      tenantId: ada.tenantId,
      projectName: "Ada Orders",
      keptData: ["Customer delivery addresses"],
    });
  });

  it("refuses recording an incident with empty criteria or no matching apps", async () => {
    const admin = await aSignedInAdmin(app, deps);
    const base = {
      title: "Empty test",
      summary: "Summary",
      startedAt: new Date("2026-04-02T10:00:00Z"),
      discoveredAt: new Date("2026-04-03T10:00:00Z"),
      dataAffected: "None",
      actionsTaken: "None",
      ownerGuidance: "None",
    };

    const empty = await callApi(
      app,
      "admin.incidents.record",
      { ...base, selection: {} },
      admin.cookie
    );
    expect(empty.code).toBe("BAD_REQUEST");

    const noMatches = await callApi(
      app,
      "admin.incidents.record",
      { ...base, selection: { packageName: `no-such-pkg-${randomUUID()}` } },
      admin.cookie
    );
    expect(noMatches.code).toBe("BAD_REQUEST");
  });
});
