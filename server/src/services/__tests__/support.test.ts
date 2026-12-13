import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Db } from "../../db/client.ts";
import {
  APP_REPORT_DETAILS_MAX,
  APP_URL_MAX,
  HELP_MESSAGE_MAX,
  HELP_SUBJECT_MAX,
  SUPPORT_NOTICE_MAX,
  UNBUILDABLE_DESCRIPTION_MAX,
  appReportSchema,
  helpMessageSchema,
  setSupportNoticeSchema,
  unbuildableRequestSchema,
} from "../../db/schema.ts";
import type { AuditTarget } from "../audit.ts";
import { NotFoundError, TooManyRequestsError } from "../errors.ts";
import { readReviewSources } from "../review.ts";
import {
  APP_REPORT_LIMITS,
  MAX_REPORT_CLOCK_SKEW_MS,
  MIN_REPORT_FORM_MS,
  checkReportBotGuard,
  extractProjectLookupCandidates,
  getSupportNotice,
  isRateLimited,
  logHelpMessage,
  matchProjectByAppUrl,
  recordUnbuildableRequest,
  reportRateWindowStart,
  sendHelpMessage,
  setSupportNotice,
  submitAppReport,
  type AppReportStore,
  type HelpMessageNotification,
  type HelpMessageStore,
  type NewAppReportRow,
  type NewHelpMessageRow,
  type NewUnbuildableRequestRow,
  type ProjectLookupRow,
  type SupportNotice,
  type SupportNoticeStore,
  type UnbuildableRequestStore,
} from "../support.ts";

const unusedDb = {} as unknown as Db;

const createMemoryReportStore = (projects: readonly ProjectLookupRow[] = []) => {
  const hits: { readonly bucket: "address" | "email"; readonly key: string; readonly at: Date }[] =
    [];
  const reports: (NewAppReportRow & { readonly id: number })[] = [];
  const store: AppReportStore = {
    withTransaction: async (fn) =>
      fn({
        takeSlot: async (bucket, key, limit, now) => {
          const cutoff = reportRateWindowStart(now, APP_REPORT_LIMITS.windowMs);
          for (let i = hits.length - 1; i >= 0; i -= 1) {
            if (hits[i].bucket === bucket && hits[i].key === key && hits[i].at <= cutoff) {
              hits.splice(i, 1);
            }
          }
          const recent = hits.filter(
            (hit) => hit.bucket === bucket && hit.key === key && hit.at > cutoff
          ).length;
          if (isRateLimited(recent, limit)) return false;
          hits.push({ bucket, key, at: now });
          return true;
        },
        findMatchingProjects: async () => projects,
        insertReport: async (values) => {
          const id = reports.length + 1;
          reports.push({ ...values, id });
          return { id, createdAt: values.createdAt };
        },
      }),
  };
  return { store, hits, reports };
};

