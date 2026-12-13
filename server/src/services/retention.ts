// How long each kind of record is kept (#275), and the sweep that deletes what is past it. The
// periods are a starting point until a lawyer has read them; docs/mvp.md lists them for people.
// A deleted project's records go with it at once (removeProjectFiles, deleteProjectRows), including
// its daily app user stats (`app_stats`), stats state (`project_stats_state`, #350), app access
// settings (`project_access`), invited-people list (`app_invites`, #84), spreadsheet import
// batches (`app_data_imports`, #85), pre-build screen mockups (`project_mockups`, #343),
// project classification tier (`project_tiers`, #263), immutable Check confirmations
// (`project_confirmations`, #80), custom domain settings (`project_domains`, #87), app lifecycle
// state (`project_lifecycle`, #335), and recorded build schemas (`build_schemas`, #265, which
// cascade with `builds`), which are kept as long as the project exists. Business lifecycle exemptions
// (`business_lifecycle_exemptions`, #335) are kept as long as the business exists and cascade when
// the business is deleted.
// App database access logs (`app_data_access_log`, #85) are kept as an audit record when a project
// or business is deleted (`project_id` and `tenant_id` are set to null).
// Security incident records (`security_incidents` and `security_incident_targets`, #279) are
// append-only and kept permanently: neither project deletion nor retention sweeps ever remove them.
import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { lt } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import {
  adminActions,
  builds,
  projectQuestions,
  projects,
  sessions,
  usage,
  verifications,
  websiteReads,
} from "../db/schema.ts";
import type { LogStore, SessionStore } from "./blobStore.ts";
import { APP_TRAFFIC_RETENTION_DAYS, sweepExpiredAppTraffic } from "./activity.ts";
import { copyOf } from "./resources.ts";
import { claudeDir, removePath, transcriptsDir } from "./projects.ts";

export const RETENTION = [
  // Every raw agent message, request and upload text of a live project's build, by its last write.
  { kind: "build_logs", days: 90 },
  { kind: "agent_sessions", days: 90 },
  // Questions asked about an app (#339) and their answers.
  { kind: "project_questions", days: 90 },
  // The hourly read limit only needs the last hour (services/website.ts).
  { kind: "website_reads", days: 1 },
  // Sign-in sessions and provider sign-ins in progress, counted from when they expired.
  { kind: "sign_ins", days: 30 },
  // Daily per-app ingress traffic counts (#334); raw visitor IPs are never stored.
  { kind: "app_traffic", days: APP_TRAFFIC_RETENTION_DAYS },
  // Billing and the admin audit log: as long as the company's home country requires (HGB/AO).
  { kind: "usage", days: 3650 },
  { kind: "audit_log", days: 3650 },
] as const;

export type RetentionKind = (typeof RETENTION)[number]["kind"];

// The audit log's admin label for the sweep's own row of counts.
export const RETENTION_LABEL = "retention";

const DAY = 86_400_000;

// Removes each entry of `dir` that `goes`, given its name and last write; a missing dir has none.
const pruneEntries = async (
  dir: string,
  goes: (name: string, written: Date) => boolean
): Promise<number> => {
  const names = await readdir(dir).catch(() => [] as string[]);
  const doomed = await Promise.all(
    names.map(async (name) => {
      const path = join(dir, name);
      return goes(name, (await stat(path)).mtime) ? path : undefined;
    })
  );
  const paths = doomed.filter((path) => path !== undefined);
  await Promise.all(paths.map(removePath));
  return paths.length;
};

export type BlobRetentionStores = {
  readonly logs?: LogStore;
  readonly sessions?: SessionStore;
};

