// Customer help messages (#67), unbuildable requests (#48, #80), public app reports (#68),
// and the known-problem notice shown on the help page (#90).
import { isIP } from "node:net";
import { and, count, desc, eq, gt, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import type { Db } from "../db/client.ts";
import {
  appReportHits,
  appReports,
  appReportSchema,
  builds,
  helpMessages,
  helpMessageSchema,
  projects,
  setSupportNoticeSchema,
  supportNotice,
  unbuildableRequests,
  unbuildableRequestSchema,
  type AppReportReason,
  type Build,
  type UnbuildableRequestSource,
} from "../db/schema.ts";
import type { AuditTarget } from "./audit.ts";
import { NotFoundError, TooManyRequestsError } from "./errors.ts";
import { recordAppReport } from "./review.ts";

export const APP_REPORT_LIMITS = {
  windowMs: 60 * 60 * 1000,
  perAddress: 10,
  perEmail: 5,
} as const;

export const APP_REPORT_RATE_LIMITED =
  "Too many reports from this address. Wait a while, then try again.";

// Lightweight anti-bot timing thresholds (no third-party scripts).
export const MIN_REPORT_FORM_MS = 1_500;
export const MAX_REPORT_CLOCK_SKEW_MS = 60_000;

const STAGING_HOST_SUFFIX = "--staging";
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const HTTP_SCHEME = /^https?:\/\//i;
// Any URI scheme other than a host:port pair (e.g. `javascript:`, `mailto:`).
const NON_HTTP_SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i;

const NOTICE_SINGLETON_ID = 1;

export type HelpMessageInput = z.input<typeof helpMessageSchema>;
export type UnbuildableRequestInput = z.input<typeof unbuildableRequestSchema>;
export type AppReportInput = z.input<typeof appReportSchema>;

export type HelpMessageCaller = {
  readonly userId: string;
  readonly email: string;
  readonly tenantId: number;
};

export type HelpMessageNotification = {
  readonly id: number;
  readonly userId: string;
  readonly email: string;
  readonly tenantId: number;
  readonly projectId: number | null;
  readonly buildId: number | null;
  readonly buildStatus: Build["status"] | null;
  readonly subject: string;
  readonly message: string;
  readonly createdAt: Date;
};

// Injectable transport callback for delivering help messages to a support inbox (#88).
export type HelpMessageNotifier = (message: HelpMessageNotification) => Promise<void> | void;

export type NewHelpMessageRow = {
  readonly userId: string;
  readonly email: string;
  readonly tenantId: number;
  readonly projectId: number | null;
  readonly buildId: number | null;
  readonly buildStatus: Build["status"] | null;
  readonly subject: string;
  readonly message: string;
};

export type HelpMessageStore = {
  readonly findProjectInTenant: (
    tenantId: number,
    projectId: number
  ) => Promise<{ readonly id: number } | null>;
  readonly findLatestBuild: (
    projectId: number
  ) => Promise<{ readonly id: number; readonly status: Build["status"] } | null>;
  readonly insertHelpMessage: (
    values: NewHelpMessageRow
  ) => Promise<{ readonly id: number; readonly createdAt: Date }>;
};

export type NewUnbuildableRequestRow = {
  readonly description: string;
  readonly source: UnbuildableRequestSource;
  readonly tenantId: number | null;
  readonly userId: string | null;
};

export type UnbuildableRequestStore = {
  readonly insertUnbuildableRequest: (
    values: NewUnbuildableRequestRow
  ) => Promise<{ readonly id: number; readonly createdAt: Date }>;
};

export type ProjectLookupRow = {
  readonly id: number;
  readonly tenantId: number;
  readonly previewUrl: string | null;
  readonly stagingUrl: string | null;
  readonly host: string | null;
};

export type ProjectLookupCandidates = {
  readonly origins: readonly string[];
  readonly hostLabels: readonly string[];
};

export type NewAppReportRow = {
  readonly appUrl: string;
  readonly reason: AppReportReason;
  readonly details: string;
  readonly replyEmail: string;
  readonly projectId: number | null;
  readonly tenantId: number | null;
  readonly createdAt: Date;
};

export type AppReportTransaction = {
  readonly takeSlot: (
    bucket: "address" | "email",
    key: string,
    limit: number,
    now: Date
  ) => Promise<boolean>;
  readonly findMatchingProjects: (
    candidates: ProjectLookupCandidates
  ) => Promise<readonly ProjectLookupRow[]>;
  readonly insertReport: (
    values: NewAppReportRow
  ) => Promise<{ readonly id: number; readonly createdAt: Date }>;
};

export type AppReportStore = {
  readonly withTransaction: <T>(fn: (tx: AppReportTransaction) => Promise<T>) => Promise<T>;
};

export type SupportNotice = {
  readonly message: string;
  readonly updatedAt: Date;
};

export type SupportNoticeStore = {
  readonly getNotice: () => Promise<SupportNotice | null>;
  readonly upsertNotice: (
    message: string,
    updatedBy: string,
    updatedAt: Date
  ) => Promise<SupportNotice>;
  readonly clearNotice: () => Promise<void>;
};

export type ReportBotVerdict = "ok" | "honeypot" | "too_fast" | "future_timestamp";

// Default notifier until #88 adds outbound email delivery: emits one structured log line.
export const logHelpMessage: HelpMessageNotifier = (notification) => {
  console.info(
    JSON.stringify({
      event: "support.help_message",
      id: notification.id,
      userId: notification.userId,
      email: notification.email,
      tenantId: notification.tenantId,
      projectId: notification.projectId,
      buildId: notification.buildId,
      buildStatus: notification.buildStatus,
      subject: notification.subject,
      createdAt: notification.createdAt.toISOString(),
    })
  );
};

export const reportRateWindowStart = (
  now: Date,
  windowMs: number = APP_REPORT_LIMITS.windowMs
): Date => new Date(now.getTime() - windowMs);

export const isRateLimited = (recentCount: number, limit: number): boolean => recentCount >= limit;

export const checkReportBotGuard = (
  input: { readonly website?: string; readonly formLoadedAt?: number },
  now: Date = new Date()
): ReportBotVerdict => {
  if (typeof input.website === "string" && input.website.trim() !== "") return "honeypot";
  if (input.formLoadedAt !== undefined) {
    const elapsed = now.getTime() - input.formLoadedAt;
    if (elapsed < -MAX_REPORT_CLOCK_SKEW_MS) return "future_timestamp";
    if (elapsed < MIN_REPORT_FORM_MS) return "too_fast";
  }
  return "ok";
};

const unique = (values: readonly string[]): readonly string[] => [...new Set(values)];

const hostLabelsFrom = (label: string): readonly string[] => {
  const lower = label.toLowerCase();
  if (!HOST_LABEL.test(lower)) return [];
  if (lower.endsWith(STAGING_HOST_SUFFIX)) {
    const base = lower.slice(0, -STAGING_HOST_SUFFIX.length);
    return HOST_LABEL.test(base) ? [lower, base] : [lower];
  }
  return [lower];
};

const normalizeOrigin = (raw: string | null): string | null => {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin.toLowerCase() : null;
  } catch {
    return null;
  }
};

