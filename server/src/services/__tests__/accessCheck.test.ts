import { describe, expect, it, vi } from "vitest";
import {
  ACCESS_CHECK_PROMPT_RULES,
  checkPublicFormRateLimit,
  checkRoleAndIdorAccess,
  formatAccessViolations,
  validateAccessManifest,
  type AppAccessManifest,
} from "../accessCheck.ts";

const BASE_URL = "https://invoices-demo.apps.schmeide.app";

const baseManifest = (): AppAccessManifest => ({
  routes: [
    {
      path: "/api/invoices",
      method: "GET",
      resource: "invoices",
      visibility: "own",
      allowedKinds: ["staff", "client"],
    },
    {
      path: "/api/invoices/:id",
      method: "GET",
      resource: "invoices",
      visibility: "own",
      allowedKinds: ["staff", "client"],
      idParam: "id",
    },
    {
      path: "/api/admin/summary",
      method: "GET",
      resource: "summary",
      visibility: "everyone",
      allowedKinds: ["staff"],
    },
  ],
  seededUsers: [
    {
      kind: "staff",
      userId: "staff-1",
      email: "staff1@example.com",
      authHeaders: { Authorization: "Bearer staff-1" },
      ownRecordIds: { invoices: ["201"] },
    },
    {
      kind: "staff",
      userId: "staff-2",
      email: "staff2@example.com",
      authHeaders: { Authorization: "Bearer staff-2" },
      ownRecordIds: { invoices: ["202"] },
    },
    {
      kind: "client",
      userId: "client-1",
      email: "client1@example.com",
      authHeaders: { Authorization: "Bearer client-1" },
      ownRecordIds: { invoices: ["101"] },
    },
    {
      kind: "client",
      userId: "client-2",
      email: "client2@example.com",
      authHeaders: { Authorization: "Bearer client-2" },
      ownRecordIds: { invoices: ["102"] },
    },
  ],
});

type SimulatedInvoice = {
  readonly id: string;
  readonly ownerId: string;
  readonly total: number;
};

const INVOICES: readonly SimulatedInvoice[] = [
  { id: "101", ownerId: "client-1", total: 120 },
  { id: "102", ownerId: "client-2", total: 240 },
  { id: "201", ownerId: "staff-1", total: 500 },
  { id: "202", ownerId: "staff-2", total: 750 },
];

const actorFromHeaders = (
  headers?: ConstructorParameters<typeof Headers>[0]
): { readonly kind: "staff" | "client"; readonly userId: string } | null => {
  const auth = new Headers(headers).get("Authorization");
  if (!auth?.startsWith("Bearer ")) return null;
  const userId = auth.slice("Bearer ".length).trim();
  if (userId.startsWith("staff-")) return { kind: "staff", userId };
  if (userId.startsWith("client-")) return { kind: "client", userId };
  return null;
};

describe("validateAccessManifest", () => {
  it("passes when routes and at least two distinct seeded users with records exist per kind", () => {
    const result = validateAccessManifest(baseManifest(), ["staff", "client"]);

    expect(result).toEqual({ valid: true, errors: [] });
  });

  it("fails loudly when the manifest or route list is missing", () => {
    const missing = validateAccessManifest(null, ["staff", "client"]);
    expect(missing.valid).toBe(false);
    expect(missing.errors[0]).toMatch(/manifest/i);

    const emptyRoutes = validateAccessManifest({ ...baseManifest(), routes: [] }, [
      "staff",
      "client",
    ]);
    expect(emptyRoutes.valid).toBe(false);
    expect(emptyRoutes.errors.join("\n")).toMatch(/route/i);
  });

  it("fails loudly when a kind has fewer than two distinct seeded people or lacks owned records", () => {
    const oneClientManifest: AppAccessManifest = {
      ...baseManifest(),
      seededUsers: baseManifest().seededUsers.filter((user) => user.userId !== "client-2"),
    };
    const oneClientResult = validateAccessManifest(oneClientManifest, ["staff", "client"]);
    expect(oneClientResult.valid).toBe(false);
    expect(oneClientResult.errors.join("\n")).toMatch(/client/i);
    expect(oneClientResult.errors.join("\n")).toMatch(/2|two/i);

    const missingRecordsManifest: AppAccessManifest = {
      ...baseManifest(),
      seededUsers: baseManifest().seededUsers.map((user) =>
        user.userId === "client-2" ? { ...user, ownRecordIds: {} } : user
      ),
    };
    const missingRecordsResult = validateAccessManifest(missingRecordsManifest, [
      "staff",
      "client",
    ]);
    expect(missingRecordsResult.valid).toBe(false);
    expect(missingRecordsResult.errors.join("\n")).toMatch(/client-2/);
    expect(missingRecordsResult.errors.join("\n")).toMatch(/invoices|record/i);

    const sharedRecordManifest: AppAccessManifest = {
      ...baseManifest(),
      seededUsers: baseManifest().seededUsers.map((user) =>
        user.userId === "client-2" ? { ...user, ownRecordIds: { invoices: ["101"] } } : user
      ),
    };
    const sharedRecordResult = validateAccessManifest(sharedRecordManifest, ["staff", "client"]);
    expect(sharedRecordResult.valid).toBe(false);
    expect(sharedRecordResult.errors.join("\n")).toMatch(/101/);
  });
});

