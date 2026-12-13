import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import { builds, projects } from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import { createLocalFileStore } from "../services/fileStore.ts";
import { setTenantSpendingLimits } from "../services/metering.ts";
import { createProject, transition } from "../services/projects.ts";
import { LOGO_MAX_BYTES } from "../services/site.ts";
import {
  JPEG,
  PNG,
  WEBP,
  exifPayload,
  jpegSegment,
  jpegWith,
  pngChunk,
  pngWith,
} from "../services/__tests__/fileFixtures.ts";
import { aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const db = createDb(process.env.DATABASE_URL ?? "");
const dataDir = mkdtempSync(join(tmpdir(), "schmeide-projects-api-"));
const fileStore = createLocalFileStore(dataDir);

const start = vi.fn(async () => ({}) as never);
const deps: AppContext = {
  db,
  workflows: { start, getHandle: vi.fn() as never },
  taskQueue: "test",
  interviewer: vi.fn(),
  siteFetcher: vi.fn(),
  websiteReader: vi.fn(),
  files: fileStore,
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
});

const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const ICO = Buffer.from("0000010001001010000001002000", "hex");

describe("projects.needsAttention (#89)", () => {
  it("flags failed latest builds and ignores canceled builds and other businesses", async () => {
    const owner = await aSignedInPerson(app, deps);
    const other = await aSignedInPerson(app, deps, { name: "Mallory" });

    const failed = await createProject(db, { name: "Invoices", tenantId: owner.tenantId });
    await db
      .update(projects)
      .set({ status: "failed", pageTitle: "Maple Invoices" })
      .where(eq(projects.id, failed.id));
    const failedAt = new Date("2026-12-10T12:00:00Z");
    await db.insert(builds).values({
      projectId: failed.id,
      kind: "initial",
      request: "Build it",
      status: "failed",
      startedAt: failedAt,
      finishedAt: failedAt,
    });

    const canceled = await createProject(db, { name: "Canceled App", tenantId: owner.tenantId });
    await transition(db, canceled.id, ["draft"], { status: "failed" });
    await db.insert(builds).values({
      projectId: canceled.id,
      kind: "initial",
      request: "Build it",
      status: "canceled",
      finishedAt: failedAt,
    });

    const foreign = await createProject(db, { name: "Foreign App", tenantId: other.tenantId });
    await transition(db, foreign.id, ["draft"], { status: "failed" });
    await db.insert(builds).values({
      projectId: foreign.id,
      kind: "initial",
      request: "Build it",
      status: "failed",
      finishedAt: failedAt,
    });

    const answer = await callApi(app, "projects.needsAttention", undefined, owner.cookie);
    expect(answer.status).toBe(200);
    expect(answer.data).toEqual([
      {
        kind: "failed_build",
        projectId: failed.id,
        projectName: "Invoices",
        projectPageTitle: "Maple Invoices",
        projectSlug: failed.slug,
        failedAt: failedAt.toISOString(),
      },
    ]);
  });

  it("emits spending_warning at 80% and spending_limit at 100% of the monthly limit", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await createProject(db, { name: "Shop", tenantId: owner.tenantId });
    await transition(db, project.id, ["draft"], { status: "live" });
    await setTenantSpendingLimits(db, owner.tenantId, {
      monthlyLimitUsd: 10,
      confirmAboveUsd: null,
    });

    await db.insert(builds).values({
      projectId: project.id,
      kind: "change",
      request: "Add filters",
      status: "passed",
      charged: true,
      chargedUsd: 8.5,
      finishedAt: new Date(),
    });

    const warning = await callApi(app, "projects.needsAttention", undefined, owner.cookie);
    expect(warning.data).toEqual([
      {
        kind: "spending_warning",
        monthCostUsd: 8.5,
        effectiveLimitUsd: 10,
        remainingUsd: 1.5,
        hasHardLimit: true,
      },
    ]);

    await db.insert(builds).values({
      projectId: project.id,
      kind: "change",
      request: "Add export",
      status: "passed",
      charged: true,
      chargedUsd: 1.5,
      finishedAt: new Date(),
    });

    const reached = await callApi(app, "projects.needsAttention", undefined, owner.cookie);
    expect(reached.data).toEqual([
      {
        kind: "spending_limit",
        monthCostUsd: 10,
        effectiveLimitUsd: 10,
        remainingUsd: 0,
        hasHardLimit: true,
      },
    ]);
  });
});

