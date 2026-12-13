import { createHmac } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BLOB_API_VERSION,
  BLOB_CONTAINERS,
  BlobNotFoundError,
  STORAGE_SCOPE,
  createBlobClient,
  createBlobLogStore,
  createBlobSessionStore,
  createLocalLogStore,
  storageFromEnv,
  type BlobStoreConfig,
} from "../blobStore.ts";
import { createBlobFileStore } from "../fileStore.ts";

const dir = mkdtempSync(join(tmpdir(), "blob-store-"));
const tokenFile = join(dir, "azure-token");
writeFileSync(tokenFile, "federated-jwt\n");

const identity = {
  clientId: "api-client",
  tenantId: "entra-tenant",
  federatedTokenFile: tokenFile,
  authorityHost: "https://login.microsoftonline.com/",
};

const accountKey = Buffer.from("super-secret-storage-account-key-bytes").toString("base64");
const fixedNow = new Date("2026-12-13T10:00:00.000Z");

const delegationKeyXml = `<?xml version="1.0" encoding="utf-8"?>
<UserDelegationKey>
  <SignedOid>11111111-1111-1111-1111-111111111111</SignedOid>
  <SignedTid>22222222-2222-2222-2222-222222222222</SignedTid>
  <SignedStart>2026-12-13T09:55:00Z</SignedStart>
  <SignedExpiry>2026-12-13T16:00:00Z</SignedExpiry>
  <SignedService>b</SignedService>
  <SignedVersion>${BLOB_API_VERSION}</SignedVersion>
  <Value>${Buffer.from("delegation-key-secret-value").toString("base64")}</Value>
</UserDelegationKey>`;

type RecordedCall = {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: Buffer;
};

const normalizeHeaders = (headers?: RequestInit["headers"]): Record<string, string> => {
  const result: Record<string, string> = {};
  if (!headers) return result;
  for (const [key, value] of new Headers(headers).entries()) result[key.toLowerCase()] = value;
  return result;
};

const bodyToBuffer = async (body?: RequestInit["body"]): Promise<Buffer> => {
  if (body === undefined || body === null) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), "utf8");
  if (body instanceof Uint8Array) return Buffer.from(body);
  return Buffer.from(await new Response(body).arrayBuffer());
};

const fakeFetch = (handler: (call: RecordedCall) => Response | Promise<Response>) => {
  const calls: RecordedCall[] = [];
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const call: RecordedCall = {
      url: String(input),
      method: (init?.method ?? "GET").toUpperCase(),
      headers: normalizeHeaders(init?.headers),
      body: await bodyToBuffer(init?.body),
    };
    calls.push(call);
    return handler(call);
  };
  return { calls, fetch: fn as typeof globalThis.fetch };
};

