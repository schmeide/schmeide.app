// Platform emails (#88): one sender interface (dev folder sink or Azure Communication Services),
// templates rendered from data/emails.ts via utils/emails.ts, per-person notification settings,
// always-sent enforcement, and eventKey idempotency.
import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  emailTemplates,
  type EmailGroupId,
  type EmailId,
  type EmailParams,
} from "../../../data/emails.ts";
import { emailIds, renderEmail, type RenderedEmail } from "../../../utils/emails.ts";
import type { Db } from "../db/client.ts";
import {
  emailPreferences,
  memberships,
  sentEmails,
  tenants,
  users,
  type Build,
  type Project,
} from "../db/schema.ts";
import { BadInputError } from "./errors.ts";

export type MailMessage = {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
};

export type MailSender = {
  readonly send: (message: MailMessage) => Promise<void>;
};

export type FolderMailRecord = {
  readonly id: string;
  readonly sentAt: string;
  readonly to: string;
  readonly subject: string;
  readonly textFile: string;
  readonly htmlFile: string;
};

const safeFileStamp = (date: Date): string => date.toISOString().replace(/[:.]/g, "-");

// Development mail sink: writes each sent email as JSON metadata plus .txt and .html files
// under $SCHMEIDE_DATA_DIR/emails instead of sending over the network.
export const createFolderMailSender = (
  dir: string,
  options?: { readonly now?: () => Date; readonly id?: () => string }
): MailSender => {
  const now = options?.now ?? (() => new Date());
  const nextId = options?.id ?? randomUUID;
  return {
    send: async (message) => {
      await mkdir(dir, { recursive: true });
      const sentAt = now();
      const stem = `${safeFileStamp(sentAt)}-${nextId()}`;
      const textFile = `${stem}.txt`;
      const htmlFile = `${stem}.html`;
      const record: FolderMailRecord = {
        id: stem,
        sentAt: sentAt.toISOString(),
        to: message.to,
        subject: message.subject,
        textFile,
        htmlFile,
      };
      await Promise.all([
        writeFile(join(dir, textFile), message.text, "utf8"),
        writeFile(join(dir, htmlFile), message.html, "utf8"),
        writeFile(join(dir, `${stem}.json`), `${JSON.stringify(record, null, 2)}\n`, "utf8"),
      ]);
    },
  };
};

export const DEFAULT_ACS_API_VERSION = "2023-03-31";

export type AcsConnection = {
  readonly endpoint: string;
  readonly accessKey: string;
};

export const parseAcsConnectionString = (connectionString: string): AcsConnection => {
  const trimmed = connectionString.trim();
  if (!trimmed) {
    throw new Error("ACS connection string (SCHMEIDE_ACS_CONNECTION_STRING) is empty.");
  }
  const parts = new Map<string, string>();
  for (const segment of trimmed.split(";")) {
    const piece = segment.trim();
    if (!piece) continue;
    const eqIndex = piece.indexOf("=");
    if (eqIndex <= 0) {
      throw new Error(
        "SCHMEIDE_ACS_CONNECTION_STRING must contain semicolon-separated key=value pairs."
      );
    }
    const key = piece.slice(0, eqIndex).trim().toLowerCase();
    const value = piece.slice(eqIndex + 1).trim();
    parts.set(key, value);
  }
  const rawEndpoint = parts.get("endpoint");
  if (!rawEndpoint) {
    throw new Error("SCHMEIDE_ACS_CONNECTION_STRING is missing endpoint=...");
  }
  const parsedUrl = new URL(rawEndpoint);
  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    throw new Error(
      `Unsupported ACS endpoint protocol: ${parsedUrl.protocol}. Use https:// (or http:// in tests).`
    );
  }
  const accessKey = parts.get("accesskey");
  if (!accessKey) {
    throw new Error("SCHMEIDE_ACS_CONNECTION_STRING is missing accesskey=...");
  }
  return {
    endpoint: rawEndpoint.replace(/\/+$/, ""),
    accessKey,
  };
};

