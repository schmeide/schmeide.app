// Platform-managed app sign-in mode and invited-people list (#84).
// Kept with the project in `project_access` and `app_invites` (deleted with the project).
// `authSecret` is provisioned into the app's api container Secret and never returned to clients.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.ts";
import {
  APP_ACCESS_MODES,
  appInvites,
  emailSchema,
  planItems,
  projectAccess,
  projects,
  tenants,
  type AppAccessMode,
  type PlanItem,
  type Project,
  type ProjectAccessRow,
} from "../db/schema.ts";
import type { PlatformEmailService } from "./email.ts";
import { BadInputError, ForbiddenError, NotFoundError } from "./errors.ts";
import type { SpecSections } from "./spec.ts";
import { getProjectTier, type ProjectTier } from "./tiers.ts";

export { APP_ACCESS_MODES, type AppAccessMode };

export const DEFAULT_APP_INVITE_KIND = "member";
export const APP_INVITE_KIND_MAX = 80;
export const DUPLICATE_APP_INVITE_MESSAGE = "That person has already been invited to this app.";
export const GUARDRAILS_SIGN_IN_REQUIRED_MESSAGE =
  "This app keeps personal information, so it must stay behind sign-in. Public forms marked in the spec—such as a booking form customers fill in—can still take information in without opening stored records.";

export const tierRequiresSignIn = (tier: ProjectTier): boolean => tier !== "build";

export const setAccessModeSchema = z.object({
  id: z.number().int().positive(),
  mode: z.enum(APP_ACCESS_MODES),
});

export const inviteAppUserSchema = z.object({
  id: z.number().int().positive(),
  email: emailSchema,
  kind: z.string().trim().min(1).max(APP_INVITE_KIND_MAX).optional(),
});

export const appInviteIdSchema = z.object({
  id: z.number().int().positive(),
  inviteId: z.number().int().positive(),
});

export type AppInviteEntry = {
  readonly id: number;
  readonly email: string;
  readonly kind: string;
  readonly invitedAt: Date;
  readonly resentAt: Date | null;
  readonly acceptedAt: Date | null;
  readonly lastSignInAt: Date | null;
};

export type ProjectAccessInfo = {
  readonly mode: AppAccessMode;
  readonly modeChangedBy: string | null;
  readonly modeChangedAt: Date | null;
  readonly userKinds: readonly string[];
  readonly invites: readonly AppInviteEntry[];
  readonly requiresSignIn: boolean;
  readonly openNeedsLockOnPromote: boolean;
};

export type AppAccessEmailDeps = {
  readonly email?: PlatformEmailService;
  readonly publicUrl?: string;
};

export type InviteAppUserInput = {
  readonly projectId: number;
  readonly email: string;
  readonly kind?: string;
  readonly invitedBy: string;
  readonly inviterName: string;
  readonly businessName?: string;
};

export type ResendAppInviteInput = {
  readonly projectId: number;
  readonly inviteId: number;
  readonly inviterName: string;
  readonly businessName?: string;
};

export type RemoveAppInviteInput = {
  readonly projectId: number;
  readonly inviteId: number;
};

const normalizeEmail = (email: string): string => email.trim().toLowerCase();

export const generateAuthSecret = (): string => randomBytes(32).toString("hex");

// Apps that keep business or customer information default to "invited", and new apps also default
// safely to "invited" so private data is never exposed before the owner chooses otherwise.
export const defaultAccessMode = (keptItems: readonly string[]): AppAccessMode => {
  const hasKeptInfo = keptItems.some((item) => item.trim().length > 0);
  return hasKeptInfo ? "invited" : "invited";
};

// Extracts deduplicated, plain-language kinds of people from the spec's "Who uses it" section and
// the interview plan's "who" items so the owner can pick which kind each invited person is.
export const extractUserKinds = (
  specSections: SpecSections | null | undefined,
  items: readonly Pick<PlanItem, "section" | "text">[] = []
): readonly string[] => {
  const seen = new Set<string>();
  const kinds: string[] = [];
  const candidates = [
    ...(specSections?.whoUsesIt.map((line) => line.text) ?? []),
    ...items.filter((item) => item.section === "who").map((item) => item.text),
  ];
  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kinds.push(trimmed);
  }
  return kinds;
};

export type AppAccessCheckInput = {
  readonly mode: AppAccessMode;
  readonly invites: readonly (string | { readonly email: string })[];
  readonly email: string | null | undefined;
  readonly ownerEmails?: readonly string[];
};