// Extracts normalized origins and candidate production host labels from a user-supplied address.
export const extractProjectLookupCandidates = (appUrl: string): ProjectLookupCandidates => {
  const trimmed = appUrl.trim();
  if (!trimmed || /\s/.test(trimmed)) return { origins: [], hostLabels: [] };

  if (HTTP_SCHEME.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const hostname = url.hostname.toLowerCase();
      const firstLabel =
        hostname.includes(".") && isIP(hostname) === 0 ? hostname.split(".")[0] : "";
      return {
        origins: [url.origin.toLowerCase()],
        hostLabels: firstLabel ? hostLabelsFrom(firstLabel) : [],
      };
    } catch {
      return { origins: [], hostLabels: [] };
    }
  }

  if (NON_HTTP_SCHEME.test(trimmed)) return { origins: [], hostLabels: [] };

  if (!trimmed.includes(".") && !trimmed.includes(":") && !trimmed.includes("/")) {
    return { origins: [], hostLabels: hostLabelsFrom(trimmed) };
  }

  try {
    const url = new URL(`https://${trimmed}`);
    const hostname = url.hostname.toLowerCase();
    const origins =
      hostname === "localhost" || url.port !== ""
        ? unique([url.origin.toLowerCase(), `http://${url.host.toLowerCase()}`])
        : [url.origin.toLowerCase()];
    const firstLabel = hostname.includes(".") && isIP(hostname) === 0 ? hostname.split(".")[0] : "";
    return {
      origins,
      hostLabels: firstLabel ? hostLabelsFrom(firstLabel) : [],
    };
  } catch {
    return { origins: [], hostLabels: [] };
  }
};

