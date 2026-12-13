// Tracking and applying updates from schmeide/template (#213).
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// The files the platform owns in every app (schmeide/template AGENTS.md): the images are always
// built with the template's, whatever the builder did to them.
export const PLATFORM_FILES = [
  "frontend/Dockerfile",
  "backend/Dockerfile",
  "frontend/nginx.conf",
  ".dockerignore",
] as const;

// Maximum bytes of template diff or template snapshot included in a builder prompt.
export const TEMPLATE_DIFF_MAX_BYTES = 200 * 1024;

// Default cache TTL when checking the latest template commit for project pages.
const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const FAILURE_CACHE_TTL_MS = 30_000;
const DEFAULT_GIT_TIMEOUT_MS = 10_000;

const SHA_RE = /^[0-9a-f]{40}$/;
const TEMPLATE_COMMIT_TRAILER_RE = /^Template-Commit:\s*([0-9a-f]{40})\s*$/m;

export const isValidSha = (sha: string | null | undefined): sha is string =>
  typeof sha === "string" && SHA_RE.test(sha);

// True when the latest template commit is known and the app is either behind it or has an unknown
// template commit (null).
export const isTemplateBehind = (projectSha: string | null, latestSha: string | null): boolean => {
  if (!isValidSha(latestSha)) return false;
  return projectSha === null || projectSha !== latestSha;
};

// Truncates a UTF-8 diff or snapshot to at most `maxBytes` bytes without splitting a multi-byte
// character, preferring a newline boundary when available.
export const truncateTemplateDiff = (
  diff: string,
  maxBytes: number = TEMPLATE_DIFF_MAX_BYTES
): { readonly diff: string; readonly truncated: boolean } => {
  const bytes = Buffer.from(diff, "utf8");
  if (bytes.byteLength <= maxBytes) return { diff, truncated: false };
  let end = maxBytes;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  const cut = bytes.subarray(0, end).toString("utf8");
  const lastNewline = cut.lastIndexOf("\n");
  return { diff: lastNewline > 0 ? cut.slice(0, lastNewline) : cut, truncated: true };
};

export type TemplateUpdatePromptInput = {
  readonly fromSha: string | null;
  readonly toSha: string;
  readonly diff: string;
  readonly truncated: boolean;
  readonly platformFiles?: readonly string[];
};

export const templateUpdatePrompt = ({
  fromSha,
  toSha,
  diff,
  truncated,
  platformFiles = PLATFORM_FILES,
}: TemplateUpdatePromptInput): string => {
  const skipped = platformFiles.map((file) => `\`${file}\``).join(", ");
  const header = fromSha
    ? `Update this app repository to match schmeide/template commit \`${toSha}\` (updating from template commit \`${fromSha}\`).`
    : `Update this app repository to match schmeide/template commit \`${toSha}\`. The app's starting template commit is unknown, so the full template files at \`${toSha}\` are provided below for comparison.`;

  const rules = [
    "Rules:",
    "- Apply the template updates while keeping all of this app's own features, data models, migrations, routes, UI, and tests intact.",
    "- Carefully preserve the app's own changes to shared files, such as `Makefile`, lint configuration (`eslint.config.*`, `.prettierrc`, etc.), `package.json`, and `AGENTS.md`. Merge template improvements into those files instead of overwriting app-specific additions.",
    `- Do not modify platform-owned files (${skipped}); Schmeide already resets them from the template on every deploy.`,
    "- Run `make check`, `make test`, and `make build` yourself and fix any issues until all three pass.",
    "- Never run `make serve`, `make up`, or `make down`; Schmeide deploys the app.",
    '- When all checks pass, commit everything with git (`git add -A` then `git commit -m "..."`).',
  ].join("\n");

  const truncatedNote = truncated
    ? `\n\n[Output truncated at ${Math.round(TEMPLATE_DIFF_MAX_BYTES / 1024)} KB. Inspect existing repository files before editing.]`
    : "";

  const body =
    diff.trim().length === 0
      ? `No non-platform template files changed between \`${fromSha ?? "unknown"}\` and \`${toSha}\`. Verify that \`make check\`, \`make test\`, and \`make build\` pass.`
      : fromSha
        ? `Template diff from \`${fromSha}\` to \`${toSha}\` (platform-owned files excluded):\n\n\`\`\`diff\n${diff}\n\`\`\`${truncatedNote}`
        : `Template files at \`${toSha}\` (platform-owned files excluded):\n\n\`\`\`\n${diff}\n\`\`\`${truncatedNote}`;

  return `${header}\n\n${rules}\n\n${body}`;
};