describe("projects.look and projects.setLook (#89)", () => {
  it("stores, strips, returns, replaces, and clears main color and PNG/JPEG/WebP logos", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await createProject(db, { name: "Bakery", tenantId: owner.tenantId });

    const initial = await callApi(app, "projects.look", { id: project.id }, owner.cookie);
    expect(initial.status).toBe(200);
    expect(initial.data).toEqual({
      brandColor: null,
      hasLogo: false,
      logoMime: null,
      logoDataUrl: null,
    });

    // Upload PNG with tEXt metadata + uppercase hex color.
    const pngWithText = pngWith(pngChunk("tEXt", Buffer.from("Author\0Secret")));
    const setPng = await callApi(
      app,
      "projects.setLook",
      { id: project.id, brandColor: "#2D6A4F", logo: pngWithText.toString("base64") },
      owner.cookie
    );
    expect(setPng.status).toBe(200);
    expect(setPng.data).toMatchObject({
      brandColor: "#2d6a4f",
      hasLogo: true,
      logoMime: "image/png",
    });
    const decodedPng = Buffer.from(
      String(setPng.data.logoDataUrl).replace(/^data:image\/png;base64,/, ""),
      "base64"
    );
    expect(decodedPng.includes(Buffer.from("Secret"))).toBe(false);

    // Internal logo rows stay hidden from files.list.
    const listed = await callApi(app, "files.list", { id: project.id }, owner.cookie);
    expect(listed.data).toEqual([]);

    // Replace with JPEG (with EXIF stripped) while preserving brandColor.
    const jpegWithExif = jpegWith(JPEG, jpegSegment(0xe1, exifPayload(1)));
    const setJpeg = await callApi(
      app,
      "projects.setLook",
      { id: project.id, logo: jpegWithExif.toString("base64") },
      owner.cookie
    );
    expect(setJpeg.status).toBe(200);
    expect(setJpeg.data).toMatchObject({
      brandColor: "#2d6a4f",
      hasLogo: true,
      logoMime: "image/jpeg",
    });
    const decodedJpeg = Buffer.from(
      String(setJpeg.data.logoDataUrl).replace(/^data:image\/jpeg;base64,/, ""),
      "base64"
    );
    expect(decodedJpeg.includes(Buffer.from("SecretCam"))).toBe(false);

    // Replace with WebP.
    const setWebp = await callApi(
      app,
      "projects.setLook",
      { id: project.id, logo: WEBP.toString("base64") },
      owner.cookie
    );
    expect(setWebp.status).toBe(200);
    expect(setWebp.data).toMatchObject({
      brandColor: "#2d6a4f",
      hasLogo: true,
      logoMime: "image/webp",
    });

    // Clear both logo and brandColor.
    const cleared = await callApi(
      app,
      "projects.setLook",
      { id: project.id, brandColor: null, logo: null },
      owner.cookie
    );
    expect(cleared.status).toBe(200);
    expect(cleared.data).toEqual({
      brandColor: null,
      hasLogo: false,
      logoMime: null,
      logoDataUrl: null,
    });
  });

  it("refuses SVG, ICO, oversized logos, damaged PNGs, and invalid colors", async () => {
    const owner = await aSignedInPerson(app, deps);
    const project = await createProject(db, { name: "Clinic", tenantId: owner.tenantId });
    const truncatedPng = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const bigPng = Buffer.concat([PNG, Buffer.alloc(LOGO_MAX_BYTES)]);

    for (const bad of [
      { id: project.id, logo: SVG.toString("base64") },
      { id: project.id, logo: ICO.toString("base64") },
      { id: project.id, logo: bigPng.toString("base64") },
      { id: project.id, logo: truncatedPng.toString("base64") },
      { id: project.id, brandColor: "not-hex" },
    ]) {
      expect((await callApi(app, "projects.setLook", bad, owner.cookie)).code).toBe("BAD_REQUEST");
    }
  });

  it("triggers a deterministic site build on a live project and enforces tenant isolation", async () => {
    const owner = await aSignedInPerson(app, deps);
    const outsider = await aSignedInPerson(app, deps, { name: "Mallory" });
    const project = await createProject(db, { name: "Studio", tenantId: owner.tenantId });
    await transition(db, project.id, ["draft"], { status: "live" });

    expect((await callApi(app, "projects.look", { id: project.id }, outsider.cookie)).code).toBe(
      "NOT_FOUND"
    );
    expect(
      (
        await callApi(
          app,
          "projects.setLook",
          { id: project.id, brandColor: "#123456" },
          outsider.cookie
        )
      ).code
    ).toBe("NOT_FOUND");
    expect(start).not.toHaveBeenCalled();

    const saved = await callApi(
      app,
      "projects.setLook",
      { id: project.id, brandColor: "#123456", logo: PNG.toString("base64") },
      owner.cookie
    );
    expect(saved.status).toBe(200);
    expect(start).toHaveBeenCalledOnce();
    const projectBuilds = await db.select().from(builds).where(eq(builds.projectId, project.id));
    expect(projectBuilds).toEqual([expect.objectContaining({ kind: "site", status: "running" })]);
  });
});
