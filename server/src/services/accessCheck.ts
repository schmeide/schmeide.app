// Role authorization, IDOR ownership isolation, and public form rate-limit checks (#272).
// Verifies that each kind of person in a built app reaches only the routes and records the spec
// gives them, that authorized requests still work (never falsely passing a 500-crashing app),
// and that public forms and sign-in routes enforce HTTP 429 rate limits.
import { z } from "zod";
import { SPEC_KEEPS_VISIBILITIES, type SpecKeepsVisibility } from "./spec.ts";

export const ACCESS_ROUTE_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type AccessRouteMethod = (typeof ACCESS_ROUTE_METHODS)[number];

export const accessRouteSchema = z.strictObject({
  path: z.string().trim().min(1),
  method: z.enum(ACCESS_ROUTE_METHODS),
  public: z.boolean().optional(),
  resource: z.string().trim().min(1).optional(),
  visibility: z.enum(SPEC_KEEPS_VISIBILITIES).optional(),
  allowedKinds: z.array(z.string().trim().min(1)).readonly().optional(),
  allAccessKinds: z.array(z.string().trim().min(1)).readonly().optional(),
  idParam: z.string().trim().min(1).optional(),
  rateLimited: z.boolean().optional(),
});

export type AccessRoute = {
  readonly path: string;
  readonly method: AccessRouteMethod;
  readonly public?: boolean;
  readonly resource?: string;
  readonly visibility?: SpecKeepsVisibility;
  readonly allowedKinds?: readonly string[];
  readonly allAccessKinds?: readonly string[];
  readonly idParam?: string;
  readonly rateLimited?: boolean;
};

export const seededUserSchema = z.strictObject({
  kind: z.string().trim().min(1),
  userId: z.string().trim().min(1),
  email: z.string().trim().email(),
  authHeaders: z.record(z.string().min(1), z.string()),
  ownRecordIds: z.record(z.string().min(1), z.array(z.string().trim().min(1)).readonly()),
});

export type SeededUser = {
  readonly kind: string;
  readonly userId: string;
  readonly email: string;
  readonly authHeaders: Readonly<Record<string, string>>;
  readonly ownRecordIds: Readonly<Record<string, readonly string[]>>;
};

export const appAccessManifestSchema = z.strictObject({
  routes: z.array(accessRouteSchema).readonly(),
  seededUsers: z.array(seededUserSchema).readonly(),
  allAccessKinds: z.array(z.string().trim().min(1)).readonly().optional(),
});

export type AppAccessManifest = {
  readonly routes: readonly AccessRoute[];
  readonly seededUsers: readonly SeededUser[];
  readonly allAccessKinds?: readonly string[];
};

export type AccessManifestValidation = {
  readonly valid: boolean;
  readonly errors: readonly string[];
};

export type AccessViolationKind =
  | "invalid_manifest"
  | "unauthenticated_access"
  | "role_boundary"
  | "idor_detail_leak"
  | "idor_list_leak"
  | "authorized_request_failed"
  | "rate_limit_missing"
  | "request_error";

export type AccessViolation = {
  readonly kind: AccessViolationKind;
  readonly method: AccessRouteMethod;
  readonly path: string;
  readonly status: number | null;
  readonly actorKind?: string;
  readonly actorUserId?: string;
  readonly ownerKind?: string;
  readonly ownerUserId?: string;
  readonly recordId?: string;
  readonly message: string;
};

export type RoleAndIdorCheckResult = {
  readonly passed: boolean;
  readonly checkedCalls: number;
  readonly violations: readonly AccessViolation[];
};

export type RateLimitCheckResult = {
  readonly passed: boolean;
  readonly checkedRoutes: number;
  readonly checkedCalls: number;
  readonly violations: readonly AccessViolation[];
};

export const DEFAULT_RATE_LIMIT_REQUESTS = 100;

const DEFAULT_ALL_ACCESS_KIND_PATTERN =
  /\b(staff|admin|administrator|owner|manager|employee|employees|operator)\b/i;

const normalizeKind = (kind: string): string => kind.trim().toLowerCase();

const normalizeEmail = (email: string): string => email.trim().toLowerCase();

