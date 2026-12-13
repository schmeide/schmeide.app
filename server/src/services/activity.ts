// Per-app ingress traffic and business sign-in activity (#334).
//
// Design choice: Traefik JSON access logs over Prometheus router metrics or in-app middleware.
// - Zero code added to generated apps: works for every hosted app regardless of template version.
// - Accurate daily distinct visitor counts via salted SHA-256 HMAC of (UTC day + client IP),
//   without ever storing raw IP addresses in Postgres.
// - Path and User-Agent inspection excludes Kubernetes/Schmeide health probes and counts known
//   crawlers/bots separately from human traffic — none of which Prometheus router counters expose.
import { createHmac, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { ScheduleAlreadyRunning } from "@temporalio/client";
import { and, asc, eq, isNotNull, lt, max, ne, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import {
  appTrafficDaily,
  builds,
  memberships,
  projects,
  userActivity,
  users,
  type AppTrafficCopy,
  type MemberRole,
} from "../db/schema.ts";
import { copyHost } from "../kube/apps.ts";

const DAY_MS = 86_400_000;

export const APP_TRAFFIC_RETENTION_DAYS = 365;
export const APP_TRAFFIC_SCHEDULE_ID = "schmeide-collect-app-traffic";
export const TRAFFIC_SUMMARY_DAYS = 30;

// Fallback per-process salt when SCHMEIDE_TRAFFIC_HASH_SALT is not supplied (e.g. local dev/tests).
const DEFAULT_TRAFFIC_SALT = randomBytes(32).toString("hex");

export const utcDay = (date: Date): string => date.toISOString().slice(0, 10);

export type TraefikAccessLogEntry = {
  readonly RequestHost?: string;
  readonly RequestPath?: string;
  readonly RequestMethod?: string;
  readonly DownstreamStatus?: number;
  readonly ClientHost?: string;
  readonly ClientAddr?: string;
  readonly UserAgent?: string;
  readonly StartUTC?: string;
  readonly time?: string;
  readonly "request_User-Agent"?: string;
  readonly "request_user-agent"?: string;
  readonly "request_X-Forwarded-For"?: string;
  readonly "request_x-forwarded-for"?: string;
  readonly "request_X-Schmeide-Check"?: string;
  readonly "request_x-schmeide-check"?: string;
};

export type HostTarget = {
  readonly projectId: number;
  readonly copy: AppTrafficCopy;
};

export type HostMap = ReadonlyMap<string, HostTarget>;

export type DailyTrafficRow = {
  readonly projectId: number;
  readonly copy: AppTrafficCopy;
  readonly day: string;
  readonly requests: number;
  readonly distinctVisitors: number;
  readonly botRequests: number;
  readonly lastRequestAt: Date | null;
};

export type ProjectTrafficSummary = {
  readonly lastVisitAt: Date | null;
  readonly visitsLast30Days: number;
};

export type BusinessMemberActivity = {
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly role: MemberRole;
  readonly lastSignInAt: Date | null;
};

export type BusinessActivity = {
  readonly members: readonly BusinessMemberActivity[];
  readonly lastOwnerSignInAt: Date | null;
  readonly lastMemberSignInAt: Date | null;
  readonly lastAppChangeAt: Date | null;
};

const PROBE_PATHS: ReadonlySet<string> = new Set([
  "/healthz",
  "/readyz",
  "/livez",
  "/api/healthz",
  "/api/readyz",
  "/api/livez",
  "/api/_schmeide",
]);

const PROBE_UA_PATTERN = /kube-probe|schmeide|playwright|headlesschrome/i;

const KNOWN_BOT_PATTERN =
  /googlebot|bingbot|baiduspider|duckduckbot|yandexbot|slurp|sogou|applebot|bytespider|petalbot|gptbot|claudebot|ccbot|oai-searchbot|perplexitybot|slackbot|twitterbot|facebookexternalhit|linkedinbot|whatsapp|discordbot|telegrambot|ahrefsbot|semrushbot|mj12bot|dotbot|dataforseobot|uptimerobot|pingdom|statuscake|datadog|site24x7|curl\/|python-requests\/|python-urllib\/|wget\/|scrapy\/|httpie\/|go-http-client\//i;

const entryUserAgent = (entry: TraefikAccessLogEntry): string =>
  (entry["request_User-Agent"] ?? entry["request_user-agent"] ?? entry.UserAgent ?? "").trim();

const cleanPath = (rawPath: string | undefined): string => {
  if (!rawPath) return "";
  const [withoutQuery = ""] = rawPath.split("?");
  const lower = withoutQuery.trim().toLowerCase();
  return lower.length > 1 ? lower.replace(/\/+$/, "") : lower;
};

// Returns true for Kubernetes health probes, Schmeide internal checks (deploy/stats/browser
// checks), and internal platform endpoints that must not count as user traffic.
export const isProbeOrPlatformCheck = (entry: TraefikAccessLogEntry): boolean => {
  const path = cleanPath(entry.RequestPath);
  if (PROBE_PATHS.has(path) || path.startsWith("/api/_schmeide/")) return true;

  const checkHeader = entry["request_X-Schmeide-Check"] ?? entry["request_x-schmeide-check"];
  if (typeof checkHeader === "string" && checkHeader.trim().length > 0) return true;

  const ua = entryUserAgent(entry);
  if (ua && PROBE_UA_PATTERN.test(ua)) return true;

  return false;
};

// Detects well-known search crawlers, link-previewers, uptime monitors, and CLI HTTP clients so
// they are tracked in `botRequests` rather than human `requests`.
export const isKnownBot = (userAgent: string | undefined | null): boolean => {
  if (!userAgent) return false;
  return KNOWN_BOT_PATTERN.test(userAgent);
};

// Salted per-day HMAC of a visitor IP. Including the UTC day rotates identifiers daily so visitors
// cannot be linked across days, and raw IP addresses are never returned or stored.
export const hashVisitor = (ip: string, day: string, salt: string): string =>
  createHmac("sha256", salt).update(`${day}:${ip.trim()}`).digest("hex");

const stripPortFromAddr = (addr: string): string => {
  const trimmed = addr.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    return closeIdx > 0 ? trimmed.slice(1, closeIdx) : trimmed;
  }
  const colonIdx = trimmed.lastIndexOf(":");
  if (colonIdx > 0 && trimmed.indexOf(":") === colonIdx) {
    return trimmed.slice(0, colonIdx);
  }
  return trimmed;
};

const extractClientIp = (entry: TraefikAccessLogEntry): string | null => {
  const forwarded = entry["request_X-Forwarded-For"] ?? entry["request_x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim().length > 0) {
    const first = forwarded
      .split(",")
      .map((part) => part.trim())
      .find(Boolean);
    if (first) return stripPortFromAddr(first);
  }
  if (typeof entry.ClientHost === "string" && entry.ClientHost.trim().length > 0) {
    return stripPortFromAddr(entry.ClientHost);
  }
  if (typeof entry.ClientAddr === "string" && entry.ClientAddr.trim().length > 0) {
    return stripPortFromAddr(entry.ClientAddr);
  }
  return null;
};

const normalizeHostKey = (rawHost: string): string => {
  const lower = rawHost.trim().toLowerCase();
  if (!lower) return "";
  if (lower.endsWith(":80")) return lower.slice(0, -3);
  if (lower.endsWith(":443")) return lower.slice(0, -4);
  return lower;
};

const lookupHostTarget = (
  hostMap: HostMap,
  rawHost: string | undefined
): HostTarget | undefined => {
  if (!rawHost) return undefined;
  const normalized = normalizeHostKey(rawHost);
  if (!normalized) return undefined;
  const direct = hostMap.get(normalized);
  if (direct) return direct;
  const withoutPort = stripPortFromAddr(normalized);
  return withoutPort && withoutPort !== normalized ? hostMap.get(withoutPort) : undefined;
};

const parseEntryTimestamp = (entry: TraefikAccessLogEntry): Date | null => {
  const raw = entry.StartUTC ?? entry.time;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const parseUrlHost = (url: string | null | undefined): string | null => {
  if (!url?.trim()) return null;
  try {
    return normalizeHostKey(new URL(url).host);
  } catch {
    return null;
  }
};

const inferDomainFromUrl = (
  urlHost: string | null,
  label: string | null | undefined
): string | null => {
  if (!urlHost || !label) return null;
  const prodPrefix = `${copyHost(label, "production").toLowerCase()}.`;
  if (urlHost.startsWith(prodPrefix)) return urlHost.slice(prodPrefix.length);
  const stagingPrefix = `${copyHost(label, "staging").toLowerCase()}.`;
  if (urlHost.startsWith(stagingPrefix)) return urlHost.slice(stagingPrefix.length);
  return null;
};

export type ProjectHostSource = {
  readonly id: number;
  readonly host: string | null;
  readonly previewUrl: string | null;
  readonly stagingUrl: string | null;
};

// Maps every active production and staging host of the given projects to `{ projectId, copy }`.
export const buildProjectHostMap = (
  projectRows: readonly ProjectHostSource[],
  options: { readonly appsDomain?: string } = {}
): Map<string, HostTarget> => {
  const map = new Map<string, HostTarget>();
  const defaultDomain = options.appsDomain?.trim().toLowerCase() || undefined;

  for (const project of projectRows) {
    const prodUrlHost = parseUrlHost(project.previewUrl);
    if (prodUrlHost) {
      map.set(prodUrlHost, { projectId: project.id, copy: "production" });
    }
    const stagingUrlHost = parseUrlHost(project.stagingUrl);
    if (stagingUrlHost) {
      map.set(stagingUrlHost, { projectId: project.id, copy: "staging" });
    }
    if (project.host) {
      const domain =
        defaultDomain ??
        inferDomainFromUrl(prodUrlHost, project.host) ??
        inferDomainFromUrl(stagingUrlHost, project.host);
      if (domain) {
        const prodHost = normalizeHostKey(`${copyHost(project.host, "production")}.${domain}`);
        const stagingHost = normalizeHostKey(`${copyHost(project.host, "staging")}.${domain}`);
        if (!map.has(prodHost)) {
          map.set(prodHost, { projectId: project.id, copy: "production" });
        }
        if (!map.has(stagingHost)) {
          map.set(stagingHost, { projectId: project.id, copy: "staging" });
        }
      }
    }
  }

  return map;
};

type MutableBucket = {
  readonly projectId: number;
  readonly copy: AppTrafficCopy;
  readonly day: string;
  requests: number;
  botRequests: number;
  lastRequestAt: Date | null;
  readonly visitors: Set<string>;
};

const bucketKey = (projectId: number, copy: AppTrafficCopy, day: string): string =>
  `${projectId}:${copy}:${day}`;

const parseLogLine = (line: string): TraefikAccessLogEntry | null => {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === "object" && parsed !== null ? (parsed as TraefikAccessLogEntry) : null;
  } catch {
    return null;
  }
};

export type ParseTraefikLogsOptions = {
  readonly day: string;
  readonly salt: string;
};

// Aggregates Traefik JSON Lines access logs into per-(project, copy, day) traffic rows.
// Excludes probes/platform checks, counts known bots separately, hashes visitor IPs daily,
// and emits explicit zero-traffic rows on `options.day` for every active copy with no visits.
export const parseTraefikAccessLogs = (
  lines: readonly string[] | string,
  hostMap: HostMap,
  options: ParseTraefikLogsOptions
): readonly DailyTrafficRow[] => {
  const lineList = typeof lines === "string" ? lines.split(/\r?\n/) : lines;
  const buckets = new Map<string, MutableBucket>();

  const getOrCreateBucket = (
    projectId: number,
    copy: AppTrafficCopy,
    day: string
  ): MutableBucket => {
    const key = bucketKey(projectId, copy, day);
    const existing = buckets.get(key);
    if (existing) return existing;
    const created: MutableBucket = {
      projectId,
      copy,
      day,
      requests: 0,
      botRequests: 0,
      lastRequestAt: null,
      visitors: new Set<string>(),
    };
    buckets.set(key, created);
    return created;
  };

  for (const line of lineList) {
    const entry = parseLogLine(line);
    if (!entry) continue;

    const target = lookupHostTarget(hostMap, entry.RequestHost);
    if (!target) continue;
    if (isProbeOrPlatformCheck(entry)) continue;

    const timestamp = parseEntryTimestamp(entry);
    const day = timestamp ? utcDay(timestamp) : options.day;
    const bucket = getOrCreateBucket(target.projectId, target.copy, day);

    if (isKnownBot(entryUserAgent(entry))) {
      bucket.botRequests += 1;
      continue;
    }

    bucket.requests += 1;
    const ip = extractClientIp(entry);
    if (ip) {
      bucket.visitors.add(hashVisitor(ip, day, options.salt));
    }
    if (
      timestamp &&
      (bucket.lastRequestAt === null || timestamp.getTime() > bucket.lastRequestAt.getTime())
    ) {
      bucket.lastRequestAt = timestamp;
    }
  }

  // Emit explicit zero-traffic rows for every active (projectId, copy) on `options.day` so
  // quiet apps are visibly recorded as having zero visits rather than missing data.
  const seenTargets = new Set<string>();
  for (const target of hostMap.values()) {
    const targetId = `${target.projectId}:${target.copy}`;
    if (seenTargets.has(targetId)) continue;
    seenTargets.add(targetId);
    getOrCreateBucket(target.projectId, target.copy, options.day);
  }

  const copyRank = (copy: AppTrafficCopy): number => (copy === "production" ? 0 : 1);

  return [...buckets.values()]
    .sort(
      (left, right) =>
        left.projectId - right.projectId ||
        copyRank(left.copy) - copyRank(right.copy) ||
        left.day.localeCompare(right.day)
    )
    .map((bucket) => ({
      projectId: bucket.projectId,
      copy: bucket.copy,
      day: bucket.day,
      requests: bucket.requests,
      distinctVisitors: bucket.visitors.size,
      botRequests: bucket.botRequests,
      lastRequestAt: bucket.lastRequestAt,
    }));
};

const toDateOrNull = (value: Date | string | null | undefined): Date | null => {
  if (!value) return null;
  return value instanceof Date ? value : new Date(value);
};

// Upserts `user_activity`, keeping the latest `lastSignInAt` even if concurrent sign-ins race.
export const recordUserSignIn = async (
  db: Db,
  userId: string,
  at: Date = new Date()
): Promise<void> => {
  const iso = at.toISOString();
  await db
    .insert(userActivity)
    .values({ userId, lastSignInAt: at, updatedAt: at })
    .onConflictDoUpdate({
      target: userActivity.userId,
      set: {
        lastSignInAt: sql`greatest(${userActivity.lastSignInAt}, ${iso}::timestamptz)`,
        updatedAt: at,
      },
    });
};

// Upserts aggregated daily traffic rows. Zero-traffic baseline rows use `onConflictDoNothing` so
// an empty run never overwrites previously recorded traffic for the same day.
export const upsertAppTrafficDaily = async (
  db: Db,
  rows: readonly DailyTrafficRow[]
): Promise<number> => {
  if (rows.length === 0) return 0;
  const now = new Date();

  for (const row of rows) {
    const isZeroBaseline =
      row.requests === 0 &&
      row.distinctVisitors === 0 &&
      row.botRequests === 0 &&
      row.lastRequestAt === null;

    if (isZeroBaseline) {
      await db
        .insert(appTrafficDaily)
        .values({
          projectId: row.projectId,
          copy: row.copy,
          day: row.day,
          requests: 0,
          distinctVisitors: 0,
          botRequests: 0,
          lastRequestAt: null,
          updatedAt: now,
        })
        .onConflictDoNothing({
          target: [appTrafficDaily.projectId, appTrafficDaily.copy, appTrafficDaily.day],
        });
    } else {
      await db
        .insert(appTrafficDaily)
        .values({
          projectId: row.projectId,
          copy: row.copy,
          day: row.day,
          requests: row.requests,
          distinctVisitors: row.distinctVisitors,
          botRequests: row.botRequests,
          lastRequestAt: row.lastRequestAt,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [appTrafficDaily.projectId, appTrafficDaily.copy, appTrafficDaily.day],
          set: {
            requests: row.requests,
            distinctVisitors: row.distinctVisitors,
            botRequests: row.botRequests,
            lastRequestAt: row.lastRequestAt,
            updatedAt: now,
          },
        });
    }
  }

  return rows.length;
};

export type IngestTraefikLogsOptions = {
  readonly day?: string;
  readonly salt?: string;
  readonly appsDomain?: string;
  readonly now?: Date;
};

export type IngestTraefikLogsResult = {
  readonly day: string;
  readonly rowsUpserted: number;
  readonly activeTargets: number;
};

// Loads every active live/staging project host, parses the given Traefik JSON access log lines,
// and upserts daily traffic rows (including zero-traffic baselines for quiet apps).
export const ingestTraefikAccessLogs = async (
  db: Db,
  lines: readonly string[] | string,
  options: IngestTraefikLogsOptions = {}
): Promise<IngestTraefikLogsResult> => {
  const now = options.now ?? new Date();
  const day = options.day ?? utcDay(now);
  const salt = options.salt ?? DEFAULT_TRAFFIC_SALT;

  const activeProjects = await db
    .select({
      id: projects.id,
      host: projects.host,
      previewUrl: projects.previewUrl,
      stagingUrl: projects.stagingUrl,
    })
    .from(projects)
    .where(
      or(
        isNotNull(projects.previewUrl),
        isNotNull(projects.stagingUrl),
        and(eq(projects.status, "live"), isNotNull(projects.host))
      )
    );

  const hostMap = buildProjectHostMap(activeProjects, { appsDomain: options.appsDomain });
  const rows = parseTraefikAccessLogs(lines, hostMap, { day, salt });
  await upsertAppTrafficDaily(db, rows);

  return {
    day,
    rowsUpserted: rows.length,
    activeTargets: new Set([...hostMap.values()].map((t) => `${t.projectId}:${t.copy}`)).size,
  };
};

export type CollectAppTrafficFileOptions = IngestTraefikLogsOptions & {
  readonly logPath?: string;
};

// Reads Traefik JSON Lines from `logPath` when configured (treating a missing file as empty) and
// ingests traffic plus zero-traffic baselines for all active apps.
export const collectAppTrafficFromFile = async (
  db: Db,
  options: CollectAppTrafficFileOptions = {}
): Promise<IngestTraefikLogsResult> => {
  let content = "";
  if (options.logPath) {
    try {
      content = await readFile(options.logPath, "utf8");
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== "ENOENT") throw error;
    }
  }
  return ingestTraefikAccessLogs(db, content, options);
};

