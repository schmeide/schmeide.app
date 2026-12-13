import { describe, expect, it, vi } from "vitest";
import {
  APP_ACCESS_MODES,
  appInviteIdSchema,
  checkAppAccess,
  defaultAccessMode,
  extractUserKinds,
  generateAuthSecret,
  guardrailsRouteCheck,
  inviteAppUserSchema,
  isAllowedAppUser,
  privateRouteCheck,
  setAccessModeSchema,
  signAppAccessCheck,
  signAppUserToken,
  tierRequiresSignIn,
  verifyAppUserToken,
} from "../appAccess.ts";
import type { SpecSections } from "../spec.ts";

describe("app access schemas", () => {
  it("validates access modes, invite emails, kinds, and ids", () => {
    expect(APP_ACCESS_MODES).toEqual(["invited", "anyone"]);
    expect(setAccessModeSchema.parse({ id: 7, mode: "invited" })).toEqual({
      id: 7,
      mode: "invited",
    });
    expect(setAccessModeSchema.parse({ id: 7, mode: "anyone" })).toEqual({ id: 7, mode: "anyone" });
    expect(() => setAccessModeSchema.parse({ id: 7, mode: "public" })).toThrow();

    expect(
      inviteAppUserSchema.parse({ id: 7, email: "  Alice@Example.COM ", kind: "  Staff  " })
    ).toEqual({
      id: 7,
      email: "alice@example.com",
      kind: "Staff",
    });
    expect(inviteAppUserSchema.parse({ id: 7, email: "bob@example.com" })).toEqual({
      id: 7,
      email: "bob@example.com",
    });
    expect(() => inviteAppUserSchema.parse({ id: 7, email: "not-an-email" })).toThrow();
    expect(() =>
      inviteAppUserSchema.parse({ id: 7, email: "bob@example.com", kind: "  " })
    ).toThrow();

    expect(appInviteIdSchema.parse({ id: 7, inviteId: 42 })).toEqual({ id: 7, inviteId: 42 });
    expect(() => appInviteIdSchema.parse({ id: 0, inviteId: 42 })).toThrow();
  });
});

describe("defaultAccessMode", () => {
  it("defaults to invited when the project keeps customer or business information", () => {
    expect(defaultAccessMode(["Customer email addresses", "Order history"])).toBe("invited");
  });

  it("also defaults safely to invited for new projects with no kept items yet", () => {
    expect(defaultAccessMode([])).toBe("invited");
    expect(defaultAccessMode(["   "])).toBe("invited");
  });
});

describe("extractUserKinds", () => {
  it("extracts deduplicated, trimmed kinds of people from spec sections and plan items", () => {
    const specSections: SpecSections = {
      whoUsesIt: [
        { text: "  Staff  ", planItemId: 1 },
        { text: "Clients", planItemId: 2 },
        { text: "   ", planItemId: null },
      ],
      whatItDoes: [{ text: "Track orders", planItemId: 3 }],
      screens: [],
      whatItKeeps: [{ text: "Orders", planItemId: 4 }],
      later: [],
    };
    const items = [
      { section: "who" as const, text: "staff" },
      { section: "who" as const, text: "Delivery drivers" },
      { section: "does" as const, text: "Send receipts" },
      { section: "keeps" as const, text: "Customer phones" },
    ];

    expect(extractUserKinds(specSections, items)).toEqual(["Staff", "Clients", "Delivery drivers"]);
  });

  it("handles missing spec sections by falling back to plan items", () => {
    expect(
      extractUserKinds(null, [
        { section: "who", text: "Owners" },
        { section: "who", text: "Technicians" },
      ])
    ).toEqual(["Owners", "Technicians"]);
    expect(extractUserKinds(null, [])).toEqual([]);
  });
});