type GitResult = { readonly code: number | null; readonly stdout: Buffer };

const runGit = (
  args: readonly string[],
  options: { readonly cwd?: string; readonly maxBytes?: number; readonly timeoutMs?: number } = {}
): Promise<GitResult> =>
  new Promise((resolvePromise) => {
    const child = spawn("git", [...args], {
      cwd: options.cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let collected = 0;
    const cap = options.maxBytes;
    let capped = false;
    const timer = options.timeoutMs
      ? setTimeout(() => {
          child.kill("SIGTERM");
        }, options.timeoutMs)
      : undefined;
    timer?.unref();

    child.stdout.on("data", (chunk: Buffer) => {
      if (capped) return;
      if (cap !== undefined) {
        const remaining = cap - collected;
        if (chunk.byteLength >= remaining) {
          chunks.push(chunk.subarray(0, remaining));
          collected += remaining;
          capped = true;
          child.kill("SIGTERM");
          return;
        }
      }
      chunks.push(chunk);
      collected += chunk.byteLength;
    });

    child.on("error", () => {
      clearTimeout(timer);
      resolvePromise({ code: null, stdout: Buffer.alloc(0) });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code: capped ? 0 : code, stdout: Buffer.concat(chunks) });
    });
  });

const isRemoteUrl = (source: string): boolean =>
  source.includes(":") && !source.startsWith("file://");

const resolveSourcePath = (templateUrl: string, cwd?: string): string => {
  if (templateUrl.startsWith("file://")) return new URL(templateUrl).pathname;
  if (isRemoteUrl(templateUrl)) return templateUrl;
  return cwd ? resolve(cwd, templateUrl) : resolve(templateUrl);
};

// Resolves HEAD of the template repository (local path or remote URL), returning null when
// unreachable or invalid.
export const resolveLatestTemplateSha = async (
  templateUrl: string,
  options: { readonly cwd?: string; readonly timeoutMs?: number } = {}
): Promise<string | null> => {
  const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  const source = resolveSourcePath(templateUrl, options.cwd);
  if (!isRemoteUrl(source)) {
    const rev = await runGit(["rev-parse", "--verify", "HEAD"], { cwd: source, timeoutMs });
    if (rev.code === 0) {
      const sha = rev.stdout.toString("utf8").trim();
      if (isValidSha(sha)) return sha;
    }
  }
  const remote = await runGit(["ls-remote", source, "HEAD"], { timeoutMs });
  if (remote.code !== 0) return null;
  const [sha] = remote.stdout.toString("utf8").trim().split(/\s+/);
  return isValidSha(sha) ? sha : null;
};

// Cached resolver so polling `projects.get` does not hit git/network on every request.
export const createTemplateShaResolver = (
  templateUrl: string,
  options: {
    readonly cwd?: string;
    readonly cacheTtlMs?: number;
    readonly timeoutMs?: number;
    readonly now?: () => number;
  } = {}
): (() => Promise<string | null>) => {
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const now = options.now ?? Date.now;
  let cached: { readonly sha: string | null; readonly expiresAt: number } | null = null;
  let inFlight: Promise<string | null> | null = null;

  return async () => {
    const current = now();
    if (cached && current < cached.expiresAt) return cached.sha;
    if (inFlight) return inFlight;
    inFlight = resolveLatestTemplateSha(templateUrl, options)
      .catch(() => null)
      .then((sha) => {
        cached = {
          sha,
          expiresAt:
            now() + (sha === null ? Math.min(cacheTtlMs, FAILURE_CACHE_TTL_MS) : cacheTtlMs),
        };
        inFlight = null;
        return sha;
      });
    return inFlight;
  };
};

