import { initTRPC, TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import superjson from "superjson";
import type { z } from "zod";
import {
  acceptInviteSchema,
  accessChangeSchema,
  addNoteSchema,
  adminListSchema,
  ADMIN_ROLE,
  answerQuestionSchema,
  appealTakedownSchema,
  appReportSchema,
  applyAnswerChangeSchema,
  askQuestionSchema,
  auditQuerySchema,
  buildIdSchema,
  pictureSchema,
  businessStateSchema,
  changeRequestSchema,
  checkHeadsUpSchema,
  closeBusinessSchema,
  confirmCheckSchema,
  connectDomainSchema,
  deleteAccountSchema,
  deleteBusinessNowSchema,
  editChangeSchema,
  editPlanItemSchema,
  estimateChangeSchema,
  eventsQuerySchema,
  fileIdSchema,
  helpMessageSchema,
  impersonateSchema,
  incidentSelectionSchema,
  inviteTokenSchema,
  moderationListSchema,
  newBusinessSchema,
  newPlanItemSchema,
  newProjectSchema,
  notifyIncidentSchema,
  periodSchema,
  planItemIdSchema,
  previewAnswerChangeSchema,
  projectIdSchema,
  projectIdsSchema,
  readWebsiteSchema,
  recordIncidentSchema,
  removeMemberSchema,
  renameAccountSchema,
  renameFileSchema,
  renameProjectSchema,
  reportStatsSchema,
  restoreProjectSchema,
  runLifecycleSweepSchema,
  setFeaturesSchema,
  setLifecycleExemptSchema,
  setMovingOverDismissedSchema,
  setMovingOverStepSchema,
  setOrphanDeleteEnabledSchema,
  setProjectTierSchema,
  setSpendingLimitsSchema,
  setSupportNoticeSchema,
  sharedDomainTokenSchema,
  signInMethodIdSchema,
  sessions,
  takeOfflineProjectSchema,
  tenantIdSchema,
  unbuildableRequestSchema,
  upholdAppealSchema,
  usageMonthSchema,
  usageQuerySchema,
  users,
} from "./db/schema.ts";
import { clientAddress } from "./services/accessRequests.ts";
import {
  acceptInvite,
  approveAccess,
  createBusiness,
  getInvite,
  joinByInvite,
  grantAdminRole,
  listAdmins,
  removeAccess,
  revokeAdmin,
} from "./services/access.ts";
import {
  deleteAccount,
  disconnectMethod,
  exportAccount,
  getAccount,
  renameAccount,
  signOutOthers,
} from "./services/account.ts";
import {
  createDbEmailStore,
  getEmailPreferences,
  setEmailPreferences,
  setEmailPreferencesSchema,
  type PlatformEmailService,
} from "./services/email.ts";
import { askProjectQuestion, listProjectQuestions, type Asker } from "./services/ask.ts";
import {
  appInviteIdSchema,
  getProjectAccess,
  inviteAppUser,
  inviteAppUserSchema,
  removeAppInvite,
  resendAppInvite,
  setAccessModeSchema,
  setProjectAccessMode,
} from "./services/appAccess.ts";
import {
  browseAppTable,
  browseTableSchema,
  describeAppDatabase,
  findAppDataProject,
  listProjectDatabaseCopies,
  previewAppImport,
  previewImportSchema,
  runAppImport,
  runImportSchema,
  undoAppImport,
  undoImportSchema,
  type AppDataProject,
  type AppDbConnector,
} from "./services/appData.ts";
import {
  deletePersonFromApp,
  deletePersonSchema,
  exportPersonData,
  exportPersonSchema,
  searchPersonInApp,
  searchPersonSchema,
} from "./services/personData.ts";
import { getProjectStats, statsQuerySchema } from "./services/appStats.ts";
import { getBusinessActivity } from "./services/activity.ts";
import { getNeedsAttention } from "./services/attention.ts";
import { auditFilters, listAdminActions, withAudit, type Actor } from "./services/audit.ts";
import {
  currentPerson,
  type Auth,
  type Impersonator,
  type Person,
  type Provider,
} from "./services/auth.ts";
import type { Cluster } from "./kube/client.ts";
import type { Acr } from "./services/acr.ts";
import type { AppDatabases } from "./services/appDatabases.ts";
import {
  closeBusiness,
  deleteBusinessEverything,
  getBusinessClosureStatus,
  reopenBusiness,
  type ClosableProject,
} from "./services/businessClose.ts";
import {
  assertBuildIn,
  assertProjectIn,
  businessesOf,
  roleIn,
  removeMember,
  setBusinessState,
  startBusiness,
  startBusinessSchema,
} from "./services/businesses.ts";
import { buildListSchema, listBuilds, listEvents } from "./services/builds.ts";
import { estimateChangeRequest } from "./services/estimate.ts";
import { buildResults, plannedChecks, stagingResults } from "./services/featureChecks.ts";
import { getPicture } from "./services/pictures.ts";
import { listSummaries } from "./services/summaries.ts";
import {
  getBusiness,
  hostedResources,
  listBusinesses,
  listHostedProjects,
  listPeople,
} from "./services/directory.ts";
import {
  connectProjectDomain,
  getProjectDomain,
  getSharedDomainSteps,
  removeProjectDomain,
  verifyProjectDomain,
  type DnsResolver,
} from "./services/domains.ts";
import {
  AskUnavailableError,
  BUILDS_OFF,
  BUSINESS_SUSPENDED,
  BadInputError,
  BusinessSuspendedError,
  ConflictError,
  ForbiddenError,
  InterviewUnavailableError,
  MockupUnavailableError,
  NotFoundError,
  ReaderUnavailableError,
  TooManyRequestsError,
} from "./services/errors.ts";
import type { FileReader } from "./services/fileReader.ts";
import type { FileScanner } from "./services/fileScan.ts";
import type { FileStore } from "./services/fileStore.ts";
import type { Forgejo } from "./services/forgejo.ts";
import {
  listOrphans,
  reconcileOrphans,
  setOrphanDeleteEnabled,
  type CloudInventory,
} from "./services/orphans.ts";
import { runLifecycleSweep, setBusinessLifecycleExemption } from "./services/lifecycle.ts";
import {
  findAffectedProjects,
  listSecurityIncidents,
  listTenantSecurityNotices,
  notifySecurityIncident,
  recordSecurityIncident,
} from "./services/incidents.ts";
import type { ResourceReader } from "./services/resources.ts";
import {
  closeReviewSchema,
  listReviewItems,
  pageReviewItems,
  reviewListSchema,
  reviewOpen,
  writeClosure,
} from "./services/review.ts";
import { businessTime, usageSummary } from "./services/usageSummary.ts";
import { getTenantUsageSummary, setTenantSpendingLimits } from "./services/metering.ts";
import {
  getAnnualReportStats,
  getProjectModeration,
  listModerationTakedowns,
  restoreTakenOfflineProject,
  submitAppeal,
  takeProjectOffline,
  upholdAppeal,
} from "./services/moderation.ts";
import { getMovingOver, setMovingOverDismissed, setMovingOverStep } from "./services/movingOver.ts";
import { deleteFile, listFiles, readFileIntoProposals, renameFile } from "./services/files.ts";
import {
  confirmProjectCheck,
  evaluateTextHeadsUps,
  getProjectHeadsUps,
} from "./services/headsUps.ts";
import {
  addNote,
  addPlanItem,
  answerQuestion,
  applyAnswerChange,
  depthSchema,
  getInterview,
  previewAnswerChange,
  removePlanItem,
  restartInterview,
  restartInterviewSchema,
  setInterviewDepth,
  startInterview,
  startInterviewSchema,
  updatePlanItem,
  type Interviewer,
} from "./services/interview.ts";
import {
  correctReadBack,
  correctReadBackSchema,
  getReadBack,
  writeReadBack,
  type ReadBackWriter,
} from "./services/readBack.ts";
import {
  getBusiness as getOwnBusiness,
  invitationSchema,
  inviteToBusiness,
  memberRoleSchema,
  memberSchema,
  reissueInvitation,
  removeMember as removeFromBusiness,
  setMemberRole,
  transferOwnership,
  updateBusiness,
  updateBusinessSchema,
  withdrawInvitation,
} from "./services/members.ts";
import { lookSchema, siteSchema } from "./services/site.ts";
import { getDesign, pickLook, pickLookSchema } from "./services/designs.ts";
import {
  approveProjectMockups,
  correctMockupSchema,
  correctProjectMockup,
  generateProjectMockups,
  getProjectMockups,
  type MockupGenerator,
} from "./services/mockups.ts";
import { listProjectsBehindTemplate, upgradeAllBehindTemplate } from "./services/templateSweep.ts";
import { getProjectTier, setProjectTierByAdmin } from "./services/tiers.ts";
import { readWebsite, type WebsiteDeps } from "./services/website.ts";
import {
  approveSpec,
  bringBackVersion,
  buildWaitingChanges,
  createProject,
  deleteProject,
  discardStaging,
  editQueuedChange,
  generateSpec,
  getProject,
  getProjectLook,
  listProjects,
  promoteStaging,
  removeQueuedChange,
  rollBackProduction,
  rollBackSchema,
  RollBackRefusedError,
  requestChange,
  setFeatures,
  renameProject,
  setProjectLook,
  setSite,
  startProject,
  stopProject,
  updateProjectTemplate,
  versionTargetSchema,
  workFromVersion,
  type Deps,
} from "./services/projects.ts";
import {
  getSupportNotice,
  recordUnbuildableRequest,
  sendHelpMessage,
  setSupportNotice,
  submitAppReport,
  type HelpMessageNotifier,
} from "./services/support.ts";

// What the process holds for every request.
export type AppContext = Deps &
  Omit<WebsiteDeps, "db"> & {
    readonly interviewer: Interviewer;
    // Absent (as in most tests), the read-back cannot be written; see services/readBack.ts.
    readonly readBackWriter?: ReadBackWriter;
    // "Ask about your app" assistant (#339); absent in tests that never call ask.question.
    readonly asker?: Asker;
    readonly askDailyLimit?: number;
    // Pre-build screen mockup generator (#343); absent in tests that never call mockups.generate.
    readonly mockupGenerator?: MockupGenerator;
    readonly files: FileStore;
    readonly reader: FileReader;
    readonly scanner?: FileScanner;
    // What hosted projects take up, read from the container runtime and the disk when asked.
    readonly resources: ResourceReader;
    // Review records live under this directory (services/review.ts). Absent in tests that
    // never open the review list: it is empty, and closing an item is not found.
    readonly dataDir?: string;
    // Forgejo client in Kubernetes mode, for downloading a project's code zip and business teardown.
    readonly forgejo?: Pick<Forgejo, "archiveZip"> &
      Partial<Pick<Forgejo, "deleteRepo" | "deleteOrg">>;
    // Cloud cleanup adapters used by owner-initiated immediate business deletion (#336).
    readonly cluster?: Pick<Cluster, "remove">;
    readonly appDatabases?: Pick<AppDatabases, "drop">;
    readonly acr?: Partial<Pick<Acr, "deleteImages">>;
    readonly removeProject?: (project: ClosableProject) => Promise<void>;
    // Cloud inventory adapters for on-demand admin orphan scans (#337); absent in tests/host-only mode.
    readonly orphanInventory?: CloudInventory;
    readonly auth: Auth;
    // The sign-in providers that have credentials, for the sign-in page.
    readonly providers: readonly Provider[];
    // SCHMEIDE_BUILDS=admins: builds are on for platform admins and off for everyone else.
    readonly buildsAdminsOnly?: boolean;
    // The design team (SCHMEIDE_DESIGN_TEAM); absent is off.
    readonly designTeam?: boolean;
    // Outbound support inbox notifier for help messages (#90, ready for #88).
    readonly notifyHelpMessage?: HelpMessageNotifier;
    // Resolves the current HEAD commit of schmeide/template (#213). Absent in tests that do not
    // test template updates, so they never touch git or the network.
    readonly latestTemplateSha?: () => Promise<string | null>;
    // Fetcher and hosting mode for on-demand app stats refresh (#350).
    readonly statsFetch?: typeof fetch;
    readonly statsKubernetes?: boolean;
    // Platform email service and public base URL for admin-triggered owner notices (#279).
    readonly email?: PlatformEmailService;
    readonly publicUrl?: string;
    // Connector to a built app's own Postgres database (#85); absent when apps have no live DB.
    readonly appDbConnector?: AppDbConnector;
    // Optional pre-delete safety copy hook before removing one person's data (#268).
    readonly takeAppDbCopy?: (project: AppDataProject) => Promise<void>;
    // Custom domain DNS lookup, apps domain target, and optional TLS readiness check (#87).
    readonly dns?: DnsResolver;
    readonly appsDomain?: string;
    readonly isDomainCertReady?: (input: {
      readonly projectId: number;
      readonly domain: string;
    }) => Promise<boolean>;
  };

// Whether this caller may build: never with builds off, and with builds for admins only, only a
// platform admin. An admin viewing as a customer is not one then (auth.ts), so builds nothing.
const canBuild = (ctx: AppContext, person: Person): boolean =>
  !ctx.buildsOff && (!ctx.buildsAdminsOnly || person.admin);

export type Context = AppContext & {
  readonly headers: Headers;
  // Client IP from the proxy or socket, for rate-limiting public mutations.
  readonly clientIp?: string;
  // Cookies to set on the answer: sent only when every call in the request succeeded (app.ts),
  // so a session an audit row failed to record never reaches the browser.
  readonly responseCookies: string[];
};

// Stack traces in error responses are opt-in (SCHMEIDE_ENV=development, set by the Makefile), never
// inferred from NODE_ENV, so a deployed image cannot leak file paths by accident.
const t = initTRPC.context<Context>().create({
  transformer: superjson,
  // A refused roll back names the copies of the information it can go back with instead.
  errorFormatter: ({ shape, error }) =>
    error.cause instanceof RollBackRefusedError
      ? {
          ...shape,
          data: { ...shape.data, copies: error.cause.copies, reason: error.cause.reason },
        }
      : shape,
  isDev: process.env.SCHMEIDE_ENV === "development",
});

const procedure = t.procedure.use(async ({ next }) => {
  const result = await next();
  if (!result.ok) {
    const cause = result.error.cause;
    if (cause instanceof NotFoundError)
      throw new TRPCError({ code: "NOT_FOUND", message: cause.message });
    if (cause instanceof BadInputError)
      throw new TRPCError({ code: "BAD_REQUEST", message: cause.message, cause });
    if (cause instanceof ConflictError)
      throw new TRPCError({ code: "CONFLICT", message: cause.message, cause });
    if (cause instanceof ForbiddenError)
      throw new TRPCError({ code: "FORBIDDEN", message: cause.message, cause });
    if (cause instanceof TooManyRequestsError)
      throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: cause.message, cause });
    if (cause instanceof BusinessSuspendedError) throw suspended();
    // The UI falls back to typed requests, or offers to try again.
    if (
      cause instanceof InterviewUnavailableError ||
      cause instanceof ReaderUnavailableError ||
      cause instanceof AskUnavailableError ||
      cause instanceof MockupUnavailableError
    )
      throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: cause.message, cause });
  }
  return result;
});

