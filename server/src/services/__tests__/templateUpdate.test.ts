import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PLATFORM_FILES,
  computeTemplateDiff,
  createTemplateShaResolver,
  detectWorkspaceTemplateSha,
  isTemplateBehind,
  isValidSha,
  prepareTemplateDiff,
  resolveLatestTemplateSha,
  templateUpdatePrompt,
  truncateTemplateDiff,
} from "../templateUpdate.ts";

const tempDirs: string[] = [];

const makeTempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Schmeide Test",
  GIT_AUTHOR_EMAIL: "test@schmeide.invalid",
  GIT_COMMITTER_NAME: "Schmeide Test",
  GIT_COMMITTER_EMAIL: "test@schmeide.invalid",
};

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();

const writeFiles = (dir: string, files: Readonly<Record<string, string>>): void => {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
};

const initTemplateRepo = () => {
  const repo = makeTempDir("schmeide-template-");
  git(repo, "init", "-q", "-b", "main");
  writeFiles(repo, {
    Makefile: "test:\n\tmake test/run\n",
    "AGENTS.md": "# Template v1\n",
    "eslint.config.ts": "export default [];\n",
    "frontend/Dockerfile": "FROM node:22-alpine\n",
    "backend/Dockerfile": "FROM node:22-alpine\n",
    "frontend/nginx.conf": "server { listen 80; }\n",
    ".dockerignore": "node_modules\n",
    "src/app.ts": "export const version = 1;\n",
  });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "template v1");
  const v1 = git(repo, "rev-parse", "HEAD");

  writeFiles(repo, {
    Makefile: "test:\n\tnpm test\n",
    "AGENTS.md": "# Template v2\nUse make test directly.\n",
    "frontend/Dockerfile": "FROM node:24-alpine\n",
    "backend/Dockerfile": "FROM node:24-alpine\n",
    "frontend/nginx.conf": "server { listen 8080; }\n",
    ".dockerignore": "node_modules\ndist\n",
    "src/app.ts": "export const version = 2;\n",
  });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "template v2");
  const v2 = git(repo, "rev-parse", "HEAD");

  return { repo, v1, v2 };
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("isValidSha", () => {
  it("accepts 40-character lowercase hex commit SHAs and rejects everything else", () => {
    expect(isValidSha("a".repeat(40))).toBe(true);
    expect(isValidSha("0123456789abcdef0123456789abcdef01234567")).toBe(true);
    expect(isValidSha("A".repeat(40))).toBe(false);
    expect(isValidSha("a".repeat(39))).toBe(false);
    expect(isValidSha("a".repeat(41))).toBe(false);
    expect(isValidSha("g".repeat(40))).toBe(false);
    expect(isValidSha(null)).toBe(false);
    expect(isValidSha(undefined)).toBe(false);
  });
});

describe("isTemplateBehind", () => {
  const shaA = "a".repeat(40);
  const shaB = "b".repeat(40);

  it("returns false when latestSha is null or invalid", () => {
    expect(isTemplateBehind(null, null)).toBe(false);
    expect(isTemplateBehind(shaA, null)).toBe(false);
    expect(isTemplateBehind(shaA, "not-a-sha")).toBe(false);
  });

  it("returns true when projectSha is null or differs from latestSha", () => {
    expect(isTemplateBehind(null, shaB)).toBe(true);
    expect(isTemplateBehind(shaA, shaB)).toBe(true);
  });

  it("returns false when projectSha matches latestSha", () => {
    expect(isTemplateBehind(shaB, shaB)).toBe(false);
  });
});

describe("truncateTemplateDiff", () => {
  it("leaves diffs within maxBytes untouched", () => {
    const text = "line 1\nline 2\n";
    expect(truncateTemplateDiff(text, 100)).toEqual({ diff: text, truncated: false });
  });

  it("truncates at newline and UTF-8 boundaries without splitting multi-byte characters", () => {
    const line = "café ".repeat(10);
    const text = `${line}\n${line}\n${line}\n`;
    const result = truncateTemplateDiff(text, 70);
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.diff, "utf8")).toBeLessThanOrEqual(70);
    expect(result.diff).toBe(line);
    expect(result.diff.includes("\uFFFD")).toBe(false);
  });
});