export type TemplateDiffResult = {
  readonly fromSha: string | null;
  readonly toSha: string;
  readonly diff: string;
  readonly truncated: boolean;
};

const hasCommit = async (repoPath: string, sha: string): Promise<boolean> => {
  if (!isValidSha(sha)) return false;
  const check = await runGit(["cat-file", "-e", `${sha}^{commit}`], { cwd: repoPath });
  return check.code === 0;
};

const readFullTemplateSnapshot = async (
  templateRepoPath: string,
  toSha: string,
  platformFiles: readonly string[],
  maxBytes: number
): Promise<{ readonly diff: string; readonly truncated: boolean }> => {
  const excluded = new Set(platformFiles);
  const listed = await runGit(["ls-tree", "-r", "--name-only", toSha], { cwd: templateRepoPath });
  if (listed.code !== 0) return { diff: "", truncated: false };
  const paths = listed.stdout
    .toString("utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((filePath) => filePath.length > 0 && !excluded.has(filePath))
    .sort();

  const sections: string[] = [];
  let totalBytes = 0;
  const cap = maxBytes + 1;

  for (const filePath of paths) {
    if (totalBytes >= cap) break;
    const blob = await runGit(["show", `${toSha}:${filePath}`], {
      cwd: templateRepoPath,
      maxBytes: cap - totalBytes,
    });
    if (blob.code !== 0) continue;
    const isBinary = blob.stdout.includes(0);
    const content = isBinary ? "[binary file omitted]\n" : blob.stdout.toString("utf8");
    const trailing = content.endsWith("\n") ? "" : "\n";
    const section = `=== ${filePath} ===\n${content}${trailing}`;
    sections.push(section);
    totalBytes += Buffer.byteLength(section, "utf8");
  }

  return truncateTemplateDiff(sections.join("\n"), maxBytes);
};

// Computes the template diff from `fromSha` to `toSha` excluding `platformFiles`. When `fromSha`
// is null or unreachable in `templateRepoPath`, lists and reads all non-platform template files at
// `toSha` instead.
export const computeTemplateDiff = async (
  templateRepoPath: string,
  fromSha: string | null,
  toSha: string,
  platformFiles: readonly string[] = PLATFORM_FILES,
  maxBytes: number = TEMPLATE_DIFF_MAX_BYTES
): Promise<TemplateDiffResult> => {
  const reachableFrom =
    fromSha !== null && (await hasCommit(templateRepoPath, fromSha)) ? fromSha : null;
  if (reachableFrom !== null) {
    const excludes = platformFiles.map((file) => `:(exclude)${file}`);
    const result = await runGit(["diff", reachableFrom, toSha, "--", ".", ...excludes], {
      cwd: templateRepoPath,
      maxBytes: maxBytes + 1,
    });
    const raw = result.code === 0 ? result.stdout.toString("utf8") : "";
    const { diff, truncated } = truncateTemplateDiff(raw, maxBytes);
    return { fromSha: reachableFrom, toSha, diff, truncated };
  }
  const { diff, truncated } = await readFullTemplateSnapshot(
    templateRepoPath,
    toSha,
    platformFiles,
    maxBytes
  );
  return { fromSha: null, toSha, diff, truncated };
};

// Detects the template commit an existing workspace was created from by checking:
// 1. A `Template-Commit:` trailer on its root commit,
// 2. Direct commit membership in `templateRepoPath`, or
// 3. Matching its root commit tree hash against commits in `templateRepoPath`.
export const detectWorkspaceTemplateSha = async (
  workspacePath: string,
  templateRepoPath?: string
): Promise<string | null> => {
  const roots = await runGit(["rev-list", "--max-parents=0", "HEAD"], { cwd: workspacePath });
  if (roots.code !== 0) return null;
  const rootCommit = roots.stdout
    .toString("utf8")
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .find(isValidSha);
  if (!rootCommit) return null;

  const body = await runGit(["show", "-s", "--format=%B", rootCommit], { cwd: workspacePath });
  if (body.code === 0) {
    const match = TEMPLATE_COMMIT_TRAILER_RE.exec(body.stdout.toString("utf8"));
    if (match && isValidSha(match[1])) return match[1];
  }

  if (!templateRepoPath) return null;
  if (await hasCommit(templateRepoPath, rootCommit)) return rootCommit;

  const rootTreeResult = await runGit(["rev-parse", "--verify", `${rootCommit}^{tree}`], {
    cwd: workspacePath,
  });
  if (rootTreeResult.code !== 0) return null;
  const rootTree = rootTreeResult.stdout.toString("utf8").trim();
  if (!isValidSha(rootTree)) return null;

  const log = await runGit(["log", "--all", "--format=%H %T"], { cwd: templateRepoPath });
  if (log.code !== 0) return null;
  for (const line of log.stdout.toString("utf8").split("\n")) {
    const [commit, tree] = line.trim().split(/\s+/);
    if (tree === rootTree && isValidSha(commit)) return commit;
  }
  return null;
};

// Prepares a template diff from either a local template repo or a remote git URL (cloned cleanly
// into a temporary directory and deleted afterward). Optionally backfills an unknown `fromSha`
// from `workspacePath` against the template repo's history.
export const prepareTemplateDiff = async (options: {
  readonly templateUrl: string;
  readonly dataDir: string;
  readonly fromSha: string | null;
  readonly toSha: string | null;
  readonly workspacePath?: string;
  readonly platformFiles?: readonly string[];
  readonly maxBytes?: number;
}): Promise<TemplateDiffResult> => {
  const source = resolveSourcePath(options.templateUrl, options.dataDir);
  let repoPath = source;
  let tempDir: string | null = null;

  const isLocalGitRepo =
    !isRemoteUrl(source) && (await runGit(["rev-parse", "--git-dir"], { cwd: source })).code === 0;

  try {
    if (!isLocalGitRepo) {
      tempDir = await mkdtemp(join(tmpdir(), "schmeide-template-diff-"));
      const shallow = options.fromSha === null && !options.workspacePath && !options.toSha;
      const cloneArgs = shallow
        ? ["clone", "--quiet", "--no-checkout", "--depth", "1", source, tempDir]
        : ["clone", "--quiet", "--no-checkout", source, tempDir];
      const cloned = await runGit(cloneArgs);
      if (cloned.code !== 0) {
        throw new Error(`Could not clone project template from ${options.templateUrl}`);
      }
      repoPath = tempDir;
    }

    const headResult = await runGit(["rev-parse", "--verify", "HEAD"], { cwd: repoPath });
    const headSha = headResult.code === 0 ? headResult.stdout.toString("utf8").trim() : null;
    const toSha =
      isValidSha(options.toSha) && (await hasCommit(repoPath, options.toSha))
        ? options.toSha
        : isValidSha(headSha)
          ? headSha
          : null;
    if (!toSha) {
      throw new Error(`Could not resolve target template commit from ${options.templateUrl}`);
    }

    const fromSha =
      options.fromSha ??
      (options.workspacePath
        ? await detectWorkspaceTemplateSha(options.workspacePath, repoPath)
        : null);

    return await computeTemplateDiff(
      repoPath,
      fromSha,
      toSha,
      options.platformFiles ?? PLATFORM_FILES,
      options.maxBytes ?? TEMPLATE_DIFF_MAX_BYTES
    );
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  }
};