// What tRPC itself answers for a path with no procedure behind it.
const noProcedure = (path: string) =>
  new TRPCError({ code: "NOT_FOUND", message: `No procedure found on path "${path}"` });

// What a member of a suspended business is answered: a code of its own, so the client shows the
// suspended page rather than an error.
const suspended = () => new TRPCError({ code: "PRECONDITION_FAILED", message: BUSINESS_SUSPENDED });

const actorOf = (admin: Impersonator): Actor => ({ id: admin.id, label: admin.email });

// The header a person in several businesses names the one they are working in with.
export const BUSINESS_HEADER = "x-schmeide-business";

// Everything below `open` needs a signed-in, approved caller, and acts inside one of their
// businesses: the one the header names when they belong to it, otherwise their first that is not
// suspended. A suspended one is refused here, for tRPC and the uploads route alike, and so for an
// admin viewing the app as a member too.
const open = procedure;
export const SIGN_IN_FIRST = "Sign in to continue";
export const NOT_IN_A_BUSINESS = "You are not in a business";

// The business the person works in: the one the header names when they belong to it, otherwise
// their first that is not suspended. None for someone not yet through first-run setup, or an admin.
const workingIn = async (ctx: Pick<AppContext, "db">, person: Person, headers: Headers) => {
  const businesses = await businessesOf(ctx.db, person);
  const asked = Number(headers.get(BUSINESS_HEADER));
  return (
    businesses.find(({ id }) => id === asked) ??
    businesses.find(({ suspended }) => !suspended) ??
    businesses[0]
  );
};

