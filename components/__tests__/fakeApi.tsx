import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, TRPCClientError, type TRPCLink } from "@trpc/client";
import { observable } from "@trpc/server/observable";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";

import { SessionProvider } from "../SessionProvider";
import { emailTemplates } from "../../data/emails.ts";
import type { AppRouter } from "../../server/src/router.ts";
import type {
  AdminModerationItem,
  AffectedProjectMatch,
  AnnualReportStats,
  AppAccessMode,
  AppBrowseResult,
  AppDatabaseCopy,
  AppImportPreview,
  AppImportResult,
  AppInvite,
  AppTableDescription,
  AppUndoImportResult,
  AskList,
  Build,
  BuildEstimate,
  BuildEvent,
  BuildSummary,
  BusinessClosureStatus,
  BusinessDetails,
  Design,
  DnsProvider,
  DnsRecordSpec,
  DomainState,
  EmailPreference,
  HeadsUpItem,
  Interview,
  Invitation,
  LeftOutVersion,
  ListedProject,
  Member,
  MockupScreen,
  MockupsState,
  MovingOverState,
  MovingOverStepId,
  MovingOverStepStatus,
  OrphanListData,
  PersonDeleteResult,
  PersonExportResult,
  PersonSearchResult,
  PlanItem,
  PlannedFeature,
  Project,
  ProjectAccess,
  ProjectConfirmation,
  ProjectDomainInfo,
  ProjectFile,
  ProjectHeadsUps,
  ProjectLifecycle,
  ProjectLook,
  ProjectModeration,
  ProjectStatsResult,
  ProjectTierInfo,
  Question,
  ReadBack,
  SecurityIncidentEntry,
  ServerAttentionItem,
  SharedDomainSteps,
  SpecSections,
  SupportNotice,
  TenantSecurityNotice,
  TenantUsageSummary,
  TimeTotals,
  Usage,
  VersionFeature,
} from "../../trpc";
import { TRPCProvider } from "../../trpc";
import { emailIds } from "../../utils/emails.ts";
import type { Provider, Session } from "../../utils/session";

type Input = Readonly<Record<string, unknown>>;
export type Handlers = Readonly<Record<string, (input: Input) => unknown>>;
export type Call = { readonly path: string; readonly input: Input };

// Thrown by a handler to answer with a tRPC error; no code means the server never answered.
// `data` is what the server's error formatter adds, such as a refused roll back's copies.
export class ApiFailure extends Error {
  constructor(
    readonly code: string | undefined,
    message: string = code ?? "Failed to fetch",
    readonly data: Input = {}
  ) {
    super(message);
  }
}

const toClientError = (error: unknown) =>
  error instanceof ApiFailure && error.code
    ? TRPCClientError.from({
        error: {
          code: -32000,
          message: error.message,
          data: { ...error.data, code: error.code, httpStatus: 400 },
        },
      })
    : TRPCClientError.from(error instanceof Error ? error : new Error(String(error)));

// A terminating link that answers from handlers instead of the network, recording every call.
const fakeLink =
  (handlers: Handlers, calls: Call[]): TRPCLink<AppRouter> =>
  () =>
  ({ op }) =>
    observable((observer) => {
      const input = (op.input ?? {}) as Input;
      calls.push({ path: op.path, input });
      const handler = handlers[op.path];
      Promise.resolve()
        .then(() => {
          if (!handler) throw new Error(`no fake for ${op.path}`);
          return handler(input);
        })
        .then(
          (data) => {
            observer.next({ result: { data } });
            observer.complete();
          },
          (error: unknown) => observer.error(toClientError(error))
        );
    });

export const demoOwner: Session = {
  person: { name: "Demo owner", email: "owner@demo.example" },
  businesses: [{ id: 1, name: "Demo business" }],
  canBuild: true,
};

const at = new Date("2026-11-16T10:00:00Z");