// A local HTTP stand-in for Azure Blob Storage (BlockBlob, AppendBlob, List Blobs, Delete).
const startFakeBlobServer = async () => {
  const blobs = new Map<string, { type: "BlockBlob" | "AppendBlob"; data: Buffer; mtime: Date }>();
  const requests: { method: string; url: string; headers: Record<string, string | undefined> }[] =
    [];

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const rawUrl = req.url ?? "/";
      const parsed = new URL(rawUrl, "http://127.0.0.1");
      requests.push({
        method: req.method ?? "GET",
        url: rawUrl,
        headers: { ...req.headers } as Record<string, string | undefined>,
      });

      // Azurite-style path: /<account>/<container>[/<blob...>]
      const parts = parsed.pathname.split("/").filter(Boolean);
      const container = parts[1];
      const blobPath = parts.slice(2).map(decodeURIComponent).join("/");
      const key = `${container}/${blobPath}`;

      if (
        req.method === "GET" &&
        parsed.searchParams.get("restype") === "container" &&
        parsed.searchParams.get("comp") === "list"
      ) {
        const prefix = parsed.searchParams.get("prefix") ?? "";
        const matching = [...blobs.entries()]
          .filter(([k]) => k.startsWith(`${container}/${prefix}`))
          .map(([k, value]) => ({
            name: k.slice(`${container}/`.length),
            mtime: value.mtime.toUTCString(),
          }));
        const xml = `<?xml version="1.0" encoding="utf-8"?><EnumerationResults><Blobs>${matching
          .map(
            (item) =>
              `<Blob><Name>${item.name}</Name><Properties><Last-Modified>${item.mtime}</Last-Modified></Properties></Blob>`
          )
          .join("")}</Blobs><NextMarker /></EnumerationResults>`;
        res.writeHead(200, { "content-type": "application/xml" });
        res.end(xml);
        return;
      }

      if (req.method === "PUT" && parsed.searchParams.get("comp") === "appendblock") {
        const existing = blobs.get(key);
        if (!existing) {
          res.writeHead(404);
          res.end("BlobNotFound");
          return;
        }
        existing.data = Buffer.concat([existing.data, body]);
        existing.mtime = new Date();
        res.writeHead(201);
        res.end();
        return;
      }

      if (req.method === "PUT") {
        const blobType =
          req.headers["x-ms-blob-type"] === "AppendBlob" ? "AppendBlob" : "BlockBlob";
        if (req.headers["if-none-match"] === "*" && blobs.has(key)) {
          res.writeHead(412);
          res.end("BlobAlreadyExists");
          return;
        }
        blobs.set(key, { type: blobType, data: body, mtime: new Date() });
        res.writeHead(201);
        res.end();
        return;
      }

      if (req.method === "GET") {
        const existing = blobs.get(key);
        if (!existing) {
          res.writeHead(404);
          res.end("BlobNotFound");
          return;
        }
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(existing.data);
        return;
      }

      if (req.method === "DELETE") {
        if (!blobs.has(key)) {
          res.writeHead(404);
          res.end("BlobNotFound");
          return;
        }
        blobs.delete(key);
        res.writeHead(202);
        res.end();
        return;
      }

      res.writeHead(400);
      res.end("unsupported");
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const endpoint = `http://127.0.0.1:${port}/devstoreaccount1`;
  const close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return { endpoint, blobs, requests, close };
};

describe("storageFromEnv", () => {
  it("returns undefined when neither SCHMEIDE_STORAGE_ACCOUNT nor SCHMEIDE_BLOB_ENDPOINT is set", () => {
    expect(storageFromEnv({})).toBeUndefined();
    expect(
      storageFromEnv({ SCHMEIDE_STORAGE_ACCOUNT: "   ", SCHMEIDE_BLOB_ENDPOINT: "" })
    ).toBeUndefined();
  });

  it("configures Azure Workload Identity from SCHMEIDE_STORAGE_ACCOUNT and AZURE_* vars", () => {
    const config = storageFromEnv({
      SCHMEIDE_STORAGE_ACCOUNT: "stschmeidedata",
      AZURE_CLIENT_ID: "client-1",
      AZURE_TENANT_ID: "tenant-1",
      AZURE_FEDERATED_TOKEN_FILE: "/var/run/secrets/azure/tokens/token",
      AZURE_AUTHORITY_HOST: "https://login.microsoftonline.com/",
    });

    expect(config).toEqual({
      account: "stschmeidedata",
      endpoint: "https://stschmeidedata.blob.core.windows.net",
      auth: {
        kind: "workload_identity",
        identity: {
          clientId: "client-1",
          tenantId: "tenant-1",
          federatedTokenFile: "/var/run/secrets/azure/tokens/token",
          authorityHost: "https://login.microsoftonline.com/",
        },
      },
      containers: BLOB_CONTAINERS,
    });
  });

  it("configures SharedKey and infers account name from custom Azurite endpoint", () => {
    const config = storageFromEnv({
      SCHMEIDE_BLOB_ENDPOINT: "http://127.0.0.1:10000/devstoreaccount1/",
      SCHMEIDE_STORAGE_KEY: accountKey,
      SCHMEIDE_STORAGE_FILES_CONTAINER: "custom-files",
      SCHMEIDE_STORAGE_LOGS_CONTAINER: "custom-logs",
      SCHMEIDE_STORAGE_SESSIONS_CONTAINER: "custom-sessions",
    });

    expect(config).toEqual({
      account: "devstoreaccount1",
      endpoint: "http://127.0.0.1:10000/devstoreaccount1",
      auth: { kind: "shared_key", accountKey },
      containers: {
        files: "custom-files",
        logs: "custom-logs",
        sessions: "custom-sessions",
      },
    });
  });

  it("names every missing workload identity variable when no storage key is given", () => {
    expect(() => storageFromEnv({ SCHMEIDE_STORAGE_ACCOUNT: "stschmeidedata" })).toThrow(
      /AZURE_CLIENT_ID.*AZURE_TENANT_ID.*AZURE_FEDERATED_TOKEN_FILE.*AZURE_AUTHORITY_HOST/
    );
  });

  it("refuses invalid account names and non-http endpoints", () => {
    expect(() =>
      storageFromEnv({ SCHMEIDE_STORAGE_ACCOUNT: "Bad_Account!", SCHMEIDE_STORAGE_KEY: accountKey })
    ).toThrow(/SCHMEIDE_STORAGE_ACCOUNT/);
    expect(() =>
      storageFromEnv({
        SCHMEIDE_BLOB_ENDPOINT: "ftp://example.com/acct",
        SCHMEIDE_STORAGE_KEY: accountKey,
      })
    ).toThrow(/SCHMEIDE_BLOB_ENDPOINT/);
  });
});