// Summarizes production traffic for a project: latest human visit timestamp across all recorded
// days, plus total human requests over the last 30 UTC calendar days.
export const getProjectTrafficSummary = async (
  db: Db,
  projectId: number,
  now: Date = new Date()
): Promise<ProjectTrafficSummary> => {
  const toDay = utcDay(now);
  const fromDay = utcDay(
    new Date(Date.parse(`${toDay}T00:00:00Z`) - (TRAFFIC_SUMMARY_DAYS - 1) * DAY_MS)
  );

  const [row] = await db
    .select({
      lastVisitAt: max(appTrafficDaily.lastRequestAt),
      visitsLast30Days:
        sql<number>`coalesce(sum(case when ${appTrafficDaily.day} >= ${fromDay} and ${appTrafficDaily.day} <= ${toDay} then ${appTrafficDaily.requests} else 0 end), 0)`.mapWith(
          Number
        ),
    })
    .from(appTrafficDaily)
    .where(and(eq(appTrafficDaily.projectId, projectId), eq(appTrafficDaily.copy, "production")));

  return {
    lastVisitAt: toDateOrNull(row?.lastVisitAt),
    visitsLast30Days: row?.visitsLast30Days ?? 0,
  };
};

const latestDate = (dates: readonly (Date | null)[]): Date | null => {
  let best: Date | null = null;
  for (const date of dates) {
    if (!date) continue;
    if (best === null || date.getTime() > best.getTime()) best = date;
  }
  return best;
};

