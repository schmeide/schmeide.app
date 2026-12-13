import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import { projectDomains, projects } from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import {
  getConnectedCustomDomain,
  recheckAllConnectedDomains,
  type DnsResolver,
} from "../services/domains.ts";
import { createPlatformEmailService, type MailMessage } from "../services/email.ts";
import { createProject, deleteProjectRows } from "../services/projects.ts";
import { aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");

const sent: MailMessage[] = [];

type FakeZone = {
  txt: readonly string[];
  cname: readonly string[];
  ns: readonly string[];
  a: readonly string[];
};

const zones = new Map<string, Partial<FakeZone>>();

const fakeDns: DnsResolver = {
  resolveTxt: vi.fn(async (hostname: string) => zones.get(hostname)?.txt ?? []),
  resolveCname: vi.fn(async (hostname: string) => zones.get(hostname)?.cname ?? []),
  resolveNs: vi.fn(async (hostname: string) => zones.get(hostname)?.ns ?? []),
  resolve4: vi.fn(async (hostname: string) => zones.get(hostname)?.a ?? []),
};

const emailService = createPlatformEmailService(db, {
  send: async (message) => {
    sent.push(message);
  },
});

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
  email: emailService,
  publicUrl: "https://schmeide.test",
  appsDomain: "apps.schmeide.test",
  dns: fakeDns,
};

const app = buildApp(deps);
afterAll(async () => {
  await db.delete(projectDomains);
  await app.close();
  await db.$client.end();
});

beforeEach(async () => {
  await db.delete(projectDomains);
  zones.clear();
  sent.length = 0;
  vi.clearAllMocks();
});

const makeUniqueDomain = (prefix: string) => `${prefix}.${randomUUID().slice(0, 8)}.example`;