const defaultSupportHandlers: Handlers = {
  "support.notice": () => null,
  "support.reportStats": (): AnnualReportStats => ({
    year: 2026,
    received: 0,
    upheld: 0,
    appealed: 0,
  }),
  "support.sendHelp": () => ({ id: 1, createdAt: at }),
  "support.recordUnbuildable": () => ({ id: 1, createdAt: at }),
  "projects.estimateChange": () => ({
    minutesLow: 1,
    minutesHigh: 3,
    costLowUsd: 0.15,
    costHighUsd: 0.55,
    sampleSize: 0,
    basis: "baseline" as const,
  }),
  "ask.list": () => ({
    questions: [],
    examples: [],
    dailyLimit: 50,
    usedToday: 0,
  }),
  "ask.question": (input) => ({
    id: 1,
    projectId: Number(input.id ?? 7),
    question: String(input.text ?? ""),
    answer: "Here is how your app handles that.",
    couldAnswer: true,
    suggestedChange: null,
    createdAt: at,
  }),
  "business.get": () => aBusiness(),
  "business.closure": () => aBusinessClosure(),
  "business.close": () =>
    aBusinessClosure({
      state: "closing",
      closure: {
        state: "closing",
        requestedBy: "user-olive",
        requestedAt: at,
        offlineAt: new Date("2026-12-01T00:00:00Z"),
        deleteAt: new Date("2026-12-31T00:00:00Z"),
        reason: null,
        feedback: null,
        lastError: null,
        updatedAt: at,
      },
    }),
  "business.reopen": () => aBusinessClosure(),
  "business.deleteNow": () => ({
    deleted: true as const,
    tenantId: 1,
    businessName: "Demo business",
    deletedProjects: 0,
  }),
  "business.activity": () => ({
    members: [],
    lastOwnerSignInAt: null,
    lastMemberSignInAt: null,
    lastAppChangeAt: null,
  }),
  "usage.summary": () => aUsageSummary(),
  "usage.setLimits": (input) => ({
    allowanceUsd: 25,
    monthlyLimitUsd:
      input.monthlyLimitUsd === undefined ? null : (input.monthlyLimitUsd as number | null),
    confirmAboveUsd:
      input.confirmAboveUsd === undefined ? null : (input.confirmAboveUsd as number | null),
    hostingUsdPerApp: 5,
  }),
  "admin.orphans.list": () => anOrphanList(),
  "admin.incidents.list": () => [] as readonly SecurityIncidentEntry[],
  "admin.incidents.previewAffected": () => [] as readonly AffectedProjectMatch[],
  "admin.moderation.list": () => [] as readonly AdminModerationItem[],
  "admin.templates.behind": () => ({ latestTemplateSha: null, behind: [] }),
  "admin.templates.upgradeAll": () => ({
    latestTemplateSha: "a".repeat(40),
    queued: 0,
    skipped: 0,
    projectIds: [],
  }),
  "admin.lifecycle.setExempt": (input) => ({
    tenantId: Number(input.tenantId ?? 1),
    exempt: Boolean(input.exempt),
    reason: input.exempt ? String(input.reason ?? "Exempted") : null,
    exemptedBy: input.exempt ? "admin-1" : null,
    createdAt: input.exempt ? at : null,
  }),
  "projects.needsAttention": () => [] as readonly ServerAttentionItem[],
  "projects.securityNotices": () => [] as readonly TenantSecurityNotice[],
  "projects.look": () => aProjectLook(),
  "projects.tier": () => aProjectTier(),
  "projects.headsUps": () => aProjectHeadsUps(),
  "projects.checkHeadsUp": () => ({
    status: "ok" as const,
    ruleVersion: "2026-04-v1",
    headsUps: [],
  }),
  "projects.confirmCheck": () => aProjectHeadsUps(),
  "projects.setLook": (input) =>
    aProjectLook({
      brandColor: input.brandColor === undefined ? null : (input.brandColor as string | null),
      hasLogo: typeof input.logo === "string",
    }),
  "projects.movingOver": () => aMovingOverState(),
  "projects.setMovingOverStep": () => aMovingOverState(),
  "projects.setMovingOverDismissed": (input) =>
    aMovingOverState({
      dismissed: Boolean(input.dismissed),
      status: input.dismissed ? "dismissed" : "just_built",
    }),
  "projects.stats": () => aProjectStats(),
  "projects.access": () => aProjectAccess(),
  "projects.domain": () => null as ProjectDomainInfo | null,
  "projects.connectDomain": (input) =>
    aProjectDomain({
      projectId: Number(input.id ?? 7),
      domain: String(input.domain ?? "app.bakery.example").toLowerCase(),
    }),
  "projects.verifyDomain": (input) =>
    aProjectDomain({
      projectId: Number(input.id ?? 7),
      state: "connected",
      lastCheckedAt: at,
      connectedAt: at,
    }),
  "projects.removeDomain": () => ({ removed: true }),
  "domains.sharedSteps": () => aSharedDomainSteps(),
  "projects.setAccessMode": (input) =>
    aProjectAccess({
      mode: (input.mode as AppAccessMode | undefined) ?? "invited",
      modeChangedBy: "user-olive",
      modeChangedAt: at,
    }),
  "projects.inviteAppUser": (input) =>
    aProjectAccess({
      invites: [
        anAppInvite({
          email: String(input.email ?? "guest@example.com").toLowerCase(),
          kind: typeof input.kind === "string" ? input.kind : "member",
        }),
      ],
    }),
  "projects.resendAppInvite": () => aProjectAccess(),
  "projects.removeAppInvite": () => aProjectAccess(),
  "projects.moderation": () => null as ProjectModeration,
  "projects.appealTakedown": (input) =>
    aProjectModeration({
      projectId: Number(input.id ?? 7),
      status: "appealed",
      appealText: String(input.message ?? ""),
      appealedAt: at,
      canAppeal: false,
    }),
  "projects.dataTables": () => ({ tables: [] as readonly AppTableDescription[] }),
  "projects.previewImport": (input): AppImportPreview => ({
    tableName: String(input.tableName ?? "clients"),
    tableLabel: "Clients",
    fileName: "clients.csv",
    headers: [],
    suggestedMapping: {},
    appliedMapping: {},
    unmatchedHeaders: [],
    missingRequiredColumns: [],
    previewRows: [],
    totalRows: 0,
    validCount: 0,
    problemCount: 0,
    problems: [],
    truncated: false,
  }),
  "projects.runImport": (input): AppImportResult => ({
    importId: 1,
    tableName: String(input.tableName ?? "clients"),
    insertedCount: 0,
    skippedCount: 0,
    canUndo: true,
  }),
  "projects.undoImport": (input): AppUndoImportResult => ({
    importId: Number(input.importId ?? 1),
    tableName: "clients",
    removedCount: 0,
  }),
  "projects.browseTable": (input): AppBrowseResult => ({
    tableName: String(input.tableName ?? "clients"),
    tableLabel: "Clients",
    columns: [],
    rows: [],
    totalCount: 0,
    limit: Number(input.limit ?? 50),
    offset: Number(input.offset ?? 0),
  }),
  "projects.databaseCopies": () => [] as readonly AppDatabaseCopy[],
  "projects.searchPersonData": (): PersonSearchResult => ({
    matches: [],
    unsearchableTables: [],
    totalMatches: 0,
  }),
  "projects.exportPersonData": (): PersonExportResult => ({
    filename: "app-person-export.json",
    contentJson: JSON.stringify({
      exportedAt: at.toISOString(),
      appName: "Invoices",
      tables: [],
      unsearchableTables: [],
    }),
    totalMatches: 0,
  }),
  "projects.deletePersonData": (): PersonDeleteResult => ({
    deletedCount: 0,
    blankedCount: 0,
    backupTaken: true,
  }),
  "files.list": () => [],
  "files.rename": (input) =>
    aFile({
      id: Number(input.fileId ?? 1),
      projectId: Number(input.id ?? 7),
      displayName: String(input.displayName ?? "picture.png"),
    }),
  "files.delete": (input) =>
    aFile({
      id: Number(input.fileId ?? 1),
      projectId: Number(input.id ?? 7),
    }),
  "files.read": (input) => ({
    status: "read" as const,
    fileId: Number(input.fileId ?? 1),
    proposals: [],
    table: null,
  }),
  "website.read": () => ({ status: "ask_whose" as const }),
  "mockups.get": () => aMockupsState(),
  "mockups.generate": () =>
    aMockupsState({
      state: "ready",
      screens: [aMockupScreen(), aMockupScreen({ id: "invoices", name: "Invoices" })],
    }),
  "mockups.correct": (input) =>
    aMockupsState({
      state: "ready",
      screens: [
        aMockupScreen({
          id: String(input.screenId ?? "home"),
          layoutNote: `Updated: ${String(input.correction ?? "")}`,
        }),
      ],
    }),
  "mockups.approve": () =>
    aMockupsState({
      state: "approved",
      approvedAt: at,
      screens: [aMockupScreen()],
    }),
};