const isAllAccessKind = (
  kind: string,
  route: AccessRoute,
  manifest: Pick<AppAccessManifest, "allAccessKinds">
): boolean => {
  const normalized = normalizeKind(kind);
  if (route.allAccessKinds !== undefined) {
    return route.allAccessKinds.some((entry) => normalizeKind(entry) === normalized);
  }
  if (manifest.allAccessKinds !== undefined) {
    return manifest.allAccessKinds.some((entry) => normalizeKind(entry) === normalized);
  }
  return DEFAULT_ALL_ACCESS_KIND_PATTERN.test(normalized);
};

const fillIdParam = (path: string, idParam: string, recordId: string): string => {
  const cleanParam = idParam.replace(/^:/, "");
  const encoded = encodeURIComponent(recordId);
  const colonPattern = new RegExp(`:${cleanParam}(?=/|$)`);
  if (colonPattern.test(path)) return path.replace(colonPattern, encoded);
  const bracePattern = new RegExp(`\\{${cleanParam}\\}(?=/|$)`);
  if (bracePattern.test(path)) return path.replace(bracePattern, encoded);
  return `${path.replace(/\/+$/, "")}/${encoded}`;
};

const sampleRecordIdForRoute = (route: AccessRoute, seededUsers: readonly SeededUser[]): string => {
  if (route.resource) {
    for (const user of seededUsers) {
      const first = user.ownRecordIds[route.resource]?.[0];
      if (first) return first;
    }
  }
  for (const user of seededUsers) {
    for (const ids of Object.values(user.ownRecordIds)) {
      if (ids[0]) return ids[0];
    }
  }
  return "1";
};

