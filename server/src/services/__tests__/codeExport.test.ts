import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  commitToExport,
  exportProjectCode,
  safeArchiveFilename,
  type ExportableProject,
} from "../codeExport.ts";
import { NotFoundError } from "../errors.ts";
import { createForgejo } from "../forgejo.ts";

const execFileAsync = promisify(execFile);

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

const git = async (cwd: string, ...args: readonly string[]): Promise<string> => {
  const { stdout } = await execFileAsync("git", [...args], {
    cwd,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
  return stdout.trim();
};

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

const makeTempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "schmeide-code-export-"));
  tempDirs.push(dir);
  return dir;
};

describe("safeArchiveFilename", () => {
  it("builds a clean zip filename from a valid project slug", () => {
    expect(safeArchiveFilename("invoices")).toBe("invoices-code.zip");
    expect(safeArchiveFilename("sunrise-bakery-2")).toBe("sunrise-bakery-2-code.zip");
  });

  it("sanitizes unsafe characters, quotes, newlines, and traversal sequences", () => {
    expect(safeArchiveFilename('../Bad "Slug"\r\n')).toBe("bad-slug-code.zip");
    expect(safeArchiveFilename("///___---")).toBe("app-code.zip");
  });

  it("bounds filename length cleanly", () => {
    const longSlug = "a".repeat(120);
    const filename = safeArchiveFilename(longSlug);
    expect(filename).toBe(`${"a".repeat(64)}-code.zip`);
  });
});

describe("commitToExport", () => {
  const prod = "a".repeat(40);
  const staging = "b".repeat(40);

  it("prefers productionCommit over stagingCommit", () => {
    expect(commitToExport({ productionCommit: prod, stagingCommit: staging })).toBe(prod);
  });

  it("falls back to stagingCommit when productionCommit is null", () => {
    expect(commitToExport({ productionCommit: null, stagingCommit: staging })).toBe(staging);
  });

  it("returns null when no valid commit SHA is available", () => {
    expect(commitToExport({ productionCommit: null, stagingCommit: null })).toBeNull();
    expect(commitToExport({ productionCommit: "--format=tar", stagingCommit: null })).toBeNull();
  });
});

describe("exportProjectCode", () => {
  it("archives the requested commit from a local git workspace as a valid zip", async () => {
    const dataDir = await makeTempDir();
    const repoDir = join(dataDir, "projects", "invoices");
    await mkdir(repoDir, { recursive: true });

    await git(repoDir, "init");
    await writeFile(join(repoDir, "README.md"), "Version 1\n");
    await git(repoDir, "add", "README.md");
    await git(repoDir, "commit", "-m", "v1");
    const firstCommit = await git(repoDir, "rev-parse", "HEAD");

    await writeFile(join(repoDir, "README.md"), "Version 2\n");
    await writeFile(join(repoDir, "extra.txt"), "Only in staging\n");
    await git(repoDir, "add", ".");
    await git(repoDir, "commit", "-m", "v2");
    const secondCommit = await git(repoDir, "rev-parse", "HEAD");

    const project: ExportableProject = {
      id: 7,
      tenantId: 3,
      slug: "invoices",
      productionCommit: firstCommit,
      stagingCommit: secondCommit,
    };

    const archive = await exportProjectCode(project, { dataDir });

    expect(archive.filename).toBe("invoices-code.zip");
    expect(archive.commit).toBe(firstCommit);
    expect(archive.bytes.subarray(0, 4).equals(ZIP_MAGIC)).toBe(true);
    expect(archive.bytes.includes(Buffer.from("README.md"))).toBe(true);
    expect(archive.bytes.includes(Buffer.from("extra.txt"))).toBe(false);
  });

  it("falls back to stagingCommit when productionCommit is absent", async () => {
    const dataDir = await makeTempDir();
    const repoDir = join(dataDir, "projects", "invoices");
    await mkdir(repoDir, { recursive: true });

    await git(repoDir, "init");
    await writeFile(join(repoDir, "index.ts"), "export const ok = true;\n");
    await git(repoDir, "add", "index.ts");
    await git(repoDir, "commit", "-m", "initial");
    const stagingCommit = await git(repoDir, "rev-parse", "HEAD");

    const archive = await exportProjectCode(
      {
        id: 7,
        tenantId: 3,
        slug: "invoices",
        productionCommit: null,
        stagingCommit,
      },
      { dataDir }
    );

    expect(archive.commit).toBe(stagingCommit);
    expect(archive.bytes.subarray(0, 4).equals(ZIP_MAGIC)).toBe(true);
    expect(archive.bytes.includes(Buffer.from("index.ts"))).toBe(true);
  });

  it("fetches the zip archive from Forgejo in Kubernetes mode", async () => {
    const commit = "c".repeat(40);
    const fakeZip = Buffer.concat([ZIP_MAGIC, Buffer.from("forgejo-zip-body")]);
    const calls: { readonly url: string; readonly headers: RequestInit["headers"] }[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), headers: init?.headers });
      return new Response(new Uint8Array(fakeZip), {
        status: 200,
        headers: { "content-type": "application/zip" },
      });
    });

    const forgejo = createForgejo({
      url: "http://forgejo.test",
      sshUrl: "ssh://git@forgejo.test",
      token: "secret-token",
      fetch: fetchMock as unknown as typeof fetch,
    });

    const archive = await exportProjectCode(
      {
        id: 9,
        tenantId: 12,
        slug: "bakery",
        productionCommit: commit,
        stagingCommit: null,
      },
      { forgejo }
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`http://forgejo.test/api/v1/repos/t12/bakery/archive/${commit}.zip`);
    expect(calls[0].headers).toEqual({ authorization: "token secret-token" });
    expect(archive.filename).toBe("bakery-code.zip");
    expect(archive.commit).toBe(commit);
    expect(archive.bytes.equals(fakeZip)).toBe(true);
  });

  it("throws NotFoundError when Forgejo answers 404", async () => {
    const commit = "d".repeat(40);
    const forgejo = createForgejo({
      url: "http://forgejo.test",
      sshUrl: "ssh://git@forgejo.test",
      token: "secret-token",
      fetch: vi.fn(
        async () => new Response("Not Found", { status: 404 })
      ) as unknown as typeof fetch,
    });

    await expect(
      exportProjectCode(
        {
          id: 9,
          tenantId: 12,
          slug: "bakery",
          productionCommit: commit,
          stagingCommit: null,
        },
        { forgejo }
      )
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("throws NotFoundError when the project has no built commit yet", async () => {
    const dataDir = await makeTempDir();
    await expect(
      exportProjectCode(
        {
          id: 7,
          tenantId: 1,
          slug: "invoices",
          productionCommit: null,
          stagingCommit: null,
        },
        { dataDir }
      )
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("throws NotFoundError when the local workspace directory does not exist", async () => {
    const dataDir = await makeTempDir();
    await expect(
      exportProjectCode(
        {
          id: 7,
          tenantId: 1,
          slug: "missing-repo",
          productionCommit: "e".repeat(40),
          stagingCommit: null,
        },
        { dataDir }
      )
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