// Deletes everything past its period and records how many of each kind it removed in the audit log.
export const sweepExpired = async (
  db: Db,
  dataDir: string,
  now: Date = new Date(),
  claude: string = claudeDir(),
  blob?: BlobRetentionStores
): Promise<Record<RetentionKind, number>> => {
  const cutoff = (kind: RetentionKind) =>
    new Date(now.getTime() - (RETENTION.find((entry) => entry.kind === kind)?.days ?? 0) * DAY);
  const rows = async (query: Promise<readonly unknown[]>) => (await query).length;

  // What a deleted project or build left on disk goes too, however new: its rows are gone.
  // ponytail: every id and slug in memory; page through them if the tables outgrow that.
  const buildIds = new Set(
    (await db.select({ id: builds.id }).from(builds)).map((build) => String(build.id))
  );
  const projectRows = await db.select({ id: projects.id, slug: projects.slug }).from(projects);
  const slugs = new Set(projectRows.map((p) => p.slug));
  const projectIds = new Set(projectRows.map((p) => p.id));
  const buildFile = (name: string, written: Date) => {
    const id = /^build-(\d+)(\.log)?$/.exec(name)?.[1];
    return id !== undefined && (!buildIds.has(id) || written < cutoff("build_logs"));
  };
  const pruneBlobLogs = async (): Promise<number> => {
    if (!blob?.logs?.list) return 0;
    const entries = await blob.logs.list();
    const doomed = entries.filter(
      (entry) =>
        !buildIds.has(String(entry.buildId)) ||
        (entry.lastModified !== undefined && entry.lastModified < cutoff("build_logs"))
    );
    await Promise.all(doomed.map((entry) => blob.logs!.remove(entry.buildId)));
    return doomed.length;
  };
  const pruneBlobSessions = async (): Promise<number> => {
    if (!blob?.sessions?.list || !blob.sessions.remove) return 0;
    const entries = await blob.sessions.list();
    const doomed = entries.filter(
      (entry) =>
        !projectIds.has(entry.projectId) ||
        (entry.lastModified !== undefined && entry.lastModified < cutoff("agent_sessions"))
    );
    await Promise.all(doomed.map((entry) => blob.sessions!.remove!(entry.name)));
    return doomed.length;
  };
  // Claude Code names a run's transcripts folder after its working dir (transcriptsDir): the
  // builder's are the staging copies, and a slug is only letters, digits and dashes.
  const transcriptsRoot = join(claude, "projects");
  const stagingPrefix = basename(
    transcriptsDir(claude, dirname(copyOf(dataDir, "slug", "staging").dir))
  );
  const removed: Record<RetentionKind, number> = {
    build_logs:
      (await pruneEntries(join(dataDir, "logs"), buildFile)) +
      (await pruneEntries(join(dataDir, "attachments"), buildFile)) +
      (await pruneBlobLogs()),
    agent_sessions:
      (await pruneEntries(
        transcriptsRoot,
        (name) =>
          name.startsWith(`${stagingPrefix}-`) && !slugs.has(name.slice(stagingPrefix.length + 1))
      )) +
      (
        await Promise.all(
          [...slugs].map((slug) =>
            pruneEntries(
              transcriptsDir(claude, copyOf(dataDir, slug, "staging").dir),
              (_name, written) => written < cutoff("agent_sessions")
            )
          )
        )
      ).reduce((sum, count) => sum + count, 0) +
      (await pruneBlobSessions()),
    project_questions: await rows(
      db
        .delete(projectQuestions)
        .where(lt(projectQuestions.createdAt, cutoff("project_questions")))
        .returning({ id: projectQuestions.id })
    ),
    website_reads: await rows(
      db
        .delete(websiteReads)
        .where(lt(websiteReads.at, cutoff("website_reads")))
        .returning({ id: websiteReads.id })
    ),
    sign_ins:
      (await rows(
        db
          .delete(sessions)
          .where(lt(sessions.expiresAt, cutoff("sign_ins")))
          .returning({ id: sessions.id })
      )) +
      (await rows(
        db
          .delete(verifications)
          .where(lt(verifications.expiresAt, cutoff("sign_ins")))
          .returning({ id: verifications.id })
      )),
    app_traffic: await sweepExpiredAppTraffic(db, now),
    usage: await rows(
      db
        .delete(usage)
        .where(lt(usage.at, cutoff("usage")))
        .returning({ id: usage.id })
    ),
    audit_log: await rows(
      db
        .delete(adminActions)
        .where(lt(adminActions.createdAt, cutoff("audit_log")))
        .returning({ id: adminActions.id })
    ),
  };
  await db.insert(adminActions).values({
    adminLabel: RETENTION_LABEL,
    action: "retention sweep",
    detail: JSON.stringify(removed),
  });
  return removed;
};