describe("isAllowedAppUser", () => {
  it("allows anyone when mode is anyone, even without sign-in", () => {
    expect(isAllowedAppUser({ mode: "anyone", invites: [], email: null })).toBe(true);
    expect(isAllowedAppUser({ mode: "anyone", invites: [], email: undefined })).toBe(true);
    expect(isAllowedAppUser({ mode: "anyone", invites: [], email: "stranger@example.com" })).toBe(
      true
    );
  });

  it("requires an invited or owner email (case-insensitive) when mode is invited", () => {
    const invites = [{ email: "ada@bakery.example" }, { email: "sam@bakery.example" }];

    expect(isAllowedAppUser({ mode: "invited", invites, email: "ADA@bakery.example" })).toBe(true);
    expect(isAllowedAppUser({ mode: "invited", invites, email: "  sam@bakery.example " })).toBe(
      true
    );
    expect(isAllowedAppUser({ mode: "invited", invites, email: "stranger@example.com" })).toBe(
      false
    );
    expect(isAllowedAppUser({ mode: "invited", invites, email: null })).toBe(false);
    expect(isAllowedAppUser({ mode: "invited", invites, email: "   " })).toBe(false);

    // Owner email is also permitted when provided.
    expect(
      isAllowedAppUser({
        mode: "invited",
        invites,
        email: "owner@bakery.example",
        ownerEmails: ["OWNER@bakery.example"],
      })
    ).toBe(true);
  });

  it("revokes access immediately when a person is removed from the invite list", () => {
    const before = [{ email: "ada@bakery.example" }, { email: "bob@bakery.example" }];
    expect(
      isAllowedAppUser({ mode: "invited", invites: before, email: "bob@bakery.example" })
    ).toBe(true);

    const afterRemoval = before.filter((invite) => invite.email !== "bob@bakery.example");
    expect(
      isAllowedAppUser({ mode: "invited", invites: afterRemoval, email: "bob@bakery.example" })
    ).toBe(false);
  });
});

describe("signed app access tokens and verification", () => {
  it("generates 32-byte hex secrets and verifies valid signed user tokens", () => {
    const secret = generateAuthSecret();
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(generateAuthSecret()).not.toBe(secret);

    const now = new Date("2026-12-13T12:00:00Z");
    const exp = Math.floor(now.getTime() / 1000) + 3600;
    const token = signAppUserToken(secret, {
      projectId: 7,
      email: "Ada@Bakery.Example",
      kind: "Staff",
      exp,
    });

    expect(verifyAppUserToken(secret, token, now)).toEqual({
      projectId: 7,
      email: "ada@bakery.example",
      kind: "Staff",
      exp,
    });

    // Rejects wrong secret, tampered token, malformed token, and expired token.
    expect(verifyAppUserToken(generateAuthSecret(), token, now)).toBeNull();
    expect(verifyAppUserToken(secret, `${token}x`, now)).toBeNull();
    expect(verifyAppUserToken(secret, "not-a-token", now)).toBeNull();
    expect(verifyAppUserToken(secret, token, new Date("2026-12-13T13:00:01Z"))).toBeNull();

    // Deterministic access-check signature normalizes email case.
    expect(
      signAppAccessCheck(secret, { projectId: 7, email: "Ada@Bakery.Example", timestamp: 1700000 })
    ).toBe(
      signAppAccessCheck(secret, { projectId: 7, email: "ada@bakery.example", timestamp: 1700000 })
    );
  });

  it("combines token verification with live invite checks for immediate revocation", () => {
    const secret = generateAuthSecret();
    const now = new Date("2026-12-13T12:00:00Z");
    const token = signAppUserToken(secret, {
      projectId: 7,
      email: "bob@bakery.example",
      kind: "Staff",
      exp: Math.floor(now.getTime() / 1000) + 3600,
    });

    expect(
      checkAppAccess({
        mode: "invited",
        invites: [{ email: "bob@bakery.example" }],
        secret,
        token,
        now,
      })
    ).toEqual({ allowed: true, email: "bob@bakery.example", reason: "invited" });

    // Even with a still-unexpired signed token, removing Bob denies access immediately.
    expect(
      checkAppAccess({
        mode: "invited",
        invites: [],
        secret,
        token,
        now,
      })
    ).toEqual({ allowed: false, email: "bob@bakery.example", reason: "not_invited" });

    expect(
      checkAppAccess({
        mode: "invited",
        invites: [{ email: "bob@bakery.example" }],
        secret,
        token: "bad.token",
        now,
      })
    ).toEqual({ allowed: false, email: null, reason: "invalid_token" });
  });
});