export const defaultEmailPreferences = (
  overrides: Readonly<Record<string, boolean>> = {}
): readonly EmailPreference[] =>
  emailIds.flatMap((id): readonly EmailPreference[] => {
    const template = emailTemplates[id];
    if (template.delivery.kind !== "optional") return [];
    const { defaultEnabled } = template.delivery;
    return [
      {
        id,
        group: template.group,
        name: template.name,
        enabled: overrides[id] ?? defaultEnabled,
        defaultEnabled,
      },
    ];
  });

const defaultAccountEmailHandlers = (): Handlers => {
  let overrides: Readonly<Record<string, boolean>> = {};
  return {
    "account.getEmailPreferences": () => ({ preferences: defaultEmailPreferences(overrides) }),
    "account.setEmailPreferences": (input) => {
      const next = (input.preferences ?? {}) as Readonly<Record<string, boolean>>;
      overrides = { ...overrides, ...next };
      return { preferences: defaultEmailPreferences(overrides) };
    },
  };
};

// `session` is who is signed in; left out, it is an owner with one business. "server" asks the
// handlers instead (`session.get`), as the real app does.
export const renderWithApi = (
  ui: ReactNode,
  handlers: Handlers,
  session: Session | "server" = demoOwner
) => {
  const calls: Call[] = [];
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const trpcClient = createTRPCClient<AppRouter>({
    links: [
      fakeLink({ ...defaultSupportHandlers, ...defaultAccountEmailHandlers(), ...handlers }, calls),
    ],
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <SessionProvider fixed={session === "server" ? undefined : session}>{ui}</SessionProvider>
      </TRPCProvider>
    </QueryClientProvider>
  );
  return calls;
};

export const aFile = (overrides: Partial<ProjectFile> = {}): ProjectFile => ({
  id: 101,
  projectId: 7,
  uploadedBy: "user-olive",
  owner: "mine",
  purpose: "reference",
  type: "png",
  size: 1024,
  originalName: "receipt.png",
  displayName: "receipt.png",
  createdAt: at,
  updatedAt: at,
  ...overrides,
});

export const aProject = (overrides: Partial<Project> = {}): Project => ({
  id: 7,
  tenantId: 1,
  slug: "invoices",
  name: "Invoices",
  status: "draft",
  need: "",
  features: "",
  spec: null,
  specSections: null,
  specError: null,
  webPort: 8100,
  previewUrl: null,
  productionCommit: null,
  stagingUrl: null,
  stagingCommit: null,
  host: null,
  templateSha: null,
  pageTitle: null,
  brandColors: [],
  shapes: [],
  createdAt: at,
  updatedAt: at,
  ...overrides,
});

export const aListedProject = (overrides: Partial<ListedProject> = {}): ListedProject => ({
  ...aProject(overrides),
  latestBuildStatus: null,
  lastChangeRequest: null,
  lastChangeAt: null,
  monthCostUsd: 0,
  movingOver: null,
  ...overrides,
});

export const aProjectLook = (overrides: Partial<ProjectLook> = {}): ProjectLook => ({
  brandColor: null,
  hasLogo: false,
  logoMime: null,
  logoDataUrl: null,
  ...overrides,
});

export const aProjectTier = (overrides: Partial<ProjectTierInfo> = {}): ProjectTierInfo => ({
  projectId: 7,
  tier: "build",
  ruleVersion: "2026-04-v1",
  causes: [],
  overriddenBy: null,
  overrideReason: null,
  updatedAt: at,
  ...overrides,
});

export const aHeadsUpItem = (overrides: Partial<HeadsUpItem> = {}): HeadsUpItem => ({
  ruleId: "note.personal_details_privacy",
  ruleVersion: "2026-04-v1",
  level: "note",
  message:
    "A privacy notice page is added to your app saying what it keeps and where information is stored.",
  matchedText: "Client email addresses",
  source: "plan",
  planItemId: null,
  confirmed: false,
  confirmedAt: null,
  confirmedBy: null,
  ...overrides,
});

export const aProjectConfirmation = (
  overrides: Partial<ProjectConfirmation> = {}
): ProjectConfirmation => ({
  id: 1,
  ruleId: "check.own_site_or_system",
  ruleVersion: "2026-04-v1",
  wording: "This is mine, or I have the right to rebuild it.",
  confirmedBy: "user-olive",
  confirmedAt: at,
  ...overrides,
});

export const aProjectHeadsUps = (overrides: Partial<ProjectHeadsUps> = {}): ProjectHeadsUps => {
  const headsUps = overrides.headsUps ?? [];
  const unconfirmedChecks =
    overrides.unconfirmedChecks ??
    headsUps.filter((item) => item.level === "check" && !item.confirmed);
  const hasCantBuild = headsUps.some((item) => item.level === "cant_build");
  const canApprove = overrides.canApprove ?? (unconfirmedChecks.length === 0 && !hasCantBuild);
  return {
    ruleVersion: "2026-04-v1",
    headsUps,
    unconfirmedChecks,
    confirmations: [],
    canApprove,
    ...overrides,
  };
};

export const aProjectStats = (overrides: Partial<ProjectStatsResult> = {}): ProjectStatsResult => ({
  status: "no_data",
  lastRefreshedAt: null,
  canRefresh: true,
  days: [],
  ...overrides,
});

export const anAppInvite = (overrides: Partial<AppInvite> = {}): AppInvite => ({
  id: 1,
  email: "guest@example.com",
  kind: "member",
  invitedAt: at,
  resentAt: null,
  acceptedAt: null,
  lastSignInAt: null,
  ...overrides,
});

export const aProjectAccess = (overrides: Partial<ProjectAccess> = {}): ProjectAccess => {
  const mode = overrides.mode ?? "invited";
  const requiresSignIn = overrides.requiresSignIn ?? false;
  const openNeedsLockOnPromote =
    overrides.openNeedsLockOnPromote ?? (requiresSignIn && mode === "anyone");
  return {
    mode,
    modeChangedBy: null,
    modeChangedAt: null,
    userKinds: [],
    invites: [],
    requiresSignIn,
    openNeedsLockOnPromote,
    ...overrides,
  };
};

export const anAppColumn = (
  overrides: Partial<AppTableDescription["columns"][number]> = {}
): AppTableDescription["columns"][number] => ({
  name: "name",
  label: "Name",
  dataType: "text",
  kind: "text",
  nullable: false,
  hasDefault: false,
  isPrimaryKey: false,
  isAutoGenerated: false,
  maxLength: null,
  enumValues: null,
  ...overrides,
});

export const anAppTable = (overrides: Partial<AppTableDescription> = {}): AppTableDescription => ({
  name: "clients",
  label: "Clients",
  planNote: "Client names and contact details",
  rowCount: 0,
  primaryKeyColumn: "id",
  columns: [
    anAppColumn({
      name: "id",
      label: "ID",
      dataType: "integer",
      kind: "integer",
      isPrimaryKey: true,
      isAutoGenerated: true,
      hasDefault: true,
    }),
    anAppColumn({ name: "name", label: "Name", nullable: false }),
    anAppColumn({ name: "email", label: "Email", nullable: true }),
  ],
  lastImport: null,
  ...overrides,
});

export const anAppImportPreview = (
  overrides: Partial<AppImportPreview> = {}
): AppImportPreview => ({
  tableName: "clients",
  tableLabel: "Clients",
  fileName: "clients.csv",
  headers: ["Name", "Email"],
  suggestedMapping: { Name: "name", Email: "email" },
  appliedMapping: { Name: "name", Email: "email" },
  unmatchedHeaders: [],
  missingRequiredColumns: [],
  previewRows: [{ name: "Ada", email: "ada@example.com" }],
  totalRows: 1,
  validCount: 1,
  problemCount: 0,
  problems: [],
  truncated: false,
  ...overrides,
});

export const anAppDatabaseCopy = (overrides: Partial<AppDatabaseCopy> = {}): AppDatabaseCopy => ({
  id: 1,
  version: 2,
  takenAt: at,
  bytes: 4096,
  ...overrides,
});

export const aProjectModeration = (
  overrides: Partial<NonNullable<ProjectModeration>> = {}
): NonNullable<ProjectModeration> => ({
  id: 1,
  projectId: 7,
  reason: "harmful",
  explanation: "This app breaks Schmeide's acceptable use rules.",
  status: "offline",
  takenOfflineAt: at,
  appealText: null,
  appealedAt: null,
  appealOutcome: null,
  resolvedAt: null,
  canAppeal: true,
  isCopyingDispute: false,
  ...overrides,
});

export const anAdminModerationItem = (
  overrides: Partial<AdminModerationItem> = {}
): AdminModerationItem => ({
  ...aProjectModeration(overrides),
  tenantId: 4,
  tenantName: "Ada's bakery",
  projectName: "Invoices",
  projectStatus: "taken_offline",
  reportId: null,
  takenOfflineBy: "admin-1",
  resolvedBy: null,
  upheld: true,
  ...overrides,
});

const ALL_MOVING_OVER_STEPS: readonly MovingOverStepId[] = [
  "try_app",
  "import_data",
  "choose_users",
  "run_alongside",
  "switch_over",
  "connect_domain",
];

const IDEA_MOVING_OVER_STEPS: readonly MovingOverStepId[] = [
  "try_app",
  "choose_users",
  "connect_domain",
];

export const aMovingOverState = (overrides: Partial<MovingOverState> = {}): MovingOverState => {
  const replaces = overrides.replaces ?? [];
  const applicableSteps =
    overrides.applicableSteps ??
    (replaces.length > 0 ? ALL_MOVING_OVER_STEPS : IDEA_MOVING_OVER_STEPS);
  const steps =
    overrides.steps ?? applicableSteps.map((id) => ({ id, status: "pending" as const }));
  const completedCount =
    overrides.completedCount ??
    steps.filter((step) => step.status === "done" || step.status === "skipped").length;
  const totalCount = overrides.totalCount ?? steps.length;
  const dismissed = overrides.dismissed ?? false;
  const status =
    overrides.status ??
    (dismissed
      ? "dismissed"
      : totalCount > 0 && completedCount === totalCount
        ? "all_done"
        : completedCount > 0
          ? "part_done"
          : "just_built");
  return {
    applicableSteps,
    replaces,
    steps,
    completedCount,
    totalCount,
    status,
    dismissed,
  };
};

export const aSummary = (id: number, text: string, final = false): BuildSummary => ({
  id,
  buildId: 3,
  throughEventId: id,
  final,
  text,
  at,
});

export const aBuild = (overrides: Partial<Build> = {}): Build => ({
  id: 3,
  projectId: 7,
  kind: "initial",
  request: "",
  status: "running",
  error: null,
  commit: null,
  version: null,
  baseCommit: null,
  release: null,
  additive: null,
  fromCopyId: null,
  fromVersion: null,
  templateSha: null,
  estimate: null,
  charged: null,
  chargedUsd: null,
  limitReason: null,
  byUserId: null,
  startedAt: new Date(),
  finishedAt: null,
  ...overrides,
});

export const anEvent = (id: number, kind: BuildEvent["kind"], message: string): BuildEvent => ({
  id,
  buildId: 3,
  at,
  kind,
  message,
});

export const noUsage: Usage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  costUsd: 0,
};

