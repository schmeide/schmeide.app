import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  REFERENCE_DIFF_MAX_BYTES,
  broughtBackNote,
  changesOnBranch,
  leftOutByPromote,
  readGitDiff,
  truncateReferenceDiff,
  validateBringBack,
  validateWorkFrom,
  type BranchVersion,
  type ChangeHistoryRow,
} from "../versionBranch.ts";
import { ConflictError } from "../errors.ts";

const commit = (n: number) => String(n).padStart(40, "0");

const aRow = (
  overrides: Partial<ChangeHistoryRow> & { readonly id: number }
): ChangeHistoryRow => ({
  kind: "change",
  request: `Change ${overrides.id}`,
  finishedAt: new Date("2026-11-10T10:00:00Z"),
  commit: commit(overrides.id),
  baseCommit: overrides.id === 1 ? null : commit(overrides.id - 1),
  release: null,
  ...overrides,
});

const aVersion = (
  version: number,
  parent: number | null,
  overrides: Partial<BranchVersion> = {}
): BranchVersion => ({
  version,
  commit: commit(version),
  baseCommit: parent === null ? null : commit(parent),
  kind: version === 1 ? "initial" : "change",
  request: version === 1 ? "spec" : `Change ${version}`,
  ...overrides,
});

describe("changesOnBranch (spec ancestor walk)", () => {
  it("walks ancestors of baseCommit so a branched build sees only its own lineage", () => {
    // Tree: 1 -> 2 -> 3 -> 4 -> 5, and 3 -> 6.
    // Build 7 is built on 6: its changes include 2, 3, and 6 — NOT 4 or 5.
    const rows: readonly ChangeHistoryRow[] = [
      aRow({ id: 1, kind: "initial", request: "spec", commit: commit(1), baseCommit: null }),
      aRow({ id: 2, request: "Add contact page", commit: commit(2), baseCommit: commit(1) }),
      aRow({ id: 3, request: "Add gallery", commit: commit(3), baseCommit: commit(2) }),
      aRow({ id: 4, request: "Bigger gallery", commit: commit(4), baseCommit: commit(3) }),
      aRow({ id: 5, request: "Add top menu", commit: commit(5), baseCommit: commit(4) }),
      aRow({ id: 6, request: "Add booking form", commit: commit(6), baseCommit: commit(3) }),
    ];

    const forBuild7 = changesOnBranch(rows, commit(6), 7);
    expect(forBuild7.map((change) => change.request)).toEqual([
      "Add contact page",
      "Add gallery",
      "Add booking form",
    ]);

    // Working directly from version 3 sees 2 and 3, not 4, 5, or 6.
    const onVersion3 = changesOnBranch(rows, commit(3));
    expect(onVersion3.map((change) => change.request)).toEqual(["Add contact page", "Add gallery"]);

    // Working directly from version 1 sees no changes yet.
    expect(changesOnBranch(rows, commit(1))).toEqual([]);
  });

  it("walks through site builds without breaking the lineage or listing site builds as changes", () => {
    const rows: readonly ChangeHistoryRow[] = [
      aRow({ id: 1, kind: "initial", request: "spec", commit: commit(1), baseCommit: null }),
      aRow({ id: 2, request: "Add invoices", commit: commit(2), baseCommit: commit(1) }),
      aRow({
        id: 3,
        kind: "site",
        request: "Apply title",
        commit: commit(3),
        baseCommit: commit(2),
      }),
      aRow({ id: 4, request: "Add receipts", commit: commit(4), baseCommit: commit(3) }),
    ];

    expect(changesOnBranch(rows, commit(4)).map((change) => change.request)).toEqual([
      "Add invoices",
      "Add receipts",
    ]);
  });

  it("falls back to non-discarded passed changes when commits or baseCommit are missing (legacy rows)", () => {
    const rows: readonly ChangeHistoryRow[] = [
      aRow({ id: 1, kind: "initial", request: "spec", commit: null, baseCommit: null }),
      aRow({ id: 2, request: "Keep me", commit: null, baseCommit: null, release: "promoted" }),
      aRow({ id: 3, request: "Discarded", commit: null, baseCommit: null, release: "discarded" }),
      aRow({ id: 4, request: "Still on staging", commit: null, baseCommit: null, release: null }),
    ];

    expect(changesOnBranch(rows, null).map((change) => change.request)).toEqual([
      "Keep me",
      "Still on staging",
    ]);
  });

  it("preserves linear pre-branching builds when a non-initial build has null baseCommit", () => {
    const rows: readonly ChangeHistoryRow[] = [
      aRow({ id: 1, kind: "initial", request: "spec", commit: commit(1), baseCommit: null }),
      aRow({
        id: 2,
        request: "Legacy change",
        commit: commit(2),
        baseCommit: null,
        release: "promoted",
      }),
      aRow({
        id: 3,
        request: "Discarded legacy",
        commit: commit(3),
        baseCommit: null,
        release: "discarded",
      }),
      aRow({ id: 4, request: "First tracked change", commit: commit(4), baseCommit: commit(2) }),
    ];

    expect(changesOnBranch(rows, commit(4)).map((change) => change.request)).toEqual([
      "Legacy change",
      "First tracked change",
    ]);
  });

  it("stops safely if baseCommit forms a cycle", () => {
    const rows: readonly ChangeHistoryRow[] = [
      aRow({ id: 2, request: "Cycle A", commit: commit(2), baseCommit: commit(3) }),
      aRow({ id: 3, request: "Cycle B", commit: commit(3), baseCommit: commit(2) }),
    ];

    expect(changesOnBranch(rows, commit(3)).map((change) => change.request)).toEqual([
      "Cycle A",
      "Cycle B",
    ]);
  });
});