describe("custom domains API & service (#87)", () => {
  it("rejects invalid hostnames, Schmeide addresses, and apex domains with a suggestion", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Validation Owner" });
    const project = await createProject(db, { name: "Orders", tenantId: owner.tenantId });

    for (const bad of ["schmeide.app", "orders.schmeide.app", "apps.schmeide.com", "127.0.0.1"]) {
      const response = await callApi(
        app,
        "projects.connectDomain",
        { id: project.id, domain: bad },
        owner.cookie
      );
      expect(response.code).toBe("BAD_REQUEST");
    }

    const apex = await callApi(
      app,
      "projects.connectDomain",
      { id: project.id, domain: "mybakery.com" },
      owner.cookie
    );
    expect(apex.code).toBe("BAD_REQUEST");
    expect(apex.message).toContain("app.mybakery.com");
  });

  it("connects, detects provider, verifies through securing to connected, stores foundRecords, and updates needsAttention", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Bakery Owner" });
    const project = await createProject(db, { name: "Order Book", tenantId: owner.tenantId });
    await db
      .update(projects)
      .set({ host: `orders-${project.id}` })
      .where(eq(projects.id, project.id));

    const domain = makeUniqueDomain("orders");
    const apex = domain.split(".").slice(1).join(".");
    zones.set(apex, { ns: ["dana.ns.cloudflare.com", "walt.ns.cloudflare.com"] });

    // Before setup: projects.domain returns null.
    const initial = await callApi(app, "projects.domain", { id: project.id }, owner.cookie);
    expect(initial.status).toBe(200);
    expect(initial.data).toBeNull();

    // Connect domain: provider detected from NS, state is waiting_records.
    const connected = await callApi(
      app,
      "projects.connectDomain",
      { id: project.id, domain: `HTTPS://${domain.toUpperCase()}/` },
      owner.cookie
    );
    expect(connected.status).toBe(200);
    expect(connected.data).toMatchObject({
      projectId: project.id,
      domain,
      state: "waiting_records",
      provider: "cloudflare",
      cnameTarget: `orders-${project.id}.apps.schmeide.test`,
      lastError: null,
      lastCheckedAt: null,
      connectedAt: null,
    });
    expect(typeof connected.data.createdAt).toBe("string");
    expect(typeof connected.data.shareToken).toBe("string");
    expect(connected.data.shareToken.length).toBe(64);
    expect(connected.data.expectedRecords).toHaveLength(2);
    const [txtSpec, cnameSpec] = connected.data.expectedRecords as readonly {
      readonly type: string;
      readonly host: string;
      readonly value: string;
    }[];
    expect(txtSpec.type).toBe("TXT");
    expect(txtSpec.host).toBe(`_schmeide.${domain}`);
    expect(cnameSpec).toEqual({
      type: "CNAME",
      host: domain,
      value: `orders-${project.id}.apps.schmeide.test`,
    });

    // Wrong CNAME -> records_wrong with foundRecords stored side by side and needsAttention entry.
    zones.set(txtSpec.host, { txt: [txtSpec.value] });
    zones.set(domain, { cname: ["wrong-host.example"] });
    const wrong = await callApi(app, "projects.verifyDomain", { id: project.id }, owner.cookie);
    expect(wrong.status).toBe(200);
    expect(wrong.data.state).toBe("records_wrong");
    expect(wrong.data.foundRecords).toEqual({
      txtValues: [txtSpec.value],
      cnameValues: ["wrong-host.example"],
      aValues: [],
    });
    expect(wrong.data.lastError).toContain("wrong-host.example");
    expect(typeof wrong.data.lastCheckedAt).toBe("string");

    const attentionWrong = await callApi(app, "projects.needsAttention", undefined, owner.cookie);
    expect(attentionWrong.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "domain_needs_attention",
          projectId: project.id,
          domain,
          domainState: "records_wrong",
        }),
      ])
    );

    // Fix CNAME -> first verify enters securing, second verify enters connected and emails owners.
    zones.set(domain, { cname: [cnameSpec.value] });
    const securing = await callApi(app, "projects.verifyDomain", { id: project.id }, owner.cookie);
    expect(securing.status).toBe(200);
    expect(securing.data.state).toBe("securing");
    expect(securing.data.lastError).toBeNull();
    expect(await getConnectedCustomDomain(db, project.id)).toBeNull();

    const live = await callApi(app, "projects.verifyDomain", { id: project.id }, owner.cookie);
    expect(live.status).toBe(200);
    expect(live.data.state).toBe("connected");
    expect(live.data.lastError).toBeNull();
    expect(typeof live.data.connectedAt).toBe("string");
    expect(await getConnectedCustomDomain(db, project.id)).toBe(domain);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(owner.email);
    expect(sent[0].subject).toContain(domain);

    // Connected domain clears needsAttention.
    const attentionLive = await callApi(app, "projects.needsAttention", undefined, owner.cookie);
    expect(
      (
        attentionLive.data as readonly { readonly kind: string; readonly projectId?: number }[]
      ).some((item) => item.kind === "domain_needs_attention" && item.projectId === project.id)
    ).toBe(false);
  });

  it("refuses hijacking a connected domain from another business until it is released", async () => {
    const tenantA = await aSignedInPerson(app, deps, { name: "Owner A" });
    const tenantB = await aSignedInPerson(app, deps, { name: "Owner B" });
    const projectA = await createProject(db, { name: "App A", tenantId: tenantA.tenantId });
    const projectB = await createProject(db, { name: "App B", tenantId: tenantB.tenantId });
    const domain = makeUniqueDomain("shop");

    const setupA = await callApi(
      app,
      "projects.connectDomain",
      { id: projectA.id, domain },
      tenantA.cookie
    );
    const [txtSpec, cnameSpec] = setupA.data.expectedRecords as readonly {
      readonly host: string;
      readonly value: string;
    }[];
    zones.set(txtSpec.host, { txt: [txtSpec.value] });
    zones.set(domain, { cname: [cnameSpec.value] });

    // Tenant A verifies into securing -> already active, so tenant B cannot hijack it.
    const securingA = await callApi(
      app,
      "projects.verifyDomain",
      { id: projectA.id },
      tenantA.cookie
    );
    expect(securingA.data.state).toBe("securing");

    const hijackDuringSecuring = await callApi(
      app,
      "projects.connectDomain",
      { id: projectB.id, domain },
      tenantB.cookie
    );
    expect(hijackDuringSecuring.code).toBe("CONFLICT");

    // Tenant A finishes connecting -> still blocked for tenant B.
    const liveA = await callApi(app, "projects.verifyDomain", { id: projectA.id }, tenantA.cookie);
    expect(liveA.data.state).toBe("connected");

    const hijackDuringConnected = await callApi(
      app,
      "projects.connectDomain",
      { id: projectB.id, domain },
      tenantB.cookie
    );
    expect(hijackDuringConnected.code).toBe("CONFLICT");

    // Tenant A removes domain -> tenant B can now connect it cleanly.
    const removed = await callApi(
      app,
      "projects.removeDomain",
      { id: projectA.id },
      tenantA.cookie
    );
    expect(removed.status).toBe(200);
    expect(removed.data).toEqual({ removed: true });

    const claimedByB = await callApi(
      app,
      "projects.connectDomain",
      { id: projectB.id, domain },
      tenantB.cookie
    );
    expect(claimedByB.status).toBe(200);
    expect(claimedByB.data.domain).toBe(domain);

    // Deleting project B's rows also releases the domain.
    await deleteProjectRows(db, projectB.id);
    const leftover = await db
      .select()
      .from(projectDomains)
      .where(eq(projectDomains.projectId, projectB.id));
    expect(leftover).toEqual([]);
  });

  it("exposes ONLY DNS setup records on the public unsigned domains.sharedSteps endpoint", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Secret Owner" });
    const project = await createProject(db, { name: "Secret Payroll", tenantId: owner.tenantId });
    const domain = makeUniqueDomain("portal");
    const apex = domain.split(".").slice(1).join(".");
    zones.set(apex, { ns: ["ns15.domaincontrol.com"] });

    const created = await callApi(
      app,
      "projects.connectDomain",
      { id: project.id, domain },
      owner.cookie
    );
    const token = created.data.shareToken as string;

    // Unsigned request (empty cookie) succeeds and returns strictly the public field allowlist.
    const shared = await callApi(app, "domains.sharedSteps", { token });
    expect(shared.status).toBe(200);
    expect(Object.keys(shared.data).sort()).toEqual([
      "domain",
      "expectedRecords",
      "foundRecords",
      "lastCheckedAt",
      "provider",
      "state",
    ]);
    expect(shared.data).toMatchObject({
      domain,
      provider: "godaddy",
      state: "waiting_records",
      lastCheckedAt: null,
    });
    const serialized = JSON.stringify(shared.data);
    expect(serialized).not.toContain("Secret Payroll");
    expect(serialized).not.toContain(owner.email);
    expect(serialized).not.toContain(token);

    // Unknown token returns NOT_FOUND.
    const missing = await callApi(app, "domains.sharedSteps", { token: "nonexistent-token" });
    expect(missing.code).toBe("NOT_FOUND");
  });

  it("re-checks connected domains periodically, marks lapsed records stopped_working, emails owners, and isolates errors", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Recheck Owner" });
    const project = await createProject(db, { name: "Bookings", tenantId: owner.tenantId });
    const domain = makeUniqueDomain("bookings");

    const setup = await callApi(
      app,
      "projects.connectDomain",
      { id: project.id, domain },
      owner.cookie
    );
    const [txtSpec, cnameSpec] = setup.data.expectedRecords as readonly {
      readonly host: string;
      readonly value: string;
    }[];
    zones.set(txtSpec.host, { txt: [txtSpec.value] });
    zones.set(domain, { cname: [cnameSpec.value] });

    // Verify into connected.
    await callApi(app, "projects.verifyDomain", { id: project.id }, owner.cookie);
    await callApi(app, "projects.verifyDomain", { id: project.id }, owner.cookie);
    sent.length = 0;

    // Customer accidentally deletes their CNAME at their DNS host.
    zones.set(domain, { cname: [] });

    const summary = await recheckAllConnectedDomains(db, {
      dns: fakeDns,
      email: emailService,
      publicUrl: "https://schmeide.test",
    });
    expect(summary.checked).toBeGreaterThanOrEqual(1);
    expect(summary.transitioned).toBeGreaterThanOrEqual(1);
    expect(summary.errors).toEqual([]);

    const after = await callApi(app, "projects.domain", { id: project.id }, owner.cookie);
    expect(after.data.state).toBe("stopped_working");
    expect(after.data.lastError).toBeTruthy();

    // Owner received domainNeedsAttention email.
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(owner.email);
    expect(sent[0].subject).toContain(domain);
    expect(sent[0].text).toContain(`/projects/${project.id}/settings`);

    // Dashboard needsAttention flags stopped_working.
    const attention = await callApi(app, "projects.needsAttention", undefined, owner.cookie);
    expect(attention.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "domain_needs_attention",
          projectId: project.id,
          domain,
          domainState: "stopped_working",
        }),
      ])
    );

    // Per-domain error isolation: a failure checking one domain never stops others.
    const failingProject = await createProject(db, {
      name: "Failing Cert Check",
      tenantId: owner.tenantId,
    });
    const healthyProject = await createProject(db, {
      name: "Healthy Recheck",
      tenantId: owner.tenantId,
    });
    const failingDomain = makeUniqueDomain("boom");
    const healthyDomain = makeUniqueDomain("ok");

    const failSetup = await callApi(
      app,
      "projects.connectDomain",
      { id: failingProject.id, domain: failingDomain },
      owner.cookie
    );
    const okSetup = await callApi(
      app,
      "projects.connectDomain",
      { id: healthyProject.id, domain: healthyDomain },
      owner.cookie
    );
    const [failTxt, failCname] = failSetup.data.expectedRecords as readonly {
      readonly host: string;
      readonly value: string;
    }[];
    const [okTxt, okCname] = okSetup.data.expectedRecords as readonly {
      readonly host: string;
      readonly value: string;
    }[];
    zones.set(failTxt.host, { txt: [failTxt.value] });
    zones.set(failingDomain, { cname: [failCname.value] });
    zones.set(okTxt.host, { txt: [okTxt.value] });
    zones.set(healthyDomain, { cname: [okCname.value] });

    const isolated = await recheckAllConnectedDomains(db, {
      dns: fakeDns,
      isCertReady: async ({ domain: checkedDomain }) => {
        if (checkedDomain === failingDomain) throw new Error("cert lookup boom");
        return true;
      },
    });
    expect(isolated.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          projectId: failingProject.id,
          domain: failingDomain,
          message: "cert lookup boom",
        }),
      ])
    );
    const healthyAfter = await callApi(
      app,
      "projects.domain",
      { id: healthyProject.id },
      owner.cookie
    );
    expect(healthyAfter.data.state).toBe("connected");
  });
});
