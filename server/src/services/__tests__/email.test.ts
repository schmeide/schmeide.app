import { createHash, createHmac } from "node:crypto";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { emailTemplates, type EmailId, type EmailParams } from "../../../../data/emails.ts";
import { emailIds } from "../../../../utils/emails.ts";
import {
  OPTIONAL_EMAIL_IDS,
  createAcsMailSender,
  createBuildEmailNotifier,
  createFolderMailSender,
  createMailSender,
  emailConfigFromEnv,
  getEmailPreferences,
  isAlwaysSentEmail,
  isOptionalEmail,
  parseAcsConnectionString,
  resolveBillingRecipients,
  resolveBuildRecipients,
  resolveEmailPreferences,
  sendPlatformEmail,
  setEmailPreferences,
  setEmailPreferencesSchema,
  shouldSendEmail,
  signAcsRequest,
  summarizeEmailText,
  type EmailPreferenceOverrides,
  type EmailRecipient,
  type EmailStore,
  type FolderMailRecord,
  type MailMessage,
  type MailSender,
} from "../email.ts";

const createMemoryEmailStore = (seed?: {
  readonly users?: Readonly<Record<string, EmailRecipient>>;
  readonly ownersByTenant?: Readonly<Record<number, readonly EmailRecipient[]>>;
  readonly tenantNames?: Readonly<Record<number, string>>;
  readonly preferences?: Readonly<Record<string, EmailPreferenceOverrides>>;
}) => {
  const preferences = new Map<string, EmailPreferenceOverrides>(
    Object.entries(seed?.preferences ?? {})
  );
  const claimed = new Map<
    string,
    { readonly emailId: EmailId; readonly recipient: string; readonly userId: string | null }
  >();
  const users = seed?.users ?? {};
  const ownersByTenant = seed?.ownersByTenant ?? {};
  const tenantNames = seed?.tenantNames ?? {};

  const store: EmailStore = {
    getPreferences: async (userId) => preferences.get(userId) ?? {},
    savePreferences: async (userId, next) => {
      preferences.set(userId, { ...next });
    },
    claimEventKey: async (entry) => {
      if (claimed.has(entry.eventKey)) return false;
      claimed.set(entry.eventKey, {
        emailId: entry.emailId,
        recipient: entry.recipient,
        userId: entry.userId,
      });
      return true;
    },
    releaseEventKey: async (eventKey) => {
      claimed.delete(eventKey);
    },
    findUserById: async (userId) => users[userId] ?? null,
    findBusinessOwners: async (tenantId) => ownersByTenant[tenantId] ?? [],
    findTenantName: async (tenantId) => tenantNames[tenantId] ?? null,
  };

  return { store, preferences, claimed };
};

const createMemorySender = () => {
  const sent: MailMessage[] = [];
  const sender: MailSender = {
    send: async (message) => {
      sent.push(message);
    },
  };
  return { sender, sent };
};

describe("createFolderMailSender", () => {
  it("writes metadata JSON, plain-text, and HTML files into the target folder", async () => {
    const root = await mkdtemp(join(tmpdir(), "schmeide-mail-folder-"));
    const outDir = join(root, "emails");
    let seq = 0;
    const sender = createFolderMailSender(outDir, {
      now: () => new Date("2026-05-01T14:30:00.123Z"),
      id: () => `msg-${++seq}`,
    });

    await sender.send({
      to: "ada@example.com",
      subject: "Order book is ready",
      text: "Your app is live.",
      html: "<p>Your app is live.</p>",
    });
    await sender.send({
      to: "bob@example.com",
      subject: "Receipt for Ada's bakery ($49.00)",
      text: "Thank you.",
      html: "<p>Thank you.</p>",
    });

    const entries = (await readdir(outDir)).sort();
    expect(entries).toEqual([
      "2026-05-01T14-30-00-123Z-msg-1.html",
      "2026-05-01T14-30-00-123Z-msg-1.json",
      "2026-05-01T14-30-00-123Z-msg-1.txt",
      "2026-05-01T14-30-00-123Z-msg-2.html",
      "2026-05-01T14-30-00-123Z-msg-2.json",
      "2026-05-01T14-30-00-123Z-msg-2.txt",
    ]);

    const meta = JSON.parse(
      await readFile(join(outDir, "2026-05-01T14-30-00-123Z-msg-1.json"), "utf8")
    ) as FolderMailRecord;
    expect(meta).toEqual({
      id: "2026-05-01T14-30-00-123Z-msg-1",
      sentAt: "2026-05-01T14:30:00.123Z",
      to: "ada@example.com",
      subject: "Order book is ready",
      textFile: "2026-05-01T14-30-00-123Z-msg-1.txt",
      htmlFile: "2026-05-01T14-30-00-123Z-msg-1.html",
    });
    expect(await readFile(join(outDir, meta.textFile), "utf8")).toBe("Your app is live.");
    expect(await readFile(join(outDir, meta.htmlFile), "utf8")).toBe("<p>Your app is live.</p>");
  });
});