export const noTime: TimeTotals = {
  buildingMs: 0,
  failedBuildingMs: 0,
  builderMs: 0,
  builderUnrecorded: false,
};

export const aUsageSummary = (overrides: Partial<TenantUsageSummary> = {}): TenantUsageSummary => ({
  month: "2026-12",
  allowanceUsd: 25,
  monthlyLimitUsd: null,
  confirmAboveUsd: null,
  hostingUsdPerApp: 5,
  buildingUsedUsd: 0,
  allowanceRemainingUsd: 25,
  overAllowanceUsd: 0,
  limitRemainingUsd: null,
  atLimit: false,
  hostingTotalUsd: 0,
  totalUsd: 0,
  byProject: [],
  availableMonths: ["2026-12"],
  ...overrides,
});

export const anInterview = (overrides: Partial<Interview> = {}): Interview => ({
  items: [],
  questions: [],
  current: null,
  sections: {
    business: "not_started",
    who: "not_started",
    does: "not_started",
    rules: "not_started",
    screens: "not_started",
    keeps: "not_started",
    replaces: "not_started",
  },
  depth: "thorough",
  limit: 30,
  covered: [],
  stage: "business",
  finished: false,
  ...overrides,
});

export const aReadBack = (overrides: Partial<ReadBack> = {}): ReadBack => ({
  account: {
    business: [{ text: "You run a cleaning company.", ask: "What kind of work do you do?" }],
    steps: [
      { text: "A client calls.", ask: "How does a job usually start?" },
      { text: "You send the invoice from your phone.", ask: "How do you get paid?" },
    ],
  },
  chosen: [],
  open: [],
  later: [],
  ...overrides,
});