describe("support input schemas", () => {
  it("validates help messages and strips client-supplied account, tenant, or build fields", () => {
    const parsed = helpMessageSchema.parse({
      subject: "  Build stuck  ",
      message: "  My app stopped responding.  ",
      projectId: 7,
      userId: "spoofed-user",
      email: "spoofed@example.com",
      tenantId: 999,
      buildId: 123,
      buildStatus: "failed",
    });
    expect(parsed).toEqual({
      subject: "Build stuck",
      message: "My app stopped responding.",
      projectId: 7,
    });
    expect(() => helpMessageSchema.parse({ subject: "   ", message: "Hi" })).toThrow();
    expect(() =>
      helpMessageSchema.parse({ subject: "x".repeat(HELP_SUBJECT_MAX + 1), message: "Hi" })
    ).toThrow();
    expect(() =>
      helpMessageSchema.parse({ subject: "Hi", message: "x".repeat(HELP_MESSAGE_MAX + 1) })
    ).toThrow();
  });

  it("validates unbuildable requests with default and explicit sources", () => {
    expect(unbuildableRequestSchema.parse({ description: "  A mobile game  " })).toEqual({
      description: "A mobile game",
      source: "start",
    });
    expect(
      unbuildableRequestSchema.parse({ description: "Store card numbers", source: "heads_up" })
    ).toEqual({
      description: "Store card numbers",
      source: "heads_up",
    });
    expect(() => unbuildableRequestSchema.parse({ description: "   " })).toThrow();
    expect(() =>
      unbuildableRequestSchema.parse({
        description: "x".repeat(UNBUILDABLE_DESCRIPTION_MAX + 1),
      })
    ).toThrow();
    expect(() =>
      unbuildableRequestSchema.parse({ description: "Test", source: "unknown" })
    ).toThrow();
  });

  it("validates public app reports and normalizes reply email", () => {
    const parsed = appReportSchema.parse({
      appUrl: "  https://bakery-abc123.apps.example/menu  ",
      reason: "copies_my_work",
      details: "  These photos belong to my business.  ",
      replyEmail: "  Pat@Example.COM ",
    });
    expect(parsed).toEqual({
      appUrl: "https://bakery-abc123.apps.example/menu",
      reason: "copies_my_work",
      details: "These photos belong to my business.",
      replyEmail: "pat@example.com",
    });
    expect(() =>
      appReportSchema.parse({
        appUrl: "x".repeat(APP_URL_MAX + 1),
        reason: "other",
        details: "Too long URL",
        replyEmail: "pat@example.com",
      })
    ).toThrow();
    expect(() =>
      appReportSchema.parse({
        appUrl: "https://a.example",
        reason: "invalid",
        details: "Bad reason",
        replyEmail: "pat@example.com",
      })
    ).toThrow();
    expect(() =>
      appReportSchema.parse({
        appUrl: "https://a.example",
        reason: "harmful",
        details: "x".repeat(APP_REPORT_DETAILS_MAX + 1),
        replyEmail: "pat@example.com",
      })
    ).toThrow();
    expect(() =>
      appReportSchema.parse({
        appUrl: "https://a.example",
        reason: "impersonation",
        details: "Not an email",
        replyEmail: "not-an-email",
      })
    ).toThrow();
  });

  it("validates and normalizes known-problem notices", () => {
    expect(setSupportNoticeSchema.parse({ message: "  Builds are slow today.  " })).toEqual({
      message: "Builds are slow today.",
    });
    expect(setSupportNoticeSchema.parse({ message: "   " })).toEqual({ message: null });
    expect(setSupportNoticeSchema.parse({ message: null })).toEqual({ message: null });
    expect(() =>
      setSupportNoticeSchema.parse({ message: "x".repeat(SUPPORT_NOTICE_MAX + 1) })
    ).toThrow();
  });
});

describe("checkReportBotGuard", () => {
  const now = new Date("2026-06-01T12:00:00.000Z");

  it("accepts an empty or whitespace honeypot and no timing field", () => {
    expect(checkReportBotGuard({}, now)).toBe("ok");
    expect(checkReportBotGuard({ website: "" }, now)).toBe("ok");
    expect(checkReportBotGuard({ website: "   " }, now)).toBe("ok");
  });

  it("rejects a filled honeypot field", () => {
    expect(checkReportBotGuard({ website: "https://spam.example" }, now)).toBe("honeypot");
  });

  it("rejects submissions faster than the minimum fill time or far in the future", () => {
    expect(
      checkReportBotGuard({ formLoadedAt: now.getTime() - (MIN_REPORT_FORM_MS - 1) }, now)
    ).toBe("too_fast");
    expect(
      checkReportBotGuard({ formLoadedAt: now.getTime() + MAX_REPORT_CLOCK_SKEW_MS + 1 }, now)
    ).toBe("future_timestamp");
  });

  it("accepts a form filled in a plausible time", () => {
    expect(checkReportBotGuard({ formLoadedAt: now.getTime() - MIN_REPORT_FORM_MS }, now)).toBe(
      "ok"
    );
    expect(checkReportBotGuard({ formLoadedAt: now.getTime() - 30_000 }, now)).toBe("ok");
  });
});