describe("Azure Communication Services email transport", () => {
  const accessKey = Buffer.from("super-secret-acs-key").toString("base64");
  const connectionString = `endpoint=https://schmeide-mail.communication.azure.com/;accesskey=${accessKey}`;

  it("parses valid ACS connection strings and preserves base64 padding", () => {
    expect(parseAcsConnectionString(connectionString)).toEqual({
      endpoint: "https://schmeide-mail.communication.azure.com",
      accessKey,
    });
    expect(
      parseAcsConnectionString(
        `Endpoint=https://example.communication.azure.com ; AccessKey=${accessKey}`
      )
    ).toEqual({
      endpoint: "https://example.communication.azure.com",
      accessKey,
    });
  });

  it("rejects malformed ACS connection strings", () => {
    expect(() => parseAcsConnectionString("")).toThrow(/connection string/i);
    expect(() => parseAcsConnectionString("endpoint=https://example.com")).toThrow(/accesskey/i);
    expect(() => parseAcsConnectionString(`accesskey=${accessKey}`)).toThrow(/endpoint/i);
    expect(() =>
      parseAcsConnectionString(`endpoint=ftp://example.com;accesskey=${accessKey}`)
    ).toThrow(/protocol/i);
  });

  it("computes ACS HMAC-SHA256 authorization headers accurately", () => {
    const now = new Date("2026-05-01T12:00:00.000Z");
    const url = "https://schmeide-mail.communication.azure.com/emails:send?api-version=2023-03-31";
    const body = JSON.stringify({ hello: "world" });
    const headers = signAcsRequest({ method: "POST", url, body, accessKey, now });

    const expectedDate = "Fri, 01 May 2026 12:00:00 GMT";
    const expectedHash = createHash("sha256").update(body, "utf8").digest("base64");
    const stringToSign = `POST\n/emails:send?api-version=2023-03-31\n${expectedDate};schmeide-mail.communication.azure.com;${expectedHash}`;
    const expectedSignature = createHmac("sha256", Buffer.from(accessKey, "base64"))
      .update(stringToSign, "utf8")
      .digest("base64");

    expect(headers).toEqual({
      "x-ms-date": expectedDate,
      "x-ms-content-sha256": expectedHash,
      authorization: `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${expectedSignature}`,
    });
  });

  it("sends signed JSON payloads to the ACS REST API and throws on non-2xx responses", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ id: "op-1", status: "Running" }), { status: 202 })
    );
    const sender = createAcsMailSender(
      { connectionString, from: "DoNotReply@schmeide.app" },
      { fetch: fetchMock, now: () => new Date("2026-05-01T12:00:00.000Z") }
    );

    await sender.send({
      to: "ada@example.com",
      subject: "Welcome to Schmeide",
      text: "Hello Ada",
      html: "<p>Hello Ada</p>",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      "https://schmeide-mail.communication.azure.com/emails:send?api-version=2023-03-31"
    );
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      senderAddress: "DoNotReply@schmeide.app",
      content: {
        subject: "Welcome to Schmeide",
        plainText: "Hello Ada",
        html: "<p>Hello Ada</p>",
      },
      recipients: {
        to: [{ address: "ada@example.com" }],
      },
    });
    const headers = init?.headers as Readonly<Record<string, string>>;
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["x-ms-date"]).toBe("Fri, 01 May 2026 12:00:00 GMT");
    expect(headers.authorization).toMatch(
      /^HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=/
    );

    fetchMock.mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }));
    await expect(
      sender.send({
        to: "ada@example.com",
        subject: "Retry",
        text: "Hello",
        html: "<p>Hello</p>",
      })
    ).rejects.toThrow(/401.*Unauthorized/);
  });
});