export const callerOf = async (
  ctx: Pick<AppContext, "auth" | "db">,
  headers: Headers
): Promise<{ readonly person: Person; readonly tenantId: number } | null> => {
  const person = await currentPerson(ctx, headers);
  if (!person) return null;
  const business = await workingIn(ctx, person, headers);
  // Someone not yet through first-run setup, or an admin, has none (businessesOf). The uploads
  // route answers both with a 403.
  if (!business) throw new TRPCError({ code: "FORBIDDEN", message: NOT_IN_A_BUSINESS });
  if (business.suspended) throw suspended();
  return { person, tenantId: business.id };
};

// While an admin views the app as the person, every write is first recorded against the admin,
// naming the person, the business, and what was called: a procedure path, or "files.upload" for
// the upload route (uploads.ts). Written before the input is read, so an attempt is on record
// even when it is refused.
export const recordWrite = async (
  ctx: Pick<AppContext, "db">,
  { person, tenantId }: { readonly person: Person; readonly tenantId: number | null },
  what: string
): Promise<void> => {
  const { impersonatedBy } = person;
  if (impersonatedBy)
    await withAudit(ctx.db, actorOf(impersonatedBy), "impersonation.write", async (_tx, audit) =>
      audit({ targetUserId: person.id, targetTenantId: tenantId, detail: what })
    );
};

const signedIn = procedure.use(async ({ ctx, type, path, next }) => {
  const caller = await callerOf(ctx, ctx.headers);
  if (!caller) throw new TRPCError({ code: "UNAUTHORIZED", message: SIGN_IN_FIRST });
  if (type === "mutation") await recordWrite(ctx, caller, path);
  return next({ ctx: { ...ctx, ...caller } });
});

// About the signed-in person, not a business, so it works before first-run setup too: their own
// account. Writes while an admin views as them are recorded against the business they work in,
// or none when they have none.
const personal = procedure.use(async ({ ctx, type, path, next }) => {
  const person = await currentPerson(ctx, ctx.headers);
  if (!person) throw new TRPCError({ code: "UNAUTHORIZED", message: SIGN_IN_FIRST });
  if (type === "mutation") {
    const business = await workingIn(ctx, person, ctx.headers);
    await recordWrite(ctx, { person, tenantId: business?.id ?? null }, path);
  }
  return next({ ctx: { ...ctx, person } });
});

// For a signed-in person who may be in no business yet: first-run setup. Viewing as someone is
// recorded like every write, then refused: the person would find a business they did not make.
const newcomer = procedure.use(async ({ ctx, path, next }) => {
  const person = await currentPerson(ctx, ctx.headers);
  if (!person) throw new TRPCError({ code: "UNAUTHORIZED", message: SIGN_IN_FIRST });
  if (person.impersonatedBy) {
    await recordWrite(ctx, { person, tenantId: null }, path);
    throw new TRPCError({ code: "FORBIDDEN", message: "Not while viewing as someone else" });
  }
  return next({ ctx: { ...ctx, person } });
});

// The only procedures that read across businesses, for people with the platform role. Anyone
// else, signed out included, gets exactly what tRPC answers for a path with no procedure, so the
// admin area cannot be found by asking. It runs before input is read, so input reveals nothing.
const admin = procedure.use(async ({ ctx, path, next }) => {
  const person = await currentPerson(ctx, ctx.headers);
  if (!person?.admin) throw noProcedure(path);
  return next({ ctx: { ...ctx, person } });
});

// For a session an admin views the app through; to anyone else, exactly a missing procedure.
const impersonating = procedure.use(async ({ ctx, path, next }) => {
  const person = await currentPerson(ctx, ctx.headers);
  if (!person?.impersonatedBy) throw noProcedure(path);
  return next({ ctx: { ...ctx, person, impersonator: person.impersonatedBy } });
});

// Refused while an admin views the app as the person: what changes how the person signs in
// (`/auth` is refused as a whole in app.ts; the account's sign-in methods, devices and deletion
// here), and anything that charges money (#82 builds its
// payment procedures with `.use(refuseImpersonation)`).
const refuseImpersonation = t.middleware(async ({ ctx, next }) => {
  if ((await currentPerson(ctx, ctx.headers))?.impersonatedBy)
    throw new TRPCError({ code: "FORBIDDEN", message: "Not while viewing as someone else" });
  return next();
});

// The only way to declare an admin write: `adminMutation("business.suspend").input(...)
// .mutation(({ ctx }) => ...)`. The handler writes through `ctx.db`, a transaction that also
// stores the audit row, and names whom it acted on with `ctx.audit({ targetUserId, ... })`. When
// it throws, neither is stored. audit.test.ts fails for an admin mutation built any other way.
export const adminMutation = (action: string) =>
  admin.use(({ ctx, next }) =>
    withAudit(ctx.db, { id: ctx.person.id, label: ctx.person.email }, action, async (tx, audit) => {
      const result = await next({ ctx: { ...ctx, db: tx, audit } });
      // tRPC hands a failed handler back as a result; throwing it rolls the transaction back.
      if (!result.ok) throw result.error;
      return result;
    })
  );

const canUpdateTemplate = async (
  ctx: Pick<AppContext, "db"> & { readonly tenantId: number; readonly person: Person }
): Promise<boolean> =>
  ctx.person.admin ||
  Boolean(ctx.person.impersonatedBy) ||
  (await roleIn(ctx.db, ctx.tenantId, ctx.person.id)) === "owner";

const ownerOnly = signedIn.use(async ({ ctx, next }) => {
  if ((await roleIn(ctx.db, ctx.tenantId, ctx.person.id)) !== "owner")
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only an owner of this business can do this. Ask an owner to do it, or to make you an owner.",
    });
  return next();
});

// A procedure about one project (`id`) or one build (`buildId`). Either in another business
// answers NOT_FOUND, exactly as one that does not exist.
const onProject = <Schema extends z.ZodType<{ readonly id: number }>>(schema: Schema) =>
  signedIn.input(schema).use(async ({ ctx, input, next }) => {
    await assertProjectIn(ctx.db, ctx.tenantId, input.id);
    return next();
  });
// A procedure about one project that builds, deploys, or stops it. A caller who may not build gets
// the services as with builds off, so exactly what builds off answers.
const building = <Schema extends z.ZodType<{ readonly id: number }>>(schema: Schema) =>
  onProject(schema).use(({ ctx, next }) =>
    next({ ctx: { ...ctx, buildsOff: !canBuild(ctx, ctx.person) } })
  );
const onBuild = <Schema extends z.ZodType<{ readonly buildId: number }>>(schema: Schema) =>
  signedIn.input(schema).use(async ({ ctx, input, next }) => {
    await assertBuildIn(ctx.db, ctx.tenantId, input.buildId);
    return next();
  });

