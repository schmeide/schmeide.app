// The agent's entry point in a build pod (docs/stage2.md, "Agent runs: a Job per run"). The Job's
// script has cloned the project's staging branch into the working directory; this downloads any
// attached files from short-lived read-only SAS URLs, restores any prior session transcript from
// Blob Storage, runs query() with the options the worker uses on the host, and prints every SDK
// message as one JSON line, which the worker reads back from the pod's log. Then it uploads the
// updated session transcript, commits what the agent left, and pushes staging — also when the pod
// is stopped (SIGTERM), so a deleted pod loses at most the turn it was in.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import {
  POD_ATTACHMENTS_DIR,
  RUN_SECRET_DIR,
  type PodAttachment,
  type PodSession,
} from "../kube/jobs.ts";
import { safeSessionId } from "../services/blobStore.ts";
import { claudeEnv } from "../services/claudeEnv.ts";
import { claudeDir as defaultClaudeDir, transcriptsDir } from "../services/projects.ts";
import {
  AGENT_ALLOWED_TOOLS,
  AGENT_TOOLS,
  BUILDER_PLUGIN,
  agentOptions,
} from "../temporal/activities.ts";

const SAFE_NAME = /^[A-Za-z0-9._-]+$/;

const validateHttpUrl = (value: unknown, label: string): string => {
  if (typeof value !== "string") throw new Error(`Invalid ${label}: expected string`);
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Invalid ${label}: must be http(s)`);
  }
  return value;
};

export const parseAttachmentsManifest = (raw: string): readonly PodAttachment[] => {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("Invalid attachments manifest: expected an array");
  return parsed.map((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) {
      throw new Error("Invalid attachment entry");
    }
    const { name, url } = entry as { name?: unknown; url?: unknown };
    if (typeof name !== "string" || !SAFE_NAME.test(name) || name === "." || name === "..") {
      throw new Error(`Invalid attachment name: ${String(name)}`);
    }
    return { name, url: validateHttpUrl(url, "attachment URL") };
  });
};

export const parseSessionConfig = (raw: string): PodSession => {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("Invalid session config");
  }
  const { sessionId, url, resume } = parsed as {
    sessionId?: unknown;
    url?: unknown;
    resume?: unknown;
  };
  if (typeof sessionId !== "string") throw new Error("Invalid sessionId");
  return {
    sessionId: safeSessionId(sessionId),
    url: validateHttpUrl(url, "session URL"),
    resume: Boolean(resume),
  };
};

// Downloads attachments from short-lived read-only SAS URLs into a read-only folder outside the
// git working tree so the agent can inspect them with Read without modifying them.
export const downloadAttachments = async (
  attachments: readonly PodAttachment[],
  dir: string,
  options: { readonly fetch?: typeof fetch; readonly signal?: AbortSignal } = {}
): Promise<string | undefined> => {
  if (attachments.length === 0) return undefined;
  const call = options.fetch ?? fetch;
  await chmod(dir, 0o700).catch(() => undefined);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const attachment of attachments) {
    const response = await call(attachment.url, { signal: options.signal });
    if (!response.ok) {
      throw new Error(`Downloading attachment ${attachment.name} answered ${response.status}`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    await writeFile(join(dir, attachment.name), bytes, { mode: 0o444 });
  }
  await chmod(dir, 0o555);
  return dir;
};

// Restores an existing session transcript from its SAS URL into Claude's projects folder so
// `resume` works across pods. Returns false on 404 (expected on round 1).
export const restoreSession = async (
  session: PodSession,
  cwd: string,
  claude: string,
  options: { readonly fetch?: typeof fetch; readonly signal?: AbortSignal } = {}
): Promise<boolean> => {
  const call = options.fetch ?? fetch;
  const response = await call(session.url, { signal: options.signal });
  if (response.status === 404) return false;
  if (!response.ok) {
    throw new Error(`Restoring session transcript answered ${response.status}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  const dir = transcriptsDir(claude, cwd);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${session.sessionId}.jsonl`), bytes, { mode: 0o600 });
  return true;
};

// Uploads Claude's session transcript back to Blob Storage via its SAS URL.
export const uploadSession = async (
  session: PodSession,
  activeSessionId: string,
  cwd: string,
  claude: string,
  options: { readonly fetch?: typeof fetch; readonly signal?: AbortSignal } = {}
): Promise<boolean> => {
  const call = options.fetch ?? fetch;
  const dir = transcriptsDir(claude, cwd);
  const candidates =
    activeSessionId === session.sessionId
      ? [session.sessionId]
      : [activeSessionId, session.sessionId];
  let bytes: Buffer | undefined;
  for (const id of candidates) {
    try {
      bytes = await readFile(join(dir, `${safeSessionId(id)}.jsonl`));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
  }
  if (!bytes) return false;
  const response = await call(session.url, {
    method: "PUT",
    signal: options.signal,
    headers: {
      "x-ms-blob-type": "BlockBlob",
      "content-type": "application/x-ndjson",
    },
    body: new Uint8Array(bytes),
  });
  if (!response.ok) {
    throw new Error(`Uploading session transcript answered ${response.status}`);
  }
  return true;
};

const SESSION_UPLOAD_TIMEOUT_MS = 15_000;

// Parses SCHMEIDE_MAX_BUDGET_USD from the pod environment; non-positive or invalid values are
// ignored so the SDK only receives a positive finite budget cap (#196).
export const parseMaxBudgetUsd = (raw: string | undefined): number | undefined => {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

export type SandboxAgentDeps = {
  readonly cwd?: string;
  readonly runDir?: string;
  readonly attachmentsDir?: string;
  readonly claudeDir?: string;
  readonly model?: string;
  readonly maxBudgetUsd?: number;
  readonly query?: typeof sdkQuery;
  readonly fetch?: typeof fetch;
  readonly git?: (...args: readonly string[]) => string;
  readonly log?: (line: string) => void;
  readonly warn?: (message: string) => void;
  readonly abortController?: AbortController;
};

export const runSandboxAgent = async (deps: SandboxAgentDeps = {}): Promise<boolean> => {
  const cwd = deps.cwd ?? process.cwd();
  const runDir = deps.runDir ?? process.env.SCHMEIDE_RUN_DIR ?? RUN_SECRET_DIR;
  const attachmentsDir = deps.attachmentsDir ?? POD_ATTACHMENTS_DIR;
  const claude = deps.claudeDir ?? defaultClaudeDir();
  const model = deps.model ?? process.env.SCHMEIDE_MODEL ?? "opus";
  const maxBudgetUsd =
    deps.maxBudgetUsd !== undefined
      ? Number.isFinite(deps.maxBudgetUsd) && deps.maxBudgetUsd > 0
        ? deps.maxBudgetUsd
        : undefined
      : parseMaxBudgetUsd(process.env.SCHMEIDE_MAX_BUDGET_USD);
  const runQuery = deps.query ?? sdkQuery;
  const call = deps.fetch ?? fetch;
  const log = deps.log ?? ((line: string) => console.log(line));
  const warn = deps.warn ?? ((message: string) => console.error(message));
  const git =
    deps.git ??
    ((...args: readonly string[]) =>
      execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "inherit"] })
        .toString()
        .trim());
  const abortController = deps.abortController ?? new AbortController();

  const prompt = readFileSync(join(runDir, "prompt"), "utf8");
  const attachmentsFile = join(runDir, "attachments");
  const attachments = existsSync(attachmentsFile)
    ? parseAttachmentsManifest(readFileSync(attachmentsFile, "utf8"))
    : [];
  const stagedDir = await downloadAttachments(attachments, attachmentsDir, {
    fetch: call,
    signal: abortController.signal,
  });

  const sessionFile = join(runDir, "session");
  const session = existsSync(sessionFile)
    ? parseSessionConfig(readFileSync(sessionFile, "utf8"))
    : undefined;
  let restored = false;
  if (session) {
    try {
      restored = await restoreSession(session, cwd, claude, {
        fetch: call,
        signal: abortController.signal,
      });
    } catch (error) {
      warn(`Could not restore session transcript: ${String(error)}`);
    }
  }

  let ok = false;
  let observedSessionId = session?.sessionId;
  try {
    for await (const message of runQuery({
      prompt,
      options: {
        ...agentOptions(
          cwd,
          // The model gets the claude allow list and the pod's own test database, nothing else.
          { ...claudeEnv(), TEST_DATABASE_URL: process.env.TEST_DATABASE_URL ?? "" },
          model,
          undefined,
          maxBudgetUsd
        ),
        tools: AGENT_TOOLS,
        allowedTools: AGENT_ALLOWED_TOOLS,
        plugins: [{ type: "local", path: BUILDER_PLUGIN }],
        ...(stagedDir && { additionalDirectories: [stagedDir] }),
        ...(session
          ? session.resume && restored
            ? { resume: session.sessionId }
            : { sessionId: session.sessionId }
          : {}),
        abortController,
      },
    })) {
      log(JSON.stringify(message));
      if ("session_id" in message && typeof message.session_id === "string" && message.session_id) {
        observedSessionId = message.session_id;
      }
      if (message.type === "result") ok = message.subtype === "success" && !message.is_error;
    }
  } finally {
    if (session) {
      try {
        await uploadSession(session, observedSessionId ?? session.sessionId, cwd, claude, {
          fetch: call,
          // Independent timeout so SIGTERM aborting query() still lets the upload finish.
          signal: AbortSignal.timeout(SESSION_UPLOAD_TIMEOUT_MS),
        });
      } catch (error) {
        warn(`Could not upload session transcript: ${String(error)}`);
      }
    }
    git("add", "-A");
    if (git("status", "--porcelain"))
      git("commit", "-q", "-m", "keep what the builder left uncommitted");
    git("push", "-q", "origin", "HEAD:refs/heads/staging");
    log(JSON.stringify({ type: "schmeide", pushed: git("rev-parse", "HEAD") }));
  }
  return ok;
};

const isEntrypoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename;

if (isEntrypoint) {
  const abortController = new AbortController();
  process.once("SIGTERM", () => abortController.abort());
  const ok = await runSandboxAgent({ abortController });
  process.exit(ok ? 0 : 1);
}
