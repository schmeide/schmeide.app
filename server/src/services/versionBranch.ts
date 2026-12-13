import { spawn } from "node:child_process";
import type { Build } from "../db/schema.ts";
import { ConflictError } from "./errors.ts";

// At most 200 KB of a brought-back version's diff is passed to the builder as read-only reference (#231).
export const REFERENCE_DIFF_MAX_BYTES = 200 * 1024;

export type BranchVersion = {
  readonly version: number | null;
  readonly commit: string | null;
  readonly baseCommit: string | null;
  readonly kind: Build["kind"];
  readonly request: string;
};

export type ChangeHistoryRow = Pick<
  Build,
  "id" | "kind" | "request" | "finishedAt" | "commit" | "baseCommit" | "release"
>;

export type LeftOutVersion = {
  readonly version: number;
  readonly kind: Build["kind"];
  readonly request: string;
};

// The commits `commit` was built on, itself included, through each version's base commit (#226).
export const commitLineOf = (
  versions: readonly Pick<Build, "commit" | "baseCommit">[],
  commit: string | null
): Set<string> => {
  const line = new Set<string>();
  const next = commit === null ? [] : [commit];
  for (let at = next.pop(); at !== undefined; at = next.pop()) {
    if (line.has(at)) continue;
    line.add(at);
    for (const version of versions)
      if (version.commit === at && version.baseCommit) next.push(version.baseCommit);
  }
  return line;
};

// Passed `change` builds on the lineage ending at `headCommit`, oldest first (#231).
// Walks `baseCommit` back through every passed version build (`initial`, `change`, `site`), so
// versions on other branches are omitted. Falls back gracefully for legacy rows that lack commits
// or `baseCommit`.
export const changesOnBranch = (
  rows: readonly ChangeHistoryRow[],
  headCommit: string | null,
  beforeBuildId?: number
): readonly Pick<Build, "id" | "request" | "finishedAt">[] => {
  const eligible =
    beforeBuildId === undefined ? rows : rows.filter((row) => row.id < beforeBuildId);
  const byId = [...eligible].sort((a, b) => a.id - b.id);
  const legacyChange = (row: ChangeHistoryRow) =>
    row.kind === "change" && (row.release === null || row.release === "promoted");

  if (headCommit === null || !byId.some((row) => row.commit === headCommit)) {
    return byId.filter(legacyChange).map(({ id, request, finishedAt }) => ({
      id,
      request,
      finishedAt,
    }));
  }

  const visited = new Set<string>();
  const includedIds = new Set<number>();
  const queue: string[] = [headCommit];
  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    if (visited.has(at)) continue;
    visited.add(at);
    const matching = byId.filter((row) => row.commit === at);
    for (const row of matching) {
      if (row.kind === "change") includedIds.add(row.id);
      if (row.baseCommit) {
        queue.push(row.baseCommit);
      } else if (row.kind !== "initial") {
        // Legacy pre-branching non-initial build with null baseCommit: keep earlier non-discarded
        // changes so pre-#226 history is never silently dropped.
        for (const earlier of byId) {
          if (earlier.id < row.id && legacyChange(earlier)) includedIds.add(earlier.id);
        }
      }
    }
  }

  return byId
    .filter((row) => includedIds.has(row.id))
    .map(({ id, request, finishedAt }) => ({ id, request, finishedAt }));
};

// Live versions that promoting `stagingCommit` would leave out because they are on `productionCommit`'s
// lineage but not on `stagingCommit`'s (#231).
export const leftOutByPromote = (
  versions: readonly BranchVersion[],
  productionCommit: string | null,
  stagingCommit: string | null
): readonly LeftOutVersion[] => {
  if (productionCommit === null || stagingCommit === null || productionCommit === stagingCommit)
    return [];
  if (
    !versions.some(({ commit }) => commit === productionCommit) ||
    !versions.some(({ commit }) => commit === stagingCommit)
  )
    return [];
  const live = commitLineOf(versions, productionCommit);
  const staging = commitLineOf(versions, stagingCommit);
  return versions
    .filter(
      (entry): entry is BranchVersion & { readonly version: number; readonly commit: string } =>
        entry.version !== null &&
        entry.commit !== null &&
        live.has(entry.commit) &&
        !staging.has(entry.commit)
    )
    .map(({ version, kind, request }) => ({ version, kind, request }));
};