// Returns per-member sign-in timestamps and the latest owner sign-in, member sign-in, and app
// change timestamps for one business (tenant-scoped).
export const getBusinessActivity = async (db: Db, tenantId: number): Promise<BusinessActivity> => {
  const [memberRows, buildRow] = await Promise.all([
    db
      .select({
        userId: users.id,
        email: users.email,
        name: users.name,
        role: memberships.role,
        lastSignInAt: userActivity.lastSignInAt,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .leftJoin(userActivity, eq(userActivity.userId, users.id))
      .where(eq(memberships.tenantId, tenantId))
      .orderBy(asc(memberships.createdAt), asc(users.email)),
    db
      .select({
        lastAppChangeAt: sql<
          Date | string | null
        >`max(coalesce(${builds.finishedAt}, ${builds.startedAt}))`,
      })
      .from(builds)
      .innerJoin(projects, eq(projects.id, builds.projectId))
      .where(and(eq(projects.tenantId, tenantId), ne(builds.status, "queued"))),
  ]);

  const members: readonly BusinessMemberActivity[] = memberRows.map((row) => ({
    userId: row.userId,
    email: row.email,
    name: row.name,
    role: row.role,
    lastSignInAt: toDateOrNull(row.lastSignInAt),
  }));

  const lastOwnerSignInAt = latestDate(
    members.filter((member) => member.role === "owner").map((member) => member.lastSignInAt)
  );
  const lastMemberSignInAt = latestDate(members.map((member) => member.lastSignInAt));
  const lastAppChangeAt = toDateOrNull(buildRow[0]?.lastAppChangeAt);

  return {
    members,
    lastOwnerSignInAt,
    lastMemberSignInAt,
    lastAppChangeAt,
  };
};

// Deletes `app_traffic_daily` rows older than the retention window (default 365 days).
export const sweepExpiredAppTraffic = async (
  db: Db,
  now: Date = new Date(),
  retentionDays: number = APP_TRAFFIC_RETENTION_DAYS
): Promise<number> => {
  const cutoffDay = utcDay(new Date(now.getTime() - retentionDays * DAY_MS));
  const deleted = await db
    .delete(appTrafficDaily)
    .where(lt(appTrafficDaily.day, cutoffDay))
    .returning({ projectId: appTrafficDaily.projectId });
  return deleted.length;
};

export type AppTrafficScheduleCreator = {
  readonly create: (options: {
    scheduleId: string;
    spec: { intervals: { every: "24 hours" }[] };
    action: {
      type: "startWorkflow";
      workflowType: "collectAppTrafficWorkflow";
      taskQueue: string;
    };
  }) => Promise<unknown>;
};

export const ensureAppTrafficSchedule = async (
  schedules: AppTrafficScheduleCreator,
  taskQueue: string
): Promise<"created" | "exists"> => {
  try {
    await schedules.create({
      scheduleId: APP_TRAFFIC_SCHEDULE_ID,
      spec: { intervals: [{ every: "24 hours" }] },
      action: {
        type: "startWorkflow",
        workflowType: "collectAppTrafficWorkflow",
        taskQueue,
      },
    });
    return "created";
  } catch (error) {
    if (error instanceof ScheduleAlreadyRunning) return "exists";
    throw error;
  }
};
