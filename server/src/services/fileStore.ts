import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BLOB_CONTAINERS, type BlobClient } from "./blobStore.ts";

export type ProjectKey = { readonly tenantId: number; readonly projectId: number };
export type FileKey = ProjectKey & { readonly fileId: number };

export type FileStore = {
  readonly put: (key: FileKey, bytes: Buffer) => Promise<void>;
  readonly get: (key: FileKey) => Promise<Buffer>;
  readonly remove: (key: FileKey) => Promise<void>;
  readonly removeProject: (key: ProjectKey) => Promise<void>;
  readonly removeTenant?: (tenantId: number) => Promise<void>;
  // Lists `files/<tenantId>/<projectId>` prefixes present in storage, for orphan reconciliation.
  readonly listPrefixes?: () => Promise<readonly string[]>;
  // Present on blob-backed stores: mints a short-lived read-only SAS URL for a build pod.
  readonly readUrl?: (key: FileKey, ttlSeconds: number) => Promise<string>;
};

export const fileBlobName = (key: FileKey): string =>
  `${Math.trunc(key.tenantId)}/${Math.trunc(key.projectId)}/${Math.trunc(key.fileId)}`;

export const projectBlobPrefix = (key: ProjectKey): string =>
  `${Math.trunc(key.tenantId)}/${Math.trunc(key.projectId)}/`;

export const tenantBlobPrefix = (tenantId: number): string => `${Math.trunc(tenantId)}/`;

export const createBlobFileStore = (
  client: BlobClient,
  container: string = BLOB_CONTAINERS.files
): FileStore => ({
  put: (key, bytes) => client.put(container, fileBlobName(key), bytes),
  get: (key) => client.get(container, fileBlobName(key)),
  remove: (key) => client.remove(container, fileBlobName(key)),
  removeProject: async (key) => {
    await client.removePrefix(container, projectBlobPrefix(key));
  },
  removeTenant: async (tenantId) => {
    await client.removePrefix(container, tenantBlobPrefix(tenantId));
  },
  listPrefixes: async () => {
    const entries = await client.list(container);
    const prefixes = new Set<string>();
    for (const entry of entries) {
      const match = /^([1-9]\d*)\/([1-9]\d*)\//.exec(entry.name);
      if (match) prefixes.add(`files/${match[1]}/${match[2]}`);
    }
    return [...prefixes];
  },
  readUrl: (key, ttlSeconds) =>
    client.sasUrl(container, fileBlobName(key), { permissions: "r", ttlSeconds }),
});

export const createLocalFileStore = (dataDir: string): FileStore => {
  const filesRoot = join(dataDir, "files");
  const tenantDir = (tenantId: number) => join(filesRoot, String(Math.trunc(tenantId)));
  const projectDir = ({ tenantId, projectId }: ProjectKey) =>
    join(tenantDir(tenantId), String(Math.trunc(projectId)));
  const pathOf = (key: FileKey) => join(projectDir(key), String(Math.trunc(key.fileId)));
  return {
    put: async (key, bytes) => {
      await mkdir(projectDir(key), { recursive: true, mode: 0o700 });
      const staging = `${pathOf(key)}.${randomUUID()}.part`;
      try {
        await writeFile(staging, bytes, { mode: 0o600 });
        await rename(staging, pathOf(key));
      } finally {
        await rm(staging, { force: true });
      }
    },
    get: (key) => readFile(pathOf(key)),
    remove: (key) => rm(pathOf(key), { force: true }),
    removeProject: (key) => rm(projectDir(key), { recursive: true, force: true }),
    removeTenant: (tenantId) => rm(tenantDir(tenantId), { recursive: true, force: true }),
    listPrefixes: async () => {
      const tenantDirs = await readdir(filesRoot, { withFileTypes: true }).catch(() => []);
      const prefixes: string[] = [];
      for (const tenantEntry of tenantDirs) {
        if (!tenantEntry.isDirectory() || !/^[1-9]\d*$/.test(tenantEntry.name)) continue;
        const projectDirs = await readdir(join(filesRoot, tenantEntry.name), {
          withFileTypes: true,
        }).catch(() => []);
        for (const projectEntry of projectDirs) {
          if (!projectEntry.isDirectory() || !/^[1-9]\d*$/.test(projectEntry.name)) continue;
          prefixes.push(`files/${tenantEntry.name}/${projectEntry.name}`);
        }
      }
      return prefixes;
    },
  };
};