describe("emailConfigFromEnv", () => {
  const accessKey = Buffer.from("secret-key").toString("base64");
  const connectionString = `endpoint=https://schmeide.communication.azure.com/;accesskey=${accessKey}`;

  it("defaults to the dev folder sender under dataDir/emails", () => {
    const config = emailConfigFromEnv({}, "/tmp/schmeide-data");
    expect(config).toEqual({ mode: "folder", dir: "/tmp/schmeide-data/emails" });
    expect(createMailSender(config)).toBeDefined();
  });

  it("selects ACS automatically when SCHMEIDE_ACS_CONNECTION_STRING is configured", () => {
    const config = emailConfigFromEnv(
      {
        SCHMEIDE_ACS_CONNECTION_STRING: connectionString,
        SCHMEIDE_EMAIL_FROM: "noreply@schmeide.app",
      },
      "/tmp/schmeide-data"
    );
    expect(config).toEqual({
      mode: "acs",
      connectionString,
      from: "noreply@schmeide.app",
      apiVersion: undefined,
    });
  });

  it("honors explicit SCHMEIDE_EMAIL_MODE=folder even when ACS settings exist", () => {
    const config = emailConfigFromEnv(
      {
        SCHMEIDE_EMAIL_MODE: "folder",
        SCHMEIDE_ACS_CONNECTION_STRING: connectionString,
        SCHMEIDE_EMAIL_FROM: "noreply@schmeide.app",
      },
      "/tmp/schmeide-data"
    );
    expect(config).toEqual({ mode: "folder", dir: "/tmp/schmeide-data/emails" });
  });

  it("fails fast on missing ACS settings or unknown mode", () => {
    expect(() => emailConfigFromEnv({ SCHMEIDE_EMAIL_MODE: "acs" }, "/tmp/schmeide-data")).toThrow(
      /SCHMEIDE_ACS_CONNECTION_STRING/
    );
    expect(() =>
      emailConfigFromEnv(
        { SCHMEIDE_EMAIL_MODE: "acs", SCHMEIDE_ACS_CONNECTION_STRING: connectionString },
        "/tmp/schmeide-data"
      )
    ).toThrow(/SCHMEIDE_EMAIL_FROM/);
    expect(() => emailConfigFromEnv({ SCHMEIDE_EMAIL_MODE: "smtp" }, "/tmp/schmeide-data")).toThrow(
      /SCHMEIDE_EMAIL_MODE/
    );
  });
});