export const validateWorkFrom = (input: {
  readonly versions: readonly BranchVersion[];
  readonly version: number;
  readonly stagingCommit: string | null;
  readonly isBuilding: boolean;
  readonly hasQueued: boolean;
}): { readonly commit: string } => {
  if (input.isBuilding)
    throw new ConflictError(
      "A change is being built. Try again once it has finished; this page updates by itself."
    );
  if (input.hasQueued)
    throw new ConflictError(
      "Changes are waiting in the queue for the other version. Remove them first, then work from this version."
    );
  const target = input.versions.find(({ version }) => version === input.version);
  if (!target?.commit)
    throw new ConflictError(
      `Version ${input.version} is not a version of this app that was built, so you cannot work from it.`
    );
  if (target.commit === input.stagingCommit)
    throw new ConflictError(`Version ${input.version} is already being worked on.`);
  return { commit: target.commit };
};

export const validateBringBack = (input: {
  readonly versions: readonly BranchVersion[];
  readonly version: number;
  readonly stagingCommit: string | null;
}): { readonly request: string; readonly commit: string; readonly baseCommit: string | null } => {
  const target = input.versions.find(({ version }) => version === input.version);
  if (!target?.commit)
    throw new ConflictError(
      `Version ${input.version} is not a version of this app that was built, so it cannot be brought back.`
    );
  if (target.kind === "initial")
    throw new ConflictError("The first version cannot be brought back as a change.");
  const workingLine = commitLineOf(input.versions, input.stagingCommit);
  if (workingLine.has(target.commit))
    throw new ConflictError(
      `Version ${input.version} is already part of the version being worked on.`
    );
  return { request: target.request, commit: target.commit, baseCommit: target.baseCommit };
};

// Truncates a UTF-8 diff string to at most `maxBytes` bytes without splitting a multi-byte
// character, preferring a newline boundary when available.
export const truncateReferenceDiff = (
  diff: string,
  maxBytes: number = REFERENCE_DIFF_MAX_BYTES
): { readonly text: string; readonly truncated: boolean } => {
  const bytes = Buffer.from(diff, "utf8");
  if (bytes.byteLength <= maxBytes) return { text: diff, truncated: false };
  let end = maxBytes;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  const cut = bytes.subarray(0, end).toString("utf8");
  const lastNewline = cut.lastIndexOf("\n");
  const text = lastNewline > 0 ? cut.slice(0, lastNewline) : cut;
  return { text, truncated: true };
};

// Prompt note appended to a change build started by "Bring this change back" (#231).
export const broughtBackNote = (version: number, diff: string | null): string => {
  const intro =
    `Note: this change was built once before in version ${version} on another branch of this app, ` +
    `and is being brought back into the current version. Implement the request cleanly for the current codebase.`;
  if (!diff) return `\n\n${intro}`;
  const { text, truncated } = truncateReferenceDiff(diff);
  const limitLine = truncated
    ? `\n\n[Diff truncated at ${Math.round(REFERENCE_DIFF_MAX_BYTES / 1024)} KB.]`
    : "";
  return `\n\n${intro}\n\nFor reference only, below is the read-only diff of version ${version} against its own parent. Do not try to apply it as a patch; read it to see what was done before and adapt it to the current code:\n\n\`\`\`diff\n${text}\n\`\`\`${limitLine}`;
};

// Reads `git diff <parent> <commit>` in `cwd`, stopping accumulation once `maxBytes + 1` bytes are
// collected so huge diffs cannot exhaust memory. Returns null when git exits non-zero or empty.
export const readGitDiff = (
  cwd: string,
  parent: string,
  commit: string,
  env?: NodeJS.ProcessEnv,
  maxBytes: number = REFERENCE_DIFF_MAX_BYTES
): Promise<string | null> =>
  new Promise((resolve) => {
    const child = spawn("git", ["diff", parent, commit], {
      cwd,
      env: env ?? process.env,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let collected = 0;
    const cap = maxBytes + 1;
    let capped = false;
    child.stdout.on("data", (chunk: Buffer) => {
      if (capped) return;
      const remaining = cap - collected;
      if (chunk.byteLength >= remaining) {
        chunks.push(chunk.subarray(0, remaining));
        collected += remaining;
        capped = true;
        child.kill("SIGTERM");
      } else {
        chunks.push(chunk);
        collected += chunk.byteLength;
      }
    });
    child.on("error", () => resolve(null));
    child.on("close", (code) => {
      if (code !== 0 && !capped) return resolve(null);
      const output = Buffer.concat(chunks).toString("utf8");
      resolve(output.trim() ? output : null);
    });
  });