export const appRouter = t.router({
  session: t.router({
    // Who is calling. Signed out, or taken off the approved list, is a null person.
    get: open.query(async ({ ctx }) => {
      const person = await currentPerson(ctx, ctx.headers);
      return {
        person: person && {
          name: person.name,
          email: person.email,
          ...(person.admin && { role: "admin" as const }),
        },
        // The admin viewing the app as this person, for the banner; null otherwise.
        impersonatedBy: person?.impersonatedBy
          ? { name: person.impersonatedBy.name, email: person.impersonatedBy.email }
          : null,
        businesses: person ? await businessesOf(ctx.db, person) : [],
        providers: ctx.providers,
        // SCHMEIDE_BUILDS=off: the server hosts nothing, for the admin resources pages.
        buildsOff: ctx.buildsOff ?? false,
        // When false, the client offers this caller no build, and says why.
        canBuild: person !== null && canBuild(ctx, person),
      };
    }),
  }),
  // Every procedure here is built on `admin`; admin.test.ts walks them all as a customer.
  admin: t.router({
    whoami: admin.query(({ ctx }) => ({ name: ctx.person.name, email: ctx.person.email })),
    audit: t.router({
      list: admin
        .input(auditQuerySchema)
        .query(({ ctx, input }) => listAdminActions(ctx.db, input)),
      filters: admin.query(({ ctx }) => auditFilters(ctx.db)),
    }),
    // Flagged requests, tier changes, refused uploads, app reports, and repeated refusals.
    review: t.router({
      list: admin.input(reviewListSchema).query(async ({ ctx, input }) => {
        const items = ctx.dataDir ? await listReviewItems(ctx.db, ctx.dataDir) : [];
        return pageReviewItems(items, input.cursor, input.limit);
      }),
      open: admin.query(async ({ ctx }) =>
        reviewOpen(ctx.dataDir ? await listReviewItems(ctx.db, ctx.dataDir) : [])
      ),
      close: adminMutation("review.close")
        .input(closeReviewSchema)
        .mutation(async ({ ctx, input }) => {
          if (!ctx.dataDir) throw new NotFoundError("That review item does not exist");
          const items = await listReviewItems(ctx.db, ctx.dataDir);
          const item = items.find((entry) => entry.id === input.id);
          if (!item) throw new NotFoundError("That review item does not exist");
          const recorded = await writeClosure(
            ctx.dataDir,
            item,
            { disposition: input.disposition, reason: input.reason },
            ctx.person.email
          );
          ctx.audit({ targetTenantId: recorded.targetTenantId, detail: recorded.detail });
          return null;
        }),
    }),
    // Every business and every person, read-only; see services/directory.ts.
    businesses: t.router({
      list: admin.input(adminListSchema).query(({ ctx, input }) => listBusinesses(ctx.db, input)),
      get: admin.input(tenantIdSchema).query(({ ctx, input }) => getBusiness(ctx.db, input.id)),
      // The owner's set-password link is answered here once, only when they have no account yet.
      create: adminMutation("business.create")
        .input(newBusinessSchema)
        .mutation(async ({ ctx, input }) => {
          const { id, created, email, hasAccount, token } = await createBusiness(
            ctx.db,
            ctx.audit,
            input
          );
          return { id, created, email, hasAccount, token: hasAccount ? null : token };
        }),
      removeMember: adminMutation("business.removeMember")
        .input(removeMemberSchema)
        .mutation(({ ctx, input }) => removeMember(ctx.db, ctx.audit, input)),
      // Its members cannot open it and nothing in it builds; its live apps keep running.
      suspend: adminMutation("business.suspend")
        .input(businessStateSchema)
        .mutation(({ ctx, input }) => setBusinessState(ctx.db, ctx.audit, input, "suspended")),
      restore: adminMutation("business.restore")
        .input(businessStateSchema)
        .mutation(({ ctx, input }) => setBusinessState(ctx.db, ctx.audit, input, "active")),
    }),
    people: t.router({
      list: admin.input(adminListSchema).query(({ ctx, input }) => listPeople(ctx.db, input)),
    }),
    // The approved list, as `make access/approve` and `access/remove` change it.
    access: t.router({
      // Approves an address, again or for the first time. The set-password link is answered here
      // once, only for someone with no account yet; anyone else signs in as before.
      approve: adminMutation("access.approve")
        .input(accessChangeSchema)
        .mutation(async ({ ctx, input }) => {
          const { email, hasAccount, token } = await approveAccess(ctx.db, ctx.audit, input.email, {
            reason: input.reason,
          });
          return { email, hasAccount, token: hasAccount ? null : token };
        }),
      // Takes the address off the list and signs them out everywhere. Not an admin, the caller
      // included: that would take the admin area from them without the checks of taking the role.
      remove: adminMutation("access.remove")
        .input(accessChangeSchema)
        .mutation(async ({ ctx, input }) => {
          const [target] = await ctx.db
            .select({ role: users.role })
            .from(users)
            .where(eq(users.email, input.email));
          if (target?.role === ADMIN_ROLE)
            throw new TRPCError({
              code: "FORBIDDEN",
              message: "An admin's access cannot be removed here",
            });
          return removeAccess(ctx.db, ctx.audit, input.email, input.reason);
        }),
    }),
    // Who has the platform role, and making and unmaking admins; see services/access.ts.
    admins: t.router({
      list: admin.query(({ ctx }) => listAdmins(ctx.db)),
      // Someone with no account yet is approved, their link answered here once, and they are an
      // admin from their first sign-in.
      grant: adminMutation("admin.grant")
        .input(accessChangeSchema)
        .mutation(({ ctx, input }) =>
          grantAdminRole(ctx.db, ctx.audit, input.email, { reason: input.reason, invite: true })
        ),
      // Not your own role, and not the last admin's. Ends their sessions and views.
      revoke: adminMutation("admin.revoke")
        .input(accessChangeSchema)
        .mutation(({ ctx, input }) =>
          revokeAdmin(ctx.db, ctx.audit, { ...input, byId: ctx.person.id })
        ),
    }),
    // The list answers from the database alone; what each project takes up is a second call, so
    // a slow or missing container runtime never holds the list back.
    projects: t.router({
      list: admin
        .input(adminListSchema)
        .query(({ ctx, input }) => listHostedProjects(ctx.db, input)),
      resources: admin
        .input(projectIdsSchema)
        .query(({ ctx, input }) => hostedResources(ctx, input.ids)),
      setTier: adminMutation("project.setTier")
        .input(setProjectTierSchema)
        .mutation(({ ctx, input }) =>
          setProjectTierByAdmin(ctx.db, ctx.audit, ctx.dataDir, {
            ...input,
            adminId: ctx.person.id,
          })
        ),
    }),
    // Apps behind schmeide/template, and sweeping upgrades across them (#206).
    templates: t.router({
      behind: admin.query(async ({ ctx }) => {
        const latestTemplateSha = ctx.latestTemplateSha
          ? await ctx.latestTemplateSha().catch(() => null)
          : null;
        return listProjectsBehindTemplate(ctx.db, latestTemplateSha);
      }),
      upgradeAll: adminMutation("templates.upgradeAll").mutation(async ({ ctx }) => {
        if (ctx.buildsOff) throw new ConflictError(BUILDS_OFF);
        const latestTemplateSha = ctx.latestTemplateSha
          ? await ctx.latestTemplateSha().catch(() => null)
          : null;
        const result = await upgradeAllBehindTemplate(ctx, {
          latestSha: latestTemplateSha,
          actorUserId: ctx.person.id,
        });
        ctx.audit({
          detail: `sha=${result.latestTemplateSha.slice(0, 7)} queued=${result.queued} skipped=${result.skipped}`,
        });
        return result;
      }),
    }),
    // Tokens and cost per business, project, model, and kind of run; see services/usageSummary.ts.
    usage: t.router({
      summary: admin.input(usageQuerySchema).query(({ ctx, input }) => usageSummary(ctx.db, input)),
    }),
    // Cloud resources that no longer belong to any live business or project (#337).
    orphans: t.router({
      list: admin.query(({ ctx }) => listOrphans(ctx.db)),
      setDeleteEnabled: adminMutation("orphans.toggle")
        .input(setOrphanDeleteEnabledSchema)
        .mutation(({ ctx, input }) =>
          setOrphanDeleteEnabled(ctx.db, ctx.audit, ctx.person.id, input)
        ),
      scan: adminMutation("orphans.scan").mutation(async ({ ctx }) => {
        const result = await reconcileOrphans(ctx.db, ctx.orphanInventory ?? {}, {
          actor: { id: ctx.person.id, label: ctx.person.email },
        });
        ctx.audit({
          detail: `scanned ${result.scannedKinds.length} kinds (active=${result.activeCount}, deleted=${result.deletedCount})`,
        });
        return result;
      }),
    }),
    // Daily app and business lifecycle policy: dry-run preview, manual run, and business exemptions (#335).
    lifecycle: t.router({
      preview: admin.query(({ ctx }) =>
        runLifecycleSweep(
          ctx.db,
          {
            email: ctx.email,
            publicUrl: ctx.publicUrl,
            workflows: ctx.workflows,
            taskQueue: ctx.taskQueue,
            buildsOff: ctx.buildsOff,
            dataDir: ctx.dataDir,
            cluster: ctx.cluster,
            appDatabases: ctx.appDatabases,
            forgejo: ctx.forgejo,
            acr: ctx.acr,
            files: ctx.files,
            removeProject: ctx.removeProject,
          },
          { dryRun: true, actor: { id: ctx.person.id, label: ctx.person.email } }
        )
      ),
      run: adminMutation("lifecycle.run")
        .input(runLifecycleSweepSchema)
        .mutation(async ({ ctx, input }) => {
          const result = await runLifecycleSweep(
            ctx.db,
            {
              email: ctx.email,
              publicUrl: ctx.publicUrl,
              workflows: ctx.workflows,
              taskQueue: ctx.taskQueue,
              buildsOff: ctx.buildsOff,
              dataDir: ctx.dataDir,
              cluster: ctx.cluster,
              appDatabases: ctx.appDatabases,
              forgejo: ctx.forgejo,
              acr: ctx.acr,
              files: ctx.files,
              removeProject: ctx.removeProject,
            },
            { dryRun: input.dryRun, actor: { id: ctx.person.id, label: ctx.person.email } }
          );
          ctx.audit({
            detail: `dryRun=${result.dryRun} planned=${result.planned.length} executed=${result.executed.length} errors=${result.errors.length}`,
          });
          return result;
        }),
      setExempt: adminMutation("lifecycle.setExempt")
        .input(setLifecycleExemptSchema)
        .mutation(({ ctx, input }) =>
          setBusinessLifecycleExemption(ctx.db, ctx.audit, {
            ...input,
            adminId: ctx.person.id,
          })
        ),
    }),
    // Known-problem notice shown at the top of the help page (#90).
    support: t.router({
      setNotice: adminMutation("support.notice.set")
        .input(setSupportNoticeSchema)
        .mutation(({ ctx, input }) =>
          setSupportNotice(ctx.db, ctx.audit, ctx.person.id, input.message)
        ),
    }),
    // Acting on reported apps: taking offline, restoring, and resolving appeals (#278).
    moderation: t.router({
      list: admin
        .input(moderationListSchema)
        .query(({ ctx, input }) => listModerationTakedowns(ctx.db, input)),
      takeOffline: adminMutation("moderation.takeOffline")
        .input(takeOfflineProjectSchema)
        .mutation(({ ctx, input }) =>
          takeProjectOffline(ctx.db, ctx.audit, ctx, { ...input, adminId: ctx.person.id })
        ),
      restore: adminMutation("moderation.restore")
        .input(restoreProjectSchema)
        .mutation(({ ctx, input }) =>
          restoreTakenOfflineProject(ctx.db, ctx.audit, ctx, { ...input, adminId: ctx.person.id })
        ),
      upholdAppeal: adminMutation("moderation.upholdAppeal")
        .input(upholdAppealSchema)
        .mutation(({ ctx, input }) =>
          upholdAppeal(ctx.db, ctx.audit, ctx, { ...input, adminId: ctx.person.id })
        ),
    }),
    // Append-only security incident records and owner notifications (#279).
    incidents: t.router({
      list: admin.query(({ ctx }) => listSecurityIncidents(ctx.db)),
      previewAffected: admin
        .input(incidentSelectionSchema)
        .query(({ ctx, input }) => findAffectedProjects(ctx.db, input)),
      record: adminMutation("incident.record")
        .input(recordIncidentSchema)
        .mutation(({ ctx, input }) =>
          recordSecurityIncident(ctx.db, ctx.audit, input, ctx.person.email)
        ),
      notify: adminMutation("incident.notify")
        .input(notifyIncidentSchema)
        .mutation(({ ctx, input }) =>
          notifySecurityIncident(
            ctx.db,
            ctx.audit,
            ctx.email,
            ctx.publicUrl ?? "https://schmeide.app",
            input.id
          )
        ),
    }),
    impersonation: t.router({
      // Switches the caller to a session as the person, for an hour at most (services/auth.ts).
      // Not another admin, not themselves; from inside a view the caller is no admin at all.
      start: adminMutation("impersonation.start")
        .input(impersonateSchema)
        .mutation(async ({ ctx, input }) => {
          const [person] = await ctx.db
            .select({ id: users.id, name: users.name, email: users.email, role: users.role })
            .from(users)
            .where(eq(users.email, input.email));
          if (!person) throw new NotFoundError("Nobody has an account with that email");
          if (person.role === ADMIN_ROLE || person.id === ctx.person.id)
            throw new TRPCError({ code: "FORBIDDEN", message: "An admin cannot be viewed as" });
          ctx.audit({ targetUserId: person.id, detail: input.reason });
          const { headers } = await ctx.auth.api.impersonateUser({
            body: { userId: person.id },
            headers: ctx.headers,
            returnHeaders: true,
          });
          ctx.responseCookies.push(...headers.getSetCookie());
          return { name: person.name, email: person.email };
        }),
    }),
  }),
  // Outside `admin`: the caller is the person at this point, not an admin.
  impersonation: t.router({
    // Back to the admin's own session, recorded against the admin. When that session has gone,
    // the view still ends, signed out.
    stop: impersonating.mutation(({ ctx }) =>
      withAudit(ctx.db, actorOf(ctx.impersonator), "impersonation.stop", async (tx, audit) => {
        audit({ targetUserId: ctx.person.id });
        try {
          const { headers } = await ctx.auth.api.stopImpersonating({
            headers: ctx.headers,
            returnHeaders: true,
          });
          ctx.responseCookies.push(...headers.getSetCookie());
        } catch {
          await tx
            .delete(sessions)
            .where(
              and(
                eq(sessions.userId, ctx.person.id),
                eq(sessions.impersonatedBy, ctx.impersonator.id)
              )
            );
        }
        return null;
      })
    ),
  }),
  // The signed-in person's own account; see services/account.ts.
  account: t.router({
    get: personal.query(({ ctx }) => getAccount(ctx, ctx.person, ctx.headers)),
    rename: personal
      .input(renameAccountSchema)
      .mutation(({ ctx, input }) => renameAccount(ctx.db, ctx.person, input)),
    disconnect: personal
      .use(refuseImpersonation)
      .input(signInMethodIdSchema)
      .mutation(({ ctx, input }) => disconnectMethod(ctx, ctx.person, input, ctx.headers)),
    signOutOthers: personal
      .use(refuseImpersonation)
      .mutation(({ ctx }) => signOutOthers(ctx, ctx.headers)),
    export: personal.query(({ ctx }) => exportAccount(ctx, ctx.person, ctx.headers)),
    getEmailPreferences: personal.query(({ ctx }) =>
      getEmailPreferences(createDbEmailStore(ctx.db), ctx.person.id)
    ),
    setEmailPreferences: personal
      .input(setEmailPreferencesSchema)
      .mutation(({ ctx, input }) =>
        setEmailPreferences(createDbEmailStore(ctx.db), ctx.person.id, input)
      ),
    delete: personal
      .use(refuseImpersonation)
      .input(deleteAccountSchema)
      .mutation(({ ctx, input }) => deleteAccount(ctx.db, ctx.person, input)),
  }),
  // One-time links that let an approved person set a password; see services/access.ts.
  // `next` arrives with the token (a path on this site) and is not stored: the page reads it
  // back from the address after the password is set, so `/go` can run again.
  invites: t.router({
    get: open.input(inviteTokenSchema).query(({ ctx, input }) => getInvite(ctx.db, input.token)),
    accept: open
      .use(refuseImpersonation)
      .input(acceptInviteSchema)
      .mutation(({ ctx, input }) =>
        acceptInvite(ctx, { token: input.token, name: input.name, password: input.password })
      ),
    join: signedIn
      .use(refuseImpersonation)
      .input(inviteTokenSchema)
      .mutation(({ ctx, input }) => joinByInvite(ctx.db, ctx.person, input.token)),
  }),
  // First-run setup, for a person in no business yet; see services/businesses.ts.
  setup: t.router({
    createBusiness: newcomer
      .input(startBusinessSchema)
      .mutation(({ ctx, input }) => startBusiness(ctx.db, ctx.person.id, input)),
  }),
  business: t.router({
    get: signedIn.query(({ ctx }) => getOwnBusiness(ctx.db, ctx.tenantId, ctx.person.id)),
    activity: signedIn.query(({ ctx }) => getBusinessActivity(ctx.db, ctx.tenantId)),
    update: ownerOnly
      .input(updateBusinessSchema)
      .mutation(({ ctx, input }) => updateBusiness(ctx.db, ctx.tenantId, input)),
    invite: ownerOnly
      .input(invitationSchema)
      .mutation(({ ctx, input }) => inviteToBusiness(ctx.db, ctx.tenantId, input.email)),
    reissueInvitation: ownerOnly
      .input(invitationSchema)
      .mutation(({ ctx, input }) => reissueInvitation(ctx.db, ctx.tenantId, input.email)),
    withdrawInvitation: ownerOnly
      .input(invitationSchema)
      .mutation(({ ctx, input }) => withdrawInvitation(ctx.db, ctx.tenantId, input.email)),
    removeMember: ownerOnly
      .input(memberSchema)
      .mutation(({ ctx, input }) => removeFromBusiness(ctx.db, ctx.tenantId, input.userId)),
    leave: signedIn.mutation(({ ctx }) => removeFromBusiness(ctx.db, ctx.tenantId, ctx.person.id)),
    setRole: ownerOnly
      .input(memberRoleSchema)
      .mutation(({ ctx, input }) => setMemberRole(ctx.db, ctx.tenantId, input)),
    transferOwnership: ownerOnly
      .input(memberSchema)
      .mutation(({ ctx, input }) =>
        transferOwnership(ctx.db, ctx.tenantId, ctx.person.id, input.userId)
      ),
    closure: signedIn.query(({ ctx }) => getBusinessClosureStatus(ctx.db, ctx.tenantId)),
    close: ownerOnly
      .use(refuseImpersonation)
      .input(closeBusinessSchema)
      .mutation(({ ctx, input }) =>
        closeBusiness(
          ctx.db,
          { email: ctx.email, publicUrl: ctx.publicUrl },
          {
            tenantId: ctx.tenantId,
            userId: ctx.person.id,
            userEmail: ctx.person.email,
            confirmName: input.confirmName,
            reason: input.reason,
            feedback: input.feedback,
          }
        )
      ),
    reopen: ownerOnly.use(refuseImpersonation).mutation(({ ctx }) =>
      reopenBusiness(
        ctx.db,
        { email: ctx.email, publicUrl: ctx.publicUrl },
        {
          tenantId: ctx.tenantId,
          userId: ctx.person.id,
          userEmail: ctx.person.email,
        }
      )
    ),
    deleteNow: ownerOnly
      .use(refuseImpersonation)
      .input(deleteBusinessNowSchema)
      .mutation(({ ctx, input }) =>
        deleteBusinessEverything(
          ctx.db,
          {
            removeProject: ctx.removeProject,
            cluster: ctx.cluster,
            databases: ctx.appDatabases,
            forgejo: ctx.forgejo,
            acr: ctx.acr,
            files: ctx.files,
            dataDir: ctx.dataDir,
            email: ctx.email,
            publicUrl: ctx.publicUrl,
          },
          {
            tenantId: ctx.tenantId,
            userId: ctx.person.id,
            userEmail: ctx.person.email,
            confirmName: input.confirmName,
            reason: input.reason,
            feedback: input.feedback,
          }
        )
      ),
  }),
  projects: t.router({
    list: signedIn.query(({ ctx }) => listProjects(ctx.db, ctx.tenantId)),
    // Failed builds and spending warnings/limits across the caller's business (#89).
    needsAttention: signedIn.query(({ ctx }) => getNeedsAttention(ctx.db, ctx.tenantId)),
    // Notified security incidents touching this business, with only its own affected apps (#279).
    securityNotices: signedIn.query(({ ctx }) => listTenantSecurityNotices(ctx.db, ctx.tenantId)),
    get: onProject(projectIdSchema).query(async ({ ctx, input }) => {
      const [latestTemplateSha, allowed] = await Promise.all([
        ctx.latestTemplateSha ? ctx.latestTemplateSha().catch(() => null) : Promise.resolve(null),
        canUpdateTemplate(ctx),
      ]);
      return getProject(ctx.db, input.id, {
        latestTemplateSha,
        canUpdateTemplate: allowed,
      });
    }),
    tier: onProject(projectIdSchema).query(({ ctx, input }) =>
      getProjectTier(ctx.db, input.id, { dataDir: ctx.dataDir, tenantId: ctx.tenantId })
    ),
    // Legal and compliance heads-ups and immutable Check confirmations (#80).
    headsUps: onProject(projectIdSchema).query(({ ctx, input }) =>
      getProjectHeadsUps(ctx.db, input.id)
    ),
    checkHeadsUp: onProject(checkHeadsUpSchema).mutation(({ ctx, input }) =>
      evaluateTextHeadsUps(
        ctx.dataDir,
        { tenantId: ctx.tenantId, projectId: input.id },
        {
          text: input.text,
          source: input.source,
          owner: input.owner,
          purpose: input.purpose,
        }
      )
    ),
    confirmCheck: onProject(confirmCheckSchema).mutation(({ ctx, input }) =>
      confirmProjectCheck(ctx.db, {
        projectId: input.id,
        ruleId: input.ruleId,
        userId: ctx.person.id,
      })
    ),
    create: signedIn
      .input(newProjectSchema)
      .mutation(({ ctx, input }) =>
        createProject(ctx.db, { ...input, tenantId: ctx.tenantId, dataDir: ctx.dataDir })
      ),
    setFeatures: onProject(setFeaturesSchema).mutation(({ ctx, input }) =>
      setFeatures(ctx.db, input, { dataDir: ctx.dataDir })
    ),
    generateSpec: onProject(projectIdSchema).mutation(({ ctx, input }) =>
      generateSpec(ctx, input.id)
    ),
    approveSpec: building(projectIdSchema).mutation(({ ctx, input }) =>
      approveSpec(ctx, input.id, ctx.person.id)
    ),
    // How we will know each feature of the spec works (#357): its acceptance checks, written with
    // the spec; services/featureChecks.ts.
    checks: onProject(projectIdSchema).query(({ ctx, input }) => plannedChecks(ctx.db, input.id)),
    // Which features work in the version being worked on, and the checks behind them.
    acceptance: onProject(projectIdSchema).query(({ ctx, input }) =>
      stagingResults(ctx.db, input.id)
    ),
    requestChange: building(changeRequestSchema).mutation(({ ctx, input }) =>
      requestChange(ctx, { ...input, byUserId: ctx.person.id })
    ),
    // Cost and time estimate for a change request before starting it (#81, used by #54).
    estimateChange: onProject(estimateChangeSchema).query(({ ctx, input }) =>
      estimateChangeRequest(ctx.db, input.request)
    ),
    // The deployed app's page title and icon (base64 PNG or ICO); see services/site.ts.
    setSite: building(siteSchema).mutation(({ ctx, input }) => setSite(ctx, input)),
    // The deployed app's main color and logo (base64 PNG, JPEG, or WebP); see services/site.ts.
    look: onProject(projectIdSchema).query(({ ctx, input }) =>
      getProjectLook(ctx.db, ctx.files, input.id)
    ),
    setLook: building(lookSchema).mutation(({ ctx, input }) =>
      setProjectLook(ctx, { ...input, uploadedBy: ctx.person.id })
    ),
    // Production runs what staging runs; or staging goes back to what production runs. Each is a
    // build of its own, recorded with who asked.
    promote: building(projectIdSchema).mutation(({ ctx, input }) =>
      promoteStaging(ctx, { id: input.id, byUserId: ctx.person.id })
    ),
    discard: building(projectIdSchema).mutation(({ ctx, input }) =>
      discardStaging(ctx, { id: input.id, byUserId: ctx.person.id })
    ),
    // Production runs an earlier version, with today's information or a copy's (#228).
    rollBack: building(rollBackSchema).mutation(({ ctx, input }) =>
      rollBackProduction(ctx, { ...input, byUserId: ctx.person.id })
    ),
    // Staging switches to work from any earlier version, with an empty database (#231).
    workFrom: building(versionTargetSchema).mutation(({ ctx, input }) =>
      workFromVersion(ctx, { ...input, byUserId: ctx.person.id })
    ),
    // Queues a change build from a version not on the current branch, with its diff as reference (#231).
    bringBack: building(versionTargetSchema).mutation(({ ctx, input }) =>
      bringBackVersion(ctx, { ...input, byUserId: ctx.person.id })
    ),
    // Updates an app to the latest schmeide/template commit (#213), for owners and admins.
    updateTemplate: building(projectIdSchema).mutation(async ({ ctx, input }) => {
      if (!(await canUpdateTemplate(ctx))) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Only an owner of this business or a Schmeide admin can update the app template.",
        });
      }
      if (ctx.buildsOff) throw new ConflictError(BUILDS_OFF);
      const latestTemplateSha = ctx.latestTemplateSha
        ? await ctx.latestTemplateSha().catch(() => null)
        : null;
      return updateProjectTemplate(ctx, {
        id: input.id,
        byUserId: ctx.person.id,
        latestTemplateSha,
      });
    }),
    // After a failed or canceled build; CONFLICT while one runs.
    buildWaiting: building(projectIdSchema).mutation(({ ctx, input }) =>
      buildWaitingChanges(ctx, input.id)
    ),
    stop: building(projectIdSchema).mutation(({ ctx, input }) => stopProject(ctx, input.id)),
    // Back online after `stop`, on what it ran, without a build; CONFLICT unless it is offline.
    start: building(projectIdSchema).mutation(({ ctx, input }) => startProject(ctx, input.id)),
    // The name only: the slug, and so the address, stays (#89).
    rename: onProject(renameProjectSchema).mutation(({ ctx, input }) =>
      renameProject(ctx.db, input)
    ),
    // Per-project "moving over" checklist after the first build (#73).
    movingOver: onProject(projectIdSchema).query(({ ctx, input }) =>
      getMovingOver(ctx.db, input.id)
    ),
    setMovingOverStep: onProject(setMovingOverStepSchema).mutation(({ ctx, input }) =>
      setMovingOverStep(ctx.db, input)
    ),
    setMovingOverDismissed: onProject(setMovingOverDismissedSchema).mutation(({ ctx, input }) =>
      setMovingOverDismissed(ctx.db, input)
    ),
    // Daily aggregate user stats collected from the live app (#350).
    stats: onProject(statsQuerySchema).query(({ ctx, input }) =>
      getProjectStats(ctx.db, input.id, input, {
        fetchFn: ctx.statsFetch,
        kubernetes: ctx.statsKubernetes,
      })
    ),
    // Platform-managed sign-in mode and invited-people list for the built app (#84).
    access: onProject(projectIdSchema).query(({ ctx, input }) =>
      getProjectAccess(ctx.db, input.id)
    ),
    // Custom domain setup, verification, and removal (#87).
    domain: onProject(projectIdSchema).query(({ ctx, input }) =>
      getProjectDomain(ctx.db, input.id)
    ),
    connectDomain: onProject(connectDomainSchema).mutation(({ ctx, input }) =>
      connectProjectDomain(
        ctx.db,
        {
          dns: ctx.dns,
          appsDomain: ctx.appsDomain,
          email: ctx.email,
          publicUrl: ctx.publicUrl,
        },
        { projectId: input.id, domain: input.domain }
      )
    ),
    verifyDomain: onProject(projectIdSchema).mutation(({ ctx, input }) =>
      verifyProjectDomain(
        ctx.db,
        {
          dns: ctx.dns,
          appsDomain: ctx.appsDomain,
          email: ctx.email,
          publicUrl: ctx.publicUrl,
          isCertReady: ctx.isDomainCertReady,
        },
        input.id
      )
    ),
    removeDomain: onProject(projectIdSchema).mutation(({ ctx, input }) =>
      removeProjectDomain(ctx.db, input.id)
    ),
    setAccessMode: onProject(setAccessModeSchema).mutation(({ ctx, input }) =>
      setProjectAccessMode(ctx.db, input.id, input.mode, ctx.person.id)
    ),
    inviteAppUser: onProject(inviteAppUserSchema).mutation(({ ctx, input }) =>
      inviteAppUser(
        ctx.db,
        { email: ctx.email, publicUrl: ctx.publicUrl },
        {
          projectId: input.id,
          email: input.email,
          kind: input.kind,
          invitedBy: ctx.person.id,
          inviterName: ctx.person.name,
        }
      )
    ),
    resendAppInvite: onProject(appInviteIdSchema).mutation(({ ctx, input }) =>
      resendAppInvite(
        ctx.db,
        { email: ctx.email, publicUrl: ctx.publicUrl },
        {
          projectId: input.id,
          inviteId: input.inviteId,
          inviterName: ctx.person.name,
        }
      )
    ),
    removeAppInvite: onProject(appInviteIdSchema).mutation(({ ctx, input }) =>
      removeAppInvite(ctx.db, { projectId: input.id, inviteId: input.inviteId })
    ),
    // Moderation status and owner appeals when an app was taken offline by Schmeide (#278).
    moderation: onProject(projectIdSchema).query(({ ctx, input }) =>
      getProjectModeration(ctx.db, input.id)
    ),
    appealTakedown: onProject(appealTakedownSchema).mutation(({ ctx, input }) =>
      submitAppeal(ctx.db, ctx, {
        projectId: input.id,
        tenantId: ctx.tenantId,
        userId: ctx.person.id,
        appealText: input.message,
      })
    ),
    // Built app database introspection, spreadsheet import/undo, read-only browse, and copies (#85).
    dataTables: onProject(projectIdSchema).query(async ({ ctx, input }) => {
      const project = await findAppDataProject(ctx.db, ctx.tenantId, input.id);
      return describeAppDatabase(ctx.db, ctx.appDbConnector, project, ctx.person.id);
    }),
    previewImport: onProject(previewImportSchema).mutation(async ({ ctx, input }) => {
      const project = await findAppDataProject(ctx.db, ctx.tenantId, input.id);
      return previewAppImport(ctx.db, ctx.appDbConnector, ctx.files, project, ctx.person.id, input);
    }),
    runImport: onProject(runImportSchema).mutation(async ({ ctx, input }) => {
      const project = await findAppDataProject(ctx.db, ctx.tenantId, input.id);
      return runAppImport(ctx.db, ctx.appDbConnector, ctx.files, project, ctx.person.id, input);
    }),
    undoImport: onProject(undoImportSchema).mutation(async ({ ctx, input }) => {
      const project = await findAppDataProject(ctx.db, ctx.tenantId, input.id);
      return undoAppImport(ctx.db, ctx.appDbConnector, project, ctx.person.id, input);
    }),
    browseTable: onProject(browseTableSchema).query(async ({ ctx, input }) => {
      const project = await findAppDataProject(ctx.db, ctx.tenantId, input.id);
      return browseAppTable(ctx.db, ctx.appDbConnector, project, ctx.person.id, input);
    }),
    databaseCopies: onProject(projectIdSchema).query(({ ctx, input }) =>
      listProjectDatabaseCopies(ctx.db, input.id)
    ),
    // Per-person search, JSON export, and transactional delete/blank on the production database (#268).
    searchPersonData: onProject(searchPersonSchema).mutation(async ({ ctx, input }) => {
      const project = await findAppDataProject(ctx.db, ctx.tenantId, input.id);
      return searchPersonInApp(ctx.db, ctx.appDbConnector, project, ctx.person.id, input);
    }),
    exportPersonData: onProject(exportPersonSchema).mutation(async ({ ctx, input }) => {
      const project = await findAppDataProject(ctx.db, ctx.tenantId, input.id);
      return exportPersonData(ctx.db, ctx.appDbConnector, project, ctx.person.id, input);
    }),
    deletePersonData: onProject(deletePersonSchema).mutation(async ({ ctx, input }) => {
      const project = await findAppDataProject(ctx.db, ctx.tenantId, input.id);
      const takeAppDbCopy = ctx.takeAppDbCopy;
      return deletePersonFromApp(ctx.db, ctx.appDbConnector, project, ctx.person.id, {
        selections: input.selections,
        ...(takeAppDbCopy ? { takeCopy: () => takeAppDbCopy(project) } : {}),
      });
    }),
    delete: onProject(projectIdSchema).mutation(({ ctx, input }) => deleteProject(ctx, input.id)),
  }),
  // The guided questions that build a project's plan; see services/interview.ts.
  interview: t.router({
    get: onProject(projectIdSchema).query(({ ctx, input }) => getInterview(ctx.db, input.id)),
    // Asks the first question, or the next one after a turn that failed.
    start: onProject(startInterviewSchema).mutation(({ ctx, input }) =>
      startInterview(ctx, input.id, input.depth)
    ),
    // A quick sketch or the thorough interview; it can change at any time.
    setDepth: onProject(depthSchema).mutation(({ ctx, input }) => setInterviewDepth(ctx.db, input)),
    // New wording of the prompt: clears the questions and the plan, and asks the first one again.
    restart: onProject(restartInterviewSchema).mutation(({ ctx, input }) =>
      restartInterview(ctx, input)
    ),
    answer: onProject(answerQuestionSchema).mutation(({ ctx, input }) =>
      answerQuestion(ctx, input)
    ),
    // Preview and apply a change to an earlier answer without restarting the interview (#328).
    previewChange: onProject(previewAnswerChangeSchema).mutation(({ ctx, input }) =>
      previewAnswerChange(ctx, input)
    ),
    applyChange: onProject(applyAnswerChangeSchema).mutation(({ ctx, input }) =>
      applyAnswerChange(ctx.db, input, { dataDir: ctx.dataDir })
    ),
    // Something the person adds outside the current question; it changes the plan, not the answers.
    addNote: onProject(addNoteSchema).mutation(({ ctx, input }) => addNote(ctx, input)),
    addItem: onProject(newPlanItemSchema).mutation(({ ctx, input }) =>
      addPlanItem(ctx.db, input, { dataDir: ctx.dataDir })
    ),
    updateItem: onProject(editPlanItemSchema).mutation(({ ctx, input }) =>
      updatePlanItem(ctx.db, input, { dataDir: ctx.dataDir })
    ),
    removeItem: onProject(planItemIdSchema).mutation(({ ctx, input }) =>
      removePlanItem(ctx.db, input, { dataDir: ctx.dataDir })
    ),
  }),
  // What was understood, said back before the spec is written; see services/readBack.ts.
  readBack: t.router({
    get: onProject(projectIdSchema).query(({ ctx, input }) => getReadBack(ctx.db, input.id)),
    // Writes the account from the plan if there is none yet.
    write: onProject(projectIdSchema).mutation(({ ctx, input }) => writeReadBack(ctx, input.id)),
    // One answer about a sentence marked wrong, or an open point.
    correct: onProject(correctReadBackSchema).mutation(({ ctx, input }) =>
      correctReadBack(ctx, input)
    ),
  }),
  // The look of the app: the one it has and why, and picking another; see services/designs.ts.
  design: t.router({
    get: onProject(projectIdSchema).query(({ ctx, input }) => getDesign(ctx, input.id)),
    pick: building(pickLookSchema).mutation(({ ctx, input }) => pickLook(ctx, input)),
  }),
  // Pre-build static mockups of the app's main screens (#343); see services/mockups.ts.
  mockups: t.router({
    get: onProject(projectIdSchema).query(({ ctx, input }) => getProjectMockups(ctx.db, input.id)),
    generate: onProject(projectIdSchema).mutation(({ ctx, input }) =>
      generateProjectMockups(
        ctx.db,
        { mockupGenerator: ctx.mockupGenerator, designTeam: Boolean(ctx.designTeam) },
        input.id
      )
    ),
    correct: onProject(correctMockupSchema).mutation(({ ctx, input }) =>
      correctProjectMockup(
        ctx.db,
        { mockupGenerator: ctx.mockupGenerator, designTeam: Boolean(ctx.designTeam) },
        { projectId: input.id, screenId: input.screenId, correction: input.correction }
      )
    ),
    approve: onProject(projectIdSchema).mutation(({ ctx, input }) =>
      approveProjectMockups(ctx.db, input.id)
    ),
  }),
  website: t.router({
    read: onProject(readWebsiteSchema).mutation(({ ctx, input }) =>
      readWebsite(ctx, input, { person: ctx.person, tenantId: ctx.tenantId })
    ),
  }),
  files: t.router({
    list: onProject(projectIdSchema).query(({ ctx, input }) => listFiles(ctx.db, input.id)),
    rename: onProject(renameFileSchema).mutation(({ ctx, input }) => renameFile(ctx.db, input)),
    delete: onProject(fileIdSchema).mutation(({ ctx, input }) => deleteFile(ctx, input)),
    read: onProject(fileIdSchema).mutation(({ ctx, input }) => readFileIntoProposals(ctx, input)),
  }),
  // The caller's business's building and builder time for a period, plus monthly dollar usage,
  // allowances, and owner-controlled spending limits (#83).
  usage: t.router({
    time: signedIn
      .input(periodSchema.default({}))
      .query(({ ctx, input }) => businessTime(ctx.db, ctx.tenantId, input)),
    summary: signedIn
      .input(usageMonthSchema)
      .query(({ ctx, input }) => getTenantUsageSummary(ctx.db, ctx.tenantId, input.month)),
    setLimits: ownerOnly
      .use(refuseImpersonation)
      .input(setSpendingLimitsSchema)
      .mutation(({ ctx, input }) => setTenantSpendingLimits(ctx.db, ctx.tenantId, input)),
  }),
  builds: t.router({
    // A project's builds that have started, newest first, a page at a time, each with its cost.
    list: onProject(buildListSchema).query(({ ctx, input }) => listBuilds(ctx.db, input)),
    events: onBuild(eventsQuerySchema).query(({ ctx, input }) =>
      listEvents(ctx.db, input.buildId, input.afterId)
    ),
    // The plain-language account of the build so far, oldest first; services/summaries.ts.
    summaries: onBuild(buildIdSchema).query(({ ctx, input }) =>
      listSummaries(ctx.db, input.buildId)
    ),
    // A queued change only; CONFLICT once it has started.
    // Rewriting a queued change is requesting one, so only for a caller who may build.
    editQueued: onBuild(editChangeSchema).mutation(({ ctx, input }) => {
      if (!canBuild(ctx, ctx.person)) throw new ConflictError(BUILDS_OFF);
      return editQueuedChange(ctx.db, input, {
        dataDir: ctx.dataDir,
        tenantId: ctx.tenantId,
      });
    }),
    removeQueued: onBuild(buildIdSchema).mutation(({ ctx, input }) =>
      removeQueuedChange(ctx.db, input.buildId)
    ),
    // Which features work in the build's version, and the checks behind them (#357).
    acceptance: onBuild(buildIdSchema).query(({ ctx, input }) =>
      buildResults(ctx.db, input.buildId)
    ),
    // The version's home page as a WebP data URL, or null; services/pictures.ts.
    picture: onBuild(pictureSchema).query(({ ctx, input }) => getPicture(ctx.db, input)),
  }),
  // Questions an owner or business member asks about their built app (#339); see services/ask.ts.
  ask: t.router({
    list: onProject(projectIdSchema).query(({ ctx, input }) =>
      listProjectQuestions(ctx.db, input.id, ctx.tenantId, {
        dailyLimit: ctx.askDailyLimit,
      })
    ),
    question: onProject(askQuestionSchema).mutation(({ ctx, input }) =>
      askProjectQuestion(ctx, {
        id: input.id,
        text: input.text,
        tenantId: ctx.tenantId,
        userId: ctx.person.id,
      })
    ),
  }),
  // Public, unsigned DNS setup steps for a custom domain (#87), keyed by opaque share token.
  domains: t.router({
    sharedSteps: open
      .input(sharedDomainTokenSchema)
      .query(({ ctx, input }) => getSharedDomainSteps(ctx.db, input.token)),
  }),
  // Help messages (#67), unbuildable requests (#48, #80), public app reports (#68), and
  // the known-problem notice (#90); see services/support.ts.
  support: t.router({
    notice: open.query(({ ctx }) => getSupportNotice(ctx.db)),
    sendHelp: signedIn
      .input(helpMessageSchema)
      .mutation(({ ctx, input }) =>
        sendHelpMessage(
          ctx.db,
          input,
          { userId: ctx.person.id, email: ctx.person.email, tenantId: ctx.tenantId },
          { notify: ctx.notifyHelpMessage }
        )
      ),
    recordUnbuildable: signedIn.input(unbuildableRequestSchema).mutation(({ ctx, input }) =>
      recordUnbuildableRequest(ctx.db, input, {
        userId: ctx.person.id,
        tenantId: ctx.tenantId,
      })
    ),
    reportApp: open
      .input(appReportSchema)
      .mutation(({ ctx, input }) =>
        submitAppReport(
          ctx.db,
          input,
          ctx.clientIp ?? clientAddress(ctx.headers.get("x-forwarded-for") ?? undefined, "unknown"),
          { dataDir: ctx.dataDir }
        )
      ),
    reportStats: open
      .input(reportStatsSchema)
      .query(({ ctx, input }) => getAnnualReportStats(ctx.db, input.year)),
  }),
});

export type AppRouter = typeof appRouter;