describe("leftOutByPromote", () => {
  const tree: readonly BranchVersion[] = [
    aVersion(1, null),
    aVersion(2, 1, { request: "Add contact page" }),
    aVersion(3, 2, { request: "Add gallery" }),
    aVersion(4, 3, { request: "Bigger gallery" }),
    aVersion(5, 4, { request: "Add menu" }),
    aVersion(6, 3, { request: "Add booking form" }),
  ];

  it("lists live versions that are not on staging's branch", () => {
    expect(leftOutByPromote(tree, commit(5), commit(6))).toEqual([
      { version: 4, kind: "change", request: "Bigger gallery" },
      { version: 5, kind: "change", request: "Add menu" },
    ]);
  });

  it("is empty when staging advances linearly ahead of live or matches live", () => {
    expect(leftOutByPromote(tree, commit(3), commit(5))).toEqual([]);
    expect(leftOutByPromote(tree, commit(3), commit(3))).toEqual([]);
    expect(leftOutByPromote(tree, null, commit(6))).toEqual([]);
  });
});

describe("validateWorkFrom", () => {
  const versions: readonly BranchVersion[] = [aVersion(1, null), aVersion(2, 1), aVersion(3, 2)];

  it("refuses when a build is running", () => {
    expect(() =>
      validateWorkFrom({
        versions,
        version: 2,
        stagingCommit: commit(3),
        isBuilding: true,
        hasQueued: false,
      })
    ).toThrow(ConflictError);
  });

  it("refuses when changes are waiting in the queue and asks to remove them first", () => {
    expect(() =>
      validateWorkFrom({
        versions,
        version: 2,
        stagingCommit: commit(3),
        isBuilding: false,
        hasQueued: true,
      })
    ).toThrow(/remove them first/i);
  });

  it("refuses when the version is already being worked on", () => {
    expect(() =>
      validateWorkFrom({
        versions,
        version: 3,
        stagingCommit: commit(3),
        isBuilding: false,
        hasQueued: false,
      })
    ).toThrow(/already being worked on/i);
  });

  it("refuses when the version does not exist", () => {
    expect(() =>
      validateWorkFrom({
        versions,
        version: 99,
        stagingCommit: commit(3),
        isBuilding: false,
        hasQueued: false,
      })
    ).toThrow(ConflictError);
  });

  it("returns the target commit when allowed", () => {
    expect(
      validateWorkFrom({
        versions,
        version: 2,
        stagingCommit: commit(3),
        isBuilding: false,
        hasQueued: false,
      })
    ).toEqual({ commit: commit(2) });
  });
});