// Signs an Azure Communication Services REST API request using HMAC-SHA256.
export const signAcsRequest = (input: {
  readonly method: string;
  readonly url: string;
  readonly body: string;
  readonly accessKey: string;
  readonly now?: Date;
}): Readonly<Record<string, string>> => {
  const parsed = new URL(input.url);
  const date = (input.now ?? new Date()).toUTCString();
  const contentHash = createHash("sha256").update(input.body, "utf8").digest("base64");
  const pathAndQuery = `${parsed.pathname}${parsed.search}`;
  const stringToSign = `${input.method.toUpperCase()}\n${pathAndQuery}\n${date};${parsed.host};${contentHash}`;
  const signature = createHmac("sha256", Buffer.from(input.accessKey, "base64"))
    .update(stringToSign, "utf8")
    .digest("base64");
  return {
    "x-ms-date": date,
    "x-ms-content-sha256": contentHash,
    authorization: `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${signature}`,
  };
};

export type AcsMailConfig = {
  readonly connectionString: string;
  readonly from: string;
  readonly apiVersion?: string;
};

// Azure Communication Services Email REST transport (zero extra runtime dependencies).
export const createAcsMailSender = (
  config: AcsMailConfig,
  options?: { readonly fetch?: typeof fetch; readonly now?: () => Date }
): MailSender => {
  const { endpoint, accessKey } = parseAcsConnectionString(config.connectionString);
  const from = config.from.trim();
  if (!from) {
    throw new Error("SCHMEIDE_EMAIL_FROM must be set when using Azure Communication Services.");
  }
  const apiVersion = config.apiVersion?.trim() || DEFAULT_ACS_API_VERSION;
  const fetchImpl = options?.fetch ?? fetch;
  const now = options?.now ?? (() => new Date());
  const url = `${endpoint}/emails:send?api-version=${encodeURIComponent(apiVersion)}`;

  return {
    send: async (message) => {
      const body = JSON.stringify({
        senderAddress: from,
        content: {
          subject: message.subject,
          plainText: message.text,
          html: message.html,
        },
        recipients: {
          to: [{ address: message.to }],
        },
      });
      const authHeaders = signAcsRequest({
        method: "POST",
        url,
        body,
        accessKey,
        now: now(),
      });
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...authHeaders,
        },
        body,
      });
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 500);
        throw new Error(
          `Azure Communication Services email send failed (${response.status}): ${detail || response.statusText}`
        );
      }
    },
  };
};

export type EmailTransportConfig =
  | { readonly mode: "folder"; readonly dir: string }
  | {
      readonly mode: "acs";
      readonly connectionString: string;
      readonly from: string;
      readonly apiVersion?: string;
    };

export const emailConfigFromEnv = (
  env: Readonly<Record<string, string | undefined>>,
  dataDir: string
): EmailTransportConfig => {
  const rawMode = env.SCHMEIDE_EMAIL_MODE?.trim().toLowerCase();
  const connectionString = env.SCHMEIDE_ACS_CONNECTION_STRING?.trim() ?? "";
  const from = env.SCHMEIDE_EMAIL_FROM?.trim() ?? "";
  const apiVersion = env.SCHMEIDE_ACS_API_VERSION?.trim() || undefined;

  const mode = rawMode || (connectionString ? "acs" : "folder");
  if (mode === "folder") {
    return { mode: "folder", dir: join(dataDir, "emails") };
  }
  if (mode === "acs") {
    if (!connectionString) {
      throw new Error("SCHMEIDE_ACS_CONNECTION_STRING must be set when SCHMEIDE_EMAIL_MODE=acs.");
    }
    parseAcsConnectionString(connectionString);
    if (!from) {
      throw new Error(
        "SCHMEIDE_EMAIL_FROM must be set when sending email through Azure Communication Services."
      );
    }
    return { mode: "acs", connectionString, from, apiVersion };
  }
  throw new Error(`Invalid SCHMEIDE_EMAIL_MODE "${rawMode}". Use "folder" or "acs".`);
};

export const createMailSender = (config: EmailTransportConfig): MailSender =>
  config.mode === "folder" ? createFolderMailSender(config.dir) : createAcsMailSender(config);

export const describeEmailTransport = (config: EmailTransportConfig): string =>
  config.mode === "folder"
    ? `folder (${config.dir})`
    : `Azure Communication Services (from ${config.from})`;

// Optional vs always-sent email policy derived directly from data/emails.ts.
export const OPTIONAL_EMAIL_IDS: readonly EmailId[] = emailIds.filter(
  (id) => emailTemplates[id].delivery.kind === "optional"
);

