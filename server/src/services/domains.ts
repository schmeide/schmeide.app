// Custom domains for built apps (#87): hostname validation, DNS provider detection,
// ownership verification via TXT + CNAME, periodic re-verification, anti-hijacking,
// and an unsigned shareable setup-steps view that reveals only DNS instructions.
import { randomBytes } from "node:crypto";
import { resolve4, resolveCname, resolveNs, resolveTxt } from "node:dns/promises";
import { isIP } from "node:net";
import { ScheduleAlreadyRunning } from "@temporalio/client";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import {
  memberships,
  projectDomains,
  projects,
  users,
  type Project,
  type ProjectDomainRow,
} from "../db/schema.ts";
import { utcDay } from "./activity.ts";
import type { EmailRecipient, PlatformEmailService } from "./email.ts";
import { BadInputError, ConflictError, NotFoundError } from "./errors.ts";

export const DOMAIN_STATES = [
  "waiting_records",
  "records_wrong",
  "securing",
  "connected",
  "stopped_working",
] as const;
export type DomainState = (typeof DOMAIN_STATES)[number];

export const DNS_PROVIDERS = [
  "cloudflare",
  "godaddy",
  "namecheap",
  "route53",
  "squarespace",
  "porkbun",
  "digitalocean",
  "generic",
] as const;
export type DnsProvider = (typeof DNS_PROVIDERS)[number];

export type FoundDnsRecords = {
  readonly txtValues: readonly string[];
  readonly cnameValues: readonly string[];
  readonly aValues: readonly string[];
};

export type DnsRecordSpec = {
  readonly type: "TXT" | "CNAME";
  readonly host: string;
  readonly value: string;
};

export type DnsResolver = {
  readonly resolveTxt: (hostname: string) => Promise<readonly string[]>;
  readonly resolveCname: (hostname: string) => Promise<readonly string[]>;
  readonly resolveNs: (hostname: string) => Promise<readonly string[]>;
  readonly resolve4: (hostname: string) => Promise<readonly string[]>;
};

export type DomainServiceDeps = {
  readonly dns?: DnsResolver;
  readonly appsDomain?: string;
  readonly email?: Pick<PlatformEmailService, "send">;
  readonly publicUrl?: string;
  readonly isCertReady?: (input: {
    readonly projectId: number;
    readonly domain: string;
  }) => Promise<boolean>;
  readonly now?: () => Date;
};

