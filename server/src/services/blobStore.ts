// Azure Blob Storage REST client and platform stores (docs/stage2.md, "Slice 2: files, logs and
// sessions in Blob Storage"). Talks to Azure Blob Storage directly with fetch and node:crypto —
// Workload Identity (Bearer + User Delegation SAS) in AKS, or SharedKey for Azurite / local runs —
// so the API drops its PVC and runs multiple replicas, build logs move off disk, and agent pods
// receive short-lived SAS URLs instead of storage credentials.
import { createHmac } from "node:crypto";
import { appendFile, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tokenRequest, type AzureIdentity } from "./acr.ts";

export const BLOB_API_VERSION = "2023-11-03";
export const STORAGE_SCOPE = "https://storage.azure.com/.default";

export const BLOB_CONTAINERS = {
  files: "files",
  logs: "logs",
  sessions: "sessions",
} as const;

export type BlobContainers = {
  readonly files: string;
  readonly logs: string;
  readonly sessions: string;
};

export type BlobAuth =
  | { readonly kind: "workload_identity"; readonly identity: AzureIdentity }
  | { readonly kind: "shared_key"; readonly accountKey: string };

export type BlobStoreConfig = {
  readonly account: string;
  readonly endpoint: string;
  readonly auth: BlobAuth;
  readonly containers?: Partial<BlobContainers>;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
};

export type ResolvedBlobConfig = Omit<BlobStoreConfig, "containers"> & {
  readonly containers: BlobContainers;
};

export class BlobStoreError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// Exposes code = "ENOENT" so callers shared with local disk (such as scanStoredOnce) treat a
// missing blob the same as a missing file.
export class BlobNotFoundError extends BlobStoreError {
  readonly code = "ENOENT" as const;

  constructor(container: string, blob: string) {
    super(404, `Blob ${container}/${blob} was not found`);
  }
}

type Env = Readonly<Record<string, string | undefined>>;

const ACCOUNT_PATTERN = /^[a-z0-9]{3,24}$/;
const IDENTITY_VARS = [
  "AZURE_CLIENT_ID",
  "AZURE_TENANT_ID",
  "AZURE_FEDERATED_TOKEN_FILE",
  "AZURE_AUTHORITY_HOST",
] as const;

const inferAccount = (url: URL): string | undefined => {
  const azureMatch = /^([a-z0-9]{3,24})\.blob\./.exec(url.hostname);
  if (azureMatch) return azureMatch[1];
  const segment = url.pathname.split("/").filter(Boolean)[0];
  return segment && ACCOUNT_PATTERN.test(segment) ? segment : undefined;
};