describe("notification preferences and always-sent enforcement", () => {
  it("tracks every optional template from data/emails.ts with accurate defaults", () => {
    const expectedOptional = emailIds.filter(
      (id) => emailTemplates[id].delivery.kind === "optional"
    );
    expect(OPTIONAL_EMAIL_IDS).toEqual(expectedOptional);
    expect(OPTIONAL_EMAIL_IDS).toContain("appReady");
    expect(OPTIONAL_EMAIL_IDS).toContain("buildFailed");
    expect(OPTIONAL_EMAIL_IDS).toContain("changeFinished");
    expect(OPTIONAL_EMAIL_IDS).toContain("usage50");
    expect(OPTIONAL_EMAIL_IDS).toContain("usage80");

    const defaults = resolveEmailPreferences({});
    const byId = Object.fromEntries(defaults.map((item) => [item.id, item]));
    expect(byId.changeFinished.defaultEnabled).toBe(false);
    expect(byId.changeFinished.enabled).toBe(false);
    expect(byId.appReady.defaultEnabled).toBe(true);
    expect(byId.appReady.enabled).toBe(true);
    expect(byId.buildFailed.enabled).toBe(true);
    expect(byId.usage50.enabled).toBe(true);
    expect(byId.usage80.enabled).toBe(true);
  });

  it("applies overrides to optional emails while refusing to suppress always-sent emails", () => {
    expect(shouldSendEmail("changeFinished", {})).toBe(false);
    expect(shouldSendEmail("changeFinished", { changeFinished: true })).toBe(true);
    expect(shouldSendEmail("appReady", { appReady: false })).toBe(false);

    const alwaysIds = emailIds.filter((id) => isAlwaysSentEmail(id));
    expect(alwaysIds.length).toBeGreaterThan(0);
    for (const id of alwaysIds) {
      expect(isOptionalEmail(id)).toBe(false);
      // Even if a database row were somehow corrupted with `{ [id]: false }`, always-sent still sends.
      expect(shouldSendEmail(id, { [id]: false })).toBe(true);
    }
  });

  it("validates preference updates and rejects always-sent or unknown email keys", () => {
    expect(
      setEmailPreferencesSchema.parse({
        preferences: { changeFinished: true, appReady: false },
      })
    ).toEqual({
      preferences: { changeFinished: true, appReady: false },
    });

    for (const disallowed of ["signInCode", "receipt", "paymentFailed", "termsUpdated", "bogus"]) {
      expect(() =>
        setEmailPreferencesSchema.parse({ preferences: { [disallowed]: false } })
      ).toThrow();
    }
  });

  it("merges partial updates in setEmailPreferences without losing prior choices", async () => {
    const { store } = createMemoryEmailStore();
    const initial = await getEmailPreferences(store, "user-1");
    expect(initial.preferences.find((item) => item.id === "changeFinished")?.enabled).toBe(false);

    await setEmailPreferences(store, "user-1", { preferences: { changeFinished: true } });
    const updated = await setEmailPreferences(store, "user-1", {
      preferences: { usage50: false },
    });

    expect(updated.preferences.find((item) => item.id === "changeFinished")?.enabled).toBe(true);
    expect(updated.preferences.find((item) => item.id === "usage50")?.enabled).toBe(false);
    expect(updated.preferences.find((item) => item.id === "appReady")?.enabled).toBe(true);
  });
});