export const aMockupScreen = (overrides: Partial<MockupScreen> = {}): MockupScreen => ({
  id: "home",
  name: "Home",
  layoutNote: "Shows unpaid invoices and a New invoice button.",
  html: "<!doctype html><html><head><style>body{margin:0;}</style></head><body><main><h1>Home</h1></main></body></html>",
  status: "ready",
  error: null,
  ...overrides,
});

export const aMockupsState = (overrides: Partial<MockupsState> = {}): MockupsState => ({
  state: "empty",
  outOfDate: false,
  approvedAt: null,
  screens: [],
  ...overrides,
});

export const aQuestion = (overrides: Partial<Question> = {}): Question => ({
  id: 11,
  projectId: 7,
  text: "Who sends the invoices?",
  why: "So the right people can send them.",
  kind: "pick_one",
  choices: ["Just me", "Me and my staff"],
  answer: null,
  note: false,
  askedAt: at,
  answeredAt: null,
  ...overrides,
});

// Something the person added on their own, as the trail holds it.
export const aNote = (id: number, text: string): Question =>
  aQuestion({
    id,
    text: "",
    why: "",
    kind: "text",
    choices: [],
    note: true,
    answer: { type: "text", value: text },
    answeredAt: at,
  });

export const anItem = (overrides: Partial<PlanItem> = {}): PlanItem => ({
  id: 21,
  projectId: 7,
  section: "does",
  text: "Create an invoice",
  source: "you",
  phase: "day_one",
  open: false,
  createdAt: at,
  ...overrides,
});

export const aMember = (overrides: Partial<Member> = {}): Member => ({
  userId: "user-olive",
  name: "Olive Owner",
  email: "olive@example.com",
  role: "owner",
  joinedAt: at,
  isYou: true,
  ...overrides,
});

export const anInvitation = (overrides: Partial<Invitation> = {}): Invitation => ({
  email: "nia@example.com",
  invitedAt: at,
  expiresAt: new Date("2026-11-23T10:00:00Z"),
  expired: false,
  ...overrides,
});

export const aBusiness = (overrides: Partial<BusinessDetails> = {}): BusinessDetails => ({
  id: 1,
  name: "Demo business",
  country: null,
  role: "owner",
  members: [aMember()],
  invitations: [],
  ...overrides,
});

export const aBusinessClosure = (
  overrides: Partial<BusinessClosureStatus> = {}
): BusinessClosureStatus => ({
  state: "open",
  closure: null,
  projectCount: 0,
  hasLiveApps: false,
  ...overrides,
});

export const anOrphanList = (overrides: Partial<OrphanListData> = {}): OrphanListData => ({
  orphans: [],
  totalEstimatedMonthlyUsd: 0,
  graceDays: 7,
  minRuns: 2,
  config: [
    { kind: "kube_namespace", deleteEnabled: false, updatedAt: null },
    { kind: "kube_app", deleteEnabled: false, updatedAt: null },
    { kind: "app_database", deleteEnabled: false, updatedAt: null },
    { kind: "forgejo_repo", deleteEnabled: false, updatedAt: null },
    { kind: "acr_repo", deleteEnabled: false, updatedAt: null },
    { kind: "file_prefix", deleteEnabled: false, updatedAt: null },
  ],
  ...overrides,
});