describe("templateUpdatePrompt", () => {
  const shaA = "a".repeat(40);
  const shaB = "b".repeat(40);

  it("instructs applying the diff, preserving shared files, and skipping platform files", () => {
    const prompt = templateUpdatePrompt({
      fromSha: shaA,
      toSha: shaB,
      diff: "diff --git a/Makefile b/Makefile\n-old\n+new\n",
      truncated: false,
      platformFiles: PLATFORM_FILES,
    });
    expect(prompt).toContain(shaA);
    expect(prompt).toContain(shaB);
    expect(prompt).toContain("Makefile");
    expect(prompt).toContain("AGENTS.md");
    expect(prompt).toContain("lint");
    for (const file of PLATFORM_FILES) {
      expect(prompt).toContain(file);
    }
    expect(prompt).toContain("diff --git a/Makefile b/Makefile");
    expect(prompt).toContain("make check");
    expect(prompt).toContain("make test");
    expect(prompt).toContain("make build");
  });

  it("handles unknown fromSha (full template) and notes truncation when truncated", () => {
    const prompt = templateUpdatePrompt({
      fromSha: null,
      toSha: shaB,
      diff: "=== Makefile ===\ntest:\n\tnpm test\n",
      truncated: true,
      platformFiles: PLATFORM_FILES,
    });
    expect(prompt).toContain(shaB);
    expect(prompt).toContain("unknown");
    expect(prompt).toContain("truncated");
    expect(prompt).toContain("=== Makefile ===");
  });
});