describe("sendPlatformEmail", () => {
  it("renders and delivers every template from data/emails.ts", async () => {
    const { store } = createMemoryEmailStore({
      preferences: {
        "user-all": Object.fromEntries(OPTIONAL_EMAIL_IDS.map((id) => [id, true])),
      },
    });
    const { sender, sent } = createMemorySender();

    for (const id of emailIds) {
      const result = await sendPlatformEmail(
        { store, sender },
        {
          eventKey: `sample:${id}`,
          emailId: id,
          to: "ada@example.com",
          userId: "user-all",
          params: emailTemplates[id].sample as EmailParams<typeof id>,
        }
      );
      expect(result.status).toBe("sent");
    }

    expect(sent).toHaveLength(emailIds.length);
    for (const message of sent) {
      expect(message.to).toBe("ada@example.com");
      expect(message.subject.length).toBeGreaterThan(0);
      expect(message.text.length).toBeGreaterThan(0);
      expect(message.html).toContain("<!doctype html>");
    }
  });

  it("honors optional preferences and never suppresses always-sent emails", async () => {
    const { store, claimed } = createMemoryEmailStore({
      preferences: {
        "user-1": {
          appReady: false,
          // Corrupted override for an always-sent email must be ignored.
          receipt: false,
          paymentFailed: false,
        },
      },
    });
    const { sender, sent } = createMemorySender();

    const skippedDefault = await sendPlatformEmail(
      { store, sender },
      {
        eventKey: "build:1:changeFinished:user-1",
        emailId: "changeFinished",
        to: "ada@example.com",
        userId: "user-1",
        params: emailTemplates.changeFinished.sample,
      }
    );
    expect(skippedDefault).toEqual({ status: "skipped", reason: "disabled" });

    const skippedOptOut = await sendPlatformEmail(
      { store, sender },
      {
        eventKey: "build:1:appReady:user-1",
        emailId: "appReady",
        to: "ada@example.com",
        userId: "user-1",
        params: emailTemplates.appReady.sample,
      }
    );
    expect(skippedOptOut).toEqual({ status: "skipped", reason: "disabled" });
    expect(claimed.size).toBe(0);

    const alwaysSent = await sendPlatformEmail(
      { store, sender },
      {
        eventKey: "invoice:SCH-1:user-1",
        emailId: "receipt",
        to: "ada@example.com",
        userId: "user-1",
        params: emailTemplates.receipt.sample,
      }
    );
    expect(alwaysSent.status).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain("Receipt");
  });

  it("deduplicates by eventKey across retries and simulated server restarts", async () => {
    const { store } = createMemoryEmailStore();
    const first = createMemorySender();
    const second = createMemorySender();

    const payload = {
      eventKey: "build:42:appReady:user-1",
      emailId: "appReady" as const,
      to: "ada@example.com",
      userId: "user-1",
      params: emailTemplates.appReady.sample,
    };

    const one = await sendPlatformEmail({ store, sender: first.sender }, payload);
    // Simulates a restarted worker with a new sender instance hitting the same database store.
    const two = await sendPlatformEmail({ store, sender: second.sender }, payload);

    expect(one.status).toBe("sent");
    expect(two).toEqual({ status: "duplicate" });
    expect(first.sent).toHaveLength(1);
    expect(second.sent).toHaveLength(0);
  });

  it("releases the eventKey claim if the underlying mail sender fails so a retry can succeed", async () => {
    const { store } = createMemoryEmailStore();
    const { sender: workingSender, sent } = createMemorySender();
    const failingSender: MailSender = {
      send: async () => {
        throw new Error("temporary network error");
      },
    };

    const payload = {
      eventKey: "build:99:failed:user-1",
      emailId: "buildFailed" as const,
      to: "ada@example.com",
      userId: "user-1",
      params: emailTemplates.buildFailed.sample,
    };

    await expect(sendPlatformEmail({ store, sender: failingSender }, payload)).rejects.toThrow(
      "temporary network error"
    );
    const retried = await sendPlatformEmail({ store, sender: workingSender }, payload);
    expect(retried.status).toBe("sent");
    expect(sent).toHaveLength(1);
  });
});

describe("recipient routing", () => {
  const ownerA: EmailRecipient = { userId: "u-owner-a", email: "ada@bakery.test", name: "Ada" };
  const ownerB: EmailRecipient = { userId: "u-owner-b", email: "grace@bakery.test", name: "Grace" };
  const editor: EmailRecipient = { userId: "u-editor", email: "bob@bakery.test", name: "Bob" };

  it("sends build emails to the requester, falling back to business owners when absent", async () => {
    const { store } = createMemoryEmailStore({
      users: { [ownerA.userId]: ownerA, [editor.userId]: editor },
      ownersByTenant: { 10: [ownerA, ownerB] },
    });

    expect(await resolveBuildRecipients(store, { byUserId: editor.userId, tenantId: 10 })).toEqual([
      editor,
    ]);
    expect(await resolveBuildRecipients(store, { byUserId: null, tenantId: 10 })).toEqual([
      ownerA,
      ownerB,
    ]);
    expect(await resolveBuildRecipients(store, { byUserId: "deleted-user", tenantId: 10 })).toEqual(
      [ownerA, ownerB]
    );
  });

  it("sends billing emails to business owners", async () => {
    const { store } = createMemoryEmailStore({
      ownersByTenant: { 10: [ownerA, ownerB] },
    });
    expect(await resolveBillingRecipients(store, 10)).toEqual([ownerA, ownerB]);
  });
});