// A single project whose state the test mutates; `get` reads it, `events` pages through `events`.
export const projectServer = (state: {
  project: Project;
  latestBuild?: Build | null;
  queued?: readonly Build[];
  changes?: readonly Pick<Build, "id" | "request" | "finishedAt">[];
  hasIcon?: boolean;
  hasBeenLive?: boolean;
  unreleased?: number;
  latestBuildBy?: string | null;
  latestBuildCostUsd?: number;
  events?: BuildEvent[];
  summaries?: BuildSummary[];
  // What builds.list answers: every build that started, newest first, in one page, with the
  // version a release put live and who asked.
  history?: readonly (Build & {
    readonly parentVersion?: number | null;
    readonly movedTo?: number | null;
    readonly by?: string | null;
  })[];
  // The version numbers of production's and staging's commits.
  liveVersion?: number | null;
  workingVersion?: number | null;
  leftOut?: readonly LeftOutVersion[];
  // builds.picture's data URL by build id; none answers null.
  pictures?: Readonly<Record<number, string>>;
  usage?: Usage;
  time?: TimeTotals;
  interview?: Interview;
  readBack?: ReadBack;
  design?: Design;
  mockups?: MockupsState;
  // The checks written with the spec, and which features work in each build's version.
  checks?: readonly PlannedFeature[];
  staging?: { readonly buildId: number | null; readonly features: readonly VersionFeature[] };
  results?: Readonly<Record<number, readonly VersionFeature[]>>;
  specSections?: SpecSections | null;
  estimate?: BuildEstimate | null;
  tier?: ProjectTierInfo;
  headsUps?: ProjectHeadsUps;
  latestTemplateSha?: string | null;
  templateUpdateAvailable?: boolean;
  lastVisitAt?: Date | null;
  visitsLast30Days?: number;
  lifecycle?: ProjectLifecycle;
  supportNotice?: SupportNotice;
  ask?: Partial<AskList>;
  movingOver?: MovingOverState;
  stats?: ProjectStatsResult;
  access?: ProjectAccess;
  files?: readonly ProjectFile[];
  look?: ProjectLook;
  moderation?: ProjectModeration;
  dataTables?: readonly AppTableDescription[];
  databaseCopies?: readonly AppDatabaseCopy[];
}): Handlers => {
  let movingOverState: MovingOverState = state.movingOver ?? aMovingOverState();
  let accessState: ProjectAccess = state.access ?? aProjectAccess();
  let moderationState: ProjectModeration = state.moderation ?? null;
  let headsUpsState: ProjectHeadsUps = state.headsUps ?? aProjectHeadsUps();
  let nextConfirmationId =
    headsUpsState.confirmations.reduce((max, item) => Math.max(max, item.id), 0) + 1;
  let nextInviteId = accessState.invites.reduce((max, invite) => Math.max(max, invite.id), 0) + 1;
  let lookState: ProjectLook =
    state.look ?? aProjectLook({ brandColor: state.project.brandColors[0] ?? null });
  return {
    "support.notice": () => state.supportNotice ?? null,
    "support.sendHelp": () => ({ id: 1, createdAt: at }),
    "support.recordUnbuildable": () => ({ id: 1, createdAt: at }),
    "readBack.get": () => state.readBack ?? aReadBack(),
    "design.get": () => state.design ?? { enabled: false, current: null, styles: [] },
    "mockups.get": () => state.mockups ?? aMockupsState(),
    "interview.get": () => state.interview ?? anInterview(),
    "projects.list": () => [aListedProject(state.project)],
    "projects.needsAttention": () => [] as readonly ServerAttentionItem[],
    "projects.securityNotices": () => [] as readonly TenantSecurityNotice[],
    "projects.look": () => lookState,
    "projects.tier": () => state.tier ?? aProjectTier({ projectId: state.project.id }),
    "projects.headsUps": () => headsUpsState,
    "projects.confirmCheck": (input) => {
      const ruleId = String(input.ruleId ?? "");
      const updatedItems = headsUpsState.headsUps.map((item) =>
        item.ruleId === ruleId
          ? {
              ...item,
              confirmed: true,
              confirmedAt: item.confirmedAt ?? at,
              confirmedBy: item.confirmedBy ?? "user-olive",
            }
          : item
      );
      const alreadyRecorded = headsUpsState.confirmations.some(
        (entry) => entry.ruleId === ruleId && entry.ruleVersion === headsUpsState.ruleVersion
      );
      const matched = updatedItems.find((item) => item.ruleId === ruleId);
      const confirmations = alreadyRecorded
        ? headsUpsState.confirmations
        : [
            ...headsUpsState.confirmations,
            aProjectConfirmation({
              id: nextConfirmationId++,
              ruleId,
              ruleVersion: matched?.ruleVersion ?? headsUpsState.ruleVersion,
              wording: matched?.checkWording ?? ruleId,
            }),
          ];
      headsUpsState = aProjectHeadsUps({
        ruleVersion: headsUpsState.ruleVersion,
        headsUps: updatedItems,
        confirmations,
      });
      return headsUpsState;
    },
    "projects.setLook": (input) => {
      const nextColor =
        input.brandColor === undefined ? lookState.brandColor : (input.brandColor as string | null);
      const nextHasLogo =
        input.logo === undefined ? lookState.hasLogo : typeof input.logo === "string";
      lookState = {
        brandColor: nextColor,
        hasLogo: nextHasLogo,
        logoMime: nextHasLogo ? (lookState.logoMime ?? "image/png") : null,
        logoDataUrl: nextHasLogo
          ? typeof input.logo === "string"
            ? `data:image/png;base64,${input.logo}`
            : lookState.logoDataUrl
          : null,
      };
      return lookState;
    },
    "business.get": () => aBusiness(),
    "projects.get": () => ({
      project: state.project,
      latestBuild: state.latestBuild ?? null,
      queued: state.queued ?? [],
      changes: state.changes ?? [],
      hasIcon: state.hasIcon ?? false,
      hasBeenLive: state.hasBeenLive ?? false,
      unreleased: state.unreleased ?? 0,
      latestBuildBy: state.latestBuildBy ?? null,
      latestBuildCostUsd: state.latestBuildCostUsd ?? 0,
      usage: state.usage ?? noUsage,
      time: state.time ?? noTime,
      liveVersion: state.liveVersion ?? null,
      workingVersion: state.workingVersion ?? null,
      leftOut: state.leftOut ?? [],
      specSections: state.specSections ?? state.project.specSections ?? null,
      specError: state.project.specError,
      estimate: state.estimate ?? null,
      tier: state.tier ?? aProjectTier({ projectId: state.project.id }),
      latestTemplateSha: state.latestTemplateSha ?? null,
      templateUpdateAvailable: state.templateUpdateAvailable ?? false,
      lastVisitAt: state.lastVisitAt ?? null,
      visitsLast30Days: state.visitsLast30Days ?? 0,
      lifecycle: state.lifecycle ?? null,
    }),
    "projects.updateTemplate": () => ({
      project: state.project,
      build: aBuild({
        id: 99,
        projectId: state.project.id,
        kind: "template",
        request: "Update to the latest app template",
        status: "running",
        templateSha: state.latestTemplateSha ?? null,
      }),
    }),
    "projects.estimateChange": () =>
      state.estimate ?? {
        minutesLow: 1,
        minutesHigh: 3,
        costLowUsd: 0.15,
        costHighUsd: 0.55,
        sampleSize: 0,
        basis: "baseline" as const,
      },
    "builds.events": (input) =>
      (state.events ?? []).filter((event) => event.id > Number(input.afterId)),
    "builds.summaries": () => state.summaries ?? [],
    "projects.checks": () => state.checks ?? [],
    "projects.acceptance": () => state.staging ?? { buildId: null, features: [] },
    "builds.acceptance": (input) => state.results?.[Number(input.buildId)] ?? [],
    "builds.list": () => ({
      builds: (state.history ?? []).map((build) => ({
        parentVersion: null,
        movedTo: null,
        by: null,
        ...build,
        costUsd: 0,
        charged: build.charged ?? null,
        chargedUsd: build.chargedUsd ?? null,
        runningCostUsd: 0,
      })),
      nextCursor: null,
    }),
    "builds.picture": (input) => state.pictures?.[Number(input.buildId)] ?? null,
    "ask.list": () => ({
      questions: [],
      examples: [],
      dailyLimit: 50,
      usedToday: 0,
      ...state.ask,
    }),
    "projects.movingOver": () => movingOverState,
    "projects.stats": () => state.stats ?? aProjectStats(),
    "projects.access": () => accessState,
    "projects.dataTables": () => ({ tables: state.dataTables ?? [] }),
    "projects.databaseCopies": () => state.databaseCopies ?? [],
    "projects.moderation": () => moderationState,
    "projects.appealTakedown": (input) => {
      const message = String(input.message ?? "").trim();
      moderationState = aProjectModeration({
        ...(moderationState ?? { projectId: state.project.id }),
        status: "appealed",
        appealText: message,
        appealedAt: at,
        canAppeal: false,
      });
      return moderationState;
    },
    "projects.setAccessMode": (input) => {
      const nextMode = input.mode as AppAccessMode;
      accessState = {
        ...accessState,
        mode: nextMode,
        modeChangedBy: "user-olive",
        modeChangedAt: at,
        openNeedsLockOnPromote: accessState.requiresSignIn && nextMode === "anyone",
      };
      return accessState;
    },
    "projects.inviteAppUser": (input) => {
      const invite = anAppInvite({
        id: nextInviteId++,
        email: String(input.email).trim().toLowerCase(),
        kind: typeof input.kind === "string" && input.kind.trim() ? input.kind.trim() : "member",
      });
      accessState = { ...accessState, invites: [...accessState.invites, invite] };
      return accessState;
    },
    "projects.resendAppInvite": (input) => {
      const inviteId = Number(input.inviteId);
      accessState = {
        ...accessState,
        invites: accessState.invites.map((invite) =>
          invite.id === inviteId ? { ...invite, resentAt: at } : invite
        ),
      };
      return accessState;
    },
    "projects.removeAppInvite": (input) => {
      const inviteId = Number(input.inviteId);
      accessState = {
        ...accessState,
        invites: accessState.invites.filter((invite) => invite.id !== inviteId),
      };
      return accessState;
    },
    "projects.setMovingOverStep": (input) => {
      const stepId = input.step as MovingOverStepId;
      const nextStatus = input.status as MovingOverStepStatus;
      const steps = movingOverState.steps.map((step) =>
        step.id === stepId ? { ...step, status: nextStatus } : step
      );
      movingOverState = aMovingOverState({
        replaces: movingOverState.replaces,
        applicableSteps: movingOverState.applicableSteps,
        steps,
        dismissed: movingOverState.dismissed,
      });
      return movingOverState;
    },
    "projects.setMovingOverDismissed": (input) => {
      movingOverState = aMovingOverState({
        replaces: movingOverState.replaces,
        applicableSteps: movingOverState.applicableSteps,
        steps: movingOverState.steps,
        dismissed: Boolean(input.dismissed),
      });
      return movingOverState;
    },
    "files.list": () => state.files ?? [],
    "files.rename": (input) => {
      const fileId = Number(input.fileId);
      const existing = (state.files ?? []).find((file) => file.id === fileId);
      return aFile({
        ...existing,
        id: fileId,
        projectId: state.project.id,
        displayName: String(input.displayName),
      });
    },
    "files.delete": (input) => {
      const fileId = Number(input.fileId);
      const existing = (state.files ?? []).find((file) => file.id === fileId);
      return aFile({
        ...existing,
        id: fileId,
        projectId: state.project.id,
      });
    },
    "files.read": (input) => ({
      status: "read" as const,
      fileId: Number(input.fileId),
      proposals: [],
      table: null,
    }),
    "website.read": () => ({ status: "ask_whose" as const }),
  };
};