// Matches a reported address to one project, preferring an exact preview/staging origin over host.
export const matchProjectByAppUrl = (
  appUrl: string,
  candidates: readonly ProjectLookupRow[]
): { readonly projectId: number; readonly tenantId: number } | null => {
  const lookup = extractProjectLookupCandidates(appUrl);
  if (lookup.origins.length === 0 && lookup.hostLabels.length === 0) return null;
  const originSet = new Set(lookup.origins);
  const hostSet = new Set(lookup.hostLabels);

  const byOrigin = candidates.find((row) => {
    const preview = normalizeOrigin(row.previewUrl);
    const staging = normalizeOrigin(row.stagingUrl);
    return (
      (preview !== null && originSet.has(preview)) || (staging !== null && originSet.has(staging))
    );
  });
  if (byOrigin) return { projectId: byOrigin.id, tenantId: byOrigin.tenantId };

  const byHost = candidates.find((row) => row.host !== null && hostSet.has(row.host.toLowerCase()));
  return byHost ? { projectId: byHost.id, tenantId: byHost.tenantId } : null;
};

const pgHelpMessageStore = (db: Db): HelpMessageStore => ({
  findProjectInTenant: async (tenantId, projectId) => {
    const [row] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)));
    return row ?? null;
  },
  findLatestBuild: async (projectId) => {
    const [row] = await db
      .select({ id: builds.id, status: builds.status })
      .from(builds)
      .where(eq(builds.projectId, projectId))
      .orderBy(desc(builds.startedAt), desc(builds.id))
      .limit(1);
    return row ?? null;
  },
  insertHelpMessage: async (values) => {
    const [row] = await db
      .insert(helpMessages)
      .values(values)
      .returning({ id: helpMessages.id, createdAt: helpMessages.createdAt });
    return row;
  },
});

const pgUnbuildableRequestStore = (db: Db): UnbuildableRequestStore => ({
  insertUnbuildableRequest: async (values) => {
    const [row] = await db
      .insert(unbuildableRequests)
      .values(values)
      .returning({ id: unbuildableRequests.id, createdAt: unbuildableRequests.createdAt });
    return row;
  },
});

