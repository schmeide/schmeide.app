import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { transcriptsDir } from "../../services/projects.ts";
import {
  downloadAttachments,
  parseAttachmentsManifest,
  parseMaxBudgetUsd,
  restoreSession,
  runSandboxAgent,
  uploadSession,
} from "../agent.ts";

// Local HTTP stand-in for SAS-authenticated Azure Blob Storage URLs.
const startStubServer = async () => {
  const blobs = new Map<string, Buffer>();
  const requests: { method: string; url: string; headers: Record<string, string | undefined> }[] =
    [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const url = req.url ?? "/";
      const parsed = new URL(url, "http://127.0.0.1");
      requests.push({
        method: req.method ?? "GET",
        url,
        headers: { ...req.headers } as Record<string, string | undefined>,
      });
      if (req.method === "GET") {
        const hit = blobs.get(parsed.pathname);
        if (!hit) {
          res.writeHead(404);
          res.end("BlobNotFound");
          return;
        }
        res.writeHead(200);
        res.end(hit);
        return;
      }
      if (req.method === "PUT") {
        if (req.headers["x-ms-blob-type"] !== "BlockBlob") {
          res.writeHead(400);
          res.end("Missing x-ms-blob-type");
          return;
        }
        blobs.set(parsed.pathname, body);
        res.writeHead(201);
        res.end();
        return;
      }
      res.writeHead(405);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return { baseUrl, blobs, requests, close };
};

const cleanupDirs: string[] = [];
const makeTemp = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
};

afterEach(() => {
  vi.unstubAllEnvs();
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    try {
      chmodSync(dir, 0o700);
    } catch {
      // ignore
    }
  }
});