// The server's side of sign-in: `session.get` answers whoever `state.session` says, and the
// /api/auth routes (called with fetch) change it. Returns the handlers and the fetch calls made.
export const authServer = (state: {
  session: Session;
  providers?: readonly Provider[];
  // The account that can sign in with a password.
  account?: Session & { readonly password: string };
  // The answer to a password sign-in when it is not 200 or 401.
  signInStatus?: number;
}) => {
  const requests: { readonly path: string; readonly body: Input }[] = [];
  const answer = (status: number, body: unknown = {}) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const path = url.replace("/api/auth", "");
    const body = JSON.parse(String(init.body)) as Input;
    requests.push({ path, body });
    if (path === "/sign-out") {
      state.session = { person: null, businesses: [] };
      return answer(200);
    }
    if (path === "/sign-in/social")
      return answer(200, { url: `https://provider.example/${String(body.provider)}` });
    if (path === "/link-social")
      return answer(200, { url: `https://provider.example/link/${String(body.provider)}` });
    if (path === "/sign-in/email") {
      if (state.signInStatus) return answer(state.signInStatus);
      const { account } = state;
      if (!account || account.person?.email !== body.email || account.password !== body.password)
        return answer(401);
      state.session = { person: account.person, businesses: account.businesses };
      return answer(200);
    }
    return answer(404);
  });
  const handlers: Handlers = {
    "session.get": () => ({ ...state.session, providers: state.providers ?? [] }),
  };
  return { handlers, requests };
};