describe("privateRouteCheck", () => {
  it("passes when declared private routes refuse signed-out requests with 401 or 403", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const path = new URL(String(url)).pathname;
      return new Response(null, { status: path === "/api/orders" ? 401 : 403 });
    });

    const result = await privateRouteCheck(
      "https://orders-abc123.apps.schmeide.app",
      ["/api/orders", { path: "/api/customers", method: "POST" }],
      fetchMock
    );

    expect(result).toEqual({ ok: true, checked: 2, failures: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://orders-abc123.apps.schmeide.app/api/orders",
      expect.objectContaining({ method: "GET", redirect: "manual" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://orders-abc123.apps.schmeide.app/api/customers",
      expect.objectContaining({ method: "POST", redirect: "manual" })
    );
  });

  it("fails loudly naming any private route that answers 200 without sign-in", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === "/api/orders") return new Response("[]", { status: 200 });
      if (path === "/api/invoices") return new Response("err", { status: 500 });
      return new Response(null, { status: 401 });
    });

    const result = await privateRouteCheck(
      "https://orders-abc123.apps.schmeide.app/",
      ["/api/profile", "/api/orders", "/api/invoices"],
      fetchMock
    );

    expect(result.ok).toBe(false);
    expect(result.checked).toBe(3);
    expect(result.failures).toEqual([
      {
        path: "/api/orders",
        method: "GET",
        status: 200,
        reason: expect.stringContaining("/api/orders"),
      },
      {
        path: "/api/invoices",
        method: "GET",
        status: 500,
        reason: expect.stringContaining("/api/invoices"),
      },
    ]);
    expect(result.failures[0].reason).toContain("200");
    expect(result.failures[0].reason).toContain("without sign-in");
  });

  it("succeeds trivially when an app declares no private routes", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    expect(await privateRouteCheck("https://public.apps.schmeide.app", [], fetchMock)).toEqual({
      ok: true,
      checked: 0,
      failures: [],
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("tierRequiresSignIn (#266)", () => {
  it("allows open access only for build tier and requires sign-in for guardrails and higher tiers", () => {
    expect(tierRequiresSignIn("build")).toBe(false);
    expect(tierRequiresSignIn("guardrails")).toBe(true);
    expect(tierRequiresSignIn("cant_build")).toBe(true);
    expect(tierRequiresSignIn("needs_review")).toBe(true);
  });
});

describe("guardrailsRouteCheck (#266)", () => {
  it("passes for a public POST-only booking form and private routes that refuse signed-out requests", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === "/api/bookings/list") return new Response(null, { status: 401 });
      if (path === "/api/customers") return new Response(null, { status: 403 });
      return new Response("unexpected", { status: 200 });
    });

    const result = await guardrailsRouteCheck(
      "https://clinic-abc123.apps.schmeide.app",
      [
        { path: "/api/bookings", method: "POST", public: true },
        { path: "/api/bookings/list", method: "GET" },
        { path: "/api/customers", method: "GET", readsPersonalData: true },
      ],
      fetchMock
    );

    expect(result).toEqual({ ok: true, checked: 3, failures: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fails loudly naming a public GET route that exposes stored personal details without sign-in", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === "/api/contacts") {
        return new Response(JSON.stringify([{ name: "Ada", email: "ada@example.com" }]), {
          status: 200,
        });
      }
      return new Response(null, { status: 401 });
    });

    const result = await guardrailsRouteCheck(
      "https://clinic-abc123.apps.schmeide.app/",
      [
        { path: "/api/bookings", method: "POST", public: true },
        { path: "/api/contacts", method: "GET", public: true, readsPersonalData: true },
      ],
      fetchMock
    );

    expect(result.ok).toBe(false);
    expect(result.checked).toBe(2);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      path: "/api/contacts",
      method: "GET",
      status: 200,
    });
    expect(result.failures[0].reason).toContain("/api/contacts");
    expect(result.failures[0].reason).toMatch(/take information in/i);
    expect(result.failures[0].reason).toMatch(/personal details/i);
  });

  it("fails when a private route answers 200 signed out or a public DELETE route is left open", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === "/api/orders") return new Response("[]", { status: 200 });
      if (path === "/api/bookings/1") return new Response(null, { status: 204 });
      return new Response(null, { status: 401 });
    });

    const result = await guardrailsRouteCheck(
      "https://clinic-abc123.apps.schmeide.app",
      [
        { path: "/api/orders", method: "GET" },
        { path: "/api/bookings/1", method: "DELETE", public: true },
        { path: "/api/profile", method: "GET" },
      ],
      fetchMock
    );

    expect(result.ok).toBe(false);
    expect(result.checked).toBe(3);
    expect(result.failures).toEqual([
      {
        path: "/api/orders",
        method: "GET",
        status: 200,
        reason: expect.stringContaining("/api/orders"),
      },
      {
        path: "/api/bookings/1",
        method: "DELETE",
        status: 204,
        reason: expect.stringContaining("/api/bookings/1"),
      },
    ]);
  });

  it("passes when a public route marked readsPersonalData refuses signed-out requests with 401 or 403", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(null, { status: 401 }));

    const result = await guardrailsRouteCheck(
      "https://clinic-abc123.apps.schmeide.app",
      [{ path: "/api/contacts", method: "GET", public: true, readsPersonalData: true }],
      fetchMock
    );

    expect(result).toEqual({ ok: true, checked: 1, failures: [] });
  });

  it("succeeds trivially when given no routes", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    expect(
      await guardrailsRouteCheck("https://clinic-abc123.apps.schmeide.app", [], fetchMock)
    ).toEqual({ ok: true, checked: 0, failures: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