describe("checkRoleAndIdorAccess", () => {
  it("Fixture 1: fails loudly on an IDOR address-number hole naming the route, who asked, and whose record came back", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const path = new URL(String(url)).pathname;
      const actor = actorFromHeaders(init?.headers);
      if (!actor) return new Response(null, { status: 401 });

      if (path === "/api/admin/summary") {
        if (actor.kind !== "staff") return new Response(null, { status: 403 });
        return Response.json({ totalInvoices: INVOICES.length });
      }

      if (path === "/api/invoices") {
        const rows =
          actor.kind === "staff"
            ? INVOICES
            : INVOICES.filter((invoice) => invoice.ownerId === actor.userId);
        return Response.json(rows);
      }

      const detailMatch = /^\/api\/invoices\/([^/]+)$/.exec(path);
      if (detailMatch) {
        // Bug: checks sign-in, but forgets to check invoice ownership!
        const invoice = INVOICES.find((row) => row.id === detailMatch[1]);
        if (!invoice) return new Response(null, { status: 404 });
        return Response.json(invoice);
      }

      return new Response(null, { status: 404 });
    });

    const result = await checkRoleAndIdorAccess({
      baseUrl: BASE_URL,
      manifest: baseManifest(),
      fetchFn: fetchMock,
    });

    expect(result.passed).toBe(false);
    expect(result.checkedCalls).toBeGreaterThan(0);

    const client1ReadsClient2 = result.violations.find(
      (violation) =>
        violation.kind === "idor_detail_leak" &&
        violation.path === "/api/invoices/102" &&
        violation.actorUserId === "client-1" &&
        violation.ownerUserId === "client-2" &&
        violation.recordId === "102"
    );
    expect(client1ReadsClient2).toBeDefined();
    expect(client1ReadsClient2?.message).toContain("GET /api/invoices/102");
    expect(client1ReadsClient2?.message).toContain("client-1");
    expect(client1ReadsClient2?.message).toContain("client-2");
    expect(client1ReadsClient2?.message).toContain("102");

    const formatted = formatAccessViolations(result.violations);
    expect(formatted).toContain("GET /api/invoices/102");
    expect(formatted).toContain("client-1");
    expect(formatted).toContain("client-2");
  });

  it("fails loudly when a list endpoint leaks another user's records or a disallowed role reaches a staff route", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const path = new URL(String(url)).pathname;
      const actor = actorFromHeaders(init?.headers);
      if (!actor) return new Response(null, { status: 401 });

      // Bug 1: /api/admin/summary allows clients!
      if (path === "/api/admin/summary") {
        return Response.json({ totalInvoices: INVOICES.length });
      }

      // Bug 2: /api/invoices returns everyone's invoices to clients!
      if (path === "/api/invoices") {
        return Response.json({ items: INVOICES });
      }

      const detailMatch = /^\/api\/invoices\/([^/]+)$/.exec(path);
      if (detailMatch) {
        const invoice = INVOICES.find((row) => row.id === detailMatch[1]);
        if (!invoice) return new Response(null, { status: 404 });
        if (actor.kind !== "staff" && invoice.ownerId !== actor.userId) {
          return new Response(null, { status: 403 });
        }
        return Response.json(invoice);
      }

      return new Response(null, { status: 404 });
    });

    const result = await checkRoleAndIdorAccess({
      baseUrl: BASE_URL,
      manifest: baseManifest(),
      fetchFn: fetchMock,
    });

    expect(result.passed).toBe(false);
    expect(
      result.violations.some(
        (violation) =>
          violation.kind === "role_boundary" &&
          violation.path === "/api/admin/summary" &&
          violation.actorKind === "client" &&
          violation.actorUserId === "client-1"
      )
    ).toBe(true);
    expect(
      result.violations.some(
        (violation) =>
          violation.kind === "idor_list_leak" &&
          violation.path === "/api/invoices" &&
          violation.actorUserId === "client-1" &&
          violation.ownerUserId === "client-2" &&
          violation.recordId === "102"
      )
    ).toBe(true);
  });

  it("Fixture 2: passes with 0 violations when staff see everything, clients see only their own, and signed-out is refused", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const path = new URL(String(url)).pathname;
      const actor = actorFromHeaders(init?.headers);
      if (!actor) return new Response(null, { status: 401 });

      if (path === "/api/admin/summary") {
        if (actor.kind !== "staff") return new Response(null, { status: 403 });
        return Response.json({ totalInvoices: INVOICES.length });
      }

      if (path === "/api/invoices") {
        const rows =
          actor.kind === "staff"
            ? INVOICES
            : INVOICES.filter((invoice) => invoice.ownerId === actor.userId);
        return Response.json(rows);
      }

      const detailMatch = /^\/api\/invoices\/([^/]+)$/.exec(path);
      if (detailMatch) {
        const invoice = INVOICES.find((row) => row.id === detailMatch[1]);
        if (!invoice) return new Response(null, { status: 404 });
        if (actor.kind !== "staff" && invoice.ownerId !== actor.userId) {
          return new Response(null, { status: 403 });
        }
        return Response.json(invoice);
      }

      return new Response(null, { status: 404 });
    });

    const result = await checkRoleAndIdorAccess({
      baseUrl: BASE_URL,
      manifest: baseManifest(),
      fetchFn: fetchMock,
    });

    expect(result.passed).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.checkedCalls).toBeGreaterThan(0);
  });

  it("accepts HTTP 404 for cross-user detail requests and fails when signed-out requests return 200", async () => {
    const hidingExistenceFetch = vi.fn<typeof fetch>(async (url, init) => {
      const path = new URL(String(url)).pathname;
      const actor = actorFromHeaders(init?.headers);
      if (!actor) return new Response(null, { status: 401 });
      if (path === "/api/admin/summary") {
        return actor.kind === "staff"
          ? Response.json({ totalInvoices: INVOICES.length })
          : new Response(null, { status: 403 });
      }
      if (path === "/api/invoices") {
        const rows =
          actor.kind === "staff"
            ? INVOICES
            : INVOICES.filter((invoice) => invoice.ownerId === actor.userId);
        return Response.json(rows);
      }
      const detailMatch = /^\/api\/invoices\/([^/]+)$/.exec(path);
      if (detailMatch) {
        const invoice = INVOICES.find((row) => row.id === detailMatch[1]);
        if (!invoice || (actor.kind !== "staff" && invoice.ownerId !== actor.userId)) {
          return new Response(null, { status: 404 });
        }
        return Response.json(invoice);
      }
      return new Response(null, { status: 404 });
    });

    const okResult = await checkRoleAndIdorAccess({
      baseUrl: BASE_URL,
      manifest: baseManifest(),
      fetchFn: hidingExistenceFetch,
    });
    expect(okResult.passed).toBe(true);
    expect(okResult.violations).toEqual([]);

    const leakySignedOutFetch = vi.fn<typeof fetch>(async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === "/api/invoices" && !actorFromHeaders(init?.headers)) {
        return Response.json([]);
      }
      return hidingExistenceFetch(url, init);
    });

    const failedResult = await checkRoleAndIdorAccess({
      baseUrl: BASE_URL,
      manifest: baseManifest(),
      fetchFn: leakySignedOutFetch,
    });
    expect(failedResult.passed).toBe(false);
    expect(
      failedResult.violations.some(
        (violation) =>
          violation.kind === "unauthenticated_access" &&
          violation.path === "/api/invoices" &&
          violation.status === 200
      )
    ).toBe(true);
  });

  it("fails immediately with invalid_manifest when expectedKinds are missing seeded users", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const result = await checkRoleAndIdorAccess({
      baseUrl: BASE_URL,
      manifest: baseManifest(),
      expectedKinds: ["staff", "client", "driver"],
      fetchFn: fetchMock,
    });

    expect(result.passed).toBe(false);
    expect(result.checkedCalls).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.violations[0]?.kind).toBe("invalid_manifest");
    expect(result.violations[0]?.message).toMatch(/driver/i);
  });

  it("Fixture 3: fails when an app returns 500 on authorized requests instead of passing as isolated", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const path = new URL(String(url)).pathname;
      const actor = actorFromHeaders(init?.headers);
      if (!actor) return new Response(null, { status: 401 });

      if (path === "/api/admin/summary") {
        if (actor.kind !== "staff") return new Response(null, { status: 403 });
        return new Response("Internal Server Error", { status: 500 });
      }

      if (path === "/api/invoices") {
        return new Response("Internal Server Error", { status: 500 });
      }

      const detailMatch = /^\/api\/invoices\/([^/]+)$/.exec(path);
      if (detailMatch) {
        const invoice = INVOICES.find((row) => row.id === detailMatch[1]);
        if (actor.kind !== "staff" && invoice?.ownerId !== actor.userId) {
          return new Response(null, { status: 403 });
        }
        return new Response("Internal Server Error", { status: 500 });
      }

      return new Response(null, { status: 500 });
    });

    const result = await checkRoleAndIdorAccess({
      baseUrl: BASE_URL,
      manifest: baseManifest(),
      fetchFn: fetchMock,
    });

    expect(result.passed).toBe(false);
    expect(
      result.violations.some(
        (violation) =>
          violation.kind === "authorized_request_failed" &&
          violation.path === "/api/invoices/101" &&
          violation.actorUserId === "client-1" &&
          violation.status === 500
      )
    ).toBe(true);
  });
});