const OPTIONAL_EMAIL_ID_SET: ReadonlySet<string> = new Set(OPTIONAL_EMAIL_IDS);

export const isOptionalEmail = (id: EmailId): boolean =>
  emailTemplates[id].delivery.kind === "optional";

export const isAlwaysSentEmail = (id: EmailId): boolean =>
  emailTemplates[id].delivery.kind === "always";

export type EmailPreferenceOverrides = Readonly<Record<string, boolean>>;

export type EmailPreferenceItem = {
  readonly id: EmailId;
  readonly group: EmailGroupId;
  readonly name: string;
  readonly enabled: boolean;
  readonly defaultEnabled: boolean;
};

export const shouldSendEmail = (id: EmailId, overrides: EmailPreferenceOverrides = {}): boolean => {
  const { delivery } = emailTemplates[id];
  if (delivery.kind === "always") return true;
  return overrides[id] ?? delivery.defaultEnabled;
};

export const resolveEmailPreferences = (
  overrides: EmailPreferenceOverrides = {}
): readonly EmailPreferenceItem[] =>
  OPTIONAL_EMAIL_IDS.map((id) => {
    const template = emailTemplates[id];
    const defaultEnabled =
      template.delivery.kind === "optional" ? template.delivery.defaultEnabled : true;
    return {
      id,
      group: template.group,
      name: template.name,
      enabled: overrides[id] ?? defaultEnabled,
      defaultEnabled,
    };
  });

export const setEmailPreferencesSchema = z.object({
  preferences: z
    .record(z.string(), z.boolean())
    .refine((record) => Object.keys(record).every((key) => OPTIONAL_EMAIL_ID_SET.has(key)), {
      message: "Only optional email notifications can be changed.",
    }),
});

export type SetEmailPreferencesInput = z.infer<typeof setEmailPreferencesSchema>;

export type EmailRecipient = {
  readonly userId: string;
  readonly email: string;
  readonly name: string;
};

export type EmailStore = {
  readonly getPreferences: (userId: string) => Promise<EmailPreferenceOverrides>;
  readonly savePreferences: (
    userId: string,
    preferences: EmailPreferenceOverrides
  ) => Promise<void>;
  readonly claimEventKey: (entry: {
    readonly eventKey: string;
    readonly emailId: EmailId;
    readonly recipient: string;
    readonly userId: string | null;
  }) => Promise<boolean>;
  readonly releaseEventKey: (eventKey: string) => Promise<void>;
  readonly findUserById: (userId: string) => Promise<EmailRecipient | null>;
  readonly findBusinessOwners: (tenantId: number) => Promise<readonly EmailRecipient[]>;
  readonly findTenantName: (tenantId: number) => Promise<string | null>;
};

export const createDbEmailStore = (db: Db): EmailStore => ({
  getPreferences: async (userId) => {
    const [row] = await db
      .select({ preferences: emailPreferences.preferences })
      .from(emailPreferences)
      .where(eq(emailPreferences.userId, userId));
    return row?.preferences ?? {};
  },
  savePreferences: async (userId, preferences) => {
    await db
      .insert(emailPreferences)
      .values({ userId, preferences })
      .onConflictDoUpdate({
        target: emailPreferences.userId,
        set: { preferences, updatedAt: new Date() },
      });
  },
  claimEventKey: async ({ eventKey, emailId, recipient, userId }) => {
    const inserted = await db
      .insert(sentEmails)
      .values({ eventKey, emailId, recipient, userId })
      .onConflictDoNothing({ target: sentEmails.eventKey })
      .returning({ id: sentEmails.id });
    return inserted.length > 0;
  },
  releaseEventKey: async (eventKey) => {
    await db.delete(sentEmails).where(eq(sentEmails.eventKey, eventKey));
  },
  findUserById: async (userId) => {
    const [row] = await db
      .select({ userId: users.id, email: users.email, name: users.name })
      .from(users)
      .where(eq(users.id, userId));
    return row ?? null;
  },
  findBusinessOwners: async (tenantId) =>
    db
      .select({ userId: users.id, email: users.email, name: users.name })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.role, "owner")))
      .orderBy(asc(memberships.createdAt), asc(users.email)),
  findTenantName: async (tenantId) => {
    const [row] = await db
      .select({ name: tenants.name })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    return row?.name ?? null;
  },
});