// Reads blob storage settings from the environment, or returns undefined when neither
// SCHMEIDE_STORAGE_ACCOUNT nor SCHMEIDE_BLOB_ENDPOINT is set (local disk mode).
export const storageFromEnv = (env: Env): ResolvedBlobConfig | undefined => {
  const rawAccount = env.SCHMEIDE_STORAGE_ACCOUNT?.trim() || undefined;
  const rawEndpoint = env.SCHMEIDE_BLOB_ENDPOINT?.trim() || undefined;
  if (!rawAccount && !rawEndpoint) return undefined;

  if (rawAccount && !ACCOUNT_PATTERN.test(rawAccount)) {
    throw new Error(
      `SCHMEIDE_STORAGE_ACCOUNT must be 3-24 lowercase letters and digits (got "${rawAccount}").`
    );
  }

  let endpoint: string;
  let account: string;
  if (rawEndpoint) {
    let parsed: URL;
    try {
      parsed = new URL(rawEndpoint);
    } catch {
      throw new Error(`SCHMEIDE_BLOB_ENDPOINT must be a valid http(s) URL (got "${rawEndpoint}").`);
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error(
        `SCHMEIDE_BLOB_ENDPOINT must use https:// or http:// (got "${rawEndpoint}").`
      );
    }
    endpoint = rawEndpoint.replace(/\/+$/, "");
    const resolvedAccount = rawAccount ?? inferAccount(parsed);
    if (!resolvedAccount) {
      throw new Error(
        "SCHMEIDE_BLOB_ENDPOINT needs SCHMEIDE_STORAGE_ACCOUNT when the account name is not in the URL."
      );
    }
    account = resolvedAccount;
  } else {
    account = rawAccount!;
    endpoint = `https://${account}.blob.core.windows.net`;
  }

  const accountKey = env.SCHMEIDE_STORAGE_KEY?.trim() || undefined;
  let auth: BlobAuth;
  if (accountKey) {
    auth = { kind: "shared_key", accountKey };
  } else {
    const missing = IDENTITY_VARS.filter((name) => !env[name]?.trim());
    if (missing.length > 0) {
      throw new Error(
        `Blob storage needs either SCHMEIDE_STORAGE_KEY or Azure Workload Identity (${missing.join(", ")}).`
      );
    }
    auth = {
      kind: "workload_identity",
      identity: {
        clientId: env.AZURE_CLIENT_ID!.trim(),
        tenantId: env.AZURE_TENANT_ID!.trim(),
        federatedTokenFile: env.AZURE_FEDERATED_TOKEN_FILE!.trim(),
        authorityHost: env.AZURE_AUTHORITY_HOST!.trim(),
      },
    };
  }

  return {
    account,
    endpoint,
    auth,
    containers: {
      files: env.SCHMEIDE_STORAGE_FILES_CONTAINER?.trim() || BLOB_CONTAINERS.files,
      logs: env.SCHMEIDE_STORAGE_LOGS_CONTAINER?.trim() || BLOB_CONTAINERS.logs,
      sessions: env.SCHMEIDE_STORAGE_SESSIONS_CONTAINER?.trim() || BLOB_CONTAINERS.sessions,
    },
  };
};

export const describeStorage = (config: ResolvedBlobConfig | undefined): string =>
  config ? `Azure Blob Storage (${config.endpoint}, auth: ${config.auth.kind})` : "local disk";

const isoSeconds = (date: Date): string => date.toISOString().replace(/\.\d{3}Z$/, "Z");

const encodeBlobPath = (blob: string): string => blob.split("/").map(encodeURIComponent).join("/");

const decodeXmlEntities = (text: string): string =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

const xmlTag = (xml: string, tag: string): string | undefined => {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return match ? decodeXmlEntities(match[1]) : undefined;
};

type UserDelegationKey = {
  readonly signedOid: string;
  readonly signedTid: string;
  readonly signedStart: string;
  readonly signedExpiry: string;
  readonly signedService: string;
  readonly signedVersion: string;
  readonly value: string;
  readonly expiresAtMs: number;
};

const parseDelegationKey = (xml: string): UserDelegationKey => {
  const signedOid = xmlTag(xml, "SignedOid");
  const signedTid = xmlTag(xml, "SignedTid");
  const signedStart = xmlTag(xml, "SignedStart");
  const signedExpiry = xmlTag(xml, "SignedExpiry");
  const signedService = xmlTag(xml, "SignedService");
  const signedVersion = xmlTag(xml, "SignedVersion");
  const value = xmlTag(xml, "Value");
  if (
    !signedOid ||
    !signedTid ||
    !signedStart ||
    !signedExpiry ||
    !signedService ||
    !signedVersion ||
    !value
  ) {
    throw new BlobStoreError(500, "Azure returned an incomplete User Delegation Key");
  }
  return {
    signedOid,
    signedTid,
    signedStart,
    signedExpiry,
    signedService,
    signedVersion,
    value,
    expiresAtMs: Date.parse(signedExpiry),
  };
};

export type BlobEntry = {
  readonly name: string;
  readonly lastModified?: Date;
};