describe("sandbox/agent.ts", () => {
  it("downloads attachments from SAS URLs into a read-only folder and rejects unsafe names", async () => {
    const stub = await startStubServer();
    try {
      stub.blobs.set("/files/3/7/10", Buffer.from("logo-png-bytes"));
      stub.blobs.set("/files/3/7/11", Buffer.from("a,b\n1,2\n"));
      const targetDir = join(makeTemp("agent-attach-"), "refs");

      const staged = await downloadAttachments(
        [
          { name: "10.png", url: `${stub.baseUrl}/files/3/7/10?sv=2023-11-03&sp=r&sig=abc` },
          { name: "11.csv", url: `${stub.baseUrl}/files/3/7/11?sv=2023-11-03&sp=r&sig=def` },
        ],
        targetDir
      );

      expect(staged).toBe(targetDir);
      expect(readFileSync(join(targetDir, "10.png"), "utf8")).toBe("logo-png-bytes");
      expect(readFileSync(join(targetDir, "11.csv"), "utf8")).toBe("a,b\n1,2\n");
      expect(statSync(join(targetDir, "10.png")).mode & 0o777).toBe(0o444);
      expect(statSync(targetDir).mode & 0o777).toBe(0o555);
      chmodSync(targetDir, 0o700);

      expect(() =>
        parseAttachmentsManifest(JSON.stringify([{ name: "../etc/passwd", url: stub.baseUrl }]))
      ).toThrow(/Invalid attachment name/);
    } finally {
      await stub.close();
    }
  });

  it("ignores 404 on round 1 restore, passes sessionId, and uploads the transcript after query()", async () => {
    const stub = await startStubServer();
    try {
      const root = makeTemp("agent-round1-");
      const cwd = join(root, "work");
      const runDir = join(root, "run");
      const claude = join(root, "claude");
      const attachmentsDir = join(root, "attachments");
      mkdirSync(cwd, { recursive: true });
      mkdirSync(runDir, { recursive: true });

      const sessionId = "550e8400-e29b-41d4-a716-446655440000";
      const sessionUrl = `${stub.baseUrl}/sessions/7/42/${sessionId}.jsonl?sp=rcw&sig=xyz`;
      stub.blobs.set("/files/3/7/10", Buffer.from("spec-attachment"));
      writeFileSync(join(runDir, "prompt"), "Build the app");
      writeFileSync(
        join(runDir, "attachments"),
        JSON.stringify([{ name: "10.png", url: `${stub.baseUrl}/files/3/7/10?sp=r&sig=a` }])
      );
      writeFileSync(
        join(runDir, "session"),
        JSON.stringify({ sessionId, url: sessionUrl, resume: false })
      );

      const seenOptions: Options[] = [];
      const gitCalls: (readonly string[])[] = [];
      const logged: string[] = [];

      const ok = await runSandboxAgent({
        cwd,
        runDir,
        attachmentsDir,
        claudeDir: claude,
        model: "opus",
        log: (line) => logged.push(line),
        git: (...args) => {
          gitCalls.push(args);
          if (args[0] === "status") return "M app.ts";
          if (args[0] === "rev-parse") return "a".repeat(40);
          return "";
        },
        query: (params) => {
          seenOptions.push(params.options ?? {});
          // Simulate Claude writing its transcript to ~/.claude/projects/<cwd>/<sessionId>.jsonl
          const dir = transcriptsDir(claude, cwd);
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, `${sessionId}.jsonl`), '{"turn":1}\n');
          return (async function* () {
            yield {
              type: "result",
              subtype: "success",
              is_error: false,
              session_id: sessionId,
            } as unknown as SDKMessage;
          })() as never;
        },
      });

      expect(ok).toBe(true);
      expect(seenOptions[0].sessionId).toBe(sessionId);
      expect(seenOptions[0].resume).toBeUndefined();
      expect(seenOptions[0].additionalDirectories).toEqual([attachmentsDir]);
      expect(readFileSync(join(attachmentsDir, "10.png"), "utf8")).toBe("spec-attachment");
      chmodSync(attachmentsDir, 0o700);

      // Transcript was uploaded via PUT with BlockBlob header.
      expect(stub.blobs.get(`/sessions/7/42/${sessionId}.jsonl`)?.toString("utf8")).toBe(
        '{"turn":1}\n'
      );
      const putReq = stub.requests.find((r) => r.method === "PUT");
      expect(putReq?.headers["x-ms-blob-type"]).toBe("BlockBlob");
      expect(gitCalls.some((args) => args[0] === "push")).toBe(true);
      expect(logged.at(-1)).toBe(JSON.stringify({ type: "schmeide", pushed: "a".repeat(40) }));
    } finally {
      await stub.close();
    }
  });

  it("restores an existing transcript on fix-up rounds, passes resume, and uploads the updated transcript", async () => {
    const stub = await startStubServer();
    try {
      const root = makeTemp("agent-fixup-");
      const cwd = join(root, "work");
      const runDir = join(root, "run");
      const claude = join(root, "claude");
      mkdirSync(cwd, { recursive: true });
      mkdirSync(runDir, { recursive: true });

      const sessionId = "660e8400-e29b-41d4-a716-446655440000";
      const sessionUrl = `${stub.baseUrl}/sessions/7/42/${sessionId}.jsonl?sp=rcw&sig=xyz`;
      stub.blobs.set(`/sessions/7/42/${sessionId}.jsonl`, Buffer.from('{"turn":1}\n'));
      writeFileSync(join(runDir, "prompt"), "Fix the failing test");
      writeFileSync(
        join(runDir, "session"),
        JSON.stringify({ sessionId, url: sessionUrl, resume: true })
      );

      const seenOptions: Options[] = [];
      let restoredBeforeQuery = "";

      const ok = await runSandboxAgent({
        cwd,
        runDir,
        attachmentsDir: join(root, "attachments"),
        claudeDir: claude,
        model: "opus",
        log: () => undefined,
        git: (...args) => (args[0] === "rev-parse" ? "b".repeat(40) : ""),
        query: (params) => {
          seenOptions.push(params.options ?? {});
          const file = join(transcriptsDir(claude, cwd), `${sessionId}.jsonl`);
          restoredBeforeQuery = readFileSync(file, "utf8");
          writeFileSync(file, `${restoredBeforeQuery}{"turn":2}\n`);
          return (async function* () {
            yield {
              type: "result",
              subtype: "success",
              is_error: false,
              session_id: sessionId,
            } as unknown as SDKMessage;
          })() as never;
        },
      });

      expect(ok).toBe(true);
      expect(restoredBeforeQuery).toBe('{"turn":1}\n');
      expect(seenOptions[0].resume).toBe(sessionId);
      expect(seenOptions[0].sessionId).toBeUndefined();
      expect(stub.blobs.get(`/sessions/7/42/${sessionId}.jsonl`)?.toString("utf8")).toBe(
        '{"turn":1}\n{"turn":2}\n'
      );
    } finally {
      await stub.close();
    }
  });

  it("uploads the partial transcript and pushes git work when aborted by SIGTERM", async () => {
    const stub = await startStubServer();
    try {
      const root = makeTemp("agent-sigterm-");
      const cwd = join(root, "work");
      const runDir = join(root, "run");
      const claude = join(root, "claude");
      mkdirSync(cwd, { recursive: true });
      mkdirSync(runDir, { recursive: true });

      const sessionId = "770e8400-e29b-41d4-a716-446655440000";
      const sessionUrl = `${stub.baseUrl}/sessions/7/42/${sessionId}.jsonl?sp=rcw&sig=sig`;
      writeFileSync(join(runDir, "prompt"), "Build");
      writeFileSync(
        join(runDir, "session"),
        JSON.stringify({ sessionId, url: sessionUrl, resume: false })
      );

      const controller = new AbortController();
      let pushed = false;

      await expect(
        runSandboxAgent({
          cwd,
          runDir,
          attachmentsDir: join(root, "attachments"),
          claudeDir: claude,
          model: "opus",
          abortController: controller,
          log: () => undefined,
          git: (...args) => {
            if (args[0] === "push") pushed = true;
            if (args[0] === "rev-parse") return "c".repeat(40);
            return "";
          },
          query: () => {
            const dir = transcriptsDir(claude, cwd);
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, `${sessionId}.jsonl`), '{"partial":true}\n');
            controller.abort();
            return (async function* () {
              yield {
                type: "system",
                subtype: "init",
                session_id: sessionId,
              } as unknown as SDKMessage;
              throw new Error("aborted by SIGTERM");
            })() as never;
          },
        })
      ).rejects.toThrow("aborted by SIGTERM");

      expect(pushed).toBe(true);
      expect(stub.blobs.get(`/sessions/7/42/${sessionId}.jsonl`)?.toString("utf8")).toBe(
        '{"partial":true}\n'
      );
    } finally {
      await stub.close();
    }
  });

  it("restoreSession and uploadSession handle missing blobs and missing local transcripts cleanly", async () => {
    const stub = await startStubServer();
    try {
      const root = makeTemp("agent-helpers-");
      const cwd = join(root, "work");
      const claude = join(root, "claude");
      const session = {
        sessionId: "880e8400-e29b-41d4-a716-446655440000",
        url: `${stub.baseUrl}/sessions/7/42/880e8400-e29b-41d4-a716-446655440000.jsonl`,
        resume: true,
      };
      expect(await restoreSession(session, cwd, claude)).toBe(false);
      expect(await uploadSession(session, session.sessionId, cwd, claude)).toBe(false);
    } finally {
      await stub.close();
    }
  });

  it("parses SCHMEIDE_MAX_BUDGET_USD and passes maxBudgetUsd to query(), omitting when unset or invalid", async () => {
    expect(parseMaxBudgetUsd(undefined)).toBeUndefined();
    expect(parseMaxBudgetUsd("")).toBeUndefined();
    expect(parseMaxBudgetUsd("   ")).toBeUndefined();
    expect(parseMaxBudgetUsd("not-a-number")).toBeUndefined();
    expect(parseMaxBudgetUsd("0")).toBeUndefined();
    expect(parseMaxBudgetUsd("-3.5")).toBeUndefined();
    expect(parseMaxBudgetUsd("Infinity")).toBeUndefined();
    expect(parseMaxBudgetUsd("NaN")).toBeUndefined();
    expect(parseMaxBudgetUsd("14.75")).toBe(14.75);
    expect(parseMaxBudgetUsd(" 2.5 ")).toBe(2.5);

    const runWithEnv = async (envValue: string | undefined): Promise<Options> => {
      vi.unstubAllEnvs();
      if (envValue === undefined) vi.stubEnv("SCHMEIDE_MAX_BUDGET_USD", "");
      else vi.stubEnv("SCHMEIDE_MAX_BUDGET_USD", envValue);

      const root = makeTemp("agent-budget-");
      const cwd = join(root, "work");
      const runDir = join(root, "run");
      mkdirSync(cwd, { recursive: true });
      mkdirSync(runDir, { recursive: true });
      writeFileSync(join(runDir, "prompt"), "Build");

      const seenOptions: Options[] = [];
      await runSandboxAgent({
        cwd,
        runDir,
        attachmentsDir: join(root, "attachments"),
        claudeDir: join(root, "claude"),
        model: "opus",
        log: () => undefined,
        git: (...args) => (args[0] === "rev-parse" ? "d".repeat(40) : ""),
        query: (params) => {
          seenOptions.push(params.options ?? {});
          return (async function* () {
            yield {
              type: "result",
              subtype: "success",
              is_error: false,
              session_id: "s-budget",
            } as unknown as SDKMessage;
          })() as never;
        },
      });
      return seenOptions[0];
    };

    const withBudget = await runWithEnv("7.25");
    expect(withBudget.maxBudgetUsd).toBe(7.25);

    const withoutBudget = await runWithEnv(undefined);
    expect("maxBudgetUsd" in withoutBudget).toBe(false);

    const withInvalidBudget = await runWithEnv("not-a-number");
    expect("maxBudgetUsd" in withInvalidBudget).toBe(false);

    const withZeroBudget = await runWithEnv("0");
    expect("maxBudgetUsd" in withZeroBudget).toBe(false);
  });
});