describe("createBlobClient (workload identity + user delegation SAS)", () => {
  const workloadConfig = (fetchImpl: typeof fetch): BlobStoreConfig => ({
    account: "stschmeidedata",
    endpoint: "https://stschmeidedata.blob.core.windows.net",
    auth: { kind: "workload_identity", identity },
    fetch: fetchImpl,
    now: () => fixedNow,
  });

  it("exchanges federated token for storage scope, caches it, and handles put/get/remove/list", async () => {
    const stored = new Map<string, Buffer>();
    const scopes: (string | null)[] = [];
    let listPage = 0;
    const { calls, fetch } = fakeFetch((call) => {
      if (call.url.includes("login.microsoftonline.com")) {
        scopes.push(new URLSearchParams(call.body.toString()).get("scope"));
        return new Response(JSON.stringify({ access_token: "storage-bearer", expires_in: 3600 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      const parsed = new URL(call.url);
      if (call.method === "GET" && parsed.searchParams.get("comp") === "list") {
        listPage += 1;
        const xml =
          listPage === 1
            ? `<EnumerationResults><Blobs><Blob><Name>1/2/10</Name><Properties><Last-Modified>Sat, 12 Dec 2026 00:00:00 GMT</Last-Modified></Properties></Blob></Blobs><NextMarker>page2</NextMarker></EnumerationResults>`
            : `<EnumerationResults><Blobs><Blob><Name>1/2/11&amp;copy</Name></Blob></Blobs><NextMarker /></EnumerationResults>`;
        return new Response(xml, { status: 200 });
      }
      if (call.method === "PUT") {
        stored.set(parsed.pathname, call.body);
        return new Response(null, { status: 201 });
      }
      if (call.method === "GET") {
        const hit = stored.get(parsed.pathname);
        return hit
          ? new Response(new Uint8Array(hit), { status: 200 })
          : new Response(null, { status: 404 });
      }
      if (call.method === "DELETE") {
        const had = stored.delete(parsed.pathname);
        return new Response(null, { status: had ? 202 : 404 });
      }
      return new Response(null, { status: 400 });
    });

    const client = createBlobClient(workloadConfig(fetch));
    await client.put("files", "1/2/10", Buffer.from("hello"));
    expect((await client.get("files", "1/2/10")).toString("utf8")).toBe("hello");

    // 404 throws BlobNotFoundError with ENOENT code for scanStoredOnce compatibility.
    await expect(client.get("files", "1/2/missing")).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BlobNotFoundError && error.status === 404 && error.code === "ENOENT"
    );

    const listed = await client.list("files", "1/2/");
    expect(listed.map((entry) => entry.name)).toEqual(["1/2/10", "1/2/11&copy"]);
    expect(listed[0].lastModified).toEqual(new Date("Sat, 12 Dec 2026 00:00:00 GMT"));

    await client.remove("files", "1/2/10");
    // Deleting a missing blob is idempotent.
    await expect(client.remove("files", "1/2/10")).resolves.toBeUndefined();

    // Federated token was exchanged once for the storage scope and cached across requests.
    expect(scopes).toEqual([STORAGE_SCOPE]);
    expect(calls.filter((c) => c.url.includes("login.microsoftonline.com"))).toHaveLength(1);
    const putCall = calls.find((c) => c.method === "PUT");
    expect(putCall?.headers.authorization).toBe("Bearer storage-bearer");
    expect(putCall?.headers["x-ms-version"]).toBe(BLOB_API_VERSION);
    expect(putCall?.headers["x-ms-blob-type"]).toBe("BlockBlob");
  });

  it("mints and caches a User Delegation Key and signs User Delegation Blob SAS URLs", async () => {
    const keyBodies: string[] = [];
    const { calls, fetch } = fakeFetch((call) => {
      if (call.url.includes("login.microsoftonline.com")) {
        return new Response(JSON.stringify({ access_token: "storage-bearer", expires_in: 3600 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (call.method === "POST" && call.url.includes("comp=userdelegationkey")) {
        keyBodies.push(call.body.toString("utf8"));
        return new Response(delegationKeyXml, { status: 200 });
      }
      throw new Error(`unexpected ${call.method} ${call.url}`);
    });

    const client = createBlobClient(workloadConfig(fetch));
    const url = await client.sasUrl("files", "3/7/42", { permissions: "r", ttlSeconds: 5400 });
    // Second SAS reuses the cached User Delegation Key.
    const url2 = await client.sasUrl("sessions", "7/99/sess-1.jsonl", {
      permissions: "rcw",
      ttlSeconds: 5400,
    });

    expect(calls.filter((c) => c.url.includes("userdelegationkey"))).toHaveLength(1);
    expect(keyBodies[0]).toContain("<KeyInfo>");

    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe(
      "https://stschmeidedata.blob.core.windows.net/files/3/7/42"
    );
    expect(parsed.searchParams.get("sv")).toBe(BLOB_API_VERSION);
    expect(parsed.searchParams.get("sr")).toBe("b");
    expect(parsed.searchParams.get("sp")).toBe("r");
    expect(parsed.searchParams.get("st")).toBe("2026-12-13T09:55:00Z");
    expect(parsed.searchParams.get("se")).toBe("2026-12-13T11:30:00Z");
    expect(parsed.searchParams.get("spr")).toBe("https");
    expect(parsed.searchParams.get("skoid")).toBe("11111111-1111-1111-1111-111111111111");
    expect(parsed.searchParams.get("sktid")).toBe("22222222-2222-2222-2222-222222222222");
    expect(parsed.searchParams.get("sks")).toBe("b");
    expect(parsed.searchParams.get("skv")).toBe(BLOB_API_VERSION);

    const expectedStringToSign = [
      "r",
      "2026-12-13T09:55:00Z",
      "2026-12-13T11:30:00Z",
      "/blob/stschmeidedata/files/3/7/42",
      "11111111-1111-1111-1111-111111111111",
      "22222222-2222-2222-2222-222222222222",
      "2026-12-13T09:55:00Z",
      "2026-12-13T16:00:00Z",
      "b",
      BLOB_API_VERSION,
      "",
      "",
      "",
      "",
      "https",
      BLOB_API_VERSION,
      "b",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
    ].join("\n");
    const expectedSig = createHmac("sha256", Buffer.from("delegation-key-secret-value"))
      .update(expectedStringToSign, "utf8")
      .digest("base64");
    expect(parsed.searchParams.get("sig")).toBe(expectedSig);

    const parsed2 = new URL(url2);
    expect(parsed2.searchParams.get("sp")).toBe("rcw");
    expect(parsed2.pathname).toBe("/sessions/7/99/sess-1.jsonl");
  });

  it("handles concurrent AppendBlob creation race (412 Precondition Failed)", async () => {
    let created = false;
    let appended = "";
    const createHeaders: (string | undefined)[] = [];
    const { fetch } = fakeFetch((call) => {
      if (call.url.includes("login.microsoftonline.com")) {
        return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      const parsed = new URL(call.url);
      if (call.method === "PUT" && parsed.searchParams.get("comp") === "appendblock") {
        if (!created) return new Response(null, { status: 404 });
        appended += call.body.toString("utf8");
        return new Response(null, { status: 201 });
      }
      if (call.method === "PUT" && call.headers["x-ms-blob-type"] === "AppendBlob") {
        createHeaders.push(call.headers["if-none-match"]);
        // Simulate another caller having just created it between 404 and create.
        created = true;
        return new Response(null, { status: 412 });
      }
      return new Response(null, { status: 400 });
    });

    const client = createBlobClient(workloadConfig(fetch));
    await client.append("logs", "build-9.log", Buffer.from("line 1\n"));
    expect(createHeaders).toEqual(["*"]);
    expect(appended).toBe("line 1\n");
  });
});

describe("blob stores end-to-end against local HTTP Blob server (SharedKey)", () => {
  it("stores and removes project files, build logs, and session transcripts, and signs Service SAS URLs", async () => {
    const server = await startFakeBlobServer();
    try {
      const client = createBlobClient({
        account: "devstoreaccount1",
        endpoint: server.endpoint,
        auth: { kind: "shared_key", accountKey },
        now: () => fixedNow,
      });

      const fileStore = createBlobFileStore(client);
      const logStore = createBlobLogStore(client);
      const sessionStore = createBlobSessionStore(client);

      // Uploaded files: files/<tenant>/<project>/<file>
      await fileStore.put({ tenantId: 3, projectId: 7, fileId: 10 }, Buffer.from("png-bytes"));
      await fileStore.put({ tenantId: 3, projectId: 7, fileId: 11 }, Buffer.from("csv-bytes"));
      await fileStore.put({ tenantId: 3, projectId: 8, fileId: 12 }, Buffer.from("other-project"));
      expect((await fileStore.get({ tenantId: 3, projectId: 7, fileId: 10 })).toString()).toBe(
        "png-bytes"
      );

      // SharedKey authorization header is sent.
      expect(server.requests[0].headers.authorization).toMatch(/^SharedKey devstoreaccount1:/);

      // Short-lived read-only SAS URL for attachment.
      const readUrl = await fileStore.readUrl?.({ tenantId: 3, projectId: 7, fileId: 10 }, 5400);
      expect(readUrl).toBeDefined();
      const parsedSas = new URL(readUrl ?? "");
      expect(parsedSas.pathname).toBe("/devstoreaccount1/files/3/7/10");
      expect(parsedSas.searchParams.get("sp")).toBe("r");
      expect(parsedSas.searchParams.get("spr")).toBe("https,http");
      const expectedServiceStringToSign = [
        "r",
        "2026-12-13T09:55:00Z",
        "2026-12-13T11:30:00Z",
        "/blob/devstoreaccount1/files/3/7/10",
        "",
        "",
        "https,http",
        BLOB_API_VERSION,
        "b",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
      ].join("\n");
      expect(parsedSas.searchParams.get("sig")).toBe(
        createHmac("sha256", Buffer.from(accountKey, "base64"))
          .update(expectedServiceStringToSign, "utf8")
          .digest("base64")
      );

      // Removing a project removes only that project's files.
      await fileStore.removeProject({ tenantId: 3, projectId: 7 });
      await expect(fileStore.get({ tenantId: 3, projectId: 7, fileId: 10 })).rejects.toBeInstanceOf(
        BlobNotFoundError
      );
      expect((await fileStore.get({ tenantId: 3, projectId: 8, fileId: 12 })).toString()).toBe(
        "other-project"
      );

      // Build logs: logs/build-<id>.log
      await logStore.append(42, "[step] Starting");
      await logStore.append(42, "[agent] Done\n");
      expect(await logStore.get(42)).toBe("[step] Starting\n[agent] Done\n");
      expect(await logStore.get(999)).toBeUndefined();
      expect((await logStore.list?.())?.map((entry) => entry.buildId)).toEqual([42]);
      await logStore.remove(42);
      expect(await logStore.get(42)).toBeUndefined();

      // Session transcripts: sessions/<project>/<build>/<session>.jsonl
      const sessionKey = {
        projectId: 7,
        buildId: 42,
        sessionId: "550e8400-e29b-41d4-a716-446655440000",
      };
      await sessionStore.put(sessionKey, Buffer.from('{"type":"init"}\n'));
      expect((await sessionStore.get(sessionKey))?.toString("utf8")).toBe('{"type":"init"}\n');
      const rwUrl = await sessionStore.readWriteUrl(sessionKey, 5400);
      expect(new URL(rwUrl).pathname).toBe(
        "/devstoreaccount1/sessions/7/42/550e8400-e29b-41d4-a716-446655440000.jsonl"
      );
      expect(new URL(rwUrl).searchParams.get("sp")).toBe("rcw");
      await sessionStore.removeProject(7);
      expect(await sessionStore.get(sessionKey)).toBeUndefined();
    } finally {
      await server.close();
    }
  });

  it("keeps createLocalLogStore working on disk", async () => {
    const localDir = mkdtempSync(join(tmpdir(), "local-logs-"));
    const logs = createLocalLogStore(localDir);
    await logs.append(5, "first line");
    await logs.append(5, "second line\n");
    expect(await logs.get(5)).toBe("first line\nsecond line\n");
    await logs.remove(5);
    expect(await logs.get(5)).toBeUndefined();
  });
});