const parseListBlobs = (
  xml: string
): { readonly entries: readonly BlobEntry[]; readonly nextMarker?: string } => {
  const entries: BlobEntry[] = [];
  for (const match of xml.matchAll(/<Blob>([\s\S]*?)<\/Blob>/g)) {
    const block = match[1];
    const name = xmlTag(block, "Name");
    if (!name) continue;
    const rawDate = xmlTag(block, "Last-Modified");
    const parsedDate = rawDate ? new Date(rawDate) : undefined;
    entries.push({
      name,
      ...(parsedDate && !Number.isNaN(parsedDate.getTime()) && { lastModified: parsedDate }),
    });
  }
  const nextMarker = xmlTag(xml, "NextMarker")?.trim() || undefined;
  return { entries, nextMarker };
};

const signSharedKeyHeader = (input: {
  readonly account: string;
  readonly accountKey: string;
  readonly method: string;
  readonly resourcePath: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
  readonly contentLength: number;
}): string => {
  const lowerHeaders = Object.entries(input.headers).map(
    ([key, value]) => [key.toLowerCase(), value] as const
  );
  const headerOf = (name: string) => lowerHeaders.find(([key]) => key === name)?.[1] ?? "";
  const canonicalHeaders = lowerHeaders
    .filter(([key]) => key.startsWith("x-ms-"))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}:${value.trim().replace(/\s+/g, " ")}\n`)
    .join("");
  const canonicalQuery = Object.entries(input.query)
    .map(([key, value]) => [key.toLowerCase(), value] as const)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `\n${key}:${value}`)
    .join("");
  const canonicalResource = `/${input.account}${input.resourcePath}${canonicalQuery}`;
  const stringToSign = [
    input.method.toUpperCase(),
    headerOf("content-encoding"),
    headerOf("content-language"),
    input.contentLength > 0 ? String(input.contentLength) : "",
    headerOf("content-md5"),
    headerOf("content-type"),
    headerOf("date"),
    headerOf("if-modified-since"),
    headerOf("if-match"),
    headerOf("if-none-match"),
    headerOf("if-unmodified-since"),
    headerOf("range"),
    `${canonicalHeaders}${canonicalResource}`,
  ].join("\n");
  const signature = createHmac("sha256", Buffer.from(input.accountKey, "base64"))
    .update(stringToSign, "utf8")
    .digest("base64");
  return `SharedKey ${input.account}:${signature}`;
};

// Maximum single append block size supported by Azure Blob Storage (4 MiB).
const MAX_APPEND_BLOCK_BYTES = 4 * 1024 * 1024;
const CLOCK_SKEW_MS = 5 * 60_000;
const DELEGATION_KEY_TTL_SECONDS = 6 * 3600;
const MAX_DELEGATION_KEY_TTL_SECONDS = 7 * 24 * 3600 - 60;

export const createBlobClient = (config: BlobStoreConfig) => {
  const call = config.fetch ?? fetch;
  const now = config.now ?? (() => new Date());
  const endpoint = config.endpoint.replace(/\/+$/, "");
  const protocol = endpoint.startsWith("https://") ? "https" : "https,http";

  let cachedToken: { readonly token: string; readonly until: number } | undefined;
  let cachedDelegationKey: UserDelegationKey | undefined;

  const bearerToken = async (): Promise<string> => {
    if (config.auth.kind !== "workload_identity") {
      throw new BlobStoreError(500, "Bearer token requested in shared_key mode");
    }
    if (cachedToken && cachedToken.until > now().getTime()) return cachedToken.token;
    const assertion = (await readFile(config.auth.identity.federatedTokenFile, "utf8")).trim();
    const { url, body } = tokenRequest(config.auth.identity, assertion, STORAGE_SCOPE);
    const response = await call(url, { method: "POST", body });
    if (!response.ok) {
      throw new BlobStoreError(
        response.status,
        `Azure storage sign-in as ${config.auth.identity.clientId} answered ${response.status}: ${(await response.text()).slice(0, 500)}`
      );
    }
    const { access_token, expires_in } = (await response.json()) as {
      access_token: string;
      expires_in: number;
    };
    cachedToken = {
      token: access_token,
      until: now().getTime() + Math.max(0, expires_in - 300) * 1000,
    };
    return access_token;
  };

  const request = async (input: {
    readonly method: string;
    readonly resourcePath: string;
    readonly query?: Readonly<Record<string, string>>;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: Buffer;
    readonly signal?: AbortSignal;
  }): Promise<Response> => {
    const query = input.query ?? {};
    const search = new URLSearchParams(query).toString();
    const url = `${endpoint}${input.resourcePath}${search ? `?${search}` : ""}`;
    const bodyBytes = input.body;
    const contentLength = bodyBytes?.byteLength ?? 0;
    const baseHeaders: Record<string, string> = {
      "x-ms-version": BLOB_API_VERSION,
      "x-ms-date": now().toUTCString(),
      ...(bodyBytes !== undefined && { "content-length": String(contentLength) }),
      ...input.headers,
    };
    const authorization =
      config.auth.kind === "workload_identity"
        ? `Bearer ${await bearerToken()}`
        : signSharedKeyHeader({
            account: config.account,
            accountKey: config.auth.accountKey,
            method: input.method,
            resourcePath: input.resourcePath,
            query,
            headers: baseHeaders,
            contentLength,
          });
    return call(url, {
      method: input.method,
      signal: input.signal,
      headers: { ...baseHeaders, authorization },
      body: bodyBytes === undefined ? undefined : new Uint8Array(bodyBytes),
    });
  };

  const userDelegationKey = async (minValidUntilMs: number): Promise<UserDelegationKey> => {
    const refreshMarginMs = 5 * 60_000;
    if (
      cachedDelegationKey &&
      cachedDelegationKey.expiresAtMs - refreshMarginMs >= minValidUntilMs
    ) {
      return cachedDelegationKey;
    }
    const current = now();
    const start = new Date(current.getTime() - CLOCK_SKEW_MS);
    const desiredSeconds = Math.max(
      DELEGATION_KEY_TTL_SECONDS,
      Math.ceil((minValidUntilMs - current.getTime()) / 1000) + 900
    );
    const ttlSeconds = Math.min(desiredSeconds, MAX_DELEGATION_KEY_TTL_SECONDS);
    const expiry = new Date(current.getTime() + ttlSeconds * 1000);
    const xml = `<?xml version="1.0" encoding="utf-8"?><KeyInfo><Start>${isoSeconds(start)}</Start><Expiry>${isoSeconds(expiry)}</Expiry></KeyInfo>`;
    const response = await request({
      method: "POST",
      resourcePath: "/",
      query: { restype: "service", comp: "userdelegationkey" },
      headers: { "content-type": "application/xml" },
      body: Buffer.from(xml, "utf8"),
    });
    if (!response.ok) {
      throw new BlobStoreError(
        response.status,
        `Azure User Delegation Key answered ${response.status}: ${(await response.text()).slice(0, 500)}`
      );
    }
    cachedDelegationKey = parseDelegationKey(await response.text());
    return cachedDelegationKey;
  };

  const put = async (
    container: string,
    blob: string,
    bytes: Buffer,
    contentType = "application/octet-stream"
  ): Promise<void> => {
    const response = await request({
      method: "PUT",
      resourcePath: `/${encodeURIComponent(container)}/${encodeBlobPath(blob)}`,
      headers: {
        "x-ms-blob-type": "BlockBlob",
        "content-type": contentType,
      },
      body: bytes,
    });
    if (!response.ok) {
      throw new BlobStoreError(
        response.status,
        `Blob PUT ${container}/${blob} answered ${response.status}: ${(await response.text()).slice(0, 500)}`
      );
    }
  };

  const createAppendBlob = async (container: string, blob: string): Promise<void> => {
    const response = await request({
      method: "PUT",
      resourcePath: `/${encodeURIComponent(container)}/${encodeBlobPath(blob)}`,
      headers: {
        "x-ms-blob-type": "AppendBlob",
        "content-type": "text/plain; charset=utf-8",
        "if-none-match": "*",
      },
      body: Buffer.alloc(0),
    });
    // 409/412 means a concurrent writer already created the append blob.
    if (response.ok || response.status === 409 || response.status === 412) return;
    throw new BlobStoreError(
      response.status,
      `Blob create AppendBlob ${container}/${blob} answered ${response.status}: ${(await response.text()).slice(0, 500)}`
    );
  };

  const appendChunk = async (container: string, blob: string, chunk: Buffer): Promise<void> => {
    const resourcePath = `/${encodeURIComponent(container)}/${encodeBlobPath(blob)}`;
    let response = await request({
      method: "PUT",
      resourcePath,
      query: { comp: "appendblock" },
      body: chunk,
    });
    if (response.status === 404) {
      await createAppendBlob(container, blob);
      response = await request({
        method: "PUT",
        resourcePath,
        query: { comp: "appendblock" },
        body: chunk,
      });
    }
    if (!response.ok) {
      throw new BlobStoreError(
        response.status,
        `Blob append ${container}/${blob} answered ${response.status}: ${(await response.text()).slice(0, 500)}`
      );
    }
  };

  const append = async (container: string, blob: string, bytes: Buffer): Promise<void> => {
    if (bytes.byteLength === 0) return;
    for (let offset = 0; offset < bytes.byteLength; offset += MAX_APPEND_BLOCK_BYTES) {
      const chunk = bytes.subarray(
        offset,
        Math.min(offset + MAX_APPEND_BLOCK_BYTES, bytes.byteLength)
      );
      await appendChunk(container, blob, chunk);
    }
  };

  const get = async (container: string, blob: string): Promise<Buffer> => {
    const response = await request({
      method: "GET",
      resourcePath: `/${encodeURIComponent(container)}/${encodeBlobPath(blob)}`,
    });
    if (response.status === 404) throw new BlobNotFoundError(container, blob);
    if (!response.ok) {
      throw new BlobStoreError(
        response.status,
        `Blob GET ${container}/${blob} answered ${response.status}: ${(await response.text()).slice(0, 500)}`
      );
    }
    return Buffer.from(await response.arrayBuffer());
  };

  const remove = async (container: string, blob: string): Promise<void> => {
    const response = await request({
      method: "DELETE",
      resourcePath: `/${encodeURIComponent(container)}/${encodeBlobPath(blob)}`,
    });
    if (response.ok || response.status === 404) return;
    throw new BlobStoreError(
      response.status,
      `Blob DELETE ${container}/${blob} answered ${response.status}: ${(await response.text()).slice(0, 500)}`
    );
  };

  const list = async (container: string, prefix?: string): Promise<readonly BlobEntry[]> => {
    const entries: BlobEntry[] = [];
    let marker: string | undefined;
    for (;;) {
      const response = await request({
        method: "GET",
        resourcePath: `/${encodeURIComponent(container)}`,
        query: {
          restype: "container",
          comp: "list",
          ...(prefix ? { prefix } : {}),
          ...(marker ? { marker } : {}),
        },
      });
      if (response.status === 404) return entries;
      if (!response.ok) {
        throw new BlobStoreError(
          response.status,
          `Blob list ${container} answered ${response.status}: ${(await response.text()).slice(0, 500)}`
        );
      }
      const page = parseListBlobs(await response.text());
      entries.push(...page.entries);
      if (!page.nextMarker) return entries;
      marker = page.nextMarker;
    }
  };

  const removePrefix = async (container: string, prefix: string): Promise<number> => {
    const blobs = await list(container, prefix);
    await Promise.all(blobs.map((entry) => remove(container, entry.name)));
    return blobs.length;
  };

  const sasUrl = async (
    container: string,
    blob: string,
    options: { readonly permissions: string; readonly ttlSeconds: number }
  ): Promise<string> => {
    const current = now();
    const start = isoSeconds(new Date(current.getTime() - CLOCK_SKEW_MS));
    const expiryDate = new Date(current.getTime() + options.ttlSeconds * 1000);
    const expiry = isoSeconds(expiryDate);
    const canonicalizedResource = `/blob/${config.account.toLowerCase()}/${container}/${blob}`;
    const blobUrl = `${endpoint}/${encodeURIComponent(container)}/${encodeBlobPath(blob)}`;

    if (config.auth.kind === "workload_identity") {
      const key = await userDelegationKey(expiryDate.getTime());
      const stringToSign = [
        options.permissions,
        start,
        expiry,
        canonicalizedResource,
        key.signedOid,
        key.signedTid,
        key.signedStart,
        key.signedExpiry,
        key.signedService,
        key.signedVersion,
        "", // saoid
        "", // suoid
        "", // scid
        "", // sip
        protocol,
        BLOB_API_VERSION,
        "b", // sr
        "", // snapshot
        "", // ses
        "", // rscc
        "", // rscd
        "", // rsce
        "", // rscl
        "", // rsct
      ].join("\n");
      const sig = createHmac("sha256", Buffer.from(key.value, "base64"))
        .update(stringToSign, "utf8")
        .digest("base64");
      const params = new URLSearchParams({
        sv: BLOB_API_VERSION,
        sr: "b",
        sp: options.permissions,
        st: start,
        se: expiry,
        spr: protocol,
        skoid: key.signedOid,
        sktid: key.signedTid,
        skt: key.signedStart,
        ske: key.signedExpiry,
        sks: key.signedService,
        skv: key.signedVersion,
        sig,
      });
      return `${blobUrl}?${params.toString()}`;
    }

    const stringToSign = [
      options.permissions,
      start,
      expiry,
      canonicalizedResource,
      "", // si
      "", // sip
      protocol,
      BLOB_API_VERSION,
      "b", // sr
      "", // snapshot
      "", // ses
      "", // rscc
      "", // rscd
      "", // rsce
      "", // rscl
      "", // rsct
    ].join("\n");
    const sig = createHmac("sha256", Buffer.from(config.auth.accountKey, "base64"))
      .update(stringToSign, "utf8")
      .digest("base64");
    const params = new URLSearchParams({
      sv: BLOB_API_VERSION,
      sr: "b",
      sp: options.permissions,
      st: start,
      se: expiry,
      spr: protocol,
      sig,
    });
    return `${blobUrl}?${params.toString()}`;
  };

  return {
    account: config.account,
    endpoint,
    put,
    append,
    get,
    remove,
    list,
    removePrefix,
    sasUrl,
    check: async (): Promise<void> => {
      if (config.auth.kind === "workload_identity") {
        await bearerToken();
        return;
      }
      await list(config.containers?.files ?? BLOB_CONTAINERS.files);
    },
  };
};

export type BlobClient = ReturnType<typeof createBlobClient>;

// --- Build logs (`logs/build-<id>.log`) ---

export type LogEntry = {
  readonly buildId: number;
  readonly lastModified?: Date;
};

export type LogStore = {
  readonly append: (buildId: number, text: string) => Promise<void>;
  readonly get: (buildId: number) => Promise<string | undefined>;
  readonly remove: (buildId: number) => Promise<void>;
  readonly list?: () => Promise<readonly LogEntry[]>;
};

export const logBlobName = (buildId: number): string => `build-${Math.trunc(buildId)}.log`;

export const createLocalLogStore = (dataDir: string): LogStore => {
  const logsDir = join(dataDir, "logs");
  const pathOf = (buildId: number) => join(logsDir, logBlobName(buildId));
  return {
    append: async (buildId, text) => {
      await mkdir(logsDir, { recursive: true });
      await appendFile(pathOf(buildId), text.endsWith("\n") ? text : `${text}\n`);
    },
    get: async (buildId) => {
      try {
        return await readFile(pathOf(buildId), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
    },
    remove: (buildId) => rm(pathOf(buildId), { force: true }),
  };
};

export const createBlobLogStore = (
  client: BlobClient,
  container: string = BLOB_CONTAINERS.logs
): LogStore => ({
  append: async (buildId, text) => {
    const line = text.endsWith("\n") ? text : `${text}\n`;
    await client.append(container, logBlobName(buildId), Buffer.from(line, "utf8"));
  },
  get: async (buildId) => {
    try {
      return (await client.get(container, logBlobName(buildId))).toString("utf8");
    } catch (error) {
      if (error instanceof BlobNotFoundError) return undefined;
      throw error;
    }
  },
  remove: (buildId) => client.remove(container, logBlobName(buildId)),
  list: async () => {
    const blobs = await client.list(container, "build-");
    return blobs.flatMap((entry) => {
      const match = /^build-(\d+)\.log$/.exec(entry.name);
      return match ? [{ buildId: Number(match[1]), lastModified: entry.lastModified }] : [];
    });
  },
});

// --- Agent session transcripts (`sessions/<project>/<build>/<session>.jsonl`) ---

export type SessionKey = {
  readonly projectId: number;
  readonly buildId: number;
  readonly sessionId: string;
};

export type SessionEntry = {
  readonly name: string;
  readonly projectId: number;
  readonly lastModified?: Date;
};

export type SessionStore = {
  readonly put: (key: SessionKey, bytes: Buffer) => Promise<void>;
  readonly get: (key: SessionKey) => Promise<Buffer | undefined>;
  readonly removeProject: (projectId: number) => Promise<void>;
  readonly readWriteUrl: (key: SessionKey, ttlSeconds: number) => Promise<string>;
  readonly list?: () => Promise<readonly SessionEntry[]>;
  readonly remove?: (name: string) => Promise<void>;
};

const SAFE_SESSION_ID = /^[A-Za-z0-9._-]+$/;

export const safeSessionId = (sessionId: string): string => {
  if (!SAFE_SESSION_ID.test(sessionId) || sessionId === "." || sessionId === "..") {
    throw new Error(`Invalid session id: ${sessionId}`);
  }
  return sessionId;
};

export const sessionBlobName = (key: SessionKey): string =>
  `${Math.trunc(key.projectId)}/${Math.trunc(key.buildId)}/${safeSessionId(key.sessionId)}.jsonl`;

export const createBlobSessionStore = (
  client: BlobClient,
  container: string = BLOB_CONTAINERS.sessions
): SessionStore => ({
  put: (key, bytes) => client.put(container, sessionBlobName(key), bytes, "application/x-ndjson"),
  get: async (key) => {
    try {
      return await client.get(container, sessionBlobName(key));
    } catch (error) {
      if (error instanceof BlobNotFoundError) return undefined;
      throw error;
    }
  },
  removeProject: async (projectId) => {
    await client.removePrefix(container, `${Math.trunc(projectId)}/`);
  },
  readWriteUrl: (key, ttlSeconds) =>
    client.sasUrl(container, sessionBlobName(key), { permissions: "rcw", ttlSeconds }),
  list: async () => {
    const blobs = await client.list(container);
    return blobs.flatMap((entry) => {
      const match = /^(\d+)\/\d+\/[^/]+\.jsonl$/.exec(entry.name);
      return match
        ? [{ name: entry.name, projectId: Number(match[1]), lastModified: entry.lastModified }]
        : [];
    });
  },
  remove: (name) => client.remove(container, name),
});