const inviteEmailOf = (entry: string | { readonly email: string }): string =>
  normalizeEmail(typeof entry === "string" ? entry : entry.email);

// Decides whether a user may access a built app. In "anyone" mode, every visitor is allowed.
// In "invited" mode, only an invited email (or an owner email, when supplied) is allowed; removing
// someone from the invite list revokes access immediately.
export const isAllowedAppUser = (input: AppAccessCheckInput): boolean => {
  if (input.mode === "anyone") return true;
  const email = input.email ? normalizeEmail(input.email) : "";
  if (!email) return false;
  if (input.ownerEmails?.some((ownerEmail) => normalizeEmail(ownerEmail) === email)) return true;
  return input.invites.some((entry) => inviteEmailOf(entry) === email);
};

export type AppUserClaims = {
  readonly projectId: number;
  readonly email: string;
  readonly kind: string;
  readonly exp: number;
};

const appUserClaimsSchema = z.object({
  projectId: z.number().int().positive(),
  email: emailSchema,
  kind: z.string().trim().min(1).max(APP_INVITE_KIND_MAX),
  exp: z.number().int().positive(),
});

const signPayload = (secret: string, payload: string): Buffer =>
  createHmac("sha256", secret).update(payload, "utf8").digest();

export const signAppUserToken = (secret: string, claims: AppUserClaims): string => {
  const normalized: AppUserClaims = {
    projectId: claims.projectId,
    email: normalizeEmail(claims.email),
    kind: claims.kind.trim(),
    exp: claims.exp,
  };
  const encoded = Buffer.from(JSON.stringify(normalized), "utf8").toString("base64url");
  const signature = signPayload(secret, encoded).toString("base64url");
  return `${encoded}.${signature}`;
};

export const verifyAppUserToken = (
  secret: string,
  token: string,
  now: Date = new Date()
): AppUserClaims | null => {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  if (!encoded || !signature) return null;

  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(signature, "base64url");
  } catch {
    return null;
  }
  const expectedSig = signPayload(secret, encoded);
  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  const parsed = appUserClaimsSchema.safeParse(raw);
  if (!parsed.success) return null;
  if (parsed.data.exp <= Math.floor(now.getTime() / 1000)) return null;
  return parsed.data;
};

export const signAppAccessCheck = (
  secret: string,
  input: { readonly projectId: number; readonly email: string; readonly timestamp: number }
): string =>
  createHmac("sha256", secret)
    .update(`${input.projectId}:${normalizeEmail(input.email)}:${input.timestamp}`, "utf8")
    .digest("hex");

export type CheckAppAccessResult = {
  readonly allowed: boolean;
  readonly email: string | null;
  readonly reason:
    "public" | "invited" | "owner" | "unauthenticated" | "not_invited" | "invalid_token";
};

export const checkAppAccess = (input: {
  readonly mode: AppAccessMode;
  readonly invites: readonly (string | { readonly email: string })[];
  readonly ownerEmails?: readonly string[];
  readonly email?: string | null;
  readonly secret?: string;
  readonly token?: string;
  readonly now?: Date;
}): CheckAppAccessResult => {
  if (input.mode === "anyone") {
    return {
      allowed: true,
      email: input.email ? normalizeEmail(input.email) : null,
      reason: "public",
    };
  }

  let resolvedEmail: string | null = null;
  if (input.token !== undefined) {
    if (!input.secret) return { allowed: false, email: null, reason: "invalid_token" };
    const claims = verifyAppUserToken(input.secret, input.token, input.now);
    if (!claims) return { allowed: false, email: null, reason: "invalid_token" };
    resolvedEmail = claims.email;
  } else if (input.email) {
    resolvedEmail = normalizeEmail(input.email) || null;
  }

  if (!resolvedEmail) return { allowed: false, email: null, reason: "unauthenticated" };
  if (input.ownerEmails?.some((ownerEmail) => normalizeEmail(ownerEmail) === resolvedEmail)) {
    return { allowed: true, email: resolvedEmail, reason: "owner" };
  }
  if (isAllowedAppUser({ mode: "invited", invites: input.invites, email: resolvedEmail })) {
    return { allowed: true, email: resolvedEmail, reason: "invited" };
  }
  return { allowed: false, email: resolvedEmail, reason: "not_invited" };
};