const sanitizeOptionalOverrides = (
  overrides: EmailPreferenceOverrides
): Readonly<Record<string, boolean>> =>
  Object.fromEntries(Object.entries(overrides).filter(([key]) => OPTIONAL_EMAIL_ID_SET.has(key)));

export const getEmailPreferences = async (
  store: Pick<EmailStore, "getPreferences">,
  userId: string
): Promise<{ readonly preferences: readonly EmailPreferenceItem[] }> => ({
  preferences: resolveEmailPreferences(await store.getPreferences(userId)),
});

export const setEmailPreferences = async (
  store: Pick<EmailStore, "getPreferences" | "savePreferences">,
  userId: string,
  input: SetEmailPreferencesInput
): Promise<{ readonly preferences: readonly EmailPreferenceItem[] }> => {
  const parsed = setEmailPreferencesSchema.safeParse(input);
  if (!parsed.success) {
    throw new BadInputError(
      parsed.error.issues[0]?.message ?? "Only optional email notifications can be changed."
    );
  }
  const current = sanitizeOptionalOverrides(await store.getPreferences(userId));
  const merged = { ...current, ...sanitizeOptionalOverrides(parsed.data.preferences) };
  await store.savePreferences(userId, merged);
  return { preferences: resolveEmailPreferences(merged) };
};

export type SendPlatformEmailInput<K extends EmailId> = {
  readonly eventKey: string;
  readonly emailId: K;
  readonly to: string;
  readonly userId?: string | null;
  readonly params: EmailParams<K>;
};

export type SendPlatformEmailResult =
  | { readonly status: "sent"; readonly rendered: RenderedEmail }
  | { readonly status: "skipped"; readonly reason: "disabled" }
  | { readonly status: "duplicate" };

export type SendPlatformEmailDeps = {
  readonly store: Pick<EmailStore, "getPreferences" | "claimEventKey" | "releaseEventKey">;
  readonly sender: MailSender;
};

// Renders a platform email from data/emails.ts, enforces notification preferences (ignoring them
// for always-sent emails), claims the eventKey for idempotency, and sends via the configured sink.
export const sendPlatformEmail = async <K extends EmailId>(
  deps: SendPlatformEmailDeps,
  input: SendPlatformEmailInput<K>
): Promise<SendPlatformEmailResult> => {
  const eventKey = input.eventKey.trim();
  const to = input.to.trim();
  if (!eventKey) throw new BadInputError("eventKey must not be empty.");
  if (!to) throw new BadInputError("Recipient email address must not be empty.");

  if (isOptionalEmail(input.emailId)) {
    const overrides = input.userId ? await deps.store.getPreferences(input.userId) : {};
    if (!shouldSendEmail(input.emailId, overrides)) {
      return { status: "skipped", reason: "disabled" };
    }
  }

  const rendered = renderEmail(input.emailId, input.params);
  const claimed = await deps.store.claimEventKey({
    eventKey,
    emailId: input.emailId,
    recipient: to,
    userId: input.userId ?? null,
  });
  if (!claimed) {
    return { status: "duplicate" };
  }

  try {
    await deps.sender.send({
      to,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
    });
  } catch (error) {
    await deps.store.releaseEventKey(eventKey).catch(() => undefined);
    throw error;
  }

  return { status: "sent", rendered };
};

// Build emails go to the person who asked, falling back to business owners when unavailable.
export const resolveBuildRecipients = async (
  store: Pick<EmailStore, "findUserById" | "findBusinessOwners">,
  input: { readonly byUserId: string | null; readonly tenantId: number }
): Promise<readonly EmailRecipient[]> => {
  if (input.byUserId) {
    const requester = await store.findUserById(input.byUserId);
    if (requester) return [requester];
  }
  return store.findBusinessOwners(input.tenantId);
};

// Billing emails go to every owner of the business.
export const resolveBillingRecipients = (
  store: Pick<EmailStore, "findBusinessOwners">,
  tenantId: number
): Promise<readonly EmailRecipient[]> => store.findBusinessOwners(tenantId);