describe("validateBringBack", () => {
  const versions: readonly BranchVersion[] = [
    aVersion(1, null),
    aVersion(2, 1, { request: "Add contact page" }),
    aVersion(3, 2, { request: "Add gallery" }),
    aVersion(4, 3, { request: "Bigger gallery" }),
    aVersion(5, 4, { request: "Add menu" }),
    aVersion(6, 3, { request: "Add booking form" }),
  ];

  it("refuses when the version is already an ancestor of the version being worked on", () => {
    expect(() => validateBringBack({ versions, version: 3, stagingCommit: commit(6) })).toThrow(
      /already part of/i
    );
    expect(() => validateBringBack({ versions, version: 6, stagingCommit: commit(6) })).toThrow(
      /already part of/i
    );
  });

  it("returns the source version's request for an off-branch version", () => {
    expect(validateBringBack({ versions, version: 4, stagingCommit: commit(6) })).toEqual({
      request: "Bigger gallery",
      commit: commit(4),
      baseCommit: commit(3),
    });
  });
});

describe("reference diff truncation and note", () => {
  it("keeps diffs within 200 KB intact and marks larger diffs truncated at the 200 KB byte limit", () => {
    const small = "diff --git a/a.txt b/a.txt\n+hello\n";
    expect(truncateReferenceDiff(small)).toEqual({ text: small, truncated: false });

    const line = `+${"a".repeat(98)}\n`;
    const huge = line.repeat(2500); // 250 KB
    const result = truncateReferenceDiff(huge);
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(REFERENCE_DIFF_MAX_BYTES);
    expect(result.text.length).toBeGreaterThan(190_000);

    const note = broughtBackNote(4, huge);
    expect(note).toContain("built once before in version 4");
    expect(note).toContain("read-only diff");
    expect(note).toContain("Do not try to apply it as a patch");
    expect(note).toContain("truncated at 200 KB");
  });

  it("reads git diff between parent and version commit and caps output at 200 KB", async () => {
    const dir = mkdtempSync(join(tmpdir(), "schmeide-branch-diff-"));
    try {
      const env = {
        ...process.env,
        HOME: dir,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      };
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();

      git("init", "-q");
      writeFileSync(join(dir, "gallery.txt"), "small gallery\n");
      git("add", "-A");
      git("commit", "-q", "-m", "v3");
      const parent = git("rev-parse", "HEAD");

      writeFileSync(join(dir, "gallery.txt"), "bigger gallery\n");
      git("add", "-A");
      git("commit", "-q", "-m", "v4");
      const child = git("rev-parse", "HEAD");

      const smallDiff = await readGitDiff(dir, parent, child, env);
      expect(smallDiff).toContain("-small gallery");
      expect(smallDiff).toContain("+bigger gallery");

      // Commit a > 200 KB change and verify readGitDiff + truncateReferenceDiff cuts cleanly.
      writeFileSync(join(dir, "big.txt"), `${"x".repeat(99)}\n`.repeat(2500));
      git("add", "-A");
      git("commit", "-q", "-m", "v5");
      const bigCommit = git("rev-parse", "HEAD");

      const rawBig = await readGitDiff(dir, child, bigCommit, env);
      const cut = truncateReferenceDiff(rawBig ?? "");
      expect(cut.truncated).toBe(true);
      expect(Buffer.byteLength(cut.text, "utf8")).toBeLessThanOrEqual(REFERENCE_DIFF_MAX_BYTES);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