describe("URL-to-project resolution", () => {
  const catalog: readonly ProjectLookupRow[] = [
    {
      id: 10,
      tenantId: 1,
      previewUrl: "https://bakery-abc123.apps.example",
      stagingUrl: "https://bakery-abc123--staging.apps.example",
      host: "bakery-abc123",
    },
    {
      id: 20,
      tenantId: 2,
      previewUrl: "http://localhost:8100",
      stagingUrl: "http://localhost:18100",
      host: null,
    },
    {
      id: 30,
      tenantId: 3,
      previewUrl: null,
      stagingUrl: null,
      host: "stopped-xyz789",
    },
  ];

  it("extracts normalized origins and host labels from URLs and host strings", () => {
    expect(
      extractProjectLookupCandidates("HTTPS://Bakery-ABC123--staging.Apps.Example:443/orders?a=1")
    ).toEqual({
      origins: ["https://bakery-abc123--staging.apps.example"],
      hostLabels: ["bakery-abc123--staging", "bakery-abc123"],
    });
    expect(extractProjectLookupCandidates("localhost:8100/items")).toEqual({
      origins: ["https://localhost:8100", "http://localhost:8100"],
      hostLabels: [],
    });
    expect(extractProjectLookupCandidates("bakery-abc123")).toEqual({
      origins: [],
      hostLabels: ["bakery-abc123"],
    });
    expect(extractProjectLookupCandidates("javascript:alert(1)")).toEqual({
      origins: [],
      hostLabels: [],
    });
  });

  it("resolves previewUrl, stagingUrl, and host across paths, queries, and case", () => {
    expect(
      matchProjectByAppUrl("https://BAKERY-ABC123.apps.example/menu?tab=cakes", catalog)
    ).toEqual({ projectId: 10, tenantId: 1 });
    expect(matchProjectByAppUrl("https://bakery-abc123--staging.apps.example/", catalog)).toEqual({
      projectId: 10,
      tenantId: 1,
    });
    expect(matchProjectByAppUrl("bakery-abc123.apps.example/about", catalog)).toEqual({
      projectId: 10,
      tenantId: 1,
    });
    expect(matchProjectByAppUrl("http://localhost:8100/orders", catalog)).toEqual({
      projectId: 20,
      tenantId: 2,
    });
    expect(matchProjectByAppUrl("http://localhost:18100/", catalog)).toEqual({
      projectId: 20,
      tenantId: 2,
    });
    expect(matchProjectByAppUrl("https://stopped-xyz789--staging.apps.example", catalog)).toEqual({
      projectId: 30,
      tenantId: 3,
    });
    expect(matchProjectByAppUrl("stopped-xyz789", catalog)).toEqual({
      projectId: 30,
      tenantId: 3,
    });
  });

  it("prefers an exact URL origin match over a host-label match", () => {
    const candidates: readonly ProjectLookupRow[] = [
      {
        id: 1,
        tenantId: 1,
        previewUrl: "https://shop-111111.other.example",
        stagingUrl: null,
        host: "shop-111111",
      },
      {
        id: 2,
        tenantId: 2,
        previewUrl: "https://shop-111111.apps.example",
        stagingUrl: null,
        host: null,
      },
    ];
    expect(matchProjectByAppUrl("https://shop-111111.apps.example/cart", candidates)).toEqual({
      projectId: 2,
      tenantId: 2,
    });
  });

  it("returns null for unknown or non-http addresses", () => {
    expect(matchProjectByAppUrl("https://unknown.example/page", catalog)).toBeNull();
    expect(matchProjectByAppUrl("mailto:help@example.com", catalog)).toBeNull();
    expect(matchProjectByAppUrl("not a url at all !!!", catalog)).toBeNull();
  });
});