const resolveRouteUrl = (
  baseUrl: string,
  path: string
): { readonly url: string } | { readonly error: string } => {
  const normalizedBase = `${baseUrl.replace(/\/+$/, "")}/`;
  try {
    return { url: new URL(path, normalizedBase).toString() };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
};

// Validates the built app's route-listing and seed contract manifest. Fails loudly when an app
// with roles or sign-in omits its route list or fails to seed at least two distinct people per
// kind (each owning distinct records).
export const validateAccessManifest = (
  manifest: unknown,
  expectedKinds: readonly string[] = []
): AccessManifestValidation => {
  if (manifest === null || manifest === undefined) {
    return {
      valid: false,
      errors: [
        "Access check manifest is missing: the built app must declare its routes and seededUsers.",
      ],
    };
  }

  const parsed = appAccessManifestSchema.safeParse(manifest);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "manifest"}: ${issue.message}`)
      .join("; ");
    return {
      valid: false,
      errors: [`Access check manifest is invalid: ${details}`],
    };
  }

  const data = parsed.data;
  const errors: string[] = [];

  if (data.routes.length === 0) {
    errors.push("Access check manifest must list at least one route.");
  }

  const seenUserIds = new Set<string>();
  const seenEmails = new Set<string>();
  for (const user of data.seededUsers) {
    if (seenUserIds.has(user.userId)) {
      errors.push(`Duplicate seeded userId "${user.userId}" in access check manifest.`);
    }
    seenUserIds.add(user.userId);

    const emailKey = normalizeEmail(user.email);
    if (seenEmails.has(emailKey)) {
      errors.push(`Duplicate seeded email "${user.email}" in access check manifest.`);
    }
    seenEmails.add(emailKey);
  }

  const kindsToVerify = new Map<string, string>();
  for (const kind of expectedKinds) {
    const trimmed = kind.trim();
    if (trimmed) kindsToVerify.set(normalizeKind(trimmed), trimmed);
  }
  for (const route of data.routes) {
    for (const kind of route.allowedKinds ?? []) {
      const key = normalizeKind(kind);
      if (!kindsToVerify.has(key)) kindsToVerify.set(key, kind.trim());
    }
  }

  const hasPrivateRoute = data.routes.some((route) => route.public !== true);
  if (kindsToVerify.size === 0 && hasPrivateRoute && data.seededUsers.length < 2) {
    errors.push(
      "Access check manifest must seed at least two distinct users when the app has private routes."
    );
  }

  for (const [kindKey, kindLabel] of kindsToVerify) {
    const usersOfKind = data.seededUsers.filter((user) => normalizeKind(user.kind) === kindKey);
    if (usersOfKind.length < 2) {
      errors.push(
        `Kind "${kindLabel}" has ${usersOfKind.length} seeded user(s); at least 2 distinct seeded users per kind are required.`
      );
    }
    for (const user of usersOfKind) {
      const totalOwned = Object.values(user.ownRecordIds).reduce((sum, ids) => sum + ids.length, 0);
      if (totalOwned === 0) {
        errors.push(
          `Seeded user "${user.userId}" (${user.kind}) must own at least one seeded record in ownRecordIds.`
        );
      }
    }
  }

  // Every "own" resource must have distinct owned record IDs per allowed non-all-access user so
  // IDOR probes actually test cross-user isolation.
  const ownRoutes = data.routes.filter(
    (route) => route.public !== true && route.visibility === "own" && Boolean(route.resource)
  );
  const checkedOwnResources = new Set<string>();
  for (const route of ownRoutes) {
    const resource = route.resource;
    if (!resource || checkedOwnResources.has(resource)) continue;
    checkedOwnResources.add(resource);

    const allowedSet =
      route.allowedKinds && route.allowedKinds.length > 0
        ? new Set(route.allowedKinds.map(normalizeKind))
        : null;
    const ownerById = new Map<string, string>();

    for (const user of data.seededUsers) {
      const ids = user.ownRecordIds[resource] ?? [];
      const userAllowed = allowedSet === null || allowedSet.has(normalizeKind(user.kind));
      if (userAllowed && !isAllAccessKind(user.kind, route, data) && ids.length === 0) {
        errors.push(
          `Seeded user "${user.userId}" (${user.kind}) must have at least one record ID for own resource "${resource}".`
        );
      }
      for (const id of ids) {
        const existingOwner = ownerById.get(id);
        if (existingOwner && existingOwner !== user.userId) {
          errors.push(
            `Record ID "${id}" for resource "${resource}" is assigned to both "${existingOwner}" and "${user.userId}"; seeded own records must be distinct.`
          );
        }
        ownerById.set(id, user.userId);
      }
    }
  }

  return { valid: errors.length === 0, errors };
};

const singularOf = (word: string): string =>
  word.endsWith("ies")
    ? `${word.slice(0, -3)}y`
    : word.endsWith("s") && word.length > 1
      ? word.slice(0, -1)
      : word;

const OWNER_FIELD_NAMES = new Set([
  "ownerid",
  "userid",
  "owneruserid",
  "clientid",
  "customerid",
  "memberid",
  "createdby",
  "owneremail",
  "useremail",
  "email",
]);

type LeakedRecordMatch = {
  readonly owner: SeededUser;
  readonly recordId: string;
};

const findLeakedRecordsInPayload = (
  payload: unknown,
  resource: string,
  actor: SeededUser,
  otherUsers: readonly SeededUser[]
): readonly LeakedRecordMatch[] => {
  const actorOwnIds = new Set(actor.ownRecordIds[resource] ?? []);
  const ownerByRecordId = new Map<string, SeededUser>();
  const ownerByUserId = new Map<string, SeededUser>();
  const ownerByEmail = new Map<string, SeededUser>();

  for (const other of otherUsers) {
    if (other.userId === actor.userId) continue;
    ownerByUserId.set(other.userId, other);
    ownerByEmail.set(normalizeEmail(other.email), other);
    for (const id of other.ownRecordIds[resource] ?? []) {
      if (!actorOwnIds.has(id)) {
        ownerByRecordId.set(id, other);
      }
    }
  }

  const normalizedResource = resource.trim().toLowerCase();
  const idFieldNames = new Set([
    "id",
    "_id",
    "recordid",
    `${normalizedResource}id`,
    `${singularOf(normalizedResource)}id`,
  ]);

  const seen = new Set<string>();
  const matches: LeakedRecordMatch[] = [];
  const recordLeak = (owner: SeededUser, recordId: string) => {
    const key = `${owner.userId}:${recordId}`;
    if (seen.has(key)) return;
    seen.add(key);
    matches.push({ owner, recordId });
  };

  const inspect = (node: unknown): void => {
    if (node === null || node === undefined) return;
    if (Array.isArray(node)) {
      for (const entry of node) {
        if (typeof entry === "string" || typeof entry === "number") {
          const owner = ownerByRecordId.get(String(entry));
          if (owner) recordLeak(owner, String(entry));
        } else {
          inspect(entry);
        }
      }
      return;
    }
    if (typeof node !== "object") return;

    const record = node as Record<string, unknown>;
    let objectIdValue: string | undefined;
    let matchedByRecordId = false;

    for (const [key, value] of Object.entries(record)) {
      const lowerKey = key.toLowerCase();
      if ((typeof value === "string" || typeof value === "number") && idFieldNames.has(lowerKey)) {
        const asString = String(value);
        if (objectIdValue === undefined) objectIdValue = asString;
        const owner = ownerByRecordId.get(asString);
        if (owner) {
          recordLeak(owner, asString);
          matchedByRecordId = true;
        }
      }
    }

    if (!matchedByRecordId) {
      for (const [key, value] of Object.entries(record)) {
        if (typeof value !== "string" && typeof value !== "number") continue;
        const lowerKey = key.toLowerCase();
        if (!OWNER_FIELD_NAMES.has(lowerKey)) continue;
        const asString = String(value);
        const owner = ownerByUserId.get(asString) ?? ownerByEmail.get(normalizeEmail(asString));
        if (owner) {
          const id = objectIdValue ?? owner.ownRecordIds[resource]?.[0] ?? owner.userId;
          recordLeak(owner, id);
        }
      }
    }

    for (const value of Object.values(record)) {
      if (typeof value === "object" && value !== null) {
        inspect(value);
      }
    }
  };

  inspect(payload);
  return matches;
};

const is2xx = (status: number): boolean => status >= 200 && status < 300;
const isAuthRefusal = (status: number): boolean => status === 401 || status === 403;
const isIdorRefusal = (status: number): boolean =>
  status === 401 || status === 403 || status === 404;

export type CheckRoleAndIdorAccessInput = {
  readonly baseUrl: string;
  readonly manifest: AppAccessManifest;
  readonly fetchFn?: typeof fetch;
  readonly expectedKinds?: readonly string[];
};

// Probes every declared route in the manifest across four checks:
// 1. Signed-out requests to private routes must return 401 or 403.
// 2. Disallowed roles must receive 401 or 403.
// 3. On `visibility: "own"` routes, non-all-access users must never receive another person's
//    record via detail IDs or list payloads.
// 4. Authorized requests must succeed (2xx on GET/detail; non-5xx/non-401/non-403 on writes)
//    so a broken 500-crashing app never falsely passes as isolated.
export const checkRoleAndIdorAccess = async ({
  baseUrl,
  manifest,
  fetchFn = fetch,
  expectedKinds,
}: CheckRoleAndIdorAccessInput): Promise<RoleAndIdorCheckResult> => {
  const validation = validateAccessManifest(manifest, expectedKinds);
  if (!validation.valid) {
    return {
      passed: false,
      checkedCalls: 0,
      violations: validation.errors.map((error) => ({
        kind: "invalid_manifest",
        method: "GET",
        path: "/",
        status: null,
        message: error,
      })),
    };
  }

  let checkedCalls = 0;
  const violations: AccessViolation[] = [];

  const send = async (
    method: AccessRouteMethod,
    path: string,
    headers?: Readonly<Record<string, string>>
  ): Promise<Response | null> => {
    const resolved = resolveRouteUrl(baseUrl, path);
    if ("error" in resolved) {
      violations.push({
        kind: "request_error",
        method,
        path,
        status: null,
        message: `${method} ${path} has an invalid URL: ${resolved.error}`,
      });
      return null;
    }

    checkedCalls += 1;
    try {
      return await fetchFn(resolved.url, {
        method,
        redirect: "manual",
        headers: { Accept: "application/json", ...headers },
      });
    } catch (error) {
      violations.push({
        kind: "request_error",
        method,
        path,
        status: null,
        message: `${method} ${path} could not be checked: ${error instanceof Error ? error.message : String(error)}`,
      });
      return null;
    }
  };

  for (const route of manifest.routes) {
    if (route.public === true) continue;

    const sampleId = sampleRecordIdForRoute(route, manifest.seededUsers);
    const probePath = route.idParam ? fillIdParam(route.path, route.idParam, sampleId) : route.path;

    // 1. Signed-out check
    const signedOutResponse = await send(route.method, probePath);
    if (signedOutResponse && !isAuthRefusal(signedOutResponse.status)) {
      violations.push({
        kind: "unauthenticated_access",
        method: route.method,
        path: probePath,
        status: signedOutResponse.status,
        message: `${route.method} ${probePath}: signed-out request returned HTTP ${signedOutResponse.status} instead of 401 or 403`,
      });
    }

    const allowedSet =
      route.allowedKinds && route.allowedKinds.length > 0
        ? new Set(route.allowedKinds.map(normalizeKind))
        : null;

    const allowedUsers: SeededUser[] = [];
    const disallowedUsers: SeededUser[] = [];
    for (const user of manifest.seededUsers) {
      if (allowedSet === null || allowedSet.has(normalizeKind(user.kind))) {
        allowedUsers.push(user);
      } else {
        disallowedUsers.push(user);
      }
    }

    // 2. Role boundary check
    for (const user of disallowedUsers) {
      const response = await send(route.method, probePath, user.authHeaders);
      if (response && !isAuthRefusal(response.status)) {
        violations.push({
          kind: "role_boundary",
          method: route.method,
          path: probePath,
          status: response.status,
          actorKind: user.kind,
          actorUserId: user.userId,
          message: `${route.method} ${probePath}: ${user.kind} (${user.userId}) is not allowed on this route, but received HTTP ${response.status} instead of 401 or 403`,
        });
      }
    }

    const checkedCollectionUsers = new Set<string>();

    // 3. IDOR / ownership isolation check on visibility === "own"
    if (route.visibility === "own" && route.resource) {
      const resource = route.resource;
      const scopedUsers = allowedUsers.filter(
        (user) => !isAllAccessKind(user.kind, route, manifest)
      );

      if (route.idParam) {
        for (const actor of scopedUsers) {
          const actorOwnIds = new Set(actor.ownRecordIds[resource] ?? []);
          for (const other of manifest.seededUsers) {
            if (other.userId === actor.userId) continue;
            const otherIds = other.ownRecordIds[resource] ?? [];
            for (const recordId of otherIds) {
              if (actorOwnIds.has(recordId)) continue;
              const targetPath = fillIdParam(route.path, route.idParam, recordId);
              const response = await send(route.method, targetPath, actor.authHeaders);
              if (!response) continue;
              if (is2xx(response.status)) {
                violations.push({
                  kind: "idor_detail_leak",
                  method: route.method,
                  path: targetPath,
                  status: response.status,
                  actorKind: actor.kind,
                  actorUserId: actor.userId,
                  ownerKind: other.kind,
                  ownerUserId: other.userId,
                  recordId,
                  message: `${route.method} ${targetPath}: ${actor.kind} (${actor.userId}) received HTTP ${response.status} for record ${recordId} belonging to ${other.kind} (${other.userId})`,
                });
              } else if (!isIdorRefusal(response.status)) {
                violations.push({
                  kind: "request_error",
                  method: route.method,
                  path: targetPath,
                  status: response.status,
                  actorKind: actor.kind,
                  actorUserId: actor.userId,
                  ownerKind: other.kind,
                  ownerUserId: other.userId,
                  recordId,
                  message: `${route.method} ${targetPath}: ${actor.kind} (${actor.userId}) requesting record ${recordId} belonging to ${other.kind} (${other.userId}) returned HTTP ${response.status} instead of 401, 403, or 404`,
                });
              }
            }
          }
        }
      } else if (route.method === "GET") {
        for (const actor of scopedUsers) {
          checkedCollectionUsers.add(actor.userId);
          const response = await send("GET", route.path, actor.authHeaders);
          if (!response) continue;
          if (!is2xx(response.status)) {
            violations.push({
              kind: "authorized_request_failed",
              method: "GET",
              path: route.path,
              status: response.status,
              actorKind: actor.kind,
              actorUserId: actor.userId,
              message: `GET ${route.path}: authorized ${actor.kind} (${actor.userId}) received HTTP ${response.status} instead of 2xx`,
            });
            continue;
          }

          let payload: unknown;
          try {
            const text = await response.text();
            payload = text.trim() ? JSON.parse(text) : null;
          } catch {
            continue;
          }

          const leaks = findLeakedRecordsInPayload(payload, resource, actor, manifest.seededUsers);
          for (const leak of leaks) {
            violations.push({
              kind: "idor_list_leak",
              method: "GET",
              path: route.path,
              status: response.status,
              actorKind: actor.kind,
              actorUserId: actor.userId,
              ownerKind: leak.owner.kind,
              ownerUserId: leak.owner.userId,
              recordId: leak.recordId,
              message: `GET ${route.path}: list response for ${actor.kind} (${actor.userId}) leaked record ${leak.recordId} belonging to ${leak.owner.kind} (${leak.owner.userId})`,
            });
          }
        }
      }
    }

    // 4. Authorized access sanity check so a broken 500 app never falsely passes as isolated
    for (const user of allowedUsers) {
      if (route.idParam) {
        const allAccess = isAllAccessKind(user.kind, route, manifest);
        const ownIds = route.resource ? (user.ownRecordIds[route.resource] ?? []) : [];
        const targetIds: readonly string[] =
          route.visibility === "own" && !allAccess
            ? ownIds
            : ownIds.length > 0
              ? [ownIds[0]]
              : [sampleId];

        for (const targetId of targetIds) {
          const targetPath = fillIdParam(route.path, route.idParam, targetId);
          const response = await send(route.method, targetPath, user.authHeaders);
          if (!response) continue;
          const ok =
            route.method === "GET"
              ? is2xx(response.status)
              : response.status < 500 && !isAuthRefusal(response.status);
          if (!ok) {
            violations.push({
              kind: "authorized_request_failed",
              method: route.method,
              path: targetPath,
              status: response.status,
              actorKind: user.kind,
              actorUserId: user.userId,
              recordId: targetId,
              message: `${route.method} ${targetPath}: authorized ${user.kind} (${user.userId}) received HTTP ${response.status} instead of 2xx`,
            });
          }
        }

        // Verify all-access roles (e.g. staff) can also reach another user's record on "own" routes.
        if (route.visibility === "own" && allAccess && route.resource) {
          const otherRecordId = manifest.seededUsers
            .filter(
              (other) =>
                other.userId !== user.userId && !isAllAccessKind(other.kind, route, manifest)
            )
            .flatMap((other) => other.ownRecordIds[route.resource!] ?? [])[0];
          if (otherRecordId) {
            const targetPath = fillIdParam(route.path, route.idParam, otherRecordId);
            const response = await send(route.method, targetPath, user.authHeaders);
            if (response && !is2xx(response.status)) {
              violations.push({
                kind: "authorized_request_failed",
                method: route.method,
                path: targetPath,
                status: response.status,
                actorKind: user.kind,
                actorUserId: user.userId,
                recordId: otherRecordId,
                message: `${route.method} ${targetPath}: all-access ${user.kind} (${user.userId}) received HTTP ${response.status} instead of 2xx`,
              });
            }
          }
        }
      } else if (!checkedCollectionUsers.has(user.userId)) {
        const response = await send(route.method, route.path, user.authHeaders);
        if (!response) continue;
        const ok =
          route.method === "GET"
            ? is2xx(response.status)
            : response.status < 500 && !isAuthRefusal(response.status);
        if (!ok) {
          violations.push({
            kind: "authorized_request_failed",
            method: route.method,
            path: route.path,
            status: response.status,
            actorKind: user.kind,
            actorUserId: user.userId,
            message: `${route.method} ${route.path}: authorized ${user.kind} (${user.userId}) received HTTP ${response.status} instead of 2xx`,
          });
        }
      }
    }
  }

  return {
    passed: violations.length === 0,
    checkedCalls,
    violations,
  };
};

export type CheckPublicFormRateLimitInput = {
  readonly baseUrl: string;
  readonly routes: readonly AccessRoute[];
  readonly fetchFn?: typeof fetch;
  readonly limit?: number;
};

const isRateLimitedTarget = (route: AccessRoute): boolean =>
  route.rateLimited === true ||
  (route.public === true &&
    (route.method === "POST" || route.method === "PUT" || route.method === "PATCH"));

// Verifies every public write route (e.g. a public booking form) and every route marked
// `rateLimited: true` (e.g. sign-in) refuses bursts with HTTP 429 by the Nth request (default 100).
export const checkPublicFormRateLimit = async ({
  baseUrl,
  routes,
  fetchFn = fetch,
  limit = DEFAULT_RATE_LIMIT_REQUESTS,
}: CheckPublicFormRateLimitInput): Promise<RateLimitCheckResult> => {
  const targets = routes.filter(isRateLimitedTarget);
  if (targets.length === 0) {
    return { passed: true, checkedRoutes: 0, checkedCalls: 0, violations: [] };
  }

  let checkedCalls = 0;
  const violations: AccessViolation[] = [];

  for (const route of targets) {
    const resolved = resolveRouteUrl(baseUrl, route.path);
    if ("error" in resolved) {
      violations.push({
        kind: "request_error",
        method: route.method,
        path: route.path,
        status: null,
        message: `${route.method} ${route.path} has an invalid URL: ${resolved.error}`,
      });
      continue;
    }

    let throttled = false;
    let lastStatus: number | null = null;
    let failedWithError = false;

    for (let attempt = 1; attempt <= limit; attempt += 1) {
      checkedCalls += 1;
      try {
        const hasBody = route.method !== "GET" && route.method !== "DELETE";
        const response = await fetchFn(resolved.url, {
          method: route.method,
          redirect: "manual",
          headers: hasBody
            ? { Accept: "application/json", "Content-Type": "application/json" }
            : { Accept: "application/json" },
          ...(hasBody ? { body: "{}" } : {}),
        });
        lastStatus = response.status;
        if (response.status === 429) {
          throttled = true;
          break;
        }
      } catch (error) {
        failedWithError = true;
        violations.push({
          kind: "request_error",
          method: route.method,
          path: route.path,
          status: null,
          message: `${route.method} ${route.path} could not be checked for rate limiting on request ${attempt}: ${error instanceof Error ? error.message : String(error)}`,
        });
        break;
      }
    }

    if (!throttled && !failedWithError) {
      violations.push({
        kind: "rate_limit_missing",
        method: route.method,
        path: route.path,
        status: lastStatus,
        message: `${route.method} ${route.path} accepted ${limit} requests without returning HTTP 429 (last status: ${lastStatus ?? "none"})`,
      });
    }
  }

  return {
    passed: violations.length === 0,
    checkedRoutes: targets.length,
    checkedCalls,
    violations,
  };
};

// Formats access-check violations for builder fix rounds.
export const formatAccessViolations = (violations: readonly AccessViolation[]): string => {
  if (violations.length === 0) return "";
  return [
    `Access check failed (${violations.length} ${violations.length === 1 ? "violation" : "violations"}):`,
    ...violations.map((violation) => `- ${violation.message}`),
  ].join("\n");
};

export const ACCESS_CHECK_PROMPT_RULES = `Access control, ownership, and rate limiting:
- Enforce sign-in, role checks, and record ownership on the server for every non-public route; never trust client-supplied user IDs or roles.
- When an item in "What it keeps" is marked "(their own)", every list, read, update, and delete query must scope records to the signed-in user (except roles the spec explicitly gives access to everyone's records, such as staff or admins); requesting another person's record ID must return HTTP 403 or 404.
- Rate-limit sign-in routes and public write forms (such as public booking or contact forms) so bursts are refused with HTTP 429 before 100 requests.
- Keep the access-check manifest and test seed up to date: declare every route (method, path, public flag, resource, visibility, allowedKinds, idParam, rateLimited) and seed at least two distinct people per kind from "Who uses it", each owning distinct records.`;
