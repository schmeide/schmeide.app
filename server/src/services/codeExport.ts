// Exports a project's built code at its live commit (or staging commit if not yet promoted) as a
// clean .zip archive. Host mode uses `git archive --format=zip`; Kubernetes mode fetches the
// commit archive from Forgejo.
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { projects } from "../db/schema.ts";
import { NotFoundError } from "./errors.ts";
import { orgOf, type Forgejo } from "./forgejo.ts";
import { copyOf } from "./resources.ts";

const execFileAsync = promisify(execFile);

const COMMIT_SHA = /^[0-9a-f]{40}$/i;
const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
const MAX_SLUG_LENGTH = 64;

export type CodeArchiveSource = {
  readonly dataDir?: string;
  readonly forgejo?: Pick<Forgejo, "archiveZip">;
};

export type ExportableProject = {
  readonly id: number;
  readonly tenantId: number;
  readonly slug: string;
  readonly productionCommit: string | null;
  readonly stagingCommit: string | null;
};

export type CodeArchive = {
  readonly filename: string;
  readonly bytes: Buffer;
  readonly commit: string;
};

// Produces a Content-Disposition-safe zip filename from the project's slug.
export const safeArchiveFilename = (slug: string): string => {
  const clean = slug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/, "");
  return `${clean || "app"}-code.zip`;
};

// Chooses the commit to export: live production first, falling back to staging.
export const commitToExport = (
  project: Pick<ExportableProject, "productionCommit" | "stagingCommit">
): string | null => {
  const candidate = project.productionCommit ?? project.stagingCommit;
  return candidate && COMMIT_SHA.test(candidate) ? candidate : null;
};

const dirExists = async (dir: string): Promise<boolean> =>
  access(dir).then(
    () => true,
    () => false
  );

// Archives a commit from a local git repository without invoking a shell.
export const archiveLocalRepo = async (repoDir: string, commit: string): Promise<Buffer> => {
  if (!COMMIT_SHA.test(commit)) {
    throw new NotFoundError("This app has no built code to download yet.");
  }
  const { stdout } = await execFileAsync("git", ["archive", "--format=zip", commit], {
    cwd: repoDir,
    encoding: "buffer",
    maxBuffer: MAX_ARCHIVE_BYTES,
  });
  return stdout;
};

const localRepoCandidates = (dataDir: string, slug: string): readonly string[] => {
  try {
    return [copyOf(dataDir, slug, "staging").dir, copyOf(dataDir, slug, "production").dir];
  } catch {
    return [];
  }
};

export const exportProjectCode = async (
  project: ExportableProject,
  source: CodeArchiveSource
): Promise<CodeArchive> => {
  const commit = commitToExport(project);
  if (!commit) {
    throw new NotFoundError("This app has no built code to download yet.");
  }
  const filename = safeArchiveFilename(project.slug);

  if (source.forgejo) {
    const bytes = await source.forgejo.archiveZip(orgOf(project.tenantId), project.slug, commit);
    if (!bytes) {
      throw new NotFoundError("This app's code archive could not be found.");
    }
    return { filename, bytes, commit };
  }

  if (!source.dataDir) {
    throw new NotFoundError("This app's code archive is not available right now.");
  }

  const dirs = localRepoCandidates(source.dataDir, project.slug);
  for (const dir of dirs) {
    if (!(await dirExists(dir))) continue;
    try {
      const bytes = await archiveLocalRepo(dir, commit);
      return { filename, bytes, commit };
    } catch {
      // Try next candidate directory if the commit is not in this checkout.
    }
  }

  throw new NotFoundError("This app's code archive could not be found.");
};

// Verifies the project belongs to the caller's tenant (and exists), then builds its zip archive.
export const exportProjectCodeById = async (
  db: Db,
  tenantId: number,
  projectId: number,
  source: CodeArchiveSource
): Promise<CodeArchive> => {
  const [project] = await db
    .select({
      id: projects.id,
      tenantId: projects.tenantId,
      slug: projects.slug,
      productionCommit: projects.productionCommit,
      stagingCommit: projects.stagingCommit,
    })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)));

  if (!project) {
    throw new NotFoundError(`Project ${projectId} not found`);
  }

  return exportProjectCode(project, source);
};