describe("sendHelpMessage", () => {
  it("attaches server-side account, tenant, verified project, and latest build, then notifies", async () => {
    const saved: NewHelpMessageRow[] = [];
    const createdAt = new Date("2026-06-01T10:00:00.000Z");
    const store: HelpMessageStore = {
      findProjectInTenant: vi.fn(async (tenantId, projectId) =>
        tenantId === 4 && projectId === 9 ? { id: 9 } : null
      ),
      findLatestBuild: vi.fn(async (projectId) =>
        projectId === 9 ? { id: 42, status: "failed" as const } : null
      ),
      insertHelpMessage: vi.fn(async (values) => {
        saved.push(values);
        return { id: 101, createdAt };
      }),
    };
    const notified: HelpMessageNotification[] = [];
    const notify = vi.fn(async (notification: HelpMessageNotification) => {
      notified.push(notification);
    });

    const result = await sendHelpMessage(
      unusedDb,
      { subject: "Build failed", message: "Can you check why?", projectId: 9 },
      { userId: "user-1", email: "ada@example.com", tenantId: 4 },
      { notify, store }
    );

    expect(result).toEqual({ id: 101, createdAt });
    expect(saved).toEqual([
      {
        userId: "user-1",
        email: "ada@example.com",
        tenantId: 4,
        projectId: 9,
        buildId: 42,
        buildStatus: "failed",
        subject: "Build failed",
        message: "Can you check why?",
      },
    ]);
    expect(notified).toEqual([
      {
        id: 101,
        userId: "user-1",
        email: "ada@example.com",
        tenantId: 4,
        projectId: 9,
        buildId: 42,
        buildStatus: "failed",
        subject: "Build failed",
        message: "Can you check why?",
        createdAt,
      },
    ]);
  });

  it("allows omitting projectId and handles a project with no builds yet", async () => {
    const saved: NewHelpMessageRow[] = [];
    const createdAt = new Date("2026-06-01T10:00:00.000Z");
    const store: HelpMessageStore = {
      findProjectInTenant: vi.fn(async () => ({ id: 12 })),
      findLatestBuild: vi.fn(async () => null),
      insertHelpMessage: vi.fn(async (values) => {
        saved.push(values);
        return { id: saved.length, createdAt };
      }),
    };
    const notify = vi.fn();

    await sendHelpMessage(
      unusedDb,
      { subject: "Billing question", message: "How do I change plans?" },
      { userId: "user-1", email: "ada@example.com", tenantId: 4 },
      { notify, store }
    );
    await sendHelpMessage(
      unusedDb,
      { subject: "Draft question", message: "Not built yet", projectId: 12 },
      { userId: "user-1", email: "ada@example.com", tenantId: 4 },
      { notify, store }
    );

    expect(saved[0]).toMatchObject({ projectId: null, buildId: null, buildStatus: null });
    expect(saved[1]).toMatchObject({ projectId: 12, buildId: null, buildStatus: null });
  });

  it("refuses a project belonging to another tenant and neither stores nor notifies", async () => {
    const store: HelpMessageStore = {
      findProjectInTenant: vi.fn(async () => null),
      findLatestBuild: vi.fn(async () => null),
      insertHelpMessage: vi.fn(),
    };
    const notify = vi.fn();

    await expect(
      sendHelpMessage(
        unusedDb,
        { subject: "Sneaky", message: "Wrong project", projectId: 99 },
        { userId: "user-2", email: "mallory@example.com", tenantId: 5 },
        { notify, store }
      )
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(store.insertHelpMessage).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("keeps the saved help message even when the notifier throws", async () => {
    const createdAt = new Date("2026-06-01T10:00:00.000Z");
    const store: HelpMessageStore = {
      findProjectInTenant: vi.fn(async () => null),
      findLatestBuild: vi.fn(async () => null),
      insertHelpMessage: vi.fn(async () => ({ id: 55, createdAt })),
    };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const result = await sendHelpMessage(
        unusedDb,
        { subject: "Help", message: "Mail is down" },
        { userId: "user-1", email: "ada@example.com", tenantId: 4 },
        {
          notify: async () => {
            throw new Error("SMTP unreachable");
          },
          store,
        }
      );
      expect(result).toEqual({ id: 55, createdAt });
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("logs a structured JSON record in the default notifier", () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      logHelpMessage({
        id: 7,
        userId: "user-1",
        email: "ada@example.com",
        tenantId: 4,
        projectId: 9,
        buildId: 42,
        buildStatus: "passed",
        subject: "Question",
        message: "Body",
        createdAt: new Date("2026-06-01T10:00:00.000Z"),
      });
      expect(infoSpy).toHaveBeenCalledTimes(1);
      const logged = JSON.parse(String(infoSpy.mock.calls[0]?.[0])) as Record<string, unknown>;
      expect(logged).toMatchObject({
        event: "support.help_message",
        id: 7,
        tenantId: 4,
        projectId: 9,
        buildId: 42,
        buildStatus: "passed",
        subject: "Question",
      });
    } finally {
      infoSpy.mockRestore();
    }
  });
});

describe("recordUnbuildableRequest", () => {
  it("stores the description, source, and optional tenant/user ids", async () => {
    const rows: NewUnbuildableRequestRow[] = [];
    const createdAt = new Date("2026-06-01T10:00:00.000Z");
    const store: UnbuildableRequestStore = {
      insertUnbuildableRequest: vi.fn(async (values) => {
        rows.push(values);
        return { id: rows.length, createdAt };
      }),
    };

    const withActor = await recordUnbuildableRequest(
      unusedDb,
      { description: "A native watch app", source: "start" },
      { tenantId: 3, userId: "user-9" },
      { store }
    );
    const anonymous = await recordUnbuildableRequest(
      unusedDb,
      { description: "Store card numbers", source: "heads_up" },
      undefined,
      { store }
    );

    expect(withActor).toEqual({ id: 1, createdAt });
    expect(anonymous).toEqual({ id: 2, createdAt });
    expect(rows).toEqual([
      { description: "A native watch app", source: "start", tenantId: 3, userId: "user-9" },
      { description: "Store card numbers", source: "heads_up", tenantId: null, userId: null },
    ]);
  });
});

describe("submitAppReport", () => {
  const now = new Date("2026-06-01T12:00:00.000Z");
  const validInput = {
    appUrl: "https://bakery-abc123.apps.example/catalog",
    reason: "copies_my_work" as const,
    details: "They copied our product photos.",
    replyEmail: "pat@example.com",
    formLoadedAt: now.getTime() - 10_000,
  };

  it("stores the report with resolved projectId and writes to the operator review queue", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "schmeide-support-report-"));
    const { store, reports } = createMemoryReportStore([
      {
        id: 10,
        tenantId: 4,
        previewUrl: "https://bakery-abc123.apps.example",
        stagingUrl: null,
        host: "bakery-abc123",
      },
    ]);

    const result = await submitAppReport(unusedDb, validInput, "203.0.113.10", {
      dataDir,
      now,
      store,
    });

    expect(result).toEqual({ accepted: true });
    expect(reports).toEqual([
      {
        id: 1,
        appUrl: "https://bakery-abc123.apps.example/catalog",
        reason: "copies_my_work",
        details: "They copied our product photos.",
        replyEmail: "pat@example.com",
        projectId: 10,
        tenantId: 4,
        createdAt: now,
      },
    ]);

    const review = await readReviewSources(dataDir);
    expect(review.reports).toHaveLength(1);
    expect(review.reports[0]).toMatchObject({
      tenantId: 4,
      projectId: 10,
      address: "https://bakery-abc123.apps.example/catalog",
      reason: "copies_my_work",
      details: "They copied our product photos.",
      replyEmail: "pat@example.com",
    });
  });

  it("stores null projectId when the reported address matches no hosted app", async () => {
    const { store, reports } = createMemoryReportStore([]);

    const result = await submitAppReport(
      unusedDb,
      { ...validInput, appUrl: "https://unrecognized.example/" },
      "203.0.113.11",
      { now, store }
    );

    expect(result).toEqual({ accepted: true });
    expect(reports[0]).toMatchObject({ projectId: null, tenantId: null });
  });

  it("silently drops honeypot and too-fast submissions without storing, while still counting address hits", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "schmeide-support-bot-"));
    const { store, reports, hits } = createMemoryReportStore([]);

    const honeypot = await submitAppReport(
      unusedDb,
      { ...validInput, website: "https://spam.example" },
      "203.0.113.20",
      { dataDir, now, store }
    );
    const tooFast = await submitAppReport(
      unusedDb,
      { ...validInput, formLoadedAt: now.getTime() - 200 },
      "203.0.113.20",
      { dataDir, now, store }
    );

    expect(honeypot).toEqual({ accepted: true });
    expect(tooFast).toEqual({ accepted: true });
    expect(reports).toEqual([]);
    expect(hits).toHaveLength(2);
    expect((await readReviewSources(dataDir)).reports).toEqual([]);
  });

  it("enforces per-address and per-email rate limits and resets after the window", async () => {
    const { store, reports } = createMemoryReportStore([]);
    const email = "reporter@example.com";

    for (let i = 0; i < APP_REPORT_LIMITS.perEmail; i += 1) {
      await expect(
        submitAppReport(unusedDb, { ...validInput, replyEmail: email }, `198.51.100.${i + 1}`, {
          now,
          store,
        })
      ).resolves.toEqual({ accepted: true });
    }
    await expect(
      submitAppReport(unusedDb, { ...validInput, replyEmail: email }, "198.51.100.99", {
        now,
        store,
      })
    ).rejects.toBeInstanceOf(TooManyRequestsError);
    expect(reports).toHaveLength(APP_REPORT_LIMITS.perEmail);

    const afterWindow = new Date(now.getTime() + APP_REPORT_LIMITS.windowMs);
    await expect(
      submitAppReport(
        unusedDb,
        {
          ...validInput,
          replyEmail: email,
          formLoadedAt: afterWindow.getTime() - 10_000,
        },
        "198.51.100.99",
        { now: afterWindow, store }
      )
    ).resolves.toEqual({ accepted: true });

    const sharedIp = "198.51.100.200";
    for (let i = 0; i < APP_REPORT_LIMITS.perAddress; i += 1) {
      await expect(
        submitAppReport(
          unusedDb,
          { ...validInput, replyEmail: `person-${i}@example.com` },
          sharedIp,
          { now, store }
        )
      ).resolves.toEqual({ accepted: true });
    }
    await expect(
      submitAppReport(
        unusedDb,
        { ...validInput, replyEmail: "person-extra@example.com" },
        sharedIp,
        { now, store }
      )
    ).rejects.toBeInstanceOf(TooManyRequestsError);
  });
});