export type ProjectDomainInfo = {
  readonly id: number;
  readonly projectId: number;
  readonly domain: string;
  readonly state: DomainState;
  readonly provider: DnsProvider;
  readonly cnameTarget: string;
  readonly expectedRecords: readonly DnsRecordSpec[];
  readonly foundRecords: FoundDnsRecords;
  readonly shareToken: string;
  readonly lastError: string | null;
  readonly lastCheckedAt: Date | null;
  readonly connectedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type SharedDomainSteps = {
  readonly domain: string;
  readonly provider: DnsProvider;
  readonly state: DomainState;
  readonly expectedRecords: readonly DnsRecordSpec[];
  readonly foundRecords: FoundDnsRecords;
  readonly lastCheckedAt: Date | null;
};

export const DEFAULT_APPS_DOMAIN = "apps.schmeide.app";
const DEFAULT_PUBLIC_URL = "https://schmeide.app";
export const CUSTOM_DOMAINS_SCHEDULE_ID = "schmeide-check-custom-domains";

const ACTIVE_DOMAIN_STATES: readonly DomainState[] = ["securing", "connected"];
const RECHECK_DOMAIN_STATES: readonly DomainState[] = ["waiting_records", "securing", "connected"];

export const EMPTY_FOUND_RECORDS: FoundDnsRecords = {
  txtValues: [],
  cnameValues: [],
  aValues: [],
};

// Common two-label public suffixes so apex detection and NS lookup handle e.g. mybakery.co.uk.
const TWO_PART_SUFFIXES: ReadonlySet<string> = new Set([
  "ac.uk",
  "co.il",
  "co.in",
  "co.jp",
  "co.nz",
  "co.uk",
  "co.za",
  "com.ar",
  "com.au",
  "com.br",
  "com.co",
  "com.mx",
  "com.sg",
  "com.tr",
  "gov.uk",
  "net.au",
  "org.au",
  "org.uk",
]);

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;

const suffixLabelCount = (labels: readonly string[]): number => {
  if (labels.length >= 2) {
    const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
    if (TWO_PART_SUFFIXES.has(lastTwo)) return 2;
  }
  return 1;
};

// Extracts the registrable apex domain (e.g. orders.mybakery.co.uk -> mybakery.co.uk) for NS lookup.
export const apexOf = (domain: string): string => {
  const clean = domain.trim().toLowerCase().replace(/\.+$/, "");
  const labels = clean.split(".").filter(Boolean);
  const keep = suffixLabelCount(labels) + 1;
  if (labels.length <= keep) return labels.join(".");
  return labels.slice(-keep).join(".");
};

// Normalizes and validates a customer-supplied custom domain.
// Sub-addresses (e.g. app.mybakery.com) are required so CNAME routing works across every DNS host.
export const normalizeDomain = (raw: string): string => {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new BadInputError("Enter a domain address, such as app.yourbusiness.com.");
  }

  const withoutScheme = trimmed.replace(/^https?:\/\//i, "");
  const withoutPath = withoutScheme.split(/[/?#]/, 1)[0] ?? "";
  const host = withoutPath.replace(/\.+$/, "").toLowerCase();

  if (!host || host.length > 253) {
    throw new BadInputError("Enter a valid domain address, such as app.yourbusiness.com.");
  }

  if (host.includes(":") || host.startsWith("[") || host.endsWith("]") || isIP(host) !== 0) {
    throw new BadInputError("Enter a domain name rather than an IP address or port.");
  }

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "local" ||
    host.endsWith(".local")
  ) {
    throw new BadInputError("Enter a public domain name you own.");
  }

  if (
    host === "schmeide.app" ||
    host.endsWith(".schmeide.app") ||
    host === "schmeide.com" ||
    host.endsWith(".schmeide.com")
  ) {
    throw new BadInputError("Use a domain you own rather than a Schmeide address.");
  }

  const labels = host.split(".");
  if (labels.some((label) => !LABEL_RE.test(label))) {
    throw new BadInputError(
      "That does not look like a valid domain address. Use letters, numbers, hyphens, and dots."
    );
  }

  const tld = labels[labels.length - 1] ?? "";
  if (!TLD_RE.test(tld)) {
    throw new BadInputError("Enter a valid domain address, such as app.yourbusiness.com.");
  }

  const minApexLabels = suffixLabelCount(labels) + 1;
  if (labels.length < minApexLabels) {
    throw new BadInputError("Enter a full domain address, such as app.yourbusiness.com.");
  }

  if (labels.length === minApexLabels) {
    throw new BadInputError(
      `Use a sub-address such as app.${host} instead of the root domain ${host}.`
    );
  }

  return host;
};

// Detects the customer's DNS provider from authoritative nameservers so setup steps can be tailored.
export const detectDnsProvider = (nsRecords: readonly string[]): DnsProvider => {
  const normalized = nsRecords.map((ns) => ns.trim().toLowerCase().replace(/\.+$/, ""));
  for (const ns of normalized) {
    if (ns.endsWith(".ns.cloudflare.com") || ns.endsWith(".cloudflare.com")) return "cloudflare";
    if (ns.endsWith(".domaincontrol.com")) return "godaddy";
    if (ns.endsWith(".registrar-servers.com") || ns.endsWith(".namecheaphosting.com")) {
      return "namecheap";
    }
    if (/\.awsdns-\d+\.[a-z.]+$/.test(ns)) return "route53";
    if (ns.endsWith(".googledomains.com") || ns.endsWith(".squarespacedns.com")) {
      return "squarespace";
    }
    if (ns.endsWith(".porkbun.com")) return "porkbun";
    if (ns.endsWith(".digitalocean.com")) return "digitalocean";
  }
  return "generic";
};

export const expectedDnsRecords = (
  domain: string,
  verificationToken: string,
  cnameTarget: string
): readonly [DnsRecordSpec, DnsRecordSpec] => [
  {
    type: "TXT",
    host: `_schmeide.${domain}`,
    value: `schmeide-verify=${verificationToken}`,
  },
  {
    type: "CNAME",
    host: domain,
    value: cnameTarget,
  },
];

const normalizeHostValue = (value: string): string =>
  value.trim().toLowerCase().replace(/\.+$/, "");

export const evaluateDnsCheck = (input: {
  readonly expected: readonly DnsRecordSpec[];
  readonly found: FoundDnsRecords;
  readonly previousState: DomainState;
  readonly certReady?: boolean;
}): { readonly state: DomainState; readonly lastError: string | null } => {
  const expectedTxtRecord = input.expected.find((record) => record.type === "TXT");
  const expectedCnameRecord = input.expected.find((record) => record.type === "CNAME");
  const expectedTxt = expectedTxtRecord?.value.trim() ?? "";
  const expectedCname = normalizeHostValue(expectedCnameRecord?.value ?? "");
  const domain = expectedCnameRecord?.host ?? "";

  const txtValues = input.found.txtValues.map((value) => value.trim()).filter(Boolean);
  const cnameValues = input.found.cnameValues.map(normalizeHostValue).filter(Boolean);
  const aValues = input.found.aValues.map((value) => value.trim()).filter(Boolean);

  const txtMatches = expectedTxt.length > 0 && txtValues.includes(expectedTxt);
  const cnameMatches = expectedCname.length > 0 && cnameValues.includes(expectedCname);

  if (txtMatches && cnameMatches) {
    if (input.certReady === true) return { state: "connected", lastError: null };
    if (input.certReady === false) return { state: "securing", lastError: null };
    return input.previousState === "securing" || input.previousState === "connected"
      ? { state: "connected", lastError: null }
      : { state: "securing", lastError: null };
  }

  const wasConnected = input.previousState === "connected";
  const hasAnyRecord = txtValues.length > 0 || cnameValues.length > 0 || aValues.length > 0;

  if (!hasAnyRecord) {
    return wasConnected
      ? {
          state: "stopped_working",
          lastError: `The DNS records for ${domain} are missing. Restore them at your domain provider so visitors can reach your app.`,
        }
      : { state: "waiting_records", lastError: null };
  }

  const wrongProblems: string[] = [];
  if (!txtMatches && txtValues.length > 0) {
    wrongProblems.push(
      `Found a TXT record for _schmeide.${domain}, but its value does not match the verification token.`
    );
  }
  if (!cnameMatches && cnameValues.length > 0) {
    wrongProblems.push(
      `The CNAME record for ${domain} points to ${cnameValues.join(", ")} instead of ${expectedCname}.`
    );
  }
  if (!cnameMatches && aValues.length > 0) {
    wrongProblems.push(
      `Found an A record (${aValues.join(", ")}) on ${domain}. Remove the A record and add a CNAME pointing to ${expectedCname}.`
    );
  }

  if (wrongProblems.length > 0) {
    return {
      state: wasConnected ? "stopped_working" : "records_wrong",
      lastError: wrongProblems.join(" "),
    };
  }

  // Exactly one expected record matches and the other has not appeared yet.
  if (wasConnected) {
    const missingMessage = !cnameMatches
      ? `The CNAME record for ${domain} is missing, so visitors cannot reach your app.`
      : `The TXT ownership record for _schmeide.${domain} is missing.`;
    return { state: "stopped_working", lastError: missingMessage };
  }

  const waitingMessage = txtMatches
    ? `Your TXT ownership record is verified. Waiting for the CNAME record pointing to ${expectedCname}.`
    : `Your CNAME record is in place. Waiting for the TXT ownership record on _schmeide.${domain}.`;
  return { state: "waiting_records", lastError: waitingMessage };
};

const isMissingDnsError = (error: unknown): boolean => {
  const code = (error as { readonly code?: string } | null)?.code;
  return code === "ENODATA" || code === "ENOTFOUND" || code === "NODATA" || code === "NXDOMAIN";
};

export const createNodeDnsResolver = (): DnsResolver => ({
  resolveTxt: async (hostname) => {
    try {
      const records = await resolveTxt(hostname);
      return records.map((chunks) => chunks.join(""));
    } catch (error) {
      if (isMissingDnsError(error)) return [];
      throw error;
    }
  },
  resolveCname: async (hostname) => {
    try {
      return await resolveCname(hostname);
    } catch (error) {
      if (isMissingDnsError(error)) return [];
      throw error;
    }
  },
  resolveNs: async (hostname) => {
    try {
      return await resolveNs(hostname);
    } catch (error) {
      if (isMissingDnsError(error)) return [];
      throw error;
    }
  },
  resolve4: async (hostname) => {
    try {
      return await resolve4(hostname);
    } catch (error) {
      if (isMissingDnsError(error)) return [];
      throw error;
    }
  },
});

const safeResolve = async (
  lookup: () => Promise<readonly string[]>
): Promise<readonly string[]> => {
  try {
    return await lookup();
  } catch (error) {
    if (isMissingDnsError(error)) return [];
    return [];
  }
};

const normalizeFoundRecords = (raw: FoundDnsRecords | null | undefined): FoundDnsRecords => ({
  txtValues: Array.isArray(raw?.txtValues) ? raw.txtValues : [],
  cnameValues: Array.isArray(raw?.cnameValues) ? raw.cnameValues : [],
  aValues: Array.isArray(raw?.aValues) ? raw.aValues : [],
});

const toProjectDomainInfo = (row: ProjectDomainRow): ProjectDomainInfo => ({
  id: row.id,
  projectId: row.projectId,
  domain: row.domain,
  state: row.state,
  provider: row.provider,
  cnameTarget: row.cnameTarget,
  expectedRecords: expectedDnsRecords(row.domain, row.verificationToken, row.cnameTarget),
  foundRecords: normalizeFoundRecords(row.foundRecords),
  shareToken: row.shareToken,
  lastError: row.lastError,
  lastCheckedAt: row.lastCheckedAt,
  connectedAt: row.connectedAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export const deriveCnameTarget = (
  project: Pick<Project, "slug" | "host" | "previewUrl">,
  appsDomain?: string
): string => {
  const configuredDomain = appsDomain?.trim().toLowerCase().replace(/\.+$/, "");
  if (project.host && configuredDomain) {
    return `${project.host.toLowerCase()}.${configuredDomain}`;
  }
  if (project.previewUrl) {
    try {
      const parsed = new URL(project.previewUrl);
      const hostname = parsed.hostname.toLowerCase();
      if (hostname && hostname !== "localhost" && isIP(hostname) === 0) {
        return hostname;
      }
    } catch {
      // Ignore unparseable previewUrl and fall through to default.
    }
  }
  const baseDomain = configuredDomain || DEFAULT_APPS_DOMAIN;
  return `${(project.host ?? project.slug).toLowerCase()}.${baseDomain}`;
};

const assertDomainNotClaimedElsewhere = async (
  db: Db,
  domain: string,
  excludeProjectId: number
): Promise<void> => {
  const [claimed] = await db
    .select({ id: projectDomains.id })
    .from(projectDomains)
    .where(
      and(
        eq(projectDomains.domain, domain),
        ne(projectDomains.projectId, excludeProjectId),
        inArray(projectDomains.state, [...ACTIVE_DOMAIN_STATES])
      )
    )
    .limit(1);
  if (claimed) {
    throw new ConflictError("That address is already connected to another app.");
  }
};

const findProjectRow = async (
  db: Db,
  projectId: number
): Promise<Pick<Project, "id" | "tenantId" | "name" | "slug" | "host" | "previewUrl">> => {
  const [project] = await db
    .select({
      id: projects.id,
      tenantId: projects.tenantId,
      name: projects.name,
      slug: projects.slug,
      host: projects.host,
      previewUrl: projects.previewUrl,
    })
    .from(projects)
    .where(eq(projects.id, projectId));
  if (!project) throw new NotFoundError(`Project ${projectId} not found`);
  return project;
};

const findOwnersForTenant = (db: Db, tenantId: number): Promise<readonly EmailRecipient[]> =>
  db
    .select({ userId: users.id, email: users.email, name: users.name })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.tenantId, tenantId), eq(memberships.role, "owner")))
    .orderBy(asc(memberships.createdAt), asc(users.email));

export const getProjectDomain = async (
  db: Db,
  projectId: number
): Promise<ProjectDomainInfo | null> => {
  const [row] = await db
    .select()
    .from(projectDomains)
    .where(eq(projectDomains.projectId, projectId));
  return row ? toProjectDomainInfo(row) : null;
};

export const getConnectedCustomDomain = async (
  db: Db,
  projectId: number
): Promise<string | null> => {
  const [row] = await db
    .select({ domain: projectDomains.domain, state: projectDomains.state })
    .from(projectDomains)
    .where(eq(projectDomains.projectId, projectId));
  return row?.state === "connected" ? row.domain : null;
};

export const connectProjectDomain = async (
  db: Db,
  deps: DomainServiceDeps,
  input: { readonly projectId: number; readonly domain: string }
): Promise<ProjectDomainInfo> => {
  const project = await findProjectRow(db, input.projectId);
  const normalized = normalizeDomain(input.domain);

  // Anti-hijacking: never allow claiming a domain currently securing/connected on another app.
  await assertDomainNotClaimedElsewhere(db, normalized, project.id);

  const resolver = deps.dns ?? createNodeDnsResolver();
  const nsRecords = await safeResolve(() => resolver.resolveNs(apexOf(normalized)));
  const provider = detectDnsProvider(nsRecords);
  const cnameTarget = deriveCnameTarget(project, deps.appsDomain);
  const verificationToken = randomBytes(16).toString("hex");
  const shareToken = randomBytes(32).toString("hex");
  const now = (deps.now ?? (() => new Date()))();

  const [saved] = await db
    .insert(projectDomains)
    .values({
      projectId: project.id,
      domain: normalized,
      state: "waiting_records",
      verificationToken,
      cnameTarget,
      provider,
      foundRecords: EMPTY_FOUND_RECORDS,
      shareToken,
      lastError: null,
      lastCheckedAt: null,
      connectedAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: projectDomains.projectId,
      set: {
        domain: normalized,
        state: "waiting_records",
        verificationToken,
        cnameTarget,
        provider,
        foundRecords: EMPTY_FOUND_RECORDS,
        shareToken,
        lastError: null,
        lastCheckedAt: null,
        connectedAt: null,
        updatedAt: now,
      },
    })
    .returning();

  return toProjectDomainInfo(saved);
};

export const verifyProjectDomain = async (
  db: Db,
  deps: DomainServiceDeps,
  projectId: number
): Promise<ProjectDomainInfo> => {
  const [existing] = await db
    .select()
    .from(projectDomains)
    .where(eq(projectDomains.projectId, projectId));
  if (!existing) {
    throw new NotFoundError("No custom domain is set up for this app.");
  }

  const project = await findProjectRow(db, projectId);
  await assertDomainNotClaimedElsewhere(db, existing.domain, project.id);

  const resolver = deps.dns ?? createNodeDnsResolver();
  const [txtValues, cnameValues, aValues, nsValues] = await Promise.all([
    safeResolve(() => resolver.resolveTxt(`_schmeide.${existing.domain}`)),
    safeResolve(() => resolver.resolveCname(existing.domain)),
    safeResolve(() => resolver.resolve4(existing.domain)),
    safeResolve(() => resolver.resolveNs(apexOf(existing.domain))),
  ]);

  const foundRecords: FoundDnsRecords = { txtValues, cnameValues, aValues };
  const provider = nsValues.length > 0 ? detectDnsProvider(nsValues) : existing.provider;
  const expected = expectedDnsRecords(
    existing.domain,
    existing.verificationToken,
    existing.cnameTarget
  );

  let certReady: boolean | undefined;
  if (deps.isCertReady) {
    const dnsPrecheck = evaluateDnsCheck({
      expected,
      found: foundRecords,
      previousState: existing.state,
      certReady: false,
    });
    if (dnsPrecheck.state === "securing") {
      certReady = await deps.isCertReady({ projectId: project.id, domain: existing.domain });
    }
  }

  const evaluated = evaluateDnsCheck({
    expected,
    found: foundRecords,
    previousState: existing.state,
    certReady,
  });

  const now = (deps.now ?? (() => new Date()))();
  const connectedAt =
    evaluated.state === "connected" ? (existing.connectedAt ?? now) : existing.connectedAt;

  let updated: ProjectDomainRow;
  try {
    const [row] = await db
      .update(projectDomains)
      .set({
        state: evaluated.state,
        provider,
        foundRecords,
        lastError: evaluated.lastError,
        lastCheckedAt: now,
        connectedAt,
        updatedAt: now,
      })
      .where(eq(projectDomains.id, existing.id))
      .returning();
    updated = row;
  } catch (error) {
    const code = (error as { readonly cause?: { readonly code?: string } } | null)?.cause?.code;
    if (code === "23505") {
      throw new ConflictError("That address is already connected to another app.");
    }
    throw error;
  }

  if (deps.email) {
    const baseUrl = (deps.publicUrl ?? DEFAULT_PUBLIC_URL).replace(/\/+$/, "");
    if (existing.state !== "connected" && evaluated.state === "connected") {
      const owners = await findOwnersForTenant(db, project.tenantId);
      for (const owner of owners) {
        await deps.email
          .send({
            eventKey: `domain:${existing.id}:connected:${existing.verificationToken}:${owner.userId}`,
            emailId: "domainConnected",
            to: owner.email,
            userId: owner.userId,
            params: {
              appName: project.name,
              domain: existing.domain,
              appUrl: `https://${existing.domain}`,
            },
          })
          .catch(() => undefined);
      }
    } else if (existing.state !== "stopped_working" && evaluated.state === "stopped_working") {
      const owners = await findOwnersForTenant(db, project.tenantId);
      const issue = evaluated.lastError ?? "The domain record no longer points to Schmeide.";
      const settingsUrl = `${baseUrl}/projects/${project.id}/settings`;
      for (const owner of owners) {
        await deps.email
          .send({
            eventKey: `domain:${existing.id}:stopped:${utcDay(now)}:${owner.userId}`,
            emailId: "domainNeedsAttention",
            to: owner.email,
            userId: owner.userId,
            params: {
              appName: project.name,
              domain: existing.domain,
              issue,
              settingsUrl,
            },
          })
          .catch(() => undefined);
      }
    }
  }

  return toProjectDomainInfo(updated);
};

export const removeProjectDomain = async (
  db: Db,
  projectId: number
): Promise<{ readonly removed: boolean }> => {
  const deleted = await db
    .delete(projectDomains)
    .where(eq(projectDomains.projectId, projectId))
    .returning({ id: projectDomains.id });
  return { removed: deleted.length > 0 };
};

// Public, unsigned lookup by opaque shareToken: reveals ONLY the DNS setup records and state,
// never the project ID, tenant ID, business name, or any account information.
export const getSharedDomainSteps = async (
  db: Db,
  shareToken: string
): Promise<SharedDomainSteps> => {
  const token = shareToken.trim();
  if (!token) throw new NotFoundError("That setup link is no longer valid.");
  const [row] = await db
    .select({
      domain: projectDomains.domain,
      provider: projectDomains.provider,
      state: projectDomains.state,
      verificationToken: projectDomains.verificationToken,
      cnameTarget: projectDomains.cnameTarget,
      foundRecords: projectDomains.foundRecords,
      lastCheckedAt: projectDomains.lastCheckedAt,
    })
    .from(projectDomains)
    .where(eq(projectDomains.shareToken, token));
  if (!row) throw new NotFoundError("That setup link is no longer valid.");
  return {
    domain: row.domain,
    provider: row.provider,
    state: row.state,
    expectedRecords: expectedDnsRecords(row.domain, row.verificationToken, row.cnameTarget),
    foundRecords: normalizeFoundRecords(row.foundRecords),
    lastCheckedAt: row.lastCheckedAt,
  };
};

export type DomainRecheckResult = {
  readonly checked: number;
  readonly transitioned: number;
  readonly errors: readonly {
    readonly projectId: number;
    readonly domain: string;
    readonly message: string;
  }[];
};

export const recheckAllConnectedDomains = async (
  db: Db,
  deps: DomainServiceDeps
): Promise<DomainRecheckResult> => {
  const rows = await db
    .select({
      projectId: projectDomains.projectId,
      domain: projectDomains.domain,
      state: projectDomains.state,
    })
    .from(projectDomains)
    .where(inArray(projectDomains.state, [...RECHECK_DOMAIN_STATES]))
    .orderBy(asc(projectDomains.id));

  let checked = 0;
  let transitioned = 0;
  const errors: {
    readonly projectId: number;
    readonly domain: string;
    readonly message: string;
  }[] = [];

  for (const row of rows) {
    try {
      const updated = await verifyProjectDomain(db, deps, row.projectId);
      checked++;
      if (updated.state !== row.state) transitioned++;
    } catch (error) {
      errors.push({
        projectId: row.projectId,
        domain: row.domain,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { checked, transitioned, errors };
};

export type CustomDomainsScheduleCreator = {
  readonly create: (options: {
    scheduleId: string;
    spec: { intervals: { every: "24 hours" }[] };
    action: {
      type: "startWorkflow";
      workflowType: "checkCustomDomainsWorkflow";
      taskQueue: string;
    };
  }) => Promise<unknown>;
};

export const ensureCustomDomainsSchedule = async (
  schedules: CustomDomainsScheduleCreator,
  taskQueue: string
): Promise<"created" | "exists"> => {
  try {
    await schedules.create({
      scheduleId: CUSTOM_DOMAINS_SCHEDULE_ID,
      spec: { intervals: [{ every: "24 hours" }] },
      action: {
        type: "startWorkflow",
        workflowType: "checkCustomDomainsWorkflow",
        taskQueue,
      },
    });
    return "created";
  } catch (error) {
    if (error instanceof ScheduleAlreadyRunning) return "exists";
    throw error;
  }
};