describe("createBuildEmailNotifier", () => {
  const owner: EmailRecipient = { userId: "u-owner", email: "ada@bakery.test", name: "Ada" };
  const editor: EmailRecipient = { userId: "u-editor", email: "bob@bakery.test", name: "Bob" };

  it("sends appReady on initial build pass and deduplicates retries", async () => {
    const { store } = createMemoryEmailStore({
      users: { [editor.userId]: editor },
      ownersByTenant: { 5: [owner] },
      tenantNames: { 5: "Ada's bakery" },
    });
    const { sender, sent } = createMemorySender();
    const notify = createBuildEmailNotifier({ store, sender }, "https://schmeide.app/");

    const event = {
      build: {
        id: 101,
        kind: "initial" as const,
        request: "Initial spec",
        byUserId: editor.userId,
      },
      project: { id: 7, name: "Order book", tenantId: 5 },
      outcome: "passed" as const,
    };

    await notify(event);
    await notify(event);

    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("bob@bakery.test");
    expect(sent[0].subject).toBe("Order book is ready");
    expect(sent[0].text).toContain("Ada's bakery");
    expect(sent[0].text).toContain("https://schmeide.app/projects/7");
  });

  it("honors changeFinished default-off and sends when opted in", async () => {
    const { store } = createMemoryEmailStore({
      users: { [owner.userId]: owner, [editor.userId]: editor },
      preferences: { [editor.userId]: { changeFinished: true } },
    });
    const { sender, sent } = createMemorySender();
    const notify = createBuildEmailNotifier({ store, sender }, "https://schmeide.app");

    await notify({
      build: { id: 201, kind: "change", request: "Add due dates", byUserId: owner.userId },
      project: { id: 7, name: "Order book", tenantId: 5 },
      outcome: "passed",
    });
    expect(sent).toHaveLength(0);

    await notify({
      build: {
        id: 202,
        kind: "change",
        request: "  Add   due dates \n to invoices ",
        byUserId: editor.userId,
      },
      project: { id: 7, name: "Order book", tenantId: 5 },
      outcome: "passed",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("bob@bakery.test");
    expect(sent[0].subject).toBe("Your change to Order book is finished");
    expect(sent[0].text).toContain("Add due dates");
    expect(sent[0].text).toContain("https://schmeide.app/projects/7");
  });

  it("sends buildFailed on failed builds, skips canceled builds and non-build kinds", async () => {
    const { store } = createMemoryEmailStore({
      ownersByTenant: { 5: [owner] },
    });
    const { sender, sent } = createMemorySender();
    const notify = createBuildEmailNotifier({ store, sender }, "https://schmeide.app");

    await notify({
      build: { id: 301, kind: "change", request: "Add export", byUserId: null },
      project: { id: 7, name: "Order book", tenantId: 5 },
      outcome: "failed",
      error: "Checks still failing:\nAssertion failed at line 42",
    });
    await notify({
      build: { id: 302, kind: "change", request: "Canceled", byUserId: null },
      project: { id: 7, name: "Order book", tenantId: 5 },
      outcome: "canceled",
    });
    await notify({
      build: { id: 303, kind: "promote", request: "", byUserId: null },
      project: { id: 7, name: "Order book", tenantId: 5 },
      outcome: "passed",
    });

    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("ada@bakery.test");
    expect(sent[0].subject).toBe("The build for Order book failed");
    expect(sent[0].text).toContain("Checks still failing:");
    expect(sent[0].text).toContain("https://schmeide.app/projects/7/changes");
  });

  it("logs delivery errors without throwing out of build completion", async () => {
    const { store } = createMemoryEmailStore({
      ownersByTenant: { 5: [owner, editor] },
    });
    const onError = vi.fn();
    let calls = 0;
    const flakySender: MailSender = {
      send: async () => {
        calls += 1;
        if (calls === 1) throw new Error("ACS timeout");
      },
    };
    const notify = createBuildEmailNotifier(
      { store, sender: flakySender },
      "https://schmeide.app",
      onError
    );

    await expect(
      notify({
        build: { id: 401, kind: "initial", request: "Spec", byUserId: null },
        project: { id: 7, name: "Order book", tenantId: 5 },
        outcome: "passed",
      })
    ).resolves.toBeUndefined();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(calls).toBe(2);
  });

  it("summarizes multi-line and long text cleanly for email copy", () => {
    expect(summarizeEmailText("  First line  \nSecond line", 100)).toBe("First line");
    expect(summarizeEmailText("a".repeat(30), 10)).toBe("aaaaaaa...");
  });
});