describe("known-problem notice", () => {
  it("reads null when unset, sets and audits a notice, and clears it with null or blank text", async () => {
    let current: SupportNotice | null = null;
    const store: SupportNoticeStore = {
      getNotice: async () => current,
      upsertNotice: async (message, _updatedBy, updatedAt) => {
        current = { message, updatedAt };
        return current;
      },
      clearNotice: async () => {
        current = null;
      },
    };
    const audits: AuditTarget[] = [];
    const audit = (target: AuditTarget) => {
      audits.push(target);
    };
    const t1 = new Date("2026-06-01T14:00:00.000Z");

    expect(await getSupportNotice(unusedDb, { store })).toBeNull();

    const set = await setSupportNotice(
      unusedDb,
      audit,
      "admin-1",
      "  Builds are delayed while our host finishes maintenance.  ",
      { now: t1, store }
    );
    expect(set).toEqual({
      message: "Builds are delayed while our host finishes maintenance.",
      updatedAt: t1,
    });
    expect(await getSupportNotice(unusedDb, { store })).toEqual(set);

    const clearedBySpace = await setSupportNotice(unusedDb, audit, "admin-1", "   ", { store });
    expect(clearedBySpace).toBeNull();
    expect(await getSupportNotice(unusedDb, { store })).toBeNull();

    await setSupportNotice(unusedDb, audit, "admin-1", "Second notice", { now: t1, store });
    const clearedByNull = await setSupportNotice(unusedDb, audit, "admin-1", null, { store });
    expect(clearedByNull).toBeNull();
    expect(await getSupportNotice(unusedDb, { store })).toBeNull();

    expect(audits).toEqual([
      { detail: "set: Builds are delayed while our host finishes maintenance." },
      { detail: "cleared" },
      { detail: "set: Second notice" },
      { detail: "cleared" },
    ]);
  });
});