export const summarizeEmailText = (text: string, maxLength: number): string => {
  const firstLine =
    text
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .find((line) => line.length > 0) ?? "";
  if (firstLine.length <= maxLength) return firstLine;
  return `${firstLine.slice(0, Math.max(0, maxLength - 3))}...`;
};

export type BuildNotificationInput = {
  readonly build: Pick<Build, "id" | "kind" | "request" | "byUserId">;
  readonly project: Pick<Project, "id" | "name" | "tenantId">;
  readonly outcome: "passed" | "failed" | "canceled";
  readonly error?: string;
};

export type BuildEmailNotifier = (input: BuildNotificationInput) => Promise<void>;

export const createBuildEmailNotifier = (
  deps: { readonly store: EmailStore; readonly sender: MailSender },
  publicUrl: string,
  onError: (
    error: unknown,
    context: { readonly buildId: number; readonly recipient: string }
  ) => void = (error, context) => {
    console.error(
      `Failed to send build email for build ${context.buildId} to ${context.recipient}:`,
      error
    );
  }
): BuildEmailNotifier => {
  const baseUrl = publicUrl.replace(/\/+$/, "");

  return async ({ build, project, outcome, error }) => {
    if (outcome === "canceled") return;
    if (build.kind !== "initial" && build.kind !== "change" && build.kind !== "template") return;

    const recipients = await resolveBuildRecipients(deps.store, {
      byUserId: build.byUserId,
      tenantId: project.tenantId,
    });
    if (recipients.length === 0) return;

    if (outcome === "failed") {
      const reason = summarizeEmailText(error ?? "", 300) || "The build did not finish.";
      const projectUrl = `${baseUrl}/projects/${project.id}/changes`;
      for (const recipient of recipients) {
        await sendPlatformEmail(deps, {
          eventKey: `build:${build.id}:failed:${recipient.userId}`,
          emailId: "buildFailed",
          to: recipient.email,
          userId: recipient.userId,
          params: { appName: project.name, reason, projectUrl },
        }).catch((cause: unknown) =>
          onError(cause, { buildId: build.id, recipient: recipient.email })
        );
      }
      return;
    }

    if (build.kind === "initial") {
      const tenantName = (await deps.store.findTenantName(project.tenantId))?.trim();
      const businessName = tenantName || project.name;
      const appUrl = `${baseUrl}/projects/${project.id}`;
      for (const recipient of recipients) {
        await sendPlatformEmail(deps, {
          eventKey: `build:${build.id}:appReady:${recipient.userId}`,
          emailId: "appReady",
          to: recipient.email,
          userId: recipient.userId,
          params: { appName: project.name, businessName, appUrl },
        }).catch((cause: unknown) =>
          onError(cause, { buildId: build.id, recipient: recipient.email })
        );
      }
      return;
    }

    const requestSummary = summarizeEmailText(build.request, 200) || "Your requested change";
    const projectUrl = `${baseUrl}/projects/${project.id}`;
    for (const recipient of recipients) {
      await sendPlatformEmail(deps, {
        eventKey: `build:${build.id}:changeFinished:${recipient.userId}`,
        emailId: "changeFinished",
        to: recipient.email,
        userId: recipient.userId,
        params: { appName: project.name, requestSummary, projectUrl },
      }).catch((cause: unknown) =>
        onError(cause, { buildId: build.id, recipient: recipient.email })
      );
    }
  };
};

export const createPlatformEmailService = (db: Db, sender: MailSender) => {
  const store = createDbEmailStore(db);
  return {
    store,
    sender,
    send: <K extends EmailId>(input: SendPlatformEmailInput<K>) =>
      sendPlatformEmail({ store, sender }, input),
    getPreferences: (userId: string) => getEmailPreferences(store, userId),
    setPreferences: (userId: string, input: SetEmailPreferencesInput) =>
      setEmailPreferences(store, userId, input),
    buildRecipients: (input: { readonly byUserId: string | null; readonly tenantId: number }) =>
      resolveBuildRecipients(store, input),
    billingRecipients: (tenantId: number) => resolveBillingRecipients(store, tenantId),
    notifyBuild: (publicUrl: string) => createBuildEmailNotifier({ store, sender }, publicUrl),
  } as const;
};

export type PlatformEmailService = ReturnType<typeof createPlatformEmailService>;