describe("checkPublicFormRateLimit", () => {
  it("Fixture 4a: passes when a public booking form refuses with 429 by the 100th request", async () => {
    let count = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      count += 1;
      return new Response(null, { status: count >= 100 ? 429 : 201 });
    });

    const result = await checkPublicFormRateLimit({
      baseUrl: BASE_URL,
      routes: [
        { path: "/api/bookings", method: "POST", public: true },
        { path: "/api/status", method: "GET", public: true },
        { path: "/api/invoices", method: "GET", allowedKinds: ["staff"] },
      ],
      fetchFn: fetchMock,
    });

    expect(result).toEqual({
      passed: true,
      checkedRoutes: 1,
      checkedCalls: 100,
      violations: [],
    });
    expect(fetchMock).toHaveBeenCalledTimes(100);
  });

  it("Fixture 4b: fails loudly naming the route when 100 requests all succeed without 429", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("{}", { status: 201 }));

    const result = await checkPublicFormRateLimit({
      baseUrl: BASE_URL,
      routes: [{ path: "/api/bookings", method: "POST", public: true }],
      fetchFn: fetchMock,
    });

    expect(result.passed).toBe(false);
    expect(result.checkedRoutes).toBe(1);
    expect(result.checkedCalls).toBe(100);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({
      kind: "rate_limit_missing",
      method: "POST",
      path: "/api/bookings",
      status: 201,
    });
    expect(result.violations[0].message).toContain("POST /api/bookings");
    expect(result.violations[0].message).toContain("429");
  });

  it("also checks sign-in or private routes explicitly marked rateLimited: true", async () => {
    let count = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      count += 1;
      return new Response(null, { status: count >= 10 ? 429 : 401 });
    });

    const result = await checkPublicFormRateLimit({
      baseUrl: BASE_URL,
      routes: [{ path: "/api/auth/sign-in", method: "POST", rateLimited: true }],
      fetchFn: fetchMock,
    });

    expect(result).toEqual({
      passed: true,
      checkedRoutes: 1,
      checkedCalls: 10,
      violations: [],
    });
  });
});

describe("ACCESS_CHECK_PROMPT_RULES", () => {
  it("documents route-listing, seeded users per kind, ownership checks, and rate limiting without forbidden words", () => {
    expect(ACCESS_CHECK_PROMPT_RULES).toMatch(/their own/i);
    expect(ACCESS_CHECK_PROMPT_RULES).toMatch(/two/i);
    expect(ACCESS_CHECK_PROMPT_RULES).toMatch(/429/);
    expect(ACCESS_CHECK_PROMPT_RULES).toMatch(/rate[- ]limit/i);
    expect(ACCESS_CHECK_PROMPT_RULES.toLowerCase()).not.toContain("attached");
  });
});
