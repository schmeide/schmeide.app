// Every string that appears on the page lives here. Components import from
// this file; they do not hardcode copy.

// The marketing site. The one place its address is written.
const MARKETING_SITE = "https://schmeide.com";

// The interview's stages, as the person reads them (see server/src/services/interview.ts).
const INTERVIEW_STAGES = {
  business: "your business",
  jobs: "the work, step by step",
  rules: "the rules and awkward cases",
  people: "who uses it",
  information: "what it keeps",
  day_one: "what comes first",
} as const;
type InterviewStage = keyof typeof INTERVIEW_STAGES;

const andList = (items: readonly string[]) =>
  new Intl.ListFormat("en", { type: "conjunction" }).format(items);

export const copy = {
  // Addresses outside this app.
  outbound: {
    marketingSite: `${MARKETING_SITE}/`,
    earlyAccess: `${MARKETING_SITE}/#early-access`,
  },
  hero: {
    headline: "Schmeide",
    tagline: "Coming soon.",
  },
  loading: "Loading…",
  framedRefusal: "Schmeide cannot be opened inside another site.",
  siteTitle: "Schmeide",
  pageTitle: (page: string) => `${page} · Schmeide`,
  shell: {
    skip: "Skip to main content",
    logo: "Schmeide",
    menu: "Menu",
    primaryNav: "Main",
    accountNav: "Your account",
    businessLabel: "Business",
    notices: "Notices",
    legalNav: "Legal",
    signIn: "Sign in",
    signOut: "Sign out",
  },
  // The frame around the pages a person arriving from schmeide.com sees before the app shell.
  entry: {
    // Read after the logo, so the logo link says where it goes.
    logoHint: ", back to schmeide.com",
    // What Schmeide does, on the invite-only pages, for someone who arrives from a forwarded link.
    // The same sentence as the description in index.html (utils/__tests__/indexHtml.test.ts).
    about:
      "Schmeide builds software for small businesses. We ask questions, show you designs, build only what you approve, and keep it running.",
  },
  // The name of each route in utils/routes.ts: its navigation label and its tab title.
  routes: {
    apps: "Apps",
    start: "New app",
    startExisting: "What you have today",
    project: "App",
    projectChanges: "Changes",
    projectVersions: "Versions",
    projectUsers: "Your users",
    projectInformation: "Information",
    projectSettings: "Settings",
    usage: "Usage",
    billing: "Billing",
    business: "Business",
    account: "Account",
    welcome: "Set up your business",
    admin: "Admin",
    adminBusinesses: "Businesses",
    adminBusiness: "Business",
    adminPeople: "People",
    adminAdmins: "Admins",
    adminProjects: "Hosted apps",
    adminUsage: "Tokens and cost",
    adminAudit: "Audit log",
    adminReview: "Review",
    adminOrphans: "Cloud orphans",
    adminIncidents: "Security incidents",
    help: "Help",
    go: "Continue",
    signIn: "Sign in",
    signUp: "Join Schmeide",
    setPassword: "Set your password",
    terms: "Terms",
    privacy: "Privacy",
    acceptableUse: "Acceptable use",
    report: "Report an app",
    domainSetup: "Domain setup",
    devEmails: "Emails",
  },
  placeholder: "This page is not built yet.",
  admin: {
    intro: "For the people who run Schmeide.",
    sectionsNav: "Admin sections",
  },
  // The banner on every page while an admin views the app as someone.
  impersonation: {
    label: "Viewing as a customer",
    viewing: (name: string, email: string) => `You are viewing Schmeide as ${name} (${email}).`,
    recorded: (admin: string) =>
      `Signed in as ${admin}. What you change is recorded in the audit log. Ends after an hour.`,
    stop: "Stop",
    stopping: "Stopping…",
  },
  viewAs: {
    emailLabel: "Their email",
    reasonLabel: "Reason",
    reasonHint:
      "Why you need to see their account, for example a ticket number. Kept in the audit log.",
    reasonNeeded: "Give a reason before viewing as someone.",
    action: "View as this person",
    starting: "Starting…",
  },
  // The form behind every admin action that changes something: a reason the audit log keeps.
  adminActions: {
    emailLabel: "Email",
    reasonLabel: "Reason",
    reasonHint: "Why, for example a ticket number. Kept in the audit log.",
    reasonNeeded: "Give a reason first.",
    working: "Saving…",
    done: "Done.",
    linkIntro:
      "Send them this link to set a password. It works once, for 7 days, and is not shown again.",
    // Shown instead of linkIntro when a sign-in provider is configured (#147).
    signInLinkIntro:
      "Send them this link to sign in. A provider is on, so they do not need a password.",
  },
  // The search box and paging every admin list shares.
  adminSearch: {
    label: "Search",
    action: "Search",
    more: "Show more",
  },
  businesses: {
    intro: "Every business, newest first.",
    searchHint: "A business name, or the email of someone in it.",
    caption: "Businesses",
    columns: ["Business", "Slug", "State", "Members", "Apps", "Created"],
    empty: "No business matches.",
    create: "Create a business",
    createHint:
      "Its first owner is approved. Someone with no account yet gets a link to set a password; someone with one is its owner at once. The same name and owner again gives back the business already made.",
    nameLabel: "Business name",
    ownerLabel: "First owner's email",
    createAction: "Create",
  },
  // One business, in the admin area.
  business: {
    slug: "Slug",
    created: "Created",
    membersTitle: "Members",
    memberColumns: ["Name", "Email", "Role", "Actions"],
    roles: { owner: "Owner", editor: "Editor" },
    state: "State",
    states: { active: "Active", suspended: "Suspended" },
    stateWhy: (reason: string, when: string) => `${reason} (${when})`,
    suspend: "Suspend this business",
    suspendHint:
      "Its members cannot open it and nothing in it builds. A build already running stops after its current step. Its live apps keep running.",
    suspendAction: "Suspend",
    restore: "Restore this business",
    restoreHint: "Its members can open it and build again.",
    restoreAction: "Restore",
    removeMember: (name: string) => `Remove ${name}`,
    removeMemberHint:
      "They lose this business at once and stay signed in. The last owner cannot be removed.",
    removeMemberAction: "Remove from this business",
    noMembers: "Nobody is in this business.",
    projectsTitle: "Apps",
    projectColumns: ["App", "State", "Actions"],
    noProjects: "This business has no apps.",
    lifecycle: "Lifecycle policy",
    lifecycleStandard: "Standard policy",
    lifecycleExempt: "Exempt from automatic offline and deletion",
    exemptBusiness: "Exempt from lifecycle policy",
    exemptBusinessHint:
      "Keeps this business's apps out of daily inactivity and scheduled deletion sweeps.",
    exemptBusinessAction: "Mark as exempt",
    removeExemption: "Remove lifecycle exemption",
    removeExemptionHint:
      "Returns this business's apps to the standard daily inactivity and deletion policy.",
    removeExemptionAction: "Remove exemption",
  },
  people: {
    intro: "Everyone with an account, and every approved email, newest first.",
    searchHint: "A name or an email.",
    caption: "People",
    columns: ["Name", "Email", "Businesses", "Approved", "Admin", "Actions"],
    yes: "Yes",
    no: "No",
    empty: "Nobody matches.",
    notSignedIn: "Not signed in yet",
    viewAs: (name: string) => `View as ${name}`,
    removeAccess: (name: string) => `Remove access for ${name}`,
    removeHint:
      "Takes them off the approved list and signs them out everywhere. Their account and apps stay.",
    removeAction: "Remove access",
    restoreAccess: (name: string) => `Give ${name} access again`,
    restoreHint: "Puts them back on the approved list. Everything they had is still there.",
    restoreAction: "Give access",
    approve: "Approve someone new",
    approveHint:
      "They can sign in with Google, Microsoft, or Apple, or set a password with the link shown. They get a business of their own on first sign-in.",
    approveAction: "Approve",
  },
  // Who has the platform admin role.
  admins: {
    intro:
      "The people who run Schmeide and can see every business. The last admin cannot lose the role, and nobody can take away their own.",
    caption: "Admins",
    columns: ["Name", "Email", "State", "Actions"],
    active: "Admin",
    pending: "Admin from their first sign-in",
    grant: "Make someone an admin",
    grantHint:
      "Someone with an account and access is an admin at once. Someone with no account yet is approved, and is an admin from their first sign-in.",
    grantAction: "Make admin",
    revoke: (name: string) => `Take the role from ${name}`,
    revokeHint:
      "They are signed out everywhere, and any view as a customer they have open ends. Their access and businesses stay.",
    revokeAction: "Take the role away",
  },
  // Every hosted project, in the admin area.
  hosting: {
    intro:
      "Every app across businesses, newest first. Each runs as two copies, live and being worked on; what each app takes up counts both, read from the container runtime and the disk as the page opens, and is not kept.",
    searchHint: "An app's name, or its business's name.",
    caption: "Hosted apps",
    columns: [
      "App",
      "Business",
      "State",
      "Tier",
      "Ports",
      "Last build",
      "Containers",
      "Memory",
      "CPU",
      "Workspace",
    ],
    tier: {
      labels: {
        build: "Build",
        guardrails: "Guardrails",
        cant_build: "Can't build",
        needs_review: "Needs review",
      },
      change: "Change tier",
      selectLabel: "Tier",
      reasonLabel: "Reason",
      reasonMissing: "Enter a reason for changing the tier.",
      action: "Save tier",
      working: "Saving…",
      done: "Tier updated.",
    },
    ports: (live: number, staging: number) => `${live} live, ${staging} being worked on`,
    neverBuilt: "Never built",
    empty: "No app matches.",
    // The design skills each last build ran (#341), and the ones that changed screens without any.
    skills: (names: readonly string[]) => `Skills: ${names.join(", ")}`,
    noDesignSkills: "Changed the screens without a design skill",
    withoutDesignSkills: (count: number, of: number) =>
      `${count} of the ${of} last builds shown changed the screens without a design skill.`,
    templates: {
      title: "Template updates",
      caption: "Apps behind the latest template",
      columns: ["App", "Business", "State", "Template", "Upgrade status"],
      summary: (count: number, shortSha: string) =>
        `${count} ${count === 1 ? "app is" : "apps are"} behind template ${shortSha}.`,
      unknownSha: "Unknown",
      pending: "Upgrade queued",
      suspended: "Business suspended",
      ready: "Ready",
      lastFailed: (reason: string) => `Last upgrade failed: ${reason}`,
      upgradeAll: "Upgrade all",
      upgrading: "Queuing upgrades…",
      queuedResult: (queued: number, skipped: number) =>
        queued === 0
          ? `No eligible apps to upgrade (${skipped} skipped).`
          : skipped > 0
            ? `Queued ${queued} template ${queued === 1 ? "upgrade" : "upgrades"} (${skipped} skipped).`
            : `Queued ${queued} template ${queued === 1 ? "upgrade" : "upgrades"}.`,
    },
  },
  // What hosted apps take up, on the hosted apps page and a business's page.
  resources: {
    title: "What its apps take up",
    intro:
      "Read from the container runtime and the disk now. Unknown means the runtime or the disk did not answer in time.",
    containers: "Containers running",
    memory: "Memory",
    cpu: "CPU",
    workspace: "Workspace on disk",
    unknown: "unknown",
    reading: "…",
    buildsOff:
      "Builds are off on this server, so no app is hosted here and nothing is read from the container runtime or the disk.",
  },
  // Tokens and cost across businesses, in the admin area.
  usage: {
    intro: "What the model runs used and cost, biggest spenders first.",
    period: "Period",
    from: "From",
    to: "To",
    timezone: "Days run from midnight to midnight UTC, both the first and the last day included.",
    deletedProjects:
      "Deleting an app deletes its usage with it, so these totals leave out apps that no longer exist.",
    empty: "Nothing was used in this period.",
    businessesTitle: "By business",
    businessesCaption: "Usage by business",
    projectsTitle: "By app",
    projectsCaption: "Usage by app",
    modelsTitle: "By model",
    modelsCaption: "Usage by model",
    runKindsTitle: "By kind of run",
    runKindsCaption: "Usage by kind of run",
    timeTitle: "Time by business",
    timeCaption: "Time by business",
    timeNote:
      "A build counts in the period it finished in. Builder time leaves out runs from before it was recorded.",
    failedBuilding: "Of it, failed or canceled",
    business: "Business",
    project: "App",
    model: "Model",
    runKind: "Kind of run",
  },
  audit: {
    intro: "What admins did, newest first. Nothing here is ever edited or removed.",
    adminLabel: "Admin",
    businessLabel: "Business",
    anyAdmin: "All admins",
    anyBusiness: "All businesses",
    caption: "Admin actions",
    columns: ["When", "Admin", "Action", "Done to", "Detail"],
    empty: "Nothing has been recorded yet.",
    more: "Show older",
  },
  // What an operator looks at: flagged requests, tier changes, refused uploads, app reports.
  review: {
    intro:
      "Requests the check refused or could not classify, projects whose tier changed, refused uploads, reports about an app, and businesses with repeated refusals. Newest first.",
    lookedAt: "A report is looked at within two working days.",
    waiting: (count: number, age: string) =>
      count === 1
        ? `1 open. The oldest has been open for ${age}.`
        : `${count} open. The oldest has been open for ${age}.`,
    openCount: (count: number) => (count === 1 ? "1 open" : `${count} open`),
    oldest: (age: string) => `oldest ${age}`,
    age: (amount: number, unit: "minute" | "hour" | "day") =>
      `${amount} ${amount === 1 ? unit : `${unit}s`}`,
    empty: "Nothing is waiting for review.",
    caption: "Items to review",
    more: "Show older",
    kinds: {
      request: "Refused or unclassified request",
      tier: "Tier changed",
      upload: "Refused upload",
      report: "Report about an app",
      repeated: "Repeated refusals",
      appeal: "Appeal of a takedown",
    },
    request: "Request",
    rule: "Rule",
    file: "File",
    address: "Address",
    reply: "Reply email",
    cause: "What caused it",
    repeated: (count: number) => (count === 1 ? "1 refusal" : `${count} refusals`),
    refused: "The check refused this request.",
    unclassified: "The check could not classify this request.",
    business: "Business",
    project: "App",
    overdue: "Past the two working days.",
    closed: (what: string) => `Closed: ${what}.`,
    dispositions: {
      no_action: "No action",
      tier_changed: "Tier changed",
      owner_contacted: "Owner contacted",
      app_offline: "App taken offline",
      business_suspended: "Business suspended",
    },
    dispositionLabel: "What you did",
    dispositionChoose: "Choose",
    dispositionNeeded: "Say what you did before closing.",
    close: "Close",
    actions: "What you can do",
    changeTier: "Change the tier",
    takeOffline: "Take the app offline",
    reviewAppeal: "Review the appeal",
    suspend: "Suspend the business",
    viewAs: "View as the customer",
    fileNamed: (name: string, type: string) => `${name} (${type})`,
    tierChange: (from: string, to: string) => `${from} to ${to}`,
  },
  // Cloud resources that no longer belong to any live business or project (#337).
  orphans: {
    intro:
      "Cloud resources matching Schmeide naming that no longer have a live business or app in the database. Shared infrastructure is never listed or deleted.",
    policy: (graceDays: number, minRuns: number) =>
      `Every kind starts report-only. Automatic deletion runs only for kinds turned on below, after a resource has been seen on at least ${minRuns} runs and for at least ${graceDays} days. Every deletion is audited.`,
    scan: "Run scan now",
    scanning: "Scanning…",
    scanDone: (activeCount: number, deletedCount: number) =>
      `Scan finished: ${activeCount} active, ${deletedCount} deleted.`,
    summary: (count: number, cost: string) =>
      count === 1
        ? `1 orphaned resource detected, estimated ${cost}/month.`
        : `${count} orphaned resources detected, estimated ${cost}/month.`,
    empty: "No orphaned cloud resources detected.",
    caption: "Orphaned cloud resources",
    columns: ["Kind", "Resource", "Age", "Runs seen", "Est. monthly cost", "Cleanup status"],
    age: (days: number) => (days === 0 ? "< 1 day" : days === 1 ? "1 day" : `${days} days`),
    statusEligible: "Eligible on next run",
    statusGrace: "Waiting for grace period",
    statusReportOnly: "Report only",
    controlsTitle: "Automatic deletion by resource kind",
    controlsHint: "Turn on a kind to let the daily reconcile job delete eligible orphans.",
    toggleOn: "Auto-delete on",
    toggleOff: "Report only",
    kinds: {
      kube_namespace: "Tenant namespace",
      kube_app: "App deployment",
      app_database: "App database",
      forgejo_repo: "Forgejo repository",
      acr_repo: "ACR image repository",
      file_prefix: "Uploaded files prefix",
    },
  },
  // Security incident recording and owner notification (#279).
  incidents: {
    intro:
      "Record a security incident, preview which apps it touched, and notify only the owners whose apps were affected. Records are append-only and never deleted.",
    recordTitle: "Record a security incident",
    selectionTitle: "Pick affected apps",
    selectionHint:
      "Filter by package and version on each app’s live build, template version, business IDs, or app IDs. Preview the matched list before recording.",
    packageNameLabel: "Package name",
    packageNamePlaceholder: "e.g. express",
    packageVersionLabel: "Package version (optional)",
    packageVersionPlaceholder: "e.g. 4.18.2",
    templateShaLabel: "Template version (full commit SHA)",
    templateShaPlaceholder: "40-character template SHA",
    tenantIdsLabel: "Business IDs (comma-separated)",
    tenantIdsPlaceholder: "e.g. 4, 12",
    projectIdsLabel: "App IDs (comma-separated)",
    projectIdsPlaceholder: "e.g. 7, 19",
    previewAction: "Preview affected apps",
    previewing: "Checking apps…",
    previewEmpty: "No apps matched those criteria.",
    previewCount: (apps: number, businesses: number) =>
      `${apps === 1 ? "1 app" : `${apps} apps`} across ${businesses === 1 ? "1 business" : `${businesses} businesses`} matched.`,
    previewCaption: "Matched apps",
    previewColumns: ["App", "Business", "Template", "What it keeps"],
    unknownTemplate: "Unknown",
    noKeptData: "None recorded",
    detailsTitle: "Incident details",
    titleLabel: "Incident title",
    summaryLabel: "What happened (plain language)",
    startedAtLabel: "Started at",
    discoveredAtLabel: "Discovered at",
    dataAffectedLabel: "Kinds of information affected",
    actionsTakenLabel: "What Schmeide did",
    ownerGuidanceLabel: "What owners may need to do",
    ownerGuidanceHint:
      "Include clear guidance on whether owners may need to inform their own customers.",
    recordAction: "Record incident",
    recording: "Recording…",
    recordedStatus: (title: string, apps: number) =>
      `Recorded “${title}” covering ${apps === 1 ? "1 app" : `${apps} apps`}. Review it below before notifying owners.`,
    selectionNeeded: "Choose at least one filter (package, template SHA, business ID, or app ID).",
    packageNameNeeded: "Enter a package name before filtering by package version.",
    invalidIds: (field: string) => `${field} must be a comma-separated list of positive numbers.`,
    fieldsNeeded: "Fill in every incident field before recording.",
    datesOrderError: "Discovered time cannot be earlier than started time.",
    listTitle: "Recorded incidents",
    listCaption: "Security incidents",
    listEmpty: "No security incidents have been recorded.",
    listColumns: ["Incident", "Affected", "Recorded", "Status", "Action"],
    affectedSummary: (apps: number, businesses: number) =>
      `${apps === 1 ? "1 app" : `${apps} apps`} (${businesses === 1 ? "1 business" : `${businesses} businesses`})`,
    recordedBy: (who: string) => `by ${who}`,
    statusDraft: "Not notified yet",
    statusNotified: (when: string) => `Notified ${when}`,
    notifyAction: "Notify affected owners",
    notifying: "Notifying…",
    notifiedLabel: "Notified",
    notifiedStatus: (businesses: number, sent: number, duplicate: number) =>
      `Notified ${businesses === 1 ? "1 business" : `${businesses} businesses`} (${sent} sent, ${duplicate} already sent).`,
    inspectDetails: "Inspect details",
    detailStarted: "Started",
    detailDiscovered: "Discovered",
    detailData: "Information affected",
    detailActions: "What Schmeide did",
    detailGuidance: "Owner guidance",
    detailApps: "Affected apps snapshot",
  },
  // Stated on the report form (#68) and yearly transparency counts (#278).
  report: {
    lookedAt: "We look at a report within two working days.",
    statsTitle: (year: number) => `Reports in ${year}`,
    statsIntro:
      "Each year we publish how many reports about hosted apps arrived, how many we upheld, and how many owners appealed.",
    received: "Reports received",
    upheld: "Upheld",
    appealed: "Appealed",
  },
  // Acting on a reported app: takedown notice, owner appeal, and admin controls (#278).
  moderation: {
    reasons: {
      copies_my_work: "Copies someone else’s work",
      impersonation: "Pretends to be another business",
      harmful: "Harmful or against the rules",
      other: "Against Schmeide’s rules",
    },
    owner: {
      title: "Taken offline by Schmeide",
      resolvedTitle: "Moderation decision",
      reasonLabel: "Reason",
      explanationLabel: "What Schmeide found",
      dataKept:
        "Your app’s saved information has not been deleted. You cannot change this app or put it live while it is taken offline.",
      copyingNotice:
        "If you own this material or have permission to use it, include a counter-notice in your appeal explaining your right to use it.",
      appealTitle: "Appeal this decision",
      appealLabel: "Your appeal",
      appealPlaceholder:
        "Explain why this was a mistake, or how you have permission to use the material.",
      appealMissing: "Write your appeal before sending it.",
      appealAction: "Send appeal",
      appealing: "Sending appeal…",
      appealPendingTitle: "Appeal under review",
      appealPendingBody:
        "We received your appeal and reopened this report for review. We will email you once a decision is made.",
      yourAppealLabel: "What you wrote",
      outcomeLabel: "Decision",
      statusLabels: {
        offline: "Taken offline",
        appealed: "Appeal under review",
        upheld: "Kept offline",
        restored: "Restored",
      },
    },
    admin: {
      takeOffline: "Take offline",
      takeOfflineHint:
        "Takes both copies offline while keeping stored data intact, tells the owner, and notifies the reporter if linked to a report.",
      reasonLabel: "Category",
      explanationLabel: "What you found (sent to the owner)",
      explanationMissing: "Write what you found before taking the app offline.",
      takeOfflineAction: "Take app offline",
      restore: "Restore app",
      restoreHint:
        "Marks the takedown as no longer upheld, returns the app with its data intact, and emails the owner.",
      outcomeLabel: "Explanation (sent to the owner)",
      outcomeMissing: "Write an explanation for the owner first.",
      restoreAction: "Restore",
      upholdAppeal: "Uphold appeal",
      upholdHint: "Keeps the app taken offline and records your explanation for the owner.",
      upholdAction: "Keep offline",
      appealBadge: "Appeal waiting",
      appealLabel: "Owner appeal",
      done: "Saved.",
      working: "Saving…",
    },
  },
  // Help page (/help), contact form, known-problem notice, and unbuildable requests (#67).
  help: {
    intro: "Answers to common questions, and a way to reach us when something gets stuck.",
    noticeLabel: "Service notice",
    noticeTitle: "Known issue",
    faqTitle: "Common questions",
    faqs: [
      {
        question: "A build failed. What should I do?",
        answer:
          "You do not need to read or fix any code. Press “Try again” to let Schmeide have another go, or press “Get help with this build” to send us a note. We attach your app and the failed build automatically so you do not have to look anything up.",
      },
      {
        question: "Does a change affect my live app right away?",
        answer:
          "No. After the first build, every change goes into the version being worked on first so you can try it safely. Your customers keep seeing your live app until you press “Put this version live”.",
      },
      {
        question: "Can I go back to an earlier version of my app?",
        answer:
          "Yes. Open Versions on your app to see every version and put an earlier one live again.",
      },
      {
        question: "What kinds of apps can Schmeide build?",
        answer:
          "Schmeide builds apps that open in a browser on a phone or a computer. It does not build apps for the app stores or connect to outside tools yet. If you need something it cannot build, tell us below.",
      },
      {
        question: "How do I invite someone from my business?",
        answer:
          "Open Business from the account menu and create an invitation link for their email address. Send them that link so they can join your business as an editor.",
      },
    ],
    buildSubject: (name?: string) => (name ? `Help with ${name} build` : "Help with my build"),
    contact: {
      title: "Contact us",
      intro:
        "Send us a message and we will look into it. We usually reply within one business day.",
      autoContext:
        "You do not need to look up any IDs. When you send this message, Schmeide attaches your account, the app you pick, and its latest build automatically.",
      signedOut: "Sign in to send us a message so we can attach your account and reply to you.",
      signIn: "Sign in",
      appLabel: "Which app is this about?",
      generalOption: "General (not about a specific app)",
      subjectLabel: "Subject",
      subjectPlaceholder: "Short summary of what you need help with",
      subjectMissing: "Write a short subject first.",
      messageLabel: "Message",
      messagePlaceholder: "Tell us what happened or what you were trying to do.",
      messageMissing: "Write a message first.",
      send: "Send message",
      sending: "Sending…",
      sentTitle: "Message sent",
      sentBody:
        "We have your message along with your account details. We will reply by email within one business day.",
      sendAnother: "Send another message",
      keptOnError: "Your subject and message are still here so nothing was lost.",
    },
    unbuildable: {
      title: "Schmeide can't build what I need",
      intro:
        "Tell us what you wanted to build that Schmeide does not support yet. We read and count every request to decide what to add next.",
      signedOut: "Sign in to tell us what you wanted to build.",
      label: "What did you need to build?",
      placeholder:
        "For example, an iPhone app that works offline or an app connected to QuickBooks.",
      missing: "Describe what you needed to build first.",
      submit: "Send request",
      sending: "Sending…",
      recordedTitle: "Request recorded",
      recordedBody:
        "Thank you. We have recorded what you needed so we can count it for future updates.",
      sendAnother: "Record another request",
      keptOnError: "Your description is still here so nothing was lost.",
    },
  },
  signInPage: {
    intro:
      "Schmeide is open by invitation for now. Sign in with the email address you were invited with.",
    provider: {
      google: "Continue with Google",
      microsoft: "Continue with Microsoft",
      apple: "Continue with Apple",
    },
    or: "Or sign in with your email and password",
    emailLabel: "Email",
    passwordLabel: "Password",
    action: "Sign in",
    signingIn: "Signing in…",
    help: "No password yet, or forgotten it? Ask the person who invited you for a new link.",
    notInvited: "Not invited yet? Ask for early access",
    signedOut: "You are signed out.",
    // Why a sign-in was refused. `refused` is keyed by the reason the server sends back.
    refused: {
      not_approved:
        "That email address is not on the invitation list yet. Sign in with the address you were invited with, or ask us to add this one.",
      email_not_verified:
        "That account has not confirmed its email address, so we cannot be sure it is yours. Confirm it with the provider, or sign in another way.",
    },
    providerFailed: "That sign-in did not finish. Try again, or sign in another way.",
    wrong: "That email and password do not match. Check both and try again.",
    tooMany: "Too many tries. Wait a minute, then try again.",
    failed: "Sign-in did not work this time. Try again in a moment.",
    deleted: "Your account is deleted, and you are signed out everywhere.",
  },
  signUpPage: {
    inviteOnly:
      "Schmeide is open by invitation while we work with a first group of businesses. Ask for early access, and we will email you a link to set up your account once we can take you on.",
    askForAccess: "Ask for early access",
    signIn: "Already invited? Sign in",
    planKept: "The plan you chose comes with you. It will be ready when you set up payment.",
  },
  // The first-run page (/welcome): a signed-in person with no business yet sets one up.
  firstRun: {
    intro:
      "A few details and you can start on your first app. You can change the name and country later.",
    yourNameLabel: "Your name",
    yourNameMissing: "Type your name.",
    nameLabel: "Business name",
    // Matches the name the server gives a business when none is typed (startBusiness).
    defaultName: (yourName: string) => `${yourName}’s business`,
    nameHint: "Optional. Leave it empty to use the name shown.",
    countryLabel: "Country",
    countryNone: "Choose a country",
    countryHint: "Used for tax, and for which terms apply to your business.",
    countryMissing: "Choose the country your business is in.",
    descriptionLabel: "What the business does",
    descriptionHint:
      "Optional. One line, such as “A bakery with two shops”. It gives the interview about your first app a head start.",
    save: "Set up my business",
    saving: "Setting up your business…",
  },
  setPasswordPage: {
    intro: (email: string) =>
      `Choose a password for ${email}. You will sign in with it from now on.`,
    resetIntro: (email: string) =>
      `Choose a new password for ${email}. You will be signed out everywhere else.`,
    nameLabel: "Your name",
    passwordLabel: "Password",
    passwordHint: (length: number) => `At least ${length} characters.`,
    confirmLabel: "Password again",
    mismatch: "The two passwords are not the same. Type them again.",
    action: "Save and sign in",
    saving: "Saving…",
    deadTitle: "This link no longer works",
    dead: "It was already used, it is more than 7 days old, or a newer link replaced it. Ask the person who invited you for a new one.",
    toSignIn: "Go to sign in",
    savedButSignedOut: "Your password is saved. Sign in with it to continue.",
    invitedIntro: (business: string, email: string) =>
      `You are invited to join ${business}. Choose a password for ${email}. You will sign in with it from now on.`,
    joinTitle: (business: string) => `Join ${business}`,
    joinIntro: (business: string, email: string) =>
      `${email} is invited to work on the apps of ${business}. Your own business and your password stay as they are.`,
    join: (business: string) => `Join ${business}`,
    joining: "Joining…",
    joinSignIn: (email: string) =>
      `This address already has an account. Sign in as ${email} and you come back here to join.`,
    joinSignInAction: "Sign in to join",
    joinWrongPerson: (invited: string, current: string) =>
      `This invitation is for ${invited}, but you are signed in as ${current}. Sign out, sign in as ${invited}, then open the link again.`,
  },
  businessPage: {
    readOnly:
      "You are an editor of this business. Only an owner can change its name and country, its members, and its invitations.",
    gone: "That was already changed or removed by someone else. The page shows how things are now.",
    details: {
      title: "Name and country",
      nameLabel: "Business name",
      nameMissing: "Type a name for the business.",
      countryLabel: "Country",
      countryNone: "Not chosen yet",
      save: "Save name and country",
      saving: "Saving…",
      saved: "Saved.",
    },
    members: {
      title: (count: number) => `Members (${count})`,
      roleHelp:
        "An owner can do everything. An editor can make and change apps, but cannot change the business, its members, or billing.",
      roles: { owner: "Owner", editor: "Editor" },
      you: "(you)",
      joined: (date: string) => `Joined ${date}`,
      alone: "You are the only member. Invite someone below to work on the apps with you.",
      onlyOwner:
        "You are the only owner, so you cannot leave or become an editor. Make someone else an owner first.",
      makeOwner: (name: string) => `Make ${name} an owner`,
      makeOwnerConfirm: (name: string) =>
        `An owner can do everything here, including removing you. Keep ${name} beside you as a second owner, or hand the business over and become an editor yourself.`,
      makeOwnerToo: (name: string) => `Make ${name} an owner too`,
      handOver: (name: string) => `Make ${name} the owner and me an editor`,
      changeNothing: "Change nothing",
      makeEditor: (name: string) => `Make ${name} an editor`,
      remove: (name: string) => `Remove ${name}`,
      removeConfirm: (name: string, business: string) =>
        `Remove ${name} from ${business}? They lose its apps at once. Their account, and any other business they are in, stay as they are.`,
      keep: (name: string) => `Keep ${name}`,
      leave: (business: string) => `Leave ${business}`,
      leaveConfirm: (business: string) =>
        `Leave ${business}? You lose its apps at once. If it is your only business, you get a new, empty one.`,
      stay: "Stay a member",
      working: "Working…",
    },
    invitations: {
      title: "Invitations",
      intro:
        "Schmeide does not send email yet. Type the person’s email address to get a link, then send the link to them yourself. They join as an editor.",
      emailLabel: "Email address of the person to invite",
      emailMissing: "Type their email address, for example name@example.com.",
      add: "Create an invitation link",
      adding: "Creating…",
      linkLabel: (email: string) => `Invitation link for ${email}`,
      linkHelp: (days: number) =>
        `Copy this link now and send it to them. It is shown only this once, works one time, and stops working after ${days} days. If it gets lost, make a new link in the list below.`,
      copyLink: "Copy the link",
      copied: "Copied.",
      copyFailed: "Could not copy. Select the link and copy it yourself.",
      waitingTitle: (count: number) => `Waiting (${count})`,
      none: "No invitations are waiting.",
      invited: (date: string) => `Invited ${date}`,
      expired: "Its link is too old to use. Make a new link.",
      renew: (email: string) => `Make a new link for ${email}`,
      renewHelp: "Making a new link stops the old one from working.",
      withdraw: (email: string) => `Withdraw the invitation for ${email}`,
    },
    close: {
      title: "Close this business",
      intro:
        "Closing a business schedules its apps to go offline, gives you 30 days to download everything, and then permanently deletes every app, database, uploaded file, and team invitation it owns.",
      timeline: [
        "Your apps stay live until the end of the billing month (or at least 14 days from today).",
        "After that date, your apps go offline while your code and saved information stay available to download for 30 days.",
        "After the 30-day window, everything the business owns is permanently deleted and cannot be recovered. You can undo closure at any time before deletion.",
      ],
      downloadFirst: "Download everything first (.zip)",
      downloadAgain: "Download everything (.zip)",
      downloading: "Preparing download…",
      downloadFailed: "Could not download the business archive. Try again in a moment.",
      start: "Close this business",
      reasonLabel: "Why are you leaving? (optional)",
      reasonNone: "Prefer not to say",
      reasons: {
        too_expensive: "Too expensive",
        not_needed: "No longer needed",
        switching: "Switching to something else",
        missing_features: "Missing features I need",
        other: "Something else",
      },
      feedbackLabel: "Anything else you want to tell us? (optional)",
      feedbackPlaceholder: "What could we have done better?",
      confirmLabel: (name: string) => `Type "${name}" to confirm closing this business`,
      mismatch: (name: string) => `Type "${name}" exactly as shown to continue.`,
      confirm: "Schedule closure",
      closing: "Scheduling closure…",
      cancel: "Keep this business open",
      scheduledTitle: "This business is scheduled to close",
      deletingTitle: "Deletion in progress",
      scheduledSummary: (name: string) =>
        `${name} is scheduled to close. Download everything you want to keep, or undo closure before the deletion date.`,
      deletingSummary: (name: string) =>
        `${name} started deleting everything it owns. If a step did not finish, you can try again below.`,
      offlineDateLabel: "Apps go offline",
      deleteDateLabel: "Permanent deletion",
      lastErrorLabel: "Last error",
      reopen: "Undo — keep this business open",
      reopening: "Canceling closure…",
      deleteNowTitle: "Delete everything now",
      deleteNowIntro:
        "Skip the waiting period and permanently delete every app, database, uploaded file, team invitation, and this business right away. This cannot be undone.",
      deleteNowStart: "Delete everything now",
      deleteNowConfirmLabel: (name: string) =>
        `Type "${name}" again to permanently delete everything now`,
      deleteNowCheckbox:
        "I understand this immediately and permanently deletes every app and all saved information.",
      deleteNowCheckboxError: "Confirm that you understand this deletion cannot be undone.",
      deleteNowSubmit: "Permanently delete everything now",
      deleteNowWorking: "Deleting everything…",
      deleteNowCancel: "Cancel",
    },
  },
  // Customer-facing Usage page (/usage, #63): dollar cost, allowance, hosting, and spending limits.
  usagePage: {
    intro:
      "What building and hosting your apps cost in dollars, how much of your monthly building allowance is left, and your spending limits.",
    monthLabel: "Month",
    timezoneNote: "Months run from the first to the last day of the month in UTC.",
    periodTitle: (month: string) => `Usage for ${month}`,
    allowanceLabel: "Monthly building allowance",
    allowanceUsed: (used: string, allowance: string, left: string) =>
      `${used} of ${allowance} used · ${left} left`,
    allowanceOver: (used: string, allowance: string, over: string) =>
      `${used} of ${allowance} used · ${over} over allowance`,
    limitSummary: (limit: string, left: string) =>
      `Monthly spending limit: ${limit} · ${left} left`,
    limitReachedSummary: (limit: string) => `Monthly spending limit of ${limit} reached.`,
    banners: {
      atLimit: (limit: string) =>
        `You have reached your ${limit} monthly spending limit. New changes wait until next month or until a business owner raises the limit below. Your live apps stay online.`,
      nearLimit: (used: string, limit: string, left: string) =>
        `You are close to your ${limit} monthly spending limit (${used} used, ${left} left). When you reach it, new changes wait while your live apps stay online.`,
      overAllowance: (over: string, allowance: string) =>
        `Building this month is ${over} past your ${allowance} monthly building allowance.`,
    },
    totals: {
      building: "Building this month",
      hosting: "Live-app hosting",
      extra: "Beyond included allowance",
      extraNote: "Live-app hosting plus any building beyond your monthly allowance.",
    },
    byAppTitle: "By app",
    empty:
      "Nothing used yet in this period. Once you build an app or ask for a change, its cost appears here.",
    appHosting: "Hosting",
    appBuilding: "Building",
    appNotLive: (cost: string) => `${cost} (not live)`,
    changesForApp: (appName: string) => `Changes for ${appName}`,
    noBuildsThisPeriod: "No builds or changes in this period.",
    notCharged: "Not charged",
    runningCost: (cost: string) => `${cost} so far`,
    limits: {
      title: "Spending limits",
      monthlyLabel: "Monthly spending limit (USD)",
      monthlyHint:
        "At your limit, new changes wait and live apps stay online. We email you at 50%, 80%, and 100%.",
      confirmLabel: "Ask me before a change that would cost more than… (USD)",
      confirmHint: "Leave blank to skip asking before larger changes.",
      noLimitPlaceholder: "No limit",
      invalidAmount: "Enter a dollar amount of $0 or more, or leave this blank for no limit.",
      save: "Save limits",
      saving: "Saving…",
      saved: "Limits saved.",
      none: "No limit",
      ownerOnly: "Only a business owner can change spending limits.",
    },
  },
  // What a member of a suspended business sees in place of its pages.
  suspended: {
    title: "This business is suspended",
    body: "Its apps keep running, but nothing in it can be opened or changed for now. Get in touch and we will help.",
    contact: "Get in touch",
  },
  accountPage: {
    profile: {
      title: "Profile",
      nameLabel: "Name",
      save: "Save name",
      saving: "Saving…",
      saved: "Saved.",
      emailLabel: "Email",
      emailNote:
        "You cannot change your email address here yet. Ask the person who invited you to change it.",
    },
    methods: {
      title: "How you sign in",
      kind: {
        password: "Password",
        google: "Google",
        microsoft: "Microsoft",
        apple: "Apple",
      },
      connectedOn: (date: string) => `Connected on ${date}`,
      notConnected: "Not connected",
      noPassword: "Not set. Ask the person who invited you for a set-password link.",
      connect: (method: string) => `Connect ${method}`,
      opening: (method: string) => `Opening ${method}…`,
      disconnect: (method: string) => `Disconnect ${method}`,
      disconnecting: "Disconnecting…",
      disconnected: (method: string) => `${method} disconnected.`,
      onlyOne: "You need at least one way to sign in, so your only one cannot be disconnected.",
      connectFailed:
        "That sign-in method was not connected. Use an account with the same email address as this one, then try again.",
    },
    emails: {
      title: "Emails",
      legend: "Optional emails",
      loading: "Loading email settings…",
      saving: "Saving…",
      saved: "Saved.",
      alwaysNote: "Billing and security emails are always sent and cannot be turned off.",
      labels: {
        appReady: "Email me when a build finishes",
        buildFailed: "Email me when a build fails",
        changeFinished: "Email me when a change finishes",
        checkWaiting: "Email me when a Check is waiting",
        usage50: "Email me when usage reaches 50%",
        usage80: "Email me when usage reaches 80%",
        domainConnected: "Email me when a domain connects",
      },
    },
    devices: {
      title: "Where you are signed in",
      named: (browser: string, os: string) => `${browser} on ${os}`,
      unknown: "Unknown browser",
      thisDevice: "This device",
      lastActive: (date: string) => `Last active ${date}`,
      signOutOthers: "Sign out everywhere else",
      signingOut: "Signing out…",
      signedOutOthers: "Signed out everywhere else.",
    },
    details: {
      title: "Details",
      intro:
        "Download a copy of what Schmeide holds about you: your profile, how you sign in, where you are signed in, and your businesses and their apps.",
      download: "Download my details",
      preparing: "Preparing your download…",
      fileName: "schmeide-my-details.json",
    },
    delete: {
      title: "Delete account",
      intro:
        "This deletes your name, email address and sign-in methods straight away and signs you out everywhere. It cannot be undone. To use Schmeide again, you would need a new invitation.",
      outcome: {
        leave: (business: string) => `${business} carries on without you, with its apps.`,
        remove: (business: string) => `${business} is deleted too. It has no apps and nobody else.`,
      },
      blockedTitle: "Before you can delete your account",
      blocked: {
        deleteApps: (business: string) => `${business} still has apps. Delete them first.`,
        handOver: (business: string) =>
          `You are the only owner of ${business}, and other people work in it or are invited to it. Someone else needs to own it first, which you cannot do from here yet.`,
      },
      toApps: "Go to your apps",
      start: "Delete my account",
      confirmLabel: (email: string) => `To confirm, type ${email}`,
      confirm: "Delete my account",
      cancel: "Keep my account",
      deleting: "Deleting…",
      mismatch: "That is not the email address of this account. Type it exactly as shown.",
    },
  },
  // Not found and no access are one page, so it never tells a non-member that an app exists.
  problems: {
    title: "Page not found",
    body: "This address does not lead to anything you can open: it may be mistyped, the app may have been deleted, or it belongs to a business you are not in.",
    signedInAs: (email: string) => `You are signed in as ${email}.`,
    action: "Go to your apps",
    toMarketingSite: "Go to schmeide.com",
  },
  signedOutPage: {
    title: "You were signed out",
    body: "Your session ended while this page was open; sign in to come back to it, with anything you typed and did not send still there.",
    action: "Sign in and come back",
  },
  offline: {
    title: "You are offline",
    body: "This browser has no internet connection right now; anything you typed and did not send is kept.",
    retrying: "Schmeide tries again by itself every 10 seconds.",
  },
  maintenance: {
    title: "Schmeide is down for planned work",
    body: (when: string) => `We are making improvements. Come back after ${when}.`,
  },
  list: {
    title: "Your apps",
    newApp: "New app",
    builtAppsLabel: "Built apps",
    notBuiltTitle: "Not built yet",
    continueApp: "Continue",
    openApp: "Open your app",
    addressLabel: "Address",
    lastChangeLabel: "Last change",
    noChangesYet: "No changes yet.",
    monthCostLabel: "This month",
    movingOverLabel: "Moving over",
    movingOverProgress: (done: number, total: number) => `${done} of ${total} done`,
    monthTotal: {
      label: "This month's total",
      breakdown: (building: string, hosting: string) => `${building} building, ${hosting} hosting`,
      link: "See usage",
    },
    attention: {
      title: "Needs attention",
      failedBuildSummary: (app: string) => `${app}: the latest build failed.`,
      failedBuildAction: "Open the app to see what went wrong and try again.",
      openFailedApp: (app: string) => `Open ${app}`,
      checksWaitingSummary: (app: string, count: number) =>
        count === 1
          ? `${app}: 1 check needs confirmation before building.`
          : `${app}: ${count} checks need confirmation before building.`,
      checksWaitingAction: "Open the app to review and confirm before starting the build.",
      openChecksApp: (app: string) => `Review ${app}`,
      domainStoppedSummary: (app: string, domain: string) => `${app}: ${domain} stopped working.`,
      domainRecordsWrongSummary: (app: string, domain: string) =>
        `${app}: DNS records for ${domain} need fixing.`,
      domainStoppedAction:
        "Visitors may not be able to reach your app at this address. Check your domain settings.",
      domainRecordsWrongAction:
        "The DNS records found do not match what Schmeide expects. Open Settings to compare them.",
      openDomainSettings: (app: string) => `Check ${app} domain`,
      atLimitSummary: (limit: string) => `You reached your ${limit} monthly spending limit.`,
      atLimitAction:
        "New changes wait until next month or until a business owner raises the limit. Your live apps stay online.",
      nearLimitSummary: (used: string, limit: string) =>
        `You have used ${used} of your ${limit} monthly spending limit.`,
      nearLimitAction: (left: string) =>
        `${left} is left before new changes wait. Review your usage or adjust your limit.`,
      allowanceAtLimitSummary: (allowance: string) =>
        `You used your ${allowance} monthly building allowance.`,
      allowanceAtLimitAction:
        "Extra building this month is billed on top of your allowance. Review your usage or set a monthly spending limit.",
      allowanceNearLimitSummary: (used: string, allowance: string) =>
        `You have used ${used} of your ${allowance} monthly building allowance.`,
      allowanceNearLimitAction: (left: string) =>
        `${left} is left in this month’s allowance. Review your usage or set a monthly spending limit.`,
      reviewUsage: "Review usage and limits",
    },
    securityNotices: {
      title: "Security notices",
      notifiedOn: (when: string) => `Sent ${when}`,
      affectedAppsLabel: "Your affected apps",
      keptDataPrefix: "Keeps:",
      whatHappenedLabel: "What happened",
      dataAffectedLabel: "Information involved",
      actionsTakenLabel: "What Schmeide did",
      ownerGuidanceLabel: "What you may need to do",
      getHelp: "Get help or ask a question",
    },
  },
  start: {
    title: "What do you need?",
    intro:
      "Say it in your own words, as you would to a person. Schmeide then asks a few questions and writes the plan down with you.",
    needPlaceholder:
      "I run a small plumbing business. I need to send invoices from my phone when a job is done, and see who has not paid yet.",
    needMissing: "Write a sentence about what you need, or choose a starting point below.",
    pointsTitle: "Or start from one of these",
    pointsHint: "Choosing one writes a first answer for you. Change it as much as you like.",
    points: [
      { name: "Invoices", need: "I need to send invoices to my clients and see who has paid." },
      {
        name: "Bookings",
        need: "I need to take bookings from my customers and see my day at a glance.",
      },
      {
        name: "Client list",
        need: "I need to keep a list of my clients with their details and notes about each one.",
      },
      {
        name: "Stock list",
        need: "I need to keep track of what I have in stock and know when to order more.",
      },
      {
        name: "Job tracker",
        need: "I need to track each job from the first call to the day it is paid.",
      },
    ],
    ways: {
      label: "Where you are starting from",
      idea: "I have an idea",
      existing: "I already have something",
    },
    builds:
      "Schmeide builds apps that open in a browser, on a phone or a computer. It does not build apps for the app stores, and the apps it builds do not connect to other tools yet.",
    askForIt: "Ask for something it does not build",
    continue: "Continue",
    continuing: "Thinking of the first question…",
    unfinishedTitle: "Continue where you left off",
  },
  today: {
    title: "What you have today",
    intro:
      "Tell us what does this job for you now. Schmeide starts your plan from it, so nothing you rely on gets lost.",
    usesLegend: "What do you use for this today?",
    usesHint: "Choose every one that applies.",
    usesMissing: "Choose at least one thing you use today.",
    uses: {
      spreadsheet: { label: "A spreadsheet", appName: "In place of my spreadsheet", note: null },
      paper: { label: "Paper", appName: "In place of paper", note: null },
      product: {
        label: "A product I pay for",
        appName: "In place of a product I pay for",
        note: "Schmeide builds your own app with the same kinds of features. It does not copy the other product’s name, logo, wording, or look.",
      },
      software: {
        label: "Software built for me",
        appName: "In place of my software",
        note: "Schmeide cannot change that software. It builds a new app that does the same job.",
      },
      website: {
        label: "A website",
        appName: "Beside my website",
        note: "Your website stays as it is. The app sits beside it at its own address.",
      },
    },
    keepLabel: "What works well and must not change?",
    keepDecide: "You decide",
    keepDecideHint: "Schmeide works out what to keep and marks it in your plan.",
    fixLabel: "What gets in your way?",
    fixMissing: "Write a sentence about what gets in your way today.",
    rebuildOption: "I have screenshots of a system I own — walk through them",
    rebuildHint:
      "Upload screenshots of the screens you use and any exported data, then choose what to keep or leave behind.",
    builtHere: "Changing an app you built here? Open it from",
    builtHereLink: "your apps",
  },
  project: {
    back: "← All projects",
    statusPrefix: "Status:",
    // Setting an app up, until its first build passes: one step at a time.
    setup: {
      label: "Setting up your app",
      steps: ["Describe", "Spec", "Build", "Live"],
      done: "(done)",
    },
    // The app's home once it has been live: the designer, and its settings.
    views: {
      label: "This app",
      designer: "Designer",
      overview: "App",
      changes: "Changes",
      versions: "Versions",
      users: "Your users",
      information: "Information",
      settings: "Settings",
    },
    viewTitle: (view: string, name: string) => `${view} · ${name}`,
    // Owner notice on the app's home when taken offline by the daily lifecycle sweeper (#335).
    lifecycle: {
      inactiveTitle: "This app went offline for inactivity",
      inactiveSince: (date: string) => `Offline since ${date} because nobody used it for 6 months.`,
      inactiveGeneric: "Offline because nobody used it for 6 months.",
      canceledTitle: "This app is offline",
      canceledSince: (date: string) => `Offline since ${date} because this business is closing.`,
      canceledGeneric: "Offline because this business is closing.",
      bringBack: "Bring it back",
      bringingBack: "Putting your app back online…",
      businessLink: "Open business settings",
    },
    // "Your users" view (#351): plain-language summary of who uses the app, who comes back, and
    // what they do.
    users: {
      title: "Your users",
      periodLabel: "Time period",
      periods: {
        7: "Last 7 days",
        30: "Last 30 days",
        90: "Last 90 days",
      },
      periodShort: (days: number) => `Last ${days} days`,
      comparedWith: (days: number) => `Compared with the ${days} days before`,
      refresh: "Refresh now",
      refreshing: "Refreshing…",
      refreshLimit: "You can refresh once an hour.",
      lastUpdated: (when: string) => `Last updated ${when}.`,
      notUpdatedYet: "Not updated yet.",
      retry: "Try again",
      states: {
        noDataTitle: "No activity recorded yet",
        noDataBody:
          "Once people open your app, you will see how many visit, who signs up, who comes back, and what they do here.",
        visitsOnlyBanner: "This app doesn't have accounts yet, so it can only count visits.",
        unsupportedTitle: "Not available for this app yet",
        unsupportedFallback: "Not available for this app yet. It will be after its next change.",
        unavailableTitle: "Could not load user activity",
        unavailableFallback: "User activity could not be loaded right now. Try again in a moment.",
      },
      headline: {
        heading: "Summary",
        noAccountsYet: (app: string) => `No one has signed up for ${app} yet.`,
        peopleCount: (count: number, app: string) =>
          count === 1 ? `1 person uses ${app}.` : `${count} people use ${app}.`,
        signedUpWithDiff: (count: number, days: number, diff: number) =>
          diff > 0
            ? `${count} signed up in the last ${days} days, ${diff} more than the ${days} days before.`
            : diff < 0
              ? `${count} signed up in the last ${days} days, ${Math.abs(diff)} fewer than the ${days} days before.`
              : `${count} signed up in the last ${days} days, the same as the ${days} days before.`,
        signedUpNoPrior: (count: number, days: number) =>
          `${count} signed up in the last ${days} days.`,
        visitsWithDiff: (app: string, count: number, days: number, diff: number) => {
          const visits = count === 1 ? "1 visit" : `${count} visits`;
          if (diff > 0) {
            return `${app} had ${visits} in the last ${days} days, ${diff} more than the ${days} days before.`;
          }
          if (diff < 0) {
            return `${app} had ${visits} in the last ${days} days, ${Math.abs(diff)} fewer than the ${days} days before.`;
          }
          return `${app} had ${visits} in the last ${days} days, the same as the ${days} days before.`;
        },
        visitsNoPrior: (app: string, count: number, days: number) => {
          const visits = count === 1 ? "1 visit" : `${count} visits`;
          return `${app} had ${visits} in the last ${days} days.`;
        },
        devicesMostPhones: "Most visits come from phones.",
        devicesMorePhones: "More visits come from phones than computers.",
        devicesMostComputers: "Most visits come from computers.",
        devicesMoreComputers: "More visits come from computers than phones.",
        devicesEven: "Visits are split evenly between phones and computers.",
      },
      delta: {
        more: (amount: number, days: number) => `${amount} more than the ${days} days before`,
        fewer: (amount: number, days: number) => `${amount} fewer than the ${days} days before`,
        same: (days: number) => `Same as the ${days} days before`,
        noPrior: (days: number) => `No earlier ${days}-day period to compare yet`,
      },
      people: {
        title: "People",
        total: "Total people",
        totalPeriod: "So far",
        signedUp: "Signed up",
        active: "Active",
        returning: "Came back",
        returningHint: "Active in this period and signed up before it",
        chartTitle: (days: number) =>
          days === 7
            ? "Sign-ups and active people each day"
            : "Sign-ups and active people each week",
        chartCaption: "Sign-ups and active people",
        tablePeriodColumn: (days: number) => (days === 7 ? "Day" : "Week"),
        tableColumns: ["Signed up", "Active"],
        weekOf: (date: string) => `Week of ${date}`,
        legendSignedUp: "Signed up",
        legendActive: "Active",
      },
      events: {
        title: "What they do",
        caption: "Actions people took in your app",
        columns: ["Action", "Count", "Change"],
        empty: "No actions recorded in this period yet.",
      },
      funnel: {
        title: "The main path",
        empty: "No main path recorded in this period yet.",
        continuedSmall: (continued: number, previous: number, dropped: number) =>
          dropped === 0
            ? `All ${previous} continued`
            : `${continued} of ${previous} continued (${dropped} stopped here)`,
        continuedPercent: (
          continued: number,
          previous: number,
          percent: number,
          dropped: number
        ) =>
          dropped === 0
            ? `All ${previous} continued (100%)`
            : `${continued} of ${previous} continued (${percent}%), ${dropped} stopped here`,
      },
      cohorts: {
        title: "Coming back",
        caption: "People who came back the week after they joined",
        columns: ["Week they joined", "Joined", "Came back the week after"],
        empty: "Not enough weeks recorded yet to see who came back.",
        sentenceSmall: (joined: number, week: string, returned: number) =>
          `Of the ${joined} ${joined === 1 ? "person" : "people"} who joined the week of ${week}, ${returned} came back the week after.`,
        sentencePercent: (joined: number, week: string, returned: number, percent: number) =>
          `Of the ${joined} people who joined the week of ${week}, ${returned} came back the week after (${percent}%).`,
      },
      visits: {
        title: "Where visits come from and on what",
        totalLabel: "Visits",
        devicesTitle: "Phones vs computers",
        phones: "Phones",
        computers: "Computers",
        noDevices: "No device breakdown recorded yet.",
        chartTitle: (days: number) => `Visits per day (last ${days} days)`,
        chartCaption: "Visits per day",
        tableColumns: ["Day", "Visits", "Phones", "Computers"],
        empty: "No visits recorded in this period yet.",
      },
      seePeople: {
        title: "See the people",
        note: "Individual people's details stay inside your app and never leave it. Open your app to view or manage the people who use it.",
        link: "See the people in your app",
        noLinkNote: "Once your app has a live address, you can open its people page from here.",
      },
      shareSmall: (part: number, total: number) => `${part} of ${total}`,
      sharePercent: (part: number, total: number, percent: number) =>
        `${percent}% (${part} of ${total})`,
    },
    // The designer: the app itself in a frame, with the way to change it beside it.
    designer: {
      tabsLabel: "App or changes",
      appTitle: "Your app",
      frameTitle: (name: string) => `${name}, the version being worked on`,
      widthLabel: "Width",
      width: { phone: "Phone", computer: "Computer" },
      reload: "Reload the app",
      reloadOnBuild: "Reload when a change is built",
      newVersion:
        "The version being worked on has changed. Reloading returns it to its first screen.",
      reloadNew: "Reload",
      loading: "Loading your app…",
      frameHelp:
        "If your app does not appear here, open it in its own tab with “Open the version being worked on”. Some apps cannot be shown inside another page.",
      building:
        "A change is being built. This is the version being worked on as it is now; the change appears here when the build finishes. Your customers keep seeing your live app.",
      buildingNoApp:
        "Your app is being built. It appears here when the build finishes; this page updates by itself.",
      failed:
        "The last change did not finish, so this is the version being worked on from before it. To see what went wrong, press “Show what happened to the change”.",
      canceled: "You canceled this build, so this is the version being worked on from before it.",
      offline:
        "Your app is offline, so there is nothing to show here. To bring it back, put it back online from Settings, or put a version live: this one, when it is offered below, or a change you request.",
      buildsToStaging:
        "Your change is built into the version being worked on, for you to look at first. Your customers see it once you put it live.",
      noChanges: "No changes yet. The first change you request shows here while it is built.",
      // While a change builds, and when it did not finish, its progress takes the frame's place.
      showApp: "Show the app as it is now",
      showBuild: "Show the build's progress",
      showResult: "Show what happened to the change",
      built: "Your change is built.",
      dismiss: "Dismiss",
    },
    appBuildingHint:
      "A change is being built. Your live app stays as it is; this page updates by itself.",
    // The two copies of an app: the version being worked on (staging), and the live app its
    // customers use (production).
    release: {
      showing:
        "This is the version being worked on. It keeps its own information, separate from your live app's: nothing entered here reaches your customers.",
      same: "Your customers see this same version.",
      ahead: (count: number) =>
        count === 1
          ? "It has 1 change your customers do not see yet."
          : `It has ${count} changes your customers do not see yet.`,
      promote: "Put this version live",
      promoteHint:
        "Your live app then runs this version. The information your customers entered is kept, and updated to fit the new version.",
      openLockOnPromote:
        "Putting this version live will switch this app to “Only people I invite” to protect stored personal details. Public forms marked in the spec can still take information in.",
      // Before putting a version live that has a feature not working yet (#357).
      notWorking: (names: readonly string[]) =>
        `${andList(names.map((name) => `“${name}”`))} ${names.length === 1 ? "does" : "do"} not work yet in this version. Your customers would see ${names.length === 1 ? "it as it is" : "them as they are"}. Put this version live anyway?`,
      leftOutItem: (version: number, request: string) => `${request} (version ${version})`,
      leavesOut: (items: readonly string[]) =>
        `This leaves out ${andList(items)} from what was live before.`,
      leavesOutAsk: "Put this version live anyway?",
      workingFromEarlier: (working: number, live: number) =>
        `You are working from version ${working}. Your customers still see version ${live}.`,
      notWorkingYes: "Put it live anyway",
      notWorkingNo: "Not yet",
      promoting: "Starting…",
      discard: "Throw these changes away",
      discardConfirm: (count: number) =>
        `Throw away ${count === 1 ? "the change" : `the ${count} changes`} your customers do not see yet? The version being worked on goes back to what your customers see, and its own information is emptied. Your live app and its information are not touched.`,
      discardYes: "Yes, throw them away",
      discardNo: "Keep them",
      discarding: "Starting…",
      noDiscardYet:
        "Your app went live before Schmeide kept track of versions, so these changes cannot be thrown away yet. Once you put this version live, later changes can be.",
      promoteRequest: "Put the version being worked on live.",
      discardRequest: "Throw away the changes your customers did not see yet.",
      branchRequest: "Work from an earlier version.",
      askedBy: (name: string) => `Asked for by ${name}.`,
    },
    // Every version of the app, and putting an earlier one live (#230).
    versions: {
      title: "Versions",
      intro: "Every version of your app, newest first, with what happened between them.",
      only: "This is the only version so far, so there is nothing to go back to. Each change you ask for becomes a new version here.",
      building:
        "A build is running. You can put a version live once it has finished; this page updates by itself.",
      noLiveVersion:
        "Your live app went live before Schmeide kept track of versions, so there is no recorded version to go back from. Put the version being worked on live once, and from then on you can go back.",
      version: (version: number) => `Version ${version}`,
      unnumbered: "From before versions were kept",
      unnumberedWhy:
        "Your app was built before Schmeide numbered its versions, so this one cannot be put live again.",
      live: "Live",
      working: "Being worked on",
      pictureAlt: (version: number) => `The home page of version ${version}`,
      putLive: "Put this version live",
      workFrom: "Work from this version",
      workFromTitle: "Switching the version being worked on",
      workFromConfirmTitle: (version: number) => `Work from version ${version}?`,
      workFromConfirmBody: (version: number) =>
        `The version being worked on and its test information will be replaced with version ${version}. Your live app will not change, and the replaced versions stay in this list.`,
      workFromConfirm: (version: number) => `Work from version ${version}`,
      workFromCancel: "Keep working on the current version",
      bringBack: "Bring this change back",
      bringingBack: "Starting…",
      broughtBack: (version: number) => `Added version ${version}'s change to your changes.`,
      offBranchGroup: (count: number) =>
        count === 1
          ? "1 version not in the version being worked on"
          : `${count} versions not in the version being worked on`,
      more: "Show older versions",
      // What happened between the versions, newest first.
      putLiveEvent: (version: number) => `Put version ${version} live`,
      putLiveUnnumbered: "Put a version from before versions were kept live",
      discardEvent: "Threw away the changes your customers did not see yet",
      branchEvent: (version: number) => `Started working from version ${version}`,
      branchUnnumbered: "Started working from an earlier version",
      event: (what: string, by: string | null, date: string) =>
        by ? `${what}, by ${by}, ${date}` : `${what}, ${date}`,
      rollBackTitle: "Putting a version live",
      // A shortcut on the overview to the version live before the current one.
      goBack: (version: number) => `Go back to version ${version}`,
      // The confirmation, in two parts.
      confirmTitle: (version: number) => `Put version ${version} live?`,
      customersTitle: "What your customers will see",
      goesBack: (version: number) =>
        `Your live app goes back to version ${version}. These changes will no longer be live:`,
      goesForward: (version: number) =>
        `Your live app moves on to version ${version}. These changes will be live:`,
      informationTitle: "What happens to your information",
      keeps: (since: number) =>
        `Everything your app has stored stays as it is, including what was added since version ${since}.`,
      copiesLegend: "The information to go back with",
      withCopy: (version: number, when: string) =>
        `Go back to version ${version} with the information from ${when}`,
      when: (at: Date) =>
        new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeStyle: "short" }).format(at),
      loses: "Anything entered after that time, such as new orders or sign-ups, will be gone.",
      noCopies: (version: number) =>
        `No copy of your app's information from then was kept, so version ${version} cannot be put live.`,
      typeName: (name: string) => `Type “${name}” to confirm`,
      nameMismatch: (name: string) => `Type “${name}” exactly as it is written, to confirm.`,
      undo: (live: number) => `You can undo this: put version ${live} live again from this page.`,
      confirm: (version: number) => `Put version ${version} live`,
      confirmWithCopy: (version: number) => `Put version ${version} live with that information`,
      cancel: (live: number) => `Keep version ${live} live`,
      starting: "Starting…",
    },
    appFailedHint:
      "The last change did not finish. See what went wrong under “Latest change”, then request a change to try again.",
    canceledHint: "You canceled this build. Request a change to build again.",
    retryTitle: "Try again",
    retrying: "Starting…",
    retryRequest: "Try again",
    firstBuildTitle: "First build",
    manageBusy: "You can delete the app once the build has finished.",
    // The stepper already numbers this step. A leading "1." reads as the first interview question.
    featuresTitle: "What your app should do",
    featuresIntro:
      "Write one request in each box, in your own words. Press Enter or “Add another request” for a new box.",
    featuresLabel: "Your requests",
    requestLabel: (position: number) => `Request ${position}`,
    requestPlaceholders: [
      "Keep a list of my clients with their name and email",
      "Create an invoice for a client with line items",
    ],
    addRequest: "Add another request",
    removeRequest: "Remove",
    removeRequestLabel: (position: number) => `Remove request ${position}`,
    saveFeatures: "Save",
    saving: "Saving…",
    saved: "Saved.",
    writeSpec: "Write the spec",
    startingSpec: "Starting…",
    needFeatures: "Add at least one request first.",
    discardWarning:
      "Saving new requests throws away the spec below. You will then write a new spec from the new requests.",
    cancelEdit: "Keep the current spec",
    // Why the last spec run failed, keyed by the server's reason, and what to do about it.
    specFailed: {
      claude_login:
        "The spec could not be written because this Schmeide server is not signed in to Claude. You cannot fix that from this page: whoever runs the server should run “make doctor” and follow what it says. Then press “Write the spec” again.",
      usage_limit:
        "The spec could not be written because this Schmeide server has reached its Claude usage limit for now. Your requests are fine. Wait a few hours, then press “Write the spec” again.",
      timed_out:
        "Writing the spec took too long and was stopped. Your requests are fine. Press “Write the spec” again.",
      suspended:
        "The spec could not be written because this business is suspended. You cannot fix that from this page: ask whoever runs Schmeide to restore it.",
      unknown:
        "The spec could not be written because something went wrong on the server. Press “Write the spec” again. If it fails again, you cannot fix it from this page: whoever runs the server should run “make doctor”.",
    },
    specTitle: "2. Spec",
    specWriting:
      "Writing your spec. This usually takes under a minute, and this page updates by itself.",
    specIntro: "This is what Schmeide will build. Read it through before approving it.",
    specSections: {
      whatItDoes: "What it does",
      screens: "Screens",
      whatItKeeps: "What it keeps",
      whoUsesIt: "Who uses it",
      laterTitle: "Not in this build (for later)",
      laterIntro:
        "These are saved in your plan for a later change and will not be built in this first version.",
      visibility: {
        own: "their own",
        everyone: "everyone's",
      },
    },
    specFixItem: "Fix this",
    specFixItemName: (line: string) => `Fix this: “${line}”`,
    specRetry: "Write the spec again",
    printSpec: "Print this spec",
    estimate: {
      title: "Estimated time and cost",
      minutesSingle: (minutes: number) =>
        minutes === 1 ? "About 1 minute" : `About ${minutes} minutes`,
      minutesRange: (low: number, high: number) => `About ${low} to ${high} minutes`,
      costSingle: (amount: string) => `about ${amount}`,
      costRange: (low: string, high: string) => `about ${low} to ${high}`,
      summary: (minutes: string, cost: string) => `${minutes} and ${cost}.`,
      overrunNote:
        "This is an estimate based on similar builds. If the build runs past the high figure, it keeps going up to your spending limit rather than stopping halfway.",
      changeLabel: (summary: string) => `Estimated build: ${summary}`,
    },
    approve: "Approve and build",
    approving: "Starting the build…",
    tier: {
      title: "Before you approve",
      labels: {
        build: "Standard app",
        guardrails: "Built with guardrails",
        cant_build: "Can't build as planned",
        needs_review: "Needs review before building",
      },
      summary: {
        build: "Standard app — ready to build.",
        guardrails:
          "This app keeps personal or business details, so Schmeide includes private sign-in by default and a built-in privacy notice.",
        cant_build:
          "Schmeide cannot build this app as planned. Remove or change the items below in your plan, then write the spec again.",
        needs_review:
          "Schmeide couldn't finish checking this plan automatically. It needs a quick review before it can be built.",
      },
      causesHeading: {
        guardrails: "Items that add guardrails",
        cant_build: "What prevents Schmeide from building this",
        needs_review: "Details",
      },
      alternativesHeading: "What you could build instead",
      sources: {
        plan_item: "From your plan",
        spec: "From the spec",
        spreadsheet_column: "From a spreadsheet column",
        request: "From your request",
        admin_override: "Set by Schmeide",
      },
      causeMatch: (source: string, matched: string) => `${source}: “${matched}”`,
      blockedNote: "Edit your plan to remove the items above before approving and building.",
      reviewNote: "Once the review is complete, you can come back here to approve and build.",
    },
    headsUps: {
      levels: {
        note: "Note",
        check: "Check",
        cant_build: "Can't build",
      },
      beforeApproveTitle: "Legal and compliance heads-ups",
      planGeneralTitle: "Heads-ups for this app",
      readResultsTitle: "Heads-ups for what we read",
      changeTitle: "Heads-ups for this change",
      alternativesHeading: "What you could do instead",
      confirmed: "Confirmed",
      confirmedOn: (date: string) => `Confirmed on ${date}`,
      confirming: "Recording confirmation…",
      needsReview:
        "Schmeide couldn't finish checking this automatically. It needs a quick review before it can continue.",
      unconfirmedApproveHint: "Tick the checks above before you start the build.",
      cantBuildApproveHint:
        "Edit your plan to remove or change the items Schmeide can't build before starting the build.",
      cantBuildChangeHint:
        "Adjust your change request or pick one of the alternatives above before sending.",
      unconfirmedChangeHint: "Tick the check above before sending this change.",
      disclaimer: "This is general information, not legal advice.",
      acceptableUseLink: "Acceptable use",
      confirmations: {
        title: "Confirmations",
        intro:
          "Checks you confirmed for this app. Each record keeps the wording and rule version you ticked.",
        empty: "No confirmations recorded for this app.",
        ruleVersion: (version: string) => `Rules ${version}`,
        confirmedOn: (date: string) => `Confirmed on ${date}`,
      },
    },
    // The acceptance checks under each feature of the spec (#357).
    specChecks: {
      intro:
        "Under each feature is how we will know it works. Once your app is built, a tester opens it on a phone and follows these steps, and a feature counts as working only when they end as written.",
      title: "How we will know it works",
      // When the features cannot be matched to the spec's list, they are listed after it.
      listTitle: "How we will know each feature works",
    },
    // One acceptance check in plain words.
    check: {
      given: "Starting from",
      steps: "Steps",
      expect: "What should happen",
    },
    // Which features work in a version, from the checks a tester followed in it (#357).
    features: {
      title: "What works in this version",
      intro:
        "A tester used this version on a phone, as a person would, and followed the checks under each feature.",
      summary: (working: number, total: number) =>
        total === 1
          ? working === 1
            ? "Its 1 feature works."
            : "Its 1 feature does not work yet."
          : `${working} of ${total} features work.`,
      state: { works: "Works", broken: "Not working yet", unchecked: "Not checked" },
      verdict: { works: "Worked.", broken: "Did not work.", could_not_check: "Could not check." },
      unknownCheck: "A check this version no longer has.",
      saw: "What the tester saw:",
      showSteps: "Show the steps",
      showChecks: (count: number) => (count === 1 ? "Show its check" : `Show its ${count} checks`),
      askForFix: "Ask for a fix",
      askForFixHint: "Puts what the tester saw into a change request, for you to read and send.",
      // The change request "Ask for a fix" writes, for the owner to read before sending.
      fixRequest: (
        name: string,
        checks: readonly { readonly expect: string | null; readonly saw: string }[]
      ) =>
        [
          `Fix “${name}”. It does not work yet.`,
          ...checks.map(({ expect, saw }) =>
            expect
              ? `- What should happen: ${expect} What the tester saw: ${saw}`
              : `- What the tester saw: ${saw}`
          ),
        ].join("\n"),
      showInHistory: "Show which features work",
      noneInHistory: "No tester followed checks in this version.",
    },
    buildsOff:
      "Building apps is not open yet. Your spec is saved, and you can approve it here once building opens.",
    changeFeatures: "Change the requests",
    builtFrom: "The spec your app started from",
    builtFromUnchanged: "No changes have been built since, so this still describes your app.",
    builtFromChanged:
      "Your app has changed since this was written. The spec is kept as it was; the changes built after it are listed here, oldest first.",
    changesSince: "Changes built since",
    showSpec: "Show the spec",
    showNeed: "Show what you first asked for",
    // The app's look (#159, #346), shown while the design team is on.
    look: {
      title: "Look",
      current: (name: string) => `Your app has the ${name} look.`,
      why: {
        lead: (reason: string) => `Why Schmeide chose it: ${reason}`,
        fallback: () => "It is Schmeide's default look.",
        person: () => "You picked it.",
      },
      none: "Your app has no set look yet. Pick one and Schmeide restyles your app to it.",
      pickLabel: "Pick a look",
      note: "Picking another look restyles your app as a change. It goes live once the change passes, like any other.",
      use: "Use this look",
    },
    // The UI Styler (#346): live sample, three starting points, surprise me, and plain-language sliders.
    styler: {
      title: "Shape your app's look",
      introSetup:
        "Try a starting point, draw a surprise, or fine-tune the look before we build. This step is optional: skip it and Schmeide uses our pick.",
      introLive:
        "Try starting points, draw a surprise, or fine-tune the look on a live sample of your app.",
      choosing: "Choosing starting looks for your app…",
      sampleLabel: (name: string) => `Live sample of ${name}`,
      sampleNavLabel: "Sample app menu",
      sampleButtons: {
        primary: "Save",
        secondary: "Cancel",
        danger: "Delete",
      },
      viewportLabel: "Sample width",
      viewport: { phone: "Phone", computer: "Computer" },
      themeLabel: "Sample theme",
      theme: { light: "Light", dark: "Dark" },
      picksLegend: "Starting points",
      ourPick: "Our pick",
      defaultReason: "A calm, clear starting look that adapts to phones and computers.",
      surprise: "Surprise me",
      undo: "Undo",
      redo: "Redo",
      recentLabel: "Recent looks",
      fineTune: "Fine-tune",
      accessibleNote:
        "Every look these sliders can reach meets contrast and tap-size standards automatically, so your app stays readable.",
      axes: {
        shape: { label: "Corners", low: "Angular", high: "Rounded" },
        chroma: { label: "Color strength", low: "Muted", high: "Vivid" },
        warmth: { label: "Tone", low: "Cool", high: "Warm" },
        mood: { label: "Brightness", low: "Light", high: "Dark" },
        density: { label: "Spacing", low: "Airy", high: "Compact" },
        weight: { label: "Lines and type", low: "Hairline", high: "Heavy" },
        depth: { label: "Elevation", low: "Flat", high: "Layered" },
        voice: { label: "Typeface", low: "Plain", high: "Expressive" },
        energy: { label: "Motion", low: "Still", high: "Lively" },
        play: { label: "Layout", low: "Ordered", high: "Playful" },
      },
      hueLabel: "Accent color",
      harmonyLabel: "Color harmony",
      harmonies: {
        analogous: "Analogous",
        complementary: "Complementary",
        triadic: "Triadic",
        split: "Split",
      },
      brandTitle: "Use my brand color",
      brandHint:
        "Enter a #rrggbb color or pick one. Schmeide matches its hue and richness while keeping text readable.",
      brandHexLabel: "Brand color hex",
      brandPickerLabel: "Pick a brand color",
      brandApply: "Apply color",
      brandInvalid: "Enter a 6-digit hex color like #1f6f54.",
      brandApplied: "Brand color applied with accessible contrast.",
      pairingNote: (heading: string, body: string) =>
        heading === body ? `Font pairing: ${heading}` : `Font pairing: ${heading} with ${body}`,
      useLook: "Use this look",
      savingLook: "Saving look…",
      youDecide: "You decide",
      savedSetup: "Look saved. Your first build will use it.",
      savedLive: "Restyle requested. Your app will update once the change finishes.",
      skipped: "Schmeide will use our pick when you approve the spec.",
      setupNote: "Optional: you can approve and build at any time without picking a look.",
    },
    // Pre-build static screen mockups (#343): preview, single-screen correction, and approval.
    mockups: {
      title: "Preview your main screens",
      intro:
        "See 2 to 4 static mockups of your app's main screens in your chosen look with sample data from your spec. Optional — you can skip and build at any time.",
      previewButton: "Preview screens",
      skipNote: "Skip and build whenever you're ready using “Approve and build” below.",
      drawing: "Drawing your screens…",
      redrawButton: "Redraw screens",
      redrawingAll: "Redrawing your screens…",
      outOfDateNotice:
        "Your spec or chosen look changed since these screens were drawn. Redraw them to see the update before approving.",
      sampleBadge: "Mockup: sample data",
      sampleNote: "Buttons and links are for preview only and do not work here.",
      screensLabel: "Main screen previews",
      viewportLabel: "Preview width",
      viewport: { phone: "Phone", computer: "Computer" },
      frameTitle: (screenName: string) => `${screenName} mockup preview`,
      screenFailed: "We couldn't draw this screen — you can skip it and still build.",
      notRight: "That's not right",
      correctionLabel: (screenName: string) => `What should change on ${screenName}?`,
      correctionPlaceholder:
        "For example: Put the New invoice button at the top and show unpaid totals first.",
      correctionRequired: "Tell us what should change on this screen.",
      redrawScreen: "Redraw this screen",
      redrawingScreen: "Redrawing…",
      cancelCorrection: "Cancel",
      looksRight: "Looks right",
      approving: "Saving approval…",
      approvedNote: "Screens approved. Your build will use these mockups as its design reference.",
      approvedBadge: "Approved for build",
    },
    buildTitle: "3. Build",
    changeTitle: "Latest change",
    retryBuildTitle: "3. Build, another try",
    changeRequestLabel: "What you asked for:",
    siteChangeRequest: "Update the page title and icon.",
    templateUpdate: {
      title: "App template",
      intro:
        "A newer version of the app template is available. Updating keeps your app's own features and changes, runs all checks, and puts the result on the version being worked on for you to review before going live.",
      button: "Update to the latest template",
      updating: "Starting template update…",
      running: "A template update is running now.",
      queued: "A template update is queued and will run next.",
      started:
        "Template update queued. Your app will update on the version being worked on once checks pass.",
      request: "Update to the latest app template",
    },
    buildStatus: {
      queued: "Waiting",
      running: "Building now",
      passed: "Finished",
      failed: "Failed",
      canceled: "Canceled",
    },
    elapsed: "Time:",
    // A first build while it runs (#52): its phases, in `phase`'s words, and how long it takes.
    phasesLabel: "Where the build is",
    // `ago` is Intl's "3 minutes ago"; null under a minute.
    firstBuildTime: (ago: string | null) =>
      `Usually about 10 minutes. Started ${ago ?? "less than a minute ago"}.`,
    canLeave: "You can close this page. We'll email you when your app is ready.",
    openApp: "Open your app",
    movingOver: {
      title: "Moving over",
      intro: "Follow these steps in order to start using your new app without losing anything.",
      progress: (done: number, total: number) => `${done} of ${total} done`,
      allDoneNote: "You have worked through every step. Dismiss this list whenever you are ready.",
      reviewSteps: "Review steps",
      dismiss: "Dismiss checklist",
      dismissing: "Hiding…",
      restoreTitle: "Moving over checklist",
      restoreIntro:
        "You dismissed the moving-over checklist from your app's home. Bring it back anytime if you want to check off or revisit a step.",
      restoreButton: "Bring back the moving-over checklist",
      restoring: "Restoring…",
      status: {
        pending: "To do",
        done: "Done",
        skipped: "Skipped",
      },
      actions: {
        markDone: "Mark done",
        skip: "Skip",
        undo: "Undo",
        justMe: "Just me",
        openSettingsAddress: "Open address settings",
        openInformation: "Import your information",
        openSettingsAccess: "Open access settings",
        askForImportHelp: "Ask for help moving your information",
      },
      importHelpSubject: (name?: string) =>
        name ? `Help moving information into ${name}` : "Help moving my information",
      steps: {
        try_app: {
          title: "Try your app",
          note: "Open your app and click through the main screens to check that everything feels right.",
        },
        import_data: {
          title: "Bring your information in",
          note: "Export your existing records into a file so you can move them into your new app.",
          exportTitle: "How to get a file out of your current tool",
          exportSteps: [
            "Sign in to the product you use today and open its Settings, Account, or Data menu.",
            "Look for Export or Download data and choose CSV or a spreadsheet file.",
            "Save the file to your computer, then bring it into your app or ask us to help move it over.",
          ],
        },
        choose_users: {
          title: "Choose who can use it",
          note: "Confirm if this app is just for you, or choose who can sign in and invite people in Settings.",
        },
        run_alongside: {
          title: "Use it alongside the old way",
          note: "Run both your new app and the old way for a week or two and compare the results before letting the old one go.",
        },
        switch_over: {
          title: "Switch over",
          note: "Pick a day to switch, tell the people who use it, and bring in the latest information.",
        },
        connect_domain: {
          title: "Put it on your own address",
          note: "Check your app's live address and see how to put it on your own web address in Settings.",
        },
      },
    },
    buildCost: {
      running: (cost: string) => `Cost so far: ${cost}`,
      runningWithEstimate: (cost: string, estimate: string) =>
        `Cost so far: ${cost} (estimate: ${estimate})`,
      estimateOnly: (estimate: string) => `Estimated cost: ${estimate}`,
      final: (cost: string) => `Cost: ${cost}`,
      finalWithEstimate: (cost: string, estimate: string) =>
        `Cost: ${cost} (estimate: ${estimate})`,
    },
    buildCharge: {
      failedNotCharged: "You were not charged for this attempt.",
      failedCharged: (cost: string) => `This attempt cost ${cost}.`,
      canceledCharged: (cost: string) =>
        `You were charged ${cost} for the work completed before canceling.`,
      canceledNotCharged: "You were not charged.",
    },
    history: {
      title: "Past builds",
      intro: "Every build before the latest one, newest first.",
      empty:
        "Only the first build so far. Each change you ask for is listed here once the next one starts.",
      firstBuild: "The first build of your app.",
      took: "Took",
      cost: "Cost",
      notCharged: "Not charged",
      showLog: "Show its log",
      more: "Show older builds",
    },
    failureTitle: "What went wrong",
    getHelpWithBuild: "Get help with this build",
    summaryTitle: "What is happening",
    summaryWaiting: "An account of the build in plain words appears here as it goes.",
    summaryNone:
      "There is no account in plain words for this build. Look behind the scenes for every step.",
    behindTheScenes: "Look behind the scenes",
    logTitle: "Every step, as the builder logged it",
    logHint: "The newest step is at the bottom.",
    jumpToNewest: "Jump to the newest step",
    logEmpty: "Waiting for the first step…",
    eventKind: {
      step: "Progress",
      agent: "Builder",
      check: "Checking",
      deploy: "Publishing",
      error: "Problem",
      skill: "Skill",
      warning: "Warning",
    },
    phase: {
      step: "Getting your project ready.",
      agent: "The builder is writing your app.",
      check: "Checking that everything works.",
      deploy: "Putting your app online.",
      error:
        "The builder hit a problem and is working past it. Watch the steps below; if the build stops, it says what went wrong and how to try again.",
      skill: "The builder is writing your app.",
      warning: "Checking that everything works.",
    },
    openStaging: "Open the version being worked on",
    openLive: "Open your live app",
    opensInNewTab: "(opens in a new tab)",
    changeTitleForm: "Request a change",
    changeIntro:
      "Describe what to add, fix, or change, in your own words. Schmeide rebuilds the app with it.",
    changeRetryIntro:
      "Describe what to fix, or just write “try again”. Schmeide builds the app again with it.",
    changeQueueIntro:
      "Describe what to add, fix, or change. A build is running now, so your change waits its turn and starts after the changes ahead of it are finished.",
    changeLabel: "The change you want",
    changePlaceholder: "Add a due date to each invoice",
    changeMissing: "Describe the change first.",
    requestChange: "Request the change",
    requesting: "Sending…",
    // "Ask about your app" assistant on the designer (#339).
    ask: {
      title: "Ask about your app",
      intro:
        "Ask how your app works, what a screen does, or what happens when you take an action. Answers come from your app’s spec, build history, and built code, never from your customers’ live data.",
      label: "Your question",
      placeholder: "How do I add a new customer?",
      missing: "Write your question first.",
      submit: "Ask",
      asking: "Thinking…",
      thinking: "Checking your app to answer your question…",
      examplesTitle: "Questions you can start with",
      listLabel: "Questions and answers",
      questionHeading: "Question",
      answerHeading: "Answer",
      couldNotAnswer:
        "The assistant could not confirm this from what Schmeide knows about your app.",
      askTeam: "Ask Schmeide’s team",
      askTeamSubject: (name: string) => `Question about ${name}`,
      askTeamMessage: (question: string, answer: string) =>
        `Question I asked about my app:\n${question}\n\nWhat the assistant replied:\n${answer}`,
      suggestHeading: "Want to add or change this?",
      requestChange: "Request this as a change",
      limitReached: (limit: number) =>
        `Your business has reached today’s limit of ${limit} questions. Try again tomorrow, or ask Schmeide’s team if you need help sooner.`,
      remaining: (left: number, limit: number) =>
        left === 1
          ? `1 of ${limit} questions left today.`
          : `${left} of ${limit} questions left today.`,
      failed:
        "Could not answer your question right now. Your question is still in the box so you can try again.",
    },
    queueTitle: "Waiting changes",
    queueIntro:
      "These run one after another, top first, each once the build before it finishes. If a build fails or is canceled, they wait for you to build them, so you can edit or remove them first.",
    queueBuildNow: "Build the waiting changes now",
    queueStarting: "Starting…",
    queueEdit: "Edit",
    queueEditLabel: (position: number) => `Edit waiting change ${position}`,
    queueEditFieldLabel: (position: number) => `Waiting change ${position}`,
    queueSave: "Save the change",
    queueMissing: "Write the change first.",
    queueCancelEdit: "Keep it as it was",
    queueRemove: "Remove",
    queueRemoveLabel: (position: number) => `Remove waiting change ${position}`,
    queueRemoving: "Removing…",
    usageTitle: "Usage so far",
    usage: {
      inputTokens: "Tokens read",
      outputTokens: "Tokens written",
      cacheReadTokens: "Tokens reused from cache",
      cacheCreationTokens: "Tokens saved to cache",
      costUsd: "Reported cost",
      customerCost: "Building cost",
    },
    time: {
      building: "Building time",
      builder: "Builder time",
      failed: (duration: string) => `${duration} of it on builds that failed or were canceled`,
      notRecorded: "Not recorded",
      partlyRecorded: "Earlier runs were not timed and are left out.",
      explained:
        "Building time runs from the start to the end of each build, checks and publishing included, and of each time you put a version live or throw changes away: the time you waited. A change waiting its turn starts counting when it starts. Builder time is how long the AI itself was working, on builds, the spec, and questions.",
    },
    site: {
      title: "Page title and icon",
      intro:
        "The name shown on the browser tab, and the small picture beside it. Saving builds them into the version being worked on, without the builder; put it live to show them to your customers.",
      titleLabel: "Page title",
      iconLabel: "Icon (a PNG or ICO file, up to 256 KB)",
      iconSet: "Your app uses your own icon. Choose a new file to replace it.",
      iconNone: "Your app uses the default icon.",
      iconTooBig: "That file is too big. Choose an icon of at most 256 KB.",
      save: "Save title and icon",
      removeIcon: "Use the default icon",
      saved: "Saved.",
      brandTitle: "Main color and logo",
      brandIntro:
        "Pick a main color and upload a logo for your app. Saving builds them into the version being worked on, without the builder.",
      colorLabel: "Main color (6-digit hex, such as #2d6a4f)",
      colorPickerLabel: "Pick a main color",
      colorPlaceholder: "#2d6a4f",
      colorInvalid: "Enter a 6-digit hex color such as #2d6a4f.",
      clearColor: "Clear color",
      logoLabel: "Logo (a PNG, JPEG, or WebP picture, up to 512 KB)",
      logoSet: "Your app uses your own logo. Choose a new picture to replace it.",
      logoNone: "No logo uploaded yet.",
      logoTooBig: "That picture is too big. Choose a logo of at most 512 KB.",
      logoPreviewAlt: "Current app logo",
      saveBrand: "Save color and logo",
      removeLogo: "Remove logo",
      brandSaved: "Saved.",
    },
    name: {
      title: "Name",
      intro:
        "What your app is called in Schmeide, and its page title unless you set one below. Its address stays the same.",
      label: "App name",
      save: "Save name",
      saved: "Saved.",
    },
    address: {
      title: "Address",
      intro: "Where people open your app in a browser.",
      liveLabel: "Live app",
      stagingLabel: "Version being worked on",
      open: "Open",
      copy: "Copy address",
      copied: "Copied.",
      copyFailed: "Could not copy. Select the address and copy it yourself.",
      offline:
        "Your app is offline right now, so it has no live address. Put it back online below to bring its address back.",
      notLiveYet:
        "Your app does not have an address yet. It gets one once its first build finishes.",
      customDomain: {
        title: "Use your own address",
        intro: "Connect a web address you already own, such as invoices.mybakery.com.",
        subdomainNote:
          "Use a sub-address such as invoices.mybakery.com or app.yourbusiness.com. Using your main address (such as mybakery.com) would replace your existing website.",
        emailSafe:
          "Never change your name servers, and never touch email records. Your email keeps working.",
        recordsEmailSafe:
          "Do not change your name servers or email (MX) records. Your email keeps working.",
        inputLabel: "Your web address",
        inputPlaceholder: "invoices.mybakery.com",
        emptyError: "Enter a web address, such as invoices.mybakery.com.",
        connectButton: "Get setup steps",
        connecting: "Preparing setup steps…",
        states: {
          waiting_records: "Waiting for DNS records",
          records_wrong: "DNS records do not match yet",
          securing: "Issuing security certificate",
          connected: "Connected",
          stopped_working: "Stopped working",
        },
        waitingIntro: (domain: string) =>
          `Add these two DNS records for ${domain} where you manage your domain.`,
        waitingTiming:
          "This usually takes a few minutes and can take up to a day. You can close this page; we'll email you when it's ready.",
        wrongHeading: "Something does not match yet",
        wrongIntro:
          "We found DNS records that differ from what is needed. Compare Expected and What was found below, update them at your domain provider, and check again.",
        securingHeading: "DNS records verified",
        securingBody: (domain: string) =>
          `Your DNS records for ${domain} are verified. We are setting up an automatic HTTPS security certificate now; this usually finishes within a few minutes.`,
        mainAddressLabel: "Main app address",
        connectedNote: (domain: string) => `${domain} is live as your app's main address.`,
        forwardingNote: (freeUrl: string) =>
          `Your free address (${freeUrl}) still works and automatically forwards visitors to your custom address.`,
        forwardingNoteGeneric:
          "Your free Schmeide address still works and automatically forwards visitors to your custom address.",
        connectedSince: (date: string) => `Connected since ${date}.`,
        stoppedHeading: "Your custom address stopped working",
        stoppedBody: (domain: string) =>
          `Visitors can no longer reach your app at ${domain} because its DNS records changed or the domain lapsed. Your app is still available at its free Schmeide address. Restore the expected records below and check again.`,
        checkNow: "Check now",
        checkStatus: "Check status",
        checkConnection: "Check connection",
        checkAgain: "Check again",
        checking: "Checking…",
        lastChecked: (date: string) => `Last checked ${date}.`,
        shareTitle: "Send these steps to someone else",
        shareIntro:
          "Send this link to whoever manages your domain. They can open it without signing in and will see only the DNS records to add.",
        shareLinkLabel: "Setup link",
        copyShareLink: "Copy setup link",
        shareLinkCopied: "Setup link copied.",
        shareLinkCopyFailed: "Could not copy. Select the setup link and copy it yourself.",
        removeButton: "Remove domain",
        removeConfirmTitle: (domain: string) => `Remove ${domain}?`,
        removeConfirmBody:
          "Your app will stay running and fall back to its free Schmeide address. The shared setup link will stop working.",
        removeConfirmYes: "Yes, remove domain",
        removeConfirmCancel: "Cancel",
        removing: "Removing…",
        providerHeading: (providerName: string) => `Steps for ${providerName}`,
        recordsHeading: "DNS records to add",
        comparisonHeading: "Expected vs. what was found",
        columns: {
          record: "Record",
          type: "Type",
          host: "Host / Name",
          value: "Value / Target",
          expected: "Expected",
          found: "What was found",
        },
        copyField: "Copy",
        copyHostAria: (type: string, host: string) => `Copy ${type} host ${host}`,
        copyValueAria: (type: string, value: string) => `Copy ${type} value ${value}`,
        fieldCopied: "Copied",
        fieldCopyFailed: "Copy failed",
        nothingFound: "Nothing found yet",
        foundARecords: (ips: string) => `A record: ${ips} (remove this so the CNAME record works)`,
        matchStatus: {
          matches: "Matches",
          missing: "Not found yet",
          mismatch: "Does not match",
        },
        providers: {
          cloudflare: {
            name: "Cloudflare",
            steps: [
              "Sign in to Cloudflare and select your domain.",
              "Open DNS, then Records in the left sidebar.",
              "Add the TXT record and CNAME record listed below.",
              "Set Proxy status to DNS only (gray cloud) on the CNAME record so the security certificate can be issued.",
              "Leave your name servers and MX (email) records unchanged.",
            ],
          },
          godaddy: {
            name: "GoDaddy",
            steps: [
              "Sign in to GoDaddy and open My Products.",
              "Next to your domain, select DNS to open Manage DNS.",
              "Select Add New Record and add the TXT record and CNAME record below.",
              "If GoDaddy asks for only the prefix before your main domain in the Name field, enter just that prefix.",
              "Leave your name servers and MX (email) records unchanged.",
            ],
          },
          namecheap: {
            name: "Namecheap",
            steps: [
              "Sign in to Namecheap and open Domain List.",
              "Select Manage next to your domain, then open the Advanced DNS tab.",
              "Select Add New Record and add the TXT record and CNAME record below.",
              "Namecheap adds your main domain automatically, so enter only the prefix before your main domain in the Host field.",
              "Leave your name servers and Mail Settings unchanged.",
            ],
          },
          route53: {
            name: "Amazon Route 53",
            steps: [
              "Open the AWS Console and go to Route 53, then Hosted zones.",
              "Select the hosted zone for your domain.",
              "Choose Create record and add the TXT record and CNAME record below (leave Alias turned off).",
              "Leave your NS and MX (email) records unchanged.",
            ],
          },
          squarespace: {
            name: "Squarespace Domains",
            steps: [
              "Sign in to Squarespace Domains and open your domain.",
              "Go to DNS, then DNS Settings, and scroll to Custom Records.",
              "Select Add Record and add the TXT record and CNAME record below.",
              "Leave your name servers and email (MX) records unchanged.",
            ],
          },
          porkbun: {
            name: "Porkbun",
            steps: [
              "Sign in to Porkbun and open Domain Management.",
              "Select DNS next to your domain.",
              "Add the TXT record and CNAME record below (Porkbun adds your main domain to the Host field automatically).",
              "Leave your authoritative name servers and MX (email) records unchanged.",
            ],
          },
          digitalocean: {
            name: "DigitalOcean",
            steps: [
              "Sign in to DigitalOcean and open Networking, then Domains.",
              "Select your domain to open its DNS records.",
              "Add the TXT record and CNAME record below.",
              "Leave your NS and MX (email) records unchanged.",
            ],
          },
          generic: {
            name: "your domain provider",
            steps: [
              "Sign in where you manage your domain's DNS records.",
              "Open the DNS records or zone editor for your domain.",
              "Add the TXT record and CNAME record listed below.",
              "If your provider adds your main domain automatically, enter only the prefix before your main domain in the Host field.",
              "Do not change your name servers or email (MX) records.",
            ],
          },
        },
      },
    },
    // Who can use the built app (#57 / #84): access mode and invited people list.
    access: {
      title: "Who can use this app",
      intro:
        "Choose whether people need an invitation to sign in, or anyone with the link can open your app.",
      publicPartsNote:
        "Parts of your app marked public in the spec, such as a customer booking form, stay open either way.",
      modeLegend: "Who can sign in",
      modes: {
        invited: {
          label: "Only people I invite",
          hint: "Default for apps that keep business or customer information. You can always sign in yourself.",
        },
        anyone: {
          label: "Anyone with the link",
          hint: "Anyone who has your app’s address can open it without an invitation.",
        },
      },
      confirmAnyoneTitle: "Let anyone with the link use this app?",
      confirmAnyoneBody:
        "Anyone who has your app’s address will be able to open it and see its pages without an invitation. Parts of your app marked public in the spec stay open either way.",
      confirmAnyoneYes: "Yes, let anyone with the link use it",
      confirmAnyoneCancel: "Cancel",
      guardrailsTitle: "This app stays behind sign-in",
      guardrailsNote:
        "This app keeps personal information, so only people you invite can open its stored records. Public forms marked in the spec, such as a customer booking form, can still take information in without exposing stored records.",
      openNeedsLockTitle: "This app will switch to sign-in when you put it live",
      openNeedsLockNote:
        "This app keeps personal information, so putting the next version live will switch it to “Only people I invite” to protect stored personal details. You can switch it now above, or invite the people who need access below.",
      homeOpenLockTitle: "Sign-in will turn on when you put this app live",
      homeOpenLockBody:
        "This app keeps personal information and is currently open to anyone with the link. Putting the next version live will switch it to “Only people I invite” to protect stored personal details.",
      homeOpenLockLink: "Review who can use this app",
      savingMode: "Saving…",
      modeSavedInvited: "Updated: only people you invite can use this app.",
      modeSavedAnyone: "Updated: anyone with the link can use this app.",
      inviteTitle: "Invite someone by email",
      inviteOpenNote:
        "Anyone with the link can open your app right now. Switch to “Only people I invite” above to invite people by email.",
      inviteOpenListNote:
        "Your invited people stay saved here if you switch back to “Only people I invite” later.",
      emailLabel: "Email address",
      emailPlaceholder: "name@example.com",
      emailMissing: "Enter a valid email address, such as name@example.com.",
      kindLabel: "Kind of person",
      sendInvite: "Send invitation",
      sendingInvite: "Sending…",
      inviteSent: (email: string) => `Invitation sent to ${email}.`,
      listTitle: "Invited people",
      listEmpty: "Just you so far — invite people by email so they can sign in to your app.",
      statusAccepted: (date: string) => `Accepted · ${date}`,
      statusWaiting: (date: string) => `Invitation waiting · Invited ${date}`,
      statusResent: (date: string) => `Resent ${date}`,
      lastSignIn: (date: string) => `Last sign-in ${date}`,
      neverSignedIn: "Hasn't signed in yet",
      resend: "Send again",
      resending: "Sending…",
      resentConfirm: "Invitation sent again",
      remove: "Remove",
      removing: "Removing…",
      removedConfirm: (email: string) => `Removed ${email}`,
    },
    // "Information" view (#58): import spreadsheets, browse rows, download copies, and restore preview.
    information: {
      unavailableTitle: "Could not load your app's information",
      retry: "Try again",
      emptyTitle: "Nothing stored yet",
      emptyNoTables:
        "Your app does not have any lists set up yet. Once it starts keeping records, they will show up here so you can import spreadsheets, view rows, and download copies.",
      emptyNoRows:
        "Nothing stored yet. Import a spreadsheet below to bring your existing records in, or start adding them in your app.",
      overview: {
        title: "What your app keeps",
        intro: "Each list your app stores, with a copy you can download anytime.",
        rowsCount: (count: number) =>
          count === 1 ? "1 row" : `${count.toLocaleString("en-US")} rows`,
        viewList: "View list",
        viewingList: "Viewing",
        downloadTable: "Download spreadsheet (.csv)",
        downloadTableLabel: (label: string) => `Download ${label} as a spreadsheet (.csv)`,
        downloadAll: "Download everything in one file",
        preparing: "Preparing download…",
        ready: "Download ready.",
        tableFailed: "Could not prepare that spreadsheet download. Try again in a moment.",
        allFailed: "Could not prepare your download right now. Try again in a moment.",
      },
      importSection: {
        title: "Import from a spreadsheet",
        intro:
          "Bring rows in from a CSV or Excel (.xlsx) spreadsheet. You can check how columns line up and fix any problems before anything is saved.",
        tableSelectLabel: "Which list to import into",
        singleTableNote: (label: string) => `Importing into ${label}.`,
        stepUploadTitle: "1. Upload a spreadsheet",
        fileLabel: "Choose a spreadsheet (.csv or .xlsx)",
        uploading: "Uploading spreadsheet…",
        previewing: "Checking your spreadsheet…",
        updatingPreview: "Updating preview…",
        chooseDifferentFile: "Choose a different file",
        stepMatchTitle: "2. Match columns",
        fileSummary: (fileName: string, totalRows: number) =>
          totalRows === 1
            ? `${fileName} · 1 row found`
            : `${fileName} · ${totalRows.toLocaleString("en-US")} rows found`,
        dontImport: "Don't import",
        requiredSuffix: " (required)",
        unmatchedBadge: "Not matched",
        unmatchedNotice: (count: number) =>
          count === 1
            ? "1 column could not be matched automatically. Choose where it should go or leave it on Don't import."
            : `${count} columns could not be matched automatically. Choose where each should go or leave it on Don't import.`,
        missingRequiredNotice: (labels: readonly string[]) =>
          `Match these required columns before importing: ${labels.join(", ")}.`,
        matchColumnLabel: (header: string) => `Match spreadsheet column ${header}`,
        spreadsheetColumnHeading: "Spreadsheet column",
        appColumnHeading: "App column",
        stepPreviewTitle: "3. Preview and check for problems",
        previewCaption: "Preview of rows to import",
        truncatedNote: "Showing a preview of the first rows from your spreadsheet.",
        readySummary: (validCount: number, problemCount: number) => {
          const validText =
            validCount === 1
              ? "1 row ready to import"
              : `${validCount.toLocaleString("en-US")} rows ready to import`;
          if (problemCount === 0) return `${validText}.`;
          const problemText =
            problemCount === 1
              ? "1 row has a problem"
              : `${problemCount.toLocaleString("en-US")} rows have problems`;
          return `${validText}, ${problemText}.`;
        },
        noMatchedColumns: "Match at least one column above to preview your rows.",
        noRowsInFile: "This spreadsheet has no data rows to import.",
        problemsHeading: "Problems found",
        problemRow: (rowNumber: number, columnLabel: string, message: string) =>
          `Row ${rowNumber} · ${columnLabel}: ${message}`,
        skipProblemsLabel: "Skip rows with problems and import the rest",
        stepImportTitle: "4. Import",
        importButton: (count: number) =>
          count === 1 ? "Import 1 row" : `Import ${count.toLocaleString("en-US")} rows`,
        importButtonEmpty: "Import rows",
        importing: "Importing…",
        importSuccess: (inserted: number, skipped: number) => {
          const added =
            inserted === 1 ? "1 row imported" : `${inserted.toLocaleString("en-US")} rows imported`;
          if (skipped === 0) return `${added}.`;
          const skippedText =
            skipped === 1 ? "1 row skipped" : `${skipped.toLocaleString("en-US")} rows skipped`;
          return `${added} (${skippedText}).`;
        },
        undoTitle: "Undo last import",
        undoSummary: (fileName: string, inserted: number, skipped: number) => {
          const added =
            inserted === 1 ? "1 row imported" : `${inserted.toLocaleString("en-US")} rows imported`;
          const skippedPart =
            skipped > 0
              ? skipped === 1
                ? ", 1 row skipped"
                : `, ${skipped.toLocaleString("en-US")} rows skipped`
              : "";
          return `Last import from ${fileName}: ${added}${skippedPart}.`;
        },
        undoButton: "Undo this import",
        undoing: "Removing imported rows…",
        undoSuccess: (removed: number) =>
          removed === 1
            ? "Removed 1 imported row."
            : `Removed ${removed.toLocaleString("en-US")} imported rows.`,
      },
      browse: {
        title: "View stored information",
        tableSelectLabel: "List to view",
        searchLabel: (label: string) => `Search ${label}`,
        searchPlaceholder: "Search rows…",
        clearSearch: "Clear",
        tableCaption: (label: string) => `Rows stored in ${label}`,
        emptyTable: (label: string) => `No rows stored in ${label} yet.`,
        emptySearch: (query: string) => `No rows match “${query}”.`,
        showing: (start: number, end: number, total: number) =>
          `Showing ${start.toLocaleString("en-US")}–${end.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`,
        previous: "Previous",
        next: "Next",
        emptyCell: "—",
        booleanTrue: "Yes",
        booleanFalse: "No",
      },
      copies: {
        title: "Saved copies",
        intro:
          "Schmeide saves copies of your app's stored information automatically before updates go live and on a regular schedule.",
        empty:
          "No saved copies yet. Copies appear here automatically once your app is running and updated.",
        versionBadge: (version: number) => `Version ${version}`,
        restoreButton: (date: string) => `Restore from ${date}`,
        warningTitle: (date: string) => `Restore your information from ${date}?`,
        warningBody: (date: string) =>
          `Restoring from ${date} replaces everything currently stored in your app with that copy. Everything entered since ${date} will be lost. Download a copy of your current information first if you might need it.`,
        goToVersions: "Go to Versions to restore",
        cancelRestore: "Cancel",
      },
      personData: {
        title: "Find, download, or remove one person's information",
        intro:
          "Search your live app's lists by name, email, or phone number to respond to a customer's request for a copy of their information or to remove it. Only your live copy is searched or changed.",
        queryLabel: "Person's name, email, or phone number",
        queryPlaceholder: "e.g. alice@example.com or Alice Baker",
        kindLabel: "Search in",
        kinds: {
          any: "Any contact field",
          email: "Email",
          name: "Name",
          phone: "Phone",
        },
        searchButton: "Search",
        searching: "Searching your live app…",
        emptyQueryError: "Enter a name, email, or phone number before searching.",
        noMatches: "No matching records were found in any searchable list.",
        matchesSummary: (totalMatches: number, tableCount: number) => {
          const rows =
            totalMatches === 1
              ? "1 matching row"
              : `${totalMatches.toLocaleString("en-US")} matching rows`;
          const lists = tableCount === 1 ? "1 list" : `${tableCount} lists`;
          return `Found ${rows} across ${lists}.`;
        },
        unsearchableWarning: (labels: readonly string[]) =>
          `These lists don't have name, email, or phone columns, so they weren't searched: ${labels.join(", ")}.`,
        mustKeepBadge: "Keep record by default",
        tableRowCount: (count: number) =>
          count === 1 ? "1 matching row" : `${count.toLocaleString("en-US")} matching rows`,
        actionLabel: (tableLabel: string) => `What to do for ${tableLabel}`,
        actionBlank: "Blank personal details (keep record)",
        actionDelete: "Delete row",
        actionCannotDelete: "Cannot be changed automatically (no single row ID)",
        actionCannotBlank: "No personal fields can be blanked in this list",
        tableCaption: (tableLabel: string) => `Matching rows in ${tableLabel}`,
        downloadButton: "Download this person's information",
        downloading: "Preparing download…",
        downloadReady: "Download ready.",
        removeButton: "Remove this person's information",
        confirmTitle: "Confirm removal from your live app",
        confirmSummary: (deleteCount: number, blankCount: number) => {
          const parts: string[] = [];
          if (deleteCount > 0) {
            parts.push(
              deleteCount === 1
                ? "1 row will be permanently deleted"
                : `${deleteCount.toLocaleString("en-US")} rows will be permanently deleted`
            );
          }
          if (blankCount > 0) {
            parts.push(
              blankCount === 1
                ? "1 row will have its personal details blanked while keeping the record"
                : `${blankCount.toLocaleString("en-US")} rows will have their personal details blanked while keeping the records`
            );
          }
          return `${parts.join(", and ")}.`;
        },
        confirmBackupNote:
          "A safety copy of your live app's database is taken first, and every change runs together so nothing is left half-done.",
        confirmProceed: "Confirm and remove",
        removing: "Removing information…",
        cancelRemove: "Cancel",
        removeSuccess: (deletedCount: number, blankedCount: number) => {
          const parts: string[] = [];
          if (deletedCount > 0) {
            parts.push(
              deletedCount === 1
                ? "Deleted 1 row"
                : `Deleted ${deletedCount.toLocaleString("en-US")} rows`
            );
          }
          if (blankedCount > 0) {
            parts.push(
              blankedCount === 1
                ? "blanked personal details on 1 row"
                : `blanked personal details on ${blankedCount.toLocaleString("en-US")} rows`
            );
          }
          if (parts.length === 0) return "No matching rows were changed.";
          const sentence = parts.join(" and ");
          return `${sentence[0].toUpperCase()}${sentence.slice(1)}.`;
        },
        emptyCell: "—",
        booleanTrue: "Yes",
        booleanFalse: "No",
      },
    },
    copies: {
      title: "Take a copy",
      intro:
        "Download a zip file of your app’s code or stored information as it is today, so you always hold a copy of your own.",
      downloadCode: "Download your code",
      downloadInformation: "Download your information",
      preparing: "Preparing your download…",
      ready: "Download ready.",
      failed: "Could not download your code right now. Try again in a moment.",
      informationFailed: "Could not download your information right now. Try again in a moment.",
      manageInformation: "Import or view your information",
    },
    offline: {
      title: "Take the app offline",
      intro:
        "While your app is offline, anyone who opens its address gets an error page instead of your app. Everything stored in it is kept, and you can put it back online at any time.",
      offTitle: "Your app is offline",
      offIntro:
        "Anyone who opens its address gets an error page instead of your app. Everything stored in it is kept. Putting it back online starts the versions it ran before, without building anything.",
      start: "Put it back online",
      starting: "Putting it back online… this can take a few minutes.",
      started: "Back online.",
    },
    cancelBuild: "Cancel the build",
    takeOffline: "Take the app offline",
    stopping: "Stopping…",
    deleteTitle: "Delete this app",
    delete: "Delete this app",
    deleteConfirm: (name: string) =>
      `Delete “${name}”? This removes your live app and the version being worked on, everything stored in both, their links, the code that was built, the spec, and the build history. This cannot be undone.`,
    deleteLabel: (name: string) => `To confirm, type ${name}`,
    deleteMismatch: "That is not the name of this app. Type it exactly as shown.",
    deleteYes: "Delete this app",
    deleteNo: "Cancel",
    deleting: "Deleting… this can take a few seconds.",
  },
  interview: {
    intro:
      "Answer a few questions and Schmeide writes down what your app needs as you go. Most answers are a choice. You can always answer in your own words, or let Schmeide decide.",
    start: "Start the questions",
    starting: "Thinking of the first question…",
    thinking: "Reading your answer and thinking of the next question. This takes a few seconds…",
    depthLegend: "How deep should the questions go?",
    depths: { thorough: "Thorough (recommended)", quick: "Quick sketch" },
    depthHints: {
      thorough:
        "About 20 minutes. Covers your business, the rules, and who sees what, so less is guessed.",
      quick: "About 5 minutes. Schmeide assumes the rest and tells you what it assumed.",
    },
    depthNow: { thorough: "Thorough questions", quick: "Quick sketch" },
    switchDepth: { thorough: "Go thorough instead", quick: "Switch to a quick sketch" },
    stageNow: (stage: InterviewStage) => `Now: ${INTERVIEW_STAGES[stage]}`,
    writeMyself: "Write it myself",
    useQuestions: "Answer questions instead",
    yes: "Yes",
    no: "No",
    other: "Something else",
    otherLabel: "In your own words",
    answerLabel: "Your answer",
    continue: "Continue",
    youDecide: "You decide",
    youDecideHint: "Schmeide picks a sensible answer and marks it in your plan.",
    needAnswer: "Choose an answer, write your own, or press “You decide”.",
    unavailable:
      "The next question could not be prepared. Try again in a moment, or press “Write it myself” to type your requests.",
    retry: "Try again",
    finished: "Those are all the questions. Read your plan, then press “Check what we understood”.",
    paused:
      "There is no question waiting. Ask for the next one, or check what we understood from your plan.",
    resume: "Ask the next question",
    planTitle: (count: number) => `Your plan (${count})`,
    sections: {
      business: "The business",
      who: "Who uses it",
      does: "What it does",
      rules: "Rules",
      screens: "Its screens",
      keeps: "What it keeps",
      replaces: "What it replaces",
    },
    sectionStatus: { not_started: "Not started", sketched: "Sketched", ready: "Ready" },
    sectionEmpty: "Nothing here yet.",
    tagNew: "New",
    tagSchmeide: "Schmeide chose this",
    tagLater: "Later",
    added: (items: readonly string[]) => `Added to your plan: ${items.join("; ")}`,
    // Editing the plan by hand. Each visible label is the start of its accessible name.
    reword: "Reword",
    rewordName: (item: string) => `Reword “${item}”`,
    remove: "Remove",
    removeName: (item: string) => `Remove “${item}”`,
    moveLater: "Move to later",
    moveLaterName: (item: string) => `Move to later: “${item}”`,
    moveDayOne: "Back to day one",
    moveDayOneName: (item: string) => `Back to day one: “${item}”`,
    addSomething: "Add something",
    addName: (section: string) => `Add something to “${section}”`,
    add: "Add",
    adding: "Adding…",
    save: "Save",
    saving: "Saving…",
    undo: "Undo",
    undoName: (item: string) => `Undo removing “${item}”`,
    // Said in the live region, and shown where a removed item was.
    reworded: (item: string) => `Reworded: ${item}`,
    removed: (item: string) => `Removed: ${item}`,
    putBack: (item: string) => `Put back: ${item}`,
    movedLater: (item: string) => `Moved to later: ${item}`,
    movedDayOne: (item: string) => `Back to day one: ${item}`,
    addedByYou: (item: string) => `Added: ${item}`,
    answersTitle: (count: number) => `Your answers (${count})`,
    answersHint: "Review or change an earlier answer",
    answerYouDecide: "Left to Schmeide",
    // Changing an earlier answer without starting the interview over (#328).
    changeAnswer: "Change",
    changeAnswerName: (question: string) => `Change your answer to “${question}”`,
    previewChange: "Check plan changes",
    youDecideCurrent: "Currently left to Schmeide.",
    workingOutChange: "Working out how your new answer changes your plan…",
    previewTitle: "What will change in your plan",
    previewNewAnswer: (answer: string) => `New answer: ${answer}`,
    previewAddedTitle: "Will be added",
    previewRewordedTitle: "Will be reworded",
    previewRewordedItem: (before: string, after: string) => `“${before}” to “${after}”`,
    previewRemovedTitle: "Will be removed",
    previewReplacesWaiting: "The waiting question will be updated to match your new answer.",
    previewAsksFollowUp: "A follow-up question will be asked to settle what this opens.",
    useNewAnswer: "Use my new answer",
    keepOldAnswer: "Keep my old answer",
    applyingChange: "Updating your answer and plan…",
    changeUnchanged: "Your answer was updated. Nothing in your plan needed to change.",
    changeApplied: ({
      added,
      reworded,
      removed,
    }: {
      readonly added: readonly string[];
      readonly reworded: readonly string[];
      readonly removed: readonly string[];
    }) => {
      const parts = [
        ...(added.length ? [`added ${added.join("; ")}`] : []),
        ...(reworded.length ? [`reworded ${reworded.join("; ")}`] : []),
        ...(removed.length ? [`removed ${removed.join("; ")}`] : []),
      ];
      return parts.length
        ? `Answer updated. Plan changes: ${parts.join(". ")}.`
        : "Answer updated.";
    },
    changeFailed:
      "Could not work out what would change just now. Your old answer is still saved; try again in a moment.",
    previewStale:
      "Your plan or answers changed after this preview was made. Get a fresh preview before applying.",
    refreshPreview: "Get a fresh preview",
    // A note of the person's own, outside the question waiting.
    noteLabel: "Anything else?",
    noteHint:
      "Something we have not asked about, or that you remembered later. It goes into your plan and does not answer the question.",
    noteOpen: "Add something else",
    noteSend: "Add to my plan",
    noteSending: "Adding it to your plan…",
    noteEmpty: "Write what you want to add, then press “Add to my plan”.",
    noteFailed:
      "That could not be added just now. Your words are still here; press “Add to my plan” to try again.",
    noteUnchanged:
      "That did not change your plan. It is kept with your answers. To put it in the plan yourself, press “Add something” under the section it belongs to.",
    noteToPlan: "Go to your plan",
    noteChanged: "Your plan was changed to match what you added.",
    // How a note reads in the list of answers.
    noteAdded: "You added",
    needPlan:
      "Your plan needs at least one thing under “What it does”. Answer a question first, or press “Write it myself”.",
    changeNeed: "Change what you asked for",
    needLabel: "What you need",
    needEmpty: "Write a sentence about what you need.",
    restartWarning: (answers: number, items: number) =>
      `Starting over clears ${new Intl.ListFormat("en", { type: "conjunction" }).format([
        "the questions so far",
        ...(answers ? [answers === 1 ? "your 1 answer" : `your ${answers} answers`] : []),
        ...(items
          ? [items === 1 ? "the 1 item in your plan" : `the ${items} items in your plan`]
          : []),
      ])}, then asks the first question again from your new wording.`,
    restart: "Start the questions over",
    keepQuestions: "Keep these questions",
    discardWarning:
      "Answering more questions or editing your plan can change it. If it changes, the spec below is thrown away and written again from the new plan.",
    editSpecInPlaceNote:
      "Editing a plan item updates that part of the spec without throwing the rest away. Answering more questions rewrites the spec from your new plan.",
  },
  // Said back to the owner after the questions and before the spec, so mistakes are caught here.
  readBack: {
    open: "Check what we understood",
    title: "Here’s what we understood",
    intro:
      "Read this through. If a sentence is wrong, press “That’s not right” beside it and answer one question. Your plan and this page change to match.",
    writing: "Writing down what we understood…",
    rewriting: "Changing your plan and writing this again…",
    failed:
      "What we understood could not be written down just now. Try again, or go on to the spec: it is written from your plan as it stands.",
    retry: "Try again",
    skip: "Go on to the spec",
    businessTitle: "Your business",
    stepsTitle: "How a piece of work goes",
    notRight: "That’s not right",
    send: "Send",
    cancel: "Cancel",
    needAnswer: "Write a few words, or press “Cancel”.",
    chosenTitle: "What we decided for you",
    chosenIntro:
      "You left these to Schmeide, or nobody asked. Change any that is not how you work.",
    change: "Change this",
    changeLabel: "What it should say",
    save: "Save",
    openTitle: "Still open",
    openIntro:
      "The questions did not settle these. Answer one now, or leave it: the spec says what was assumed.",
    answer: "Answer this",
    openLabel: "How should this work?",
    openLeft: (count: number) =>
      count === 1
        ? "1 point is still open. The spec will state it as an assumption."
        : `${count} points are still open. The spec will state them as assumptions.`,
    laterTitle: "Not in the first version",
    laterIntro: "These wait for a later change, so the first version stays small.",
    confirm: "Yes, that’s right. Write the spec.",
    print: "Print it for a second opinion",
    back: "Back to the questions",
  },
  status: {
    draft: {
      label: "Describing",
      hint: "Next: describe what your app should do below, then press “Write the spec”.",
    },
    spec_generating: {
      label: "Writing the spec",
      hint: "The spec is being written. This page updates by itself.",
    },
    spec_ready: {
      label: "Spec ready to review",
      hint: "Next: read the spec below. If it is right, press “Approve and build”.",
    },
    building: {
      label: "Building",
      hint: "Your app is being built. This can take several minutes; this page updates by itself. This first version goes live as soon as it is built, since nothing is live yet. After that, each change is built for you to look at first, and goes live when you put it live.",
    },
    live: { label: "Live", hint: "Your app is live. Open it, or request a change." },
    failed: {
      label: "Build failed",
      hint: "The build did not finish. See what went wrong below, then try again.",
    },
    stopped: {
      label: "Offline",
      hint: "Your app is offline. Put it back online from Settings, or put a version live.",
    },
    taken_offline: {
      label: "Taken offline",
      hint: "Schmeide took this app offline. Read why below and send an appeal if you believe this was a mistake.",
    },
  },
  errors: {
    serverDownTitle: "Schmeide is not answering",
    serverDown: "Schmeide is not answering right now. Wait a moment, then press “Try again”.",
    // For a developer running the site locally, where no hosted API is set.
    serverDownLocal:
      "The server is not running. In a terminal, from the schmeide.app folder, run “make serve” (or “gmake serve”), wait until it prints the App address, then press “Try again”.",
    retry: "Try again",
    signedOut: "You are signed out. Sign in again to continue.",
    notFound: "This project no longer exists. It may have been deleted.",
    forbidden: "You do not have access to this.",
    // After the server's own sentence on why: the page refetches what it shows (ErrorNote).
    refreshed:
      "The page now shows where things stand; check it, then try again if it still applies.",
    badRequest: "That was not accepted:",
    badRequestNext: "Change it, then send it again.",
    tooMany: "Too many requests right now. Wait a moment, then try again.",
    unavailable: "That is not available right now. Wait a moment, then try again.",
    suspended: "This business is suspended. Get in touch through Help.",
    other:
      "Something went wrong. Try again; if it keeps happening, the full output is in ~/.schmeide/logs.",
  },
  duration: (minutes: number, seconds: number) =>
    minutes > 0 ? `${minutes} min ${seconds} s` : `${seconds} s`,
  longDuration: (hours: number, minutes: number) => `${hours} h ${minutes} min`,
  // Dev-only email preview page (/dev/emails, #69).
  emailPreview: {
    intro: (count: number) =>
      `Every email Schmeide sends (${count} total), shown with sample values for review. Available only in development.`,
    groupFilter: "Filter emails by group",
    allGroups: (count: number) => `All (${count})`,
    groupButton: (label: string, count: number) => `${label} (${count})`,
    formatAll: "Format for all emails",
    formatOne: (name: string) => `Format for ${name}`,
    formatHtml: "HTML",
    formatPlain: "Plain text",
    subjectLabel: "Subject",
    actionLabel: "Action link",
    optionalOn: "Optional (on by default)",
    optionalOff: "Optional (off by default)",
    always: {
      security: "Always sent (security)",
      billing: "Always sent (billing)",
      domain: "Always sent (domain)",
      requested: "Always sent (requested)",
      legal: "Always sent (legal)",
    },
    frameTitle: (name: string) => `HTML preview for ${name}`,
    sampleValues: "Sample values",
  },
  // Pictures, documents, and website addresses as input (#70).
  attachments: {
    sectionTitle: "Show a picture or website",
    sectionTitleStart: "Show a picture or website (optional)",
    sectionTitleChange: "Attach pictures (optional)",
    picturesHeading: "Pictures",
    picturesIntro:
      "Add screenshots, photos of paper forms, sketches, or spreadsheets. You can choose files, drag and drop them here, or paste from your clipboard.",
    picturesChangeIntro:
      "Add screenshots or photos to show what looks wrong or what you want. You can choose files, drag and drop them here, or paste from your clipboard.",
    dropHint: "Drop pictures here, paste from your clipboard, or choose files",
    choosePictures: "Choose pictures",
    chooseFiles: "Choose pictures or files",
    acceptedAll:
      "PNG, JPEG, or WebP pictures up to 5 MB, or PDF, CSV, or Excel (XLSX) files up to 10 MB.",
    acceptedPicturesOnly: "PNG, JPEG, or WebP pictures up to 5 MB.",
    tooMany: (limit: number) =>
      `You can attach at most ${limit} pictures at a time. Remove one before adding another.`,
    nameLabel: "Picture name",
    nameSave: "Save name",
    nameSaved: "Name saved.",
    remove: "Remove",
    removeName: (name: string) => `Remove ${name}`,
    retryRead: "Try reading again",
    uploading: "Uploading…",
    readingPicture: "Reading your picture…",
    readingFile: "Reading your file…",
    readingWebsite: "Reading that website…",
    readyAttached: "Attached",
    purposeReference: "For reference",
    purposeInApp: "For your app",
    inAppCheckbox: "Put this picture into my app (I own it)",
    inAppHint:
      "Leave unticked to use it as a reference only. Only your own pictures can go into your app.",
    startDefaultNeed: "Start from the picture or website I shared.",
    whose: {
      title: "Whose is it?",
      forItem: (label: string) => `Before we read ${label}, whose is it?`,
      mine: "It's mine",
      mineHint: "We read everything in it and may use your name, logo, colors, and wording.",
      someoneElse: "It's someone else's, and I like how it works",
      someoneElseHint:
        "We read it to understand what features you want and will not reuse its text, pictures, or layout.",
      cancel: "Cancel",
      mineCheckNote:
        "Check: you confirmed this is yours, so Schmeide may use its name, logo, colors, and wording.",
      mineDomainNote:
        "We recognized this as your website from your sign-in email, so Schmeide may use its name, logo, colors, and wording.",
      someoneElseNote:
        "Note: this belongs to someone else, so Schmeide reads how it works and does not reuse its text, pictures, or layout.",
    },
    results: {
      title: "Here's what we read",
      fromSource: (source: string) => `From ${source}`,
      intro: "Untick anything that is wrong, then add the rest to your plan.",
      businessDetails: "Business details",
      addToPlan: "Add to my plan",
      adding: "Adding to your plan…",
      added: (count: number) =>
        count === 1 ? "Added 1 item to your plan." : `Added ${count} items to your plan.`,
      dismiss: "Skip these",
      noneTicked: "Tick at least one item to add, or press “Skip these”.",
    },
    website: {
      label: "Website address",
      hint: "Optional. Share your own website or one whose features you like.",
      placeholder: "https://yourbusiness.com",
      read: "Read website",
      reading: "Reading that website…",
      missing: "Enter a website address first.",
      colorsSavedNote: "Your brand colors were also saved for your app's look.",
    },
    errors: {
      empty: "This file is empty. Choose another one.",
      unsupportedAll:
        "This kind of file is not accepted. Send a PNG, JPEG, or WebP picture of at most 5 MB, or a PDF, CSV, or Excel (XLSX) file of at most 10 MB.",
      unsupportedPictures:
        "This kind of file is not accepted. Send a PNG, JPEG, or WebP picture of at most 5 MB.",
      tooLargeAll:
        "This file is too large. Send a PNG, JPEG, or WebP picture of at most 5 MB, or a PDF, CSV, or Excel (XLSX) file of at most 10 MB.",
      tooLargePictures:
        "This picture is too large. Send a PNG, JPEG, or WebP picture of at most 5 MB.",
      uploadFailed: "We couldn't upload this file right now. Try again in a moment.",
      unreadablePicture: "We couldn't read this picture. Try a closer or sharper one.",
      unreadableFile: "We couldn't open this file. Save it again, then send it again.",
      nothingFoundFile:
        "We didn't find anything in this to add to your plan. You can carry on without it.",
      unavailableFile:
        "We couldn't read this just now. Try again in a moment, or carry on without it.",
      websiteBlocked: "We couldn't read that page. Upload a screenshot of it instead.",
      websiteUnreachable: "We couldn't reach that address. Check it and try again.",
      websiteNothingFound:
        "We didn't find anything on that page to add to your plan. You can carry on without it.",
    },
  },
  // Guided screenshot walk-through for rebuilding a system the user owns (#72).
  rebuild: {
    openWalkthrough: "Rebuild from screenshots",
    backToInterview: "Back to interview questions",
    title: "Rebuild a system you own",
    expectations:
      "Schmeide does not read or run your old system's code. Your new app will do the same jobs, though it will not look identical.",
    ownershipHeading: "Confirm this system is yours",
    ownershipCheckbox: "This system is mine, or I have the right to rebuild it.",
    ownershipHelp:
      "Your information is yours. A system built for your business is usually yours. A product you pay a monthly fee for is not — for those, Schmeide builds your own app with the same kinds of features instead of copying it.",
    ownershipConfirmed: "Confirmed: you have the right to rebuild this system.",
    ownershipConfirming: "Recording your confirmation…",
    ownershipLockedNote:
      "Tick the box above to confirm this system is yours before uploading screenshots.",
    screensHeading: "Show us each screen you use",
    screensIntro:
      "Upload one or many screenshots of your current system. For each screen, say what you do there and whether you still need it.",
    screensDropHint: "Drop screenshots here, or choose images from your device",
    screensChoose: "Choose screenshots",
    screensAccepted: "PNG, JPEG, or WebP screenshots up to 5 MB each.",
    screensEmpty: "No screens added yet. Upload screenshots of the screens you use today.",
    screenNameLabel: "Screen name",
    screenRemove: "Remove",
    screenRemoveName: (name: string) => `Remove ${name}`,
    screenUploading: "Uploading screenshot…",
    screenReading: "Reading this screen…",
    screenUnreadable:
      "We couldn't read this screen — you can still describe what you do here or remove it.",
    screenExtractedTitle: "What we read from this screen",
    whatYouDoLabel: "What do you do here?",
    whatYouDoPlaceholder: "For example: Look up a customer and create a new job",
    whatYouDoMissing: "Describe what you do on this screen, or mark it to leave behind.",
    stillNeedLegend: "Do you still need it?",
    decisions: {
      keep: "Yes, keep it",
      differently: "It should work differently",
      leave_behind: "No, leave it behind",
    },
    changeNoteLabel: "How should it work differently?",
    changeNotePlaceholder: "For example: Let staff update jobs from their phone",
    changeNoteMissing: "Add a short note on how this screen should work differently.",
    exportHeading: "Bring your information",
    exportOptional: "Optional",
    exportIntro:
      "Upload a CSV or Excel (XLSX) export from your old system. Schmeide reads the columns into “What it keeps” and keeps the export with your project, ready to import after the build.",
    exportChoose: "Choose CSV or Excel export",
    exportAccepted: "CSV or Excel (XLSX) files up to 10 MB.",
    exportUploading: "Uploading export…",
    exportReading: "Reading your export…",
    exportUnreadable:
      "We couldn't read this export — you can try saving it again or carry on without it.",
    exportKeptNote:
      "Your export is kept with this project, ready to import once your new app is built.",
    exportFieldsLegend: "What we found in your export",
    exportFieldsHint: "Untick anything you want to leave behind.",
    exportRemove: "Remove export",
    leftBehindHeading: "Left behind",
    leftBehindIntro:
      "Everything you marked to leave behind stays listed here so nothing is dropped silently.",
    leftBehindScreensTitle: "Screens left behind",
    leftBehindFieldsTitle: "Information left behind",
    bringBack: "Bring back",
    bringBackName: (label: string) => `Bring back ${label}`,
    allLeftBehind:
      "Everything you added is marked 'no longer needed' — bring back at least one screen or add what you want to keep before updating your plan.",
    addToPlan: "Add to my plan",
    addingToPlan: "Adding to your plan…",
    nothingToAdd: "Add at least one screen or export field to keep before updating your plan.",
    fixMissingFields: "Fill in the missing answers highlighted above before adding to your plan.",
    addedSummary: (screens: number, fields: number) => {
      const parts = [
        ...(screens > 0 ? [screens === 1 ? "1 screen" : `${screens} screens`] : []),
        ...(fields > 0 ? [fields === 1 ? "1 field" : `${fields} fields`] : []),
      ];
      return parts.length > 0
        ? `Added ${andList(parts)} to your plan.`
        : "Added your updates to your plan.";
    },
    errors: {
      emptyExport: "This export file is empty. Choose another CSV or Excel file.",
      unsupportedExport: "Send a CSV or Excel (XLSX) file of at most 10 MB.",
      tooLargeExport: "This export is too large. Send a CSV or Excel (XLSX) file of at most 10 MB.",
      uploadFailed: "We couldn't upload this file right now. Try again in a moment.",
    },
  },
  // Public unsigned DNS setup page (#59) opened by whoever manages a customer's domain.
  sharedDomain: {
    title: "Domain setup steps",
    intro: (domain: string) =>
      `Add these DNS records for ${domain} at your domain provider. You do not need to sign in to view these steps.`,
    privacyNote:
      "This link shows only the DNS records needed to point this address. No business or account information is shared here.",
    waitingTiming: "DNS changes usually take a few minutes and can take up to a day to appear.",
    wrongBody:
      "We checked this address and found DNS records that do not match what is needed yet. Compare Expected and What was found below and update them at your domain provider.",
    stoppedBody:
      "The DNS records for this address changed or disappeared. Restore the expected records below at your domain provider.",
    securingTitle: (domain: string) => `DNS records verified for ${domain}`,
    securingBody:
      "The DNS records are verified and the security certificate is being issued automatically. No further DNS changes are needed.",
    connectedTitle: (domain: string) => `${domain} is connected`,
    connectedBody:
      "These DNS records are already verified and working. No further DNS changes are needed.",
    inactiveTitle: "Setup link not active",
    inactiveBody: "This setup link is no longer active.",
  },
} as const;