describe("git template helpers", () => {
  it("resolves HEAD from a local git repo and returns null for an invalid source", async () => {
    const { repo, v2 } = initTemplateRepo();
    expect(await resolveLatestTemplateSha(repo)).toBe(v2);
    expect(await resolveLatestTemplateSha(join(repo, "does-not-exist"))).toBeNull();
  });

  it("caches resolved template SHA in createTemplateShaResolver within TTL", async () => {
    const { repo, v2 } = initTemplateRepo();
    let now = 1_000;
    const resolver = createTemplateShaResolver(repo, { cacheTtlMs: 60_000, now: () => now });
    expect(await resolver()).toBe(v2);

    writeFiles(repo, { "src/app.ts": "export const version = 3;\n" });
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "template v3");
    const v3 = git(repo, "rev-parse", "HEAD");

    // Still within TTL: returns cached v2.
    now += 30_000;
    expect(await resolver()).toBe(v2);

    // After TTL: picks up v3.
    now += 40_000;
    expect(await resolver()).toBe(v3);
  });

  it("computes a diff between fromSha and toSha while excluding PLATFORM_FILES", async () => {
    const { repo, v1, v2 } = initTemplateRepo();
    const result = await computeTemplateDiff(repo, v1, v2, PLATFORM_FILES);

    expect(result.fromSha).toBe(v1);
    expect(result.toSha).toBe(v2);
    expect(result.truncated).toBe(false);
    expect(result.diff).toContain("Makefile");
    expect(result.diff).toContain("AGENTS.md");
    expect(result.diff).toContain("src/app.ts");
    for (const file of PLATFORM_FILES) {
      expect(result.diff).not.toContain(file);
    }
  });

  it("returns the full template excluding PLATFORM_FILES when fromSha is null or unreachable", async () => {
    const { repo, v2 } = initTemplateRepo();

    for (const from of [null, "f".repeat(40)]) {
      const result = await computeTemplateDiff(repo, from, v2, PLATFORM_FILES);
      expect(result.fromSha).toBeNull();
      expect(result.toSha).toBe(v2);
      expect(result.truncated).toBe(false);
      expect(result.diff).toContain("=== Makefile ===");
      expect(result.diff).toContain("=== AGENTS.md ===");
      expect(result.diff).toContain("=== eslint.config.ts ===");
      expect(result.diff).toContain("export const version = 2;");
      for (const file of PLATFORM_FILES) {
        expect(result.diff).not.toContain(`=== ${file} ===`);
      }
    }
  });

  it("truncates large diffs cleanly to maxBytes", async () => {
    const { repo, v1, v2 } = initTemplateRepo();
    const result = await computeTemplateDiff(repo, v1, v2, PLATFORM_FILES, 120);
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.diff, "utf8")).toBeLessThanOrEqual(120);
  });

  it("detects an existing workspace's template SHA from trailer, commit match, or root tree match", async () => {
    const { repo, v1, v2 } = initTemplateRepo();

    // 1. Existing app copied from template v1 without .git, squashed into one initial commit.
    const squashed = makeTempDir("schmeide-app-squashed-");
    const checkoutV1 = makeTempDir("schmeide-checkout-v1-");
    git(checkoutV1, "clone", "-q", repo, ".");
    git(checkoutV1, "checkout", "-q", v1);
    rmSync(join(checkoutV1, ".git"), { recursive: true, force: true });
    cpSync(checkoutV1, squashed, { recursive: true });
    git(squashed, "init", "-q", "-b", "main");
    git(squashed, "add", "-A");
    git(squashed, "commit", "-q", "-m", "start from the schmeide template");
    // App adds its own commits later.
    writeFiles(squashed, { "src/invoices.ts": "export const invoices = [];\n" });
    git(squashed, "add", "-A");
    git(squashed, "commit", "-q", "-m", "add invoices");

    expect(await detectWorkspaceTemplateSha(squashed, repo)).toBe(v1);
    expect(await detectWorkspaceTemplateSha(squashed)).toBeNull();

    // 2. Newer app with Template-Commit trailer in its initial commit.
    const withTrailer = makeTempDir("schmeide-app-trailer-");
    git(withTrailer, "init", "-q", "-b", "main");
    writeFiles(withTrailer, { "README.md": "custom\n" });
    git(withTrailer, "add", "-A");
    git(
      withTrailer,
      "commit",
      "-q",
      "-m",
      `start from the schmeide template\n\nTemplate-Commit: ${v2}`
    );
    expect(await detectWorkspaceTemplateSha(withTrailer)).toBe(v2);

    // 3. Unrelated workspace whose root matches no template commit -> null.
    const unrelated = makeTempDir("schmeide-app-unrelated-");
    git(unrelated, "init", "-q", "-b", "main");
    writeFiles(unrelated, { "mystery.txt": "unknown origin\n" });
    git(unrelated, "add", "-A");
    git(unrelated, "commit", "-q", "-m", "initial");
    expect(await detectWorkspaceTemplateSha(unrelated, repo)).toBeNull();
  });

  it("prepareTemplateDiff backfills fromSha from an existing workspace and computes targeted diff", async () => {
    const { repo, v1, v2 } = initTemplateRepo();
    const workspace = makeTempDir("schmeide-app-backfill-");
    git(workspace, "clone", "-q", repo, ".");
    git(workspace, "checkout", "-q", v1);
    rmSync(join(workspace, ".git"), { recursive: true, force: true });
    git(workspace, "init", "-q", "-b", "main");
    git(workspace, "add", "-A");
    git(workspace, "commit", "-q", "-m", "start from the schmeide template");

    const prepared = await prepareTemplateDiff({
      templateUrl: repo,
      dataDir: tmpdir(),
      fromSha: null,
      toSha: v2,
      workspacePath: workspace,
      platformFiles: PLATFORM_FILES,
    });
    expect(prepared.fromSha).toBe(v1);
    expect(prepared.toSha).toBe(v2);
    expect(prepared.diff).toContain("diff --git a/Makefile b/Makefile");
    for (const file of PLATFORM_FILES) {
      expect(prepared.diff).not.toContain(file);
    }
  });
});