export const aCheckResult = (
  overrides: Partial<VersionFeature["checks"][number]> = {}
): VersionFeature["checks"][number] => ({
  id: "F1.1",
  given: "A profile with three photos.",
  steps: ["Open the profile.", "Tap Next photo."],
  expect: "The second photo shows.",
  verdict: "works",
  saw: "Tapped Next photo; the second photo showed.",
  ...overrides,
});

export const aFeatureResult = (overrides: Partial<VersionFeature> = {}): VersionFeature => ({
  number: 1,
  name: "Photo carousel",
  state: "works",
  checks: [aCheckResult()],
  ...overrides,
});

export const anAffectedProjectMatch = (
  overrides: Partial<AffectedProjectMatch> = {}
): AffectedProjectMatch => ({
  projectId: 7,
  projectName: "Order book",
  tenantId: 4,
  tenantName: "Ada's bakery",
  templateSha: "1234567890abcdef1234567890abcdef12345678",
  keptData: ["Customer names", "Delivery addresses"],
  ...overrides,
});

export const aSecurityIncident = (
  overrides: Partial<SecurityIncidentEntry> = {}
): SecurityIncidentEntry => ({
  id: 1,
  title: "Dependency download exposure",
  summary: "An uploaded file library allowed unauthenticated reads for 8 hours.",
  startedAt: new Date("2026-04-02T10:00:00Z"),
  discoveredAt: new Date("2026-04-03T08:00:00Z"),
  dataAffected: "Uploaded receipts and order notes.",
  actionsTaken: "Updated the library across all running apps.",
  ownerGuidance: "Review the stored records and tell affected customers if needed.",
  selectionCriteria: { packageName: "receipt-lib", packageVersion: "1.2.3" },
  recordedBy: "grace@example.com",
  createdAt: new Date("2026-04-03T09:00:00Z"),
  notifiedAt: null,
  targetCount: 1,
  notifiedTargetCount: 0,
  tenantCount: 1,
  targets: [
    {
      id: 11,
      projectId: 7,
      projectName: "Order book",
      tenantId: 4,
      keptData: ["Customer names", "Delivery addresses"],
      notifiedAt: null,
    },
  ],
  ...overrides,
});

export const aProjectDomain = (overrides: Partial<ProjectDomainInfo> = {}): ProjectDomainInfo => {
  const domain = overrides.domain ?? "orders.bakery.example";
  const cnameTarget = overrides.cnameTarget ?? "orders-a1b2c3.apps.schmeide.app";
  const expectedRecords: readonly DnsRecordSpec[] = overrides.expectedRecords ?? [
    { type: "TXT", host: `_schmeide.${domain}`, value: "schmeide-verify=sample-token" },
    { type: "CNAME", host: domain, value: cnameTarget },
  ];
  return {
    id: 1,
    projectId: 7,
    domain,
    state: "waiting_records" as DomainState,
    provider: "generic" as DnsProvider,
    cnameTarget,
    expectedRecords,
    foundRecords: { txtValues: [], cnameValues: [], aValues: [] },
    shareToken: "a".repeat(64),
    lastError: null,
    lastCheckedAt: null,
    connectedAt: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
};

export const aSharedDomainSteps = (
  overrides: Partial<SharedDomainSteps> = {}
): SharedDomainSteps => {
  const domain = overrides.domain ?? "orders.bakery.example";
  return {
    domain,
    provider: "generic" as DnsProvider,
    state: "waiting_records" as DomainState,
    expectedRecords: [
      { type: "TXT", host: `_schmeide.${domain}`, value: "schmeide-verify=sample-token" },
      { type: "CNAME", host: domain, value: "orders-a1b2c3.apps.schmeide.app" },
    ],
    foundRecords: { txtValues: [], cnameValues: [], aValues: [] },
    lastCheckedAt: null,
    ...overrides,
  };
};

export const aSecurityNotice = (
  overrides: Partial<TenantSecurityNotice> = {}
): TenantSecurityNotice => ({
  id: 1,
  title: "Dependency download exposure",
  summary: "An uploaded file library allowed unauthenticated reads for 8 hours.",
  startedAt: new Date("2026-04-02T10:00:00Z"),
  discoveredAt: new Date("2026-04-03T08:00:00Z"),
  notifiedAt: new Date("2026-04-03T12:00:00Z"),
  dataAffected: "Uploaded receipts and order notes.",
  actionsTaken: "Updated the library across all running apps.",
  ownerGuidance: "Review the stored records and tell affected customers if needed.",
  affectedApps: [
    {
      projectId: 2,
      projectName: "Recipes",
      keptData: ["Customer emails", "Order history"],
    },
  ],
  ...overrides,
});