const takeReportSlot = async (
  db: Db,
  bucket: "address" | "email",
  key: string,
  limit: number,
  now: Date
): Promise<boolean> => {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`app-report ${bucket} ${key}`}))`);
  const windowStart = reportRateWindowStart(now, APP_REPORT_LIMITS.windowMs);
  await db
    .delete(appReportHits)
    .where(
      and(
        eq(appReportHits.bucket, bucket),
        eq(appReportHits.key, key),
        lt(appReportHits.at, windowStart)
      )
    );
  const [row] = await db
    .select({ hits: count() })
    .from(appReportHits)
    .where(
      and(
        eq(appReportHits.bucket, bucket),
        eq(appReportHits.key, key),
        gt(appReportHits.at, windowStart)
      )
    );
  if (isRateLimited(row?.hits ?? 0, limit)) return false;
  await db.insert(appReportHits).values({ bucket, key, at: now });
  return true;
};

const findMatchingProjects = async (
  db: Db,
  candidates: ProjectLookupCandidates
): Promise<readonly ProjectLookupRow[]> => {
  const conditions: SQL[] = [];
  if (candidates.hostLabels.length > 0) {
    conditions.push(inArray(projects.host, [...candidates.hostLabels]));
  }
  if (candidates.origins.length > 0) {
    conditions.push(
      inArray(sql`lower(rtrim(${projects.previewUrl}, '/'))`, [...candidates.origins])
    );
    conditions.push(
      inArray(sql`lower(rtrim(${projects.stagingUrl}, '/'))`, [...candidates.origins])
    );
  }
  if (conditions.length === 0) return [];
  return db
    .select({
      id: projects.id,
      tenantId: projects.tenantId,
      previewUrl: projects.previewUrl,
      stagingUrl: projects.stagingUrl,
      host: projects.host,
    })
    .from(projects)
    .where(or(...conditions));
};

const pgAppReportStore = (db: Db): AppReportStore => ({
  withTransaction: (fn) =>
    db.transaction((transaction) => {
      const conn = transaction as unknown as Db;
      return fn({
        takeSlot: (bucket, key, limit, now) => takeReportSlot(conn, bucket, key, limit, now),
        findMatchingProjects: (candidates) => findMatchingProjects(conn, candidates),
        insertReport: async (values) => {
          const [row] = await conn
            .insert(appReports)
            .values(values)
            .returning({ id: appReports.id, createdAt: appReports.createdAt });
          return row;
        },
      });
    }),
});

const pgSupportNoticeStore = (db: Db): SupportNoticeStore => ({
  getNotice: async () => {
    const [row] = await db
      .select({ message: supportNotice.message, updatedAt: supportNotice.updatedAt })
      .from(supportNotice)
      .where(eq(supportNotice.id, NOTICE_SINGLETON_ID));
    return row ?? null;
  },
  upsertNotice: async (message, updatedBy, updatedAt) => {
    const [row] = await db
      .insert(supportNotice)
      .values({ id: NOTICE_SINGLETON_ID, message, updatedBy, updatedAt })
      .onConflictDoUpdate({
        target: supportNotice.id,
        set: { message, updatedBy, updatedAt },
      })
      .returning({ message: supportNotice.message, updatedAt: supportNotice.updatedAt });
    return row;
  },
  clearNotice: async () => {
    await db.delete(supportNotice).where(eq(supportNotice.id, NOTICE_SINGLETON_ID));
  },
});

// Stores a help message from a signed-in person, attaching account, business, verified project,
// and latest build server-side, then notifies the support inbox callback.
export const sendHelpMessage = async (
  db: Db,
  rawInput: HelpMessageInput,
  caller: HelpMessageCaller,
  options: { readonly notify?: HelpMessageNotifier; readonly store?: HelpMessageStore } = {}
): Promise<{ readonly id: number; readonly createdAt: Date }> => {
  const input = helpMessageSchema.parse(rawInput);
  const store = options.store ?? pgHelpMessageStore(db);
  const notify = options.notify ?? logHelpMessage;

  let projectId: number | null = null;
  let buildId: number | null = null;
  let buildStatus: Build["status"] | null = null;

  if (input.projectId !== undefined) {
    const project = await store.findProjectInTenant(caller.tenantId, input.projectId);
    if (!project) throw new NotFoundError(`Project ${input.projectId} not found`);
    projectId = project.id;
    const latest = await store.findLatestBuild(project.id);
    if (latest) {
      buildId = latest.id;
      buildStatus = latest.status;
    }
  }

  const row: NewHelpMessageRow = {
    userId: caller.userId,
    email: caller.email,
    tenantId: caller.tenantId,
    projectId,
    buildId,
    buildStatus,
    subject: input.subject,
    message: input.message,
  };
  const saved = await store.insertHelpMessage(row);

  try {
    await notify({
      id: saved.id,
      ...row,
      createdAt: saved.createdAt,
    });
  } catch (error) {
    console.error("Support help message notification failed:", error);
  }

  return saved;
};

// Records a request Schmeide could not build (#48, #80) so they can be counted.
export const recordUnbuildableRequest = async (
  db: Db,
  rawInput: UnbuildableRequestInput,
  actor?: { readonly tenantId?: number | null; readonly userId?: string | null },
  options: { readonly store?: UnbuildableRequestStore } = {}
): Promise<{ readonly id: number; readonly createdAt: Date }> => {
  const input = unbuildableRequestSchema.parse(rawInput);
  const store = options.store ?? pgUnbuildableRequestStore(db);
  return store.insertUnbuildableRequest({
    description: input.description,
    source: input.source,
    tenantId: actor?.tenantId ?? null,
    userId: actor?.userId ?? null,
  });
};

// Accepts a public report about a hosted app (#68). Rate-limited per IP and per reply email,
// protected with a scriptless honeypot + timing guard, and resolved to a project when known.
export const submitAppReport = async (
  db: Db,
  rawInput: AppReportInput,
  address: string,
  options: {
    readonly dataDir?: string;
    readonly now?: Date;
    readonly store?: AppReportStore;
  } = {}
): Promise<{ readonly accepted: true }> => {
  const input = appReportSchema.parse(rawInput);
  const now = options.now ?? new Date();
  const store = options.store ?? pgAppReportStore(db);
  const botVerdict = checkReportBotGuard(input, now);

  if (botVerdict !== "ok") {
    const allowed = await store.withTransaction((tx) =>
      tx.takeSlot("address", address, APP_REPORT_LIMITS.perAddress, now)
    );
    if (!allowed) throw new TooManyRequestsError(APP_REPORT_RATE_LIMITED);
    return { accepted: true };
  }

  const outcome = await store.withTransaction<
    | { readonly limited: true }
    | {
        readonly limited: false;
        readonly reportId: number;
        readonly resolved: { readonly projectId: number; readonly tenantId: number } | null;
      }
  >(async (tx) => {
    const addressOk = await tx.takeSlot("address", address, APP_REPORT_LIMITS.perAddress, now);
    if (!addressOk) return { limited: true };
    const emailOk = await tx.takeSlot("email", input.replyEmail, APP_REPORT_LIMITS.perEmail, now);
    if (!emailOk) return { limited: true };

    const candidates = extractProjectLookupCandidates(input.appUrl);
    const matches =
      candidates.origins.length > 0 || candidates.hostLabels.length > 0
        ? await tx.findMatchingProjects(candidates)
        : [];
    const resolved = matchProjectByAppUrl(input.appUrl, matches);

    const saved = await tx.insertReport({
      appUrl: input.appUrl,
      reason: input.reason,
      details: input.details,
      replyEmail: input.replyEmail,
      projectId: resolved?.projectId ?? null,
      tenantId: resolved?.tenantId ?? null,
      createdAt: now,
    });
    return { limited: false, reportId: saved.id, resolved };
  });

  if (outcome.limited) throw new TooManyRequestsError(APP_REPORT_RATE_LIMITED);

  if (options.dataDir) {
    await recordAppReport(
      options.dataDir,
      {
        reportId: outcome.reportId,
        tenantId: outcome.resolved?.tenantId ?? null,
        projectId: outcome.resolved?.projectId ?? null,
        address: input.appUrl,
        reason: input.reason,
        details: input.details,
        replyEmail: input.replyEmail,
      },
      now
    );
  }

  return { accepted: true };
};

export const getSupportNotice = (
  db: Db,
  options: { readonly store?: SupportNoticeStore } = {}
): Promise<SupportNotice | null> => {
  const store = options.store ?? pgSupportNoticeStore(db);
  return store.getNotice();
};

export const setSupportNotice = async (
  db: Db,
  audit: (target: AuditTarget) => void,
  adminId: string,
  rawMessage: string | null,
  options: { readonly now?: Date; readonly store?: SupportNoticeStore } = {}
): Promise<SupportNotice | null> => {
  const { message } = setSupportNoticeSchema.parse({ message: rawMessage });
  const store = options.store ?? pgSupportNoticeStore(db);
  if (message === null) {
    await store.clearNotice();
    audit({ detail: "cleared" });
    return null;
  }
  const saved = await store.upsertNotice(message, adminId, options.now ?? new Date());
  audit({ detail: `set: ${message}` });
  return saved;
};