export type PrivateRouteProbe =
  string | { readonly path: string; readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" };

export type PrivateRouteCheckFailure = {
  readonly path: string;
  readonly method: string;
  readonly status: number | null;
  readonly reason: string;
};

export type PrivateRouteCheckResult = {
  readonly ok: boolean;
  readonly checked: number;
  readonly failures: readonly PrivateRouteCheckFailure[];
};

// Post-build check for built apps that declare private API routes: verifies each private route
// refuses a signed-out request with 401 or 403 and never leaks data with a 2xx response.
export const privateRouteCheck = async (
  baseUrl: string,
  routes: readonly PrivateRouteProbe[],
  fetchFn: typeof fetch = fetch
): Promise<PrivateRouteCheckResult> => {
  if (routes.length === 0) return { ok: true, checked: 0, failures: [] };

  const normalizedBase = `${baseUrl.replace(/\/+$/, "")}/`;
  const failures: PrivateRouteCheckFailure[] = [];

  for (const probe of routes) {
    const path = typeof probe === "string" ? probe : probe.path;
    const method = typeof probe === "string" ? "GET" : (probe.method ?? "GET");
    let targetUrl: string;
    try {
      targetUrl = new URL(path, normalizedBase).toString();
    } catch (error) {
      failures.push({
        path,
        method,
        status: null,
        reason: `Private route ${method} ${path} has an invalid URL: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }

    let response: Response;
    try {
      response = await fetchFn(targetUrl, {
        method,
        redirect: "manual",
        headers: { Accept: "application/json" },
      });
    } catch (error) {
      failures.push({
        path,
        method,
        status: null,
        reason: `Private route ${method} ${path} could not be checked: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }

    if (response.status === 401 || response.status === 403) continue;

    const reason =
      response.status >= 200 && response.status < 300
        ? `Private route ${method} ${path} answered HTTP ${response.status} without sign-in`
        : `Private route ${method} ${path} answered HTTP ${response.status} instead of 401 or 403`;
    failures.push({ path, method, status: response.status, reason });
  }

  return { ok: failures.length === 0, checked: routes.length, failures };
};

export type GuardrailsRouteMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type GuardrailsRouteSpec = {
  readonly path: string;
  readonly method?: GuardrailsRouteMethod;
  readonly public?: boolean;
  readonly readsPersonalData?: boolean;
};

// Post-build check for apps in the `guardrails` tier (#266):
// - Every non-public route and every route that reads personal data (even if marked public) must
//   refuse signed-out requests with 401 or 403.
// - A public POST-only route that only takes information in (readsPersonalData !== true) passes.
// - A public route that exposes stored personal details (or mutates/deletes existing records) fails
//   loudly naming the route.
export const guardrailsRouteCheck = async (
  baseUrl: string,
  routes: readonly GuardrailsRouteSpec[],
  fetchFn: typeof fetch = fetch
): Promise<PrivateRouteCheckResult> => {
  if (routes.length === 0) return { ok: true, checked: 0, failures: [] };

  const normalizedBase = `${baseUrl.replace(/\/+$/, "")}/`;
  const failures: PrivateRouteCheckFailure[] = [];

  for (const route of routes) {
    const path = route.path;
    const method: GuardrailsRouteMethod = route.method ?? "GET";
    const isPublic = route.public === true;
    const readsPersonalData = route.readsPersonalData === true;

    let targetUrl: string;
    try {
      targetUrl = new URL(path, normalizedBase).toString();
    } catch (error) {
      failures.push({
        path,
        method,
        status: null,
        reason: `Route ${method} ${path} has an invalid URL: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }

    // Public routes that only take information in via POST (or non-personal public GET) stay open.
    if (isPublic && !readsPersonalData && (method === "POST" || method === "GET")) {
      continue;
    }

    let response: Response;
    try {
      response = await fetchFn(targetUrl, {
        method,
        redirect: "manual",
        headers: { Accept: "application/json" },
      });
    } catch (error) {
      failures.push({
        path,
        method,
        status: null,
        reason: `Route ${method} ${path} could not be checked: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }

    if (response.status === 401 || response.status === 403) continue;

    const reason = isPublic
      ? readsPersonalData
        ? `Public route ${method} ${path} answered HTTP ${response.status} without sign-in: public routes may only take information in and must never expose stored personal details`
        : `Public route ${method} ${path} answered HTTP ${response.status} without sign-in: public routes may only take information in via POST and must never expose or change stored personal details`
      : response.status >= 200 && response.status < 300
        ? `Private route ${method} ${path} answered HTTP ${response.status} without sign-in`
        : `Private route ${method} ${path} answered HTTP ${response.status} instead of 401 or 403`;
    failures.push({ path, method, status: response.status, reason });
  }

  return { ok: failures.length === 0, checked: routes.length, failures };
};

const findProjectForAccess = async (
  db: Db,
  projectId: number
): Promise<
  Pick<Project, "id" | "tenantId" | "name" | "previewUrl" | "stagingUrl" | "specSections">
> => {
  const [project] = await db
    .select({
      id: projects.id,
      tenantId: projects.tenantId,
      name: projects.name,
      previewUrl: projects.previewUrl,
      stagingUrl: projects.stagingUrl,
      specSections: projects.specSections,
    })
    .from(projects)
    .where(eq(projects.id, projectId));
  if (!project) throw new NotFoundError(`Project ${projectId} not found`);
  return project;
};

const resolveAppInviteUrl = (
  project: Pick<Project, "id" | "previewUrl" | "stagingUrl">,
  publicUrl?: string
): string | null => {
  const live = project.previewUrl?.trim();
  if (live) return live;
  const staging = project.stagingUrl?.trim();
  if (staging) return staging;
  const base = publicUrl?.trim();
  return base ? `${base.replace(/\/+$/, "")}/projects/${project.id}` : null;
};

const resolveBusinessName = async (
  db: Db,
  project: Pick<Project, "tenantId" | "name">,
  provided?: string
): Promise<string> => {
  const trimmed = provided?.trim();
  if (trimmed) return trimmed;
  const [tenant] = await db
    .select({ name: tenants.name })
    .from(tenants)
    .where(eq(tenants.id, project.tenantId));
  return tenant?.name.trim() || project.name;
};

// Ensures a project has a `project_access` row with a per-project 32-byte hex `authSecret`.
export const ensureProjectAccess = async (db: Db, projectId: number): Promise<ProjectAccessRow> => {
  const candidate = generateAuthSecret();
  await db
    .insert(projectAccess)
    .values({ projectId, mode: "invited", authSecret: candidate })
    .onConflictDoNothing({ target: projectAccess.projectId });
  const [row] = await db.select().from(projectAccess).where(eq(projectAccess.projectId, projectId));
  if (!row) throw new Error(`Could not load access settings for project ${projectId}`);
  return row;
};

export const getProjectAccess = async (db: Db, projectId: number): Promise<ProjectAccessInfo> => {
  const project = await findProjectForAccess(db, projectId);
  const [accessRows, items, inviteRows, tierInfo] = await Promise.all([
    db
      .select({
        mode: projectAccess.mode,
        modeChangedBy: projectAccess.modeChangedBy,
        modeChangedAt: projectAccess.modeChangedAt,
      })
      .from(projectAccess)
      .where(eq(projectAccess.projectId, projectId)),
    db
      .select({ section: planItems.section, text: planItems.text })
      .from(planItems)
      .where(eq(planItems.projectId, projectId))
      .orderBy(asc(planItems.id)),
    db
      .select({
        id: appInvites.id,
        email: appInvites.email,
        kind: appInvites.kind,
        invitedAt: appInvites.invitedAt,
        resentAt: appInvites.resentAt,
        acceptedAt: appInvites.acceptedAt,
        lastSignInAt: appInvites.lastSignInAt,
      })
      .from(appInvites)
      .where(eq(appInvites.projectId, projectId))
      .orderBy(asc(appInvites.invitedAt), asc(appInvites.id)),
    getProjectTier(db, projectId),
  ]);

  const access = accessRows[0];
  const keptItems = [
    ...(project.specSections?.whatItKeeps.map((line) => line.text) ?? []),
    ...items.filter((item) => item.section === "keeps").map((item) => item.text),
  ];
  const mode = access?.mode ?? defaultAccessMode(keptItems);
  const requiresSignIn = tierRequiresSignIn(tierInfo.tier);

  return {
    mode,
    modeChangedBy: access?.modeChangedBy ?? null,
    modeChangedAt: access?.modeChangedAt ?? null,
    userKinds: extractUserKinds(project.specSections, items),
    invites: inviteRows,
    requiresSignIn,
    openNeedsLockOnPromote: requiresSignIn && mode === "anyone",
  };
};

export const setProjectAccessMode = async (
  db: Db,
  projectId: number,
  mode: AppAccessMode,
  userId: string
): Promise<ProjectAccessInfo> => {
  await findProjectForAccess(db, projectId);
  if (mode === "anyone") {
    const tierInfo = await getProjectTier(db, projectId);
    if (tierRequiresSignIn(tierInfo.tier)) {
      throw new ForbiddenError(GUARDRAILS_SIGN_IN_REQUIRED_MESSAGE);
    }
  }
  const now = new Date();
  await db
    .insert(projectAccess)
    .values({
      projectId,
      mode,
      authSecret: generateAuthSecret(),
      modeChangedBy: userId,
      modeChangedAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: projectAccess.projectId,
      set: {
        mode,
        modeChangedBy: userId,
        modeChangedAt: now,
        updatedAt: now,
      },
    });
  return getProjectAccess(db, projectId);
};

export const inviteAppUser = async (
  db: Db,
  deps: AppAccessEmailDeps,
  input: InviteAppUserInput
): Promise<ProjectAccessInfo> => {
  const project = await findProjectForAccess(db, input.projectId);
  const email = normalizeEmail(input.email);
  const kind = input.kind?.trim() || DEFAULT_APP_INVITE_KIND;

  const [existing] = await db
    .select({ id: appInvites.id })
    .from(appInvites)
    .where(and(eq(appInvites.projectId, input.projectId), eq(appInvites.email, email)));
  if (existing) throw new BadInputError(DUPLICATE_APP_INVITE_MESSAGE);

  let invite: { readonly id: number; readonly email: string };
  try {
    const [inserted] = await db
      .insert(appInvites)
      .values({
        projectId: input.projectId,
        email,
        kind,
        invitedBy: input.invitedBy,
      })
      .returning({ id: appInvites.id, email: appInvites.email });
    invite = inserted;
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === "23505") throw new BadInputError(DUPLICATE_APP_INVITE_MESSAGE);
    throw error;
  }

  const appUrl = resolveAppInviteUrl(project, deps.publicUrl);
  if (deps.email && appUrl) {
    const businessName = await resolveBusinessName(db, project, input.businessName);
    await deps.email
      .send({
        eventKey: `app-invite:${invite.id}:initial`,
        emailId: "appInvitation",
        to: invite.email,
        params: {
          invitedBy: input.inviterName,
          businessName,
          appName: project.name,
          appUrl,
        },
      })
      .catch((error: unknown) => {
        console.error(
          `Failed to send app invitation email for project ${project.id} to ${invite.email}:`,
          error
        );
      });
  }

  return getProjectAccess(db, input.projectId);
};

export const resendAppInvite = async (
  db: Db,
  deps: AppAccessEmailDeps,
  input: ResendAppInviteInput
): Promise<ProjectAccessInfo> => {
  const project = await findProjectForAccess(db, input.projectId);
  const now = new Date();
  const [invite] = await db
    .update(appInvites)
    .set({ resentAt: now })
    .where(and(eq(appInvites.id, input.inviteId), eq(appInvites.projectId, input.projectId)))
    .returning({ id: appInvites.id, email: appInvites.email });
  if (!invite) throw new NotFoundError("That invitation was not found.");

  const appUrl = resolveAppInviteUrl(project, deps.publicUrl);
  if (deps.email && appUrl) {
    const businessName = await resolveBusinessName(db, project, input.businessName);
    await deps.email
      .send({
        eventKey: `app-invite:${invite.id}:resend:${now.getTime()}:${randomBytes(4).toString("hex")}`,
        emailId: "appInvitation",
        to: invite.email,
        params: {
          invitedBy: input.inviterName,
          businessName,
          appName: project.name,
          appUrl,
        },
      })
      .catch((error: unknown) => {
        console.error(
          `Failed to resend app invitation email for project ${project.id} to ${invite.email}:`,
          error
        );
      });
  }

  return getProjectAccess(db, input.projectId);
};

export const removeAppInvite = async (
  db: Db,
  input: RemoveAppInviteInput
): Promise<ProjectAccessInfo> => {
  await findProjectForAccess(db, input.projectId);
  const deleted = await db
    .delete(appInvites)
    .where(and(eq(appInvites.id, input.inviteId), eq(appInvites.projectId, input.projectId)))
    .returning({ id: appInvites.id });
  if (deleted.length === 0) throw new NotFoundError("That invitation was not found.");
  return getProjectAccess(db, input.projectId);
};
