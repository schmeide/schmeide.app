// Every email Schmeide sends lives here, like page copy in data/copy.ts.
// Both the dev preview page and the server (#88) import and render from this file.

export const EMAIL_GROUPS = [
  { id: "getting_in", label: "Getting in" },
  { id: "building", label: "Building" },
  { id: "money", label: "Money" },
  { id: "domains", label: "Domains" },
  { id: "account", label: "Account" },
] as const;

export type EmailGroupId = (typeof EMAIL_GROUPS)[number]["id"];

export type EmailAlwaysReason = "security" | "billing" | "domain" | "requested" | "legal";

// Whether a person can turn an email off on their Account page (#65), or whether it is always sent.
export type EmailDelivery =
  | { readonly kind: "always"; readonly reason: EmailAlwaysReason }
  | { readonly kind: "optional"; readonly defaultEnabled: boolean };

export type EmailDetail = {
  readonly label: string;
  readonly value: string;
};

export type EmailAction = {
  readonly label: string;
  readonly url: string;
};

export type EmailContent = {
  readonly subject: string;
  readonly body: readonly string[];
  readonly highlight?: string;
  readonly details?: readonly EmailDetail[];
  readonly note?: string;
  readonly action: EmailAction;
};

export type EmailTemplate<P extends Readonly<Record<string, unknown>>> = {
  readonly group: EmailGroupId;
  readonly name: string;
  readonly delivery: EmailDelivery;
  readonly content: (params: P) => EmailContent;
  readonly sample: P;
};

// Helper to keep each template's parameter type exact while checking the shared shape.
const defineEmail = <P extends Readonly<Record<string, unknown>>>(
  template: EmailTemplate<P>
): EmailTemplate<P> => template;

export const emailChrome = {
  brand: "Schmeide",
  optionalFooter: "You can turn this email on or off on your Account page.",
  alwaysFooter: {
    security: "This is a security email and is always sent.",
    billing: "This is a billing email and is always sent.",
    domain: "This email is about your domain and is always sent.",
    requested: "You received this email because of an action in Schmeide.",
    legal: "This is a required notice about Schmeide's terms and is always sent.",
  },
} as const;

export const emailTemplates = {
  // Getting in
  signInCode: defineEmail({
    group: "getting_in",
    name: "Sign-in code",
    delivery: { kind: "always", reason: "security" },
    content: ({
      code,
      expiresMinutes,
      signInUrl,
    }: {
      readonly code: string;
      readonly expiresMinutes: number;
      readonly signInUrl: string;
    }) => ({
      subject: `Your Schmeide sign-in code: ${code}`,
      body: ["Enter this code to sign in to Schmeide:"],
      highlight: code,
      action: { label: "Go to sign in", url: signInUrl },
      note: `This code works once and stops working after ${expiresMinutes} minutes. If you did not ask to sign in, you can ignore this email.`,
    }),
    sample: {
      code: "482 917",
      expiresMinutes: 15,
      signInUrl: "https://schmeide.app/sign-in",
    },
  }),

  welcome: defineEmail({
    group: "getting_in",
    name: "Welcome",
    delivery: { kind: "always", reason: "requested" },
    content: ({
      personName,
      appsUrl,
    }: {
      readonly personName: string;
      readonly appsUrl: string;
    }) => ({
      subject: "Welcome to Schmeide",
      body: [
        `Hi ${personName},`,
        "Your Schmeide account is ready. Describe what your business needs in your own words, review the spec, and we will build your app and keep it running.",
      ],
      action: { label: "Start your first app", url: appsUrl },
    }),
    sample: {
      personName: "Ada",
      appsUrl: "https://schmeide.app/new",
    },
  }),

  businessInvitation: defineEmail({
    group: "getting_in",
    name: "Invitation to a business",
    delivery: { kind: "always", reason: "requested" },
    content: ({
      invitedBy,
      businessName,
      expiresDays,
      joinUrl,
    }: {
      readonly invitedBy: string;
      readonly businessName: string;
      readonly expiresDays: number;
      readonly joinUrl: string;
    }) => ({
      subject: `${invitedBy} invited you to join ${businessName} on Schmeide`,
      body: [
        `${invitedBy} invited you to work on the apps of ${businessName} on Schmeide. You will join as an editor and can make and change apps for the business.`,
      ],
      action: { label: `Join ${businessName}`, url: joinUrl },
      note: `This invitation link works once and stops working after ${expiresDays} days. If you were not expecting it, you can ignore this email.`,
    }),
    sample: {
      invitedBy: "Ada Lovelace",
      businessName: "Ada's bakery",
      expiresDays: 7,
      joinUrl: "https://schmeide.app/set-password?invite=sample-business",
    },
  }),

  appInvitation: defineEmail({
    group: "getting_in",
    name: "Invitation to use an app",
    delivery: { kind: "always", reason: "requested" },
    content: ({
      invitedBy,
      businessName,
      appName,
      appUrl,
    }: {
      readonly invitedBy: string;
      readonly businessName: string;
      readonly appName: string;
      readonly appUrl: string;
    }) => ({
      subject: `You are invited to use ${appName}`,
      body: [
        `${invitedBy} from ${businessName} invited you to use ${appName}. Open the link below to sign in and get started.`,
      ],
      action: { label: `Open ${appName}`, url: appUrl },
      note: "If you were not expecting this invitation, you can ignore this email.",
    }),
    sample: {
      invitedBy: "Ada Lovelace",
      businessName: "Ada's bakery",
      appName: "Order book",
      appUrl: "https://order-book.adasbakery.com/join",
    },
  }),

  // Building
  appReady: defineEmail({
    group: "building",
    name: "Your app is ready",
    delivery: { kind: "optional", defaultEnabled: true },
    content: ({
      appName,
      businessName,
      appUrl,
    }: {
      readonly appName: string;
      readonly businessName: string;
      readonly appUrl: string;
    }) => ({
      subject: `${appName} is ready`,
      body: [
        `The first build of ${appName} for ${businessName} finished, and your app is live. Open it to try it out, or request a change whenever you want to adjust something.`,
      ],
      action: { label: "Open your app", url: appUrl },
    }),
    sample: {
      appName: "Order book",
      businessName: "Ada's bakery",
      appUrl: "https://schmeide.app/projects/7",
    },
  }),

  buildFailed: defineEmail({
    group: "building",
    name: "A build failed",
    delivery: { kind: "optional", defaultEnabled: true },
    content: ({
      appName,
      reason,
      projectUrl,
    }: {
      readonly appName: string;
      readonly reason: string;
      readonly projectUrl: string;
    }) => ({
      subject: `The build for ${appName} failed`,
      body: [
        `The latest build for ${appName} did not finish.`,
        `What went wrong: ${reason}`,
        `Your live app was not touched. Open ${appName} to see what happened and try the change again.`,
      ],
      action: { label: "See what went wrong", url: projectUrl },
    }),
    sample: {
      appName: "Order book",
      reason: "The invoice summary check did not match the spec.",
      projectUrl: "https://schmeide.app/projects/7/changes",
    },
  }),

  changeFinished: defineEmail({
    group: "building",
    name: "A change is finished",
    delivery: { kind: "optional", defaultEnabled: false },
    content: ({
      appName,
      requestSummary,
      projectUrl,
    }: {
      readonly appName: string;
      readonly requestSummary: string;
      readonly projectUrl: string;
    }) => ({
      subject: `Your change to ${appName} is finished`,
      body: [
        `Your change to ${appName} is built and ready for you to look at: "${requestSummary}".`,
        "It is in the version being worked on. Your customers will see it once you put this version live.",
      ],
      action: { label: "Review the change", url: projectUrl },
    }),
    sample: {
      appName: "Order book",
      requestSummary: "Add a due date to each invoice",
      projectUrl: "https://schmeide.app/projects/7",
    },
  }),

  checkWaiting: defineEmail({
    group: "building",
    name: "A Check is waiting",
    delivery: { kind: "optional", defaultEnabled: true },
    content: ({
      appName,
      checkSummary,
      checkUrl,
    }: {
      readonly appName: string;
      readonly checkSummary: string;
      readonly checkUrl: string;
    }) => ({
      subject: `A Check is waiting for ${appName}`,
      body: [
        `Schmeide paused on ${appName} and needs your answer before it continues.`,
        `What to check: ${checkSummary}`,
      ],
      action: { label: "Review the Check", url: checkUrl },
    }),
    sample: {
      appName: "Order book",
      checkSummary: "Confirm whether canceled orders should still appear on the weekly total.",
      checkUrl: "https://schmeide.app/projects/7",
    },
  }),

  // Money
  receipt: defineEmail({
    group: "money",
    name: "Receipt",
    delivery: { kind: "always", reason: "billing" },
    content: ({
      businessName,
      amount,
      date,
      invoiceNumber,
      period,
      billingUrl,
    }: {
      readonly businessName: string;
      readonly amount: string;
      readonly date: string;
      readonly invoiceNumber: string;
      readonly period: string;
      readonly billingUrl: string;
    }) => ({
      subject: `Receipt for ${businessName} (${amount})`,
      body: [`Thank you. We received your payment for ${businessName}.`],
      details: [
        { label: "Amount paid", value: amount },
        { label: "Date", value: date },
        { label: "Invoice", value: invoiceNumber },
        { label: "Period", value: period },
      ],
      action: { label: "View billing", url: billingUrl },
    }),
    sample: {
      businessName: "Ada's bakery",
      amount: "$49.00",
      date: "April 1, 2026",
      invoiceNumber: "SCH-2026-0412",
      period: "April 1 to April 30, 2026",
      billingUrl: "https://schmeide.app/billing",
    },
  }),

  usage50: defineEmail({
    group: "money",
    name: "Usage at 50%",
    delivery: { kind: "optional", defaultEnabled: true },
    content: ({
      businessName,
      resetDate,
      usageUrl,
    }: {
      readonly businessName: string;
      readonly resetDate: string;
      readonly usageUrl: string;
    }) => ({
      subject: `${businessName} has used 50% of its monthly building allowance`,
      body: [
        `${businessName} has used half of its included building allowance for this billing period. Your allowance resets on ${resetDate}.`,
        "Nothing changes right now. You can see which apps used the allowance on your Usage page.",
      ],
      action: { label: "View usage", url: usageUrl },
    }),
    sample: {
      businessName: "Ada's bakery",
      resetDate: "May 1, 2026",
      usageUrl: "https://schmeide.app/usage",
    },
  }),

  usage80: defineEmail({
    group: "money",
    name: "Usage at 80%",
    delivery: { kind: "optional", defaultEnabled: true },
    content: ({
      businessName,
      resetDate,
      usageUrl,
    }: {
      readonly businessName: string;
      readonly resetDate: string;
      readonly usageUrl: string;
    }) => ({
      subject: `${businessName} has used 80% of its monthly building allowance`,
      body: [
        `${businessName} has used 80% of its included building allowance for this billing period. Your allowance resets on ${resetDate}.`,
        "Building beyond the allowance is added to the next invoice at cost.",
      ],
      action: { label: "View usage", url: usageUrl },
    }),
    sample: {
      businessName: "Ada's bakery",
      resetDate: "May 1, 2026",
      usageUrl: "https://schmeide.app/usage",
    },
  }),

  usage100: defineEmail({
    group: "money",
    name: "Usage at 100%",
    delivery: { kind: "always", reason: "billing" },
    content: ({
      businessName,
      resetDate,
      usageUrl,
    }: {
      readonly businessName: string;
      readonly resetDate: string;
      readonly usageUrl: string;
    }) => ({
      subject: `${businessName} has reached 100% of its monthly building allowance`,
      body: [
        `${businessName} has used all of its included building allowance for this billing period. Your allowance resets on ${resetDate}.`,
        "Your live apps keep running as usual. Building beyond the allowance is added to the next invoice at cost.",
      ],
      action: { label: "View usage", url: usageUrl },
    }),
    sample: {
      businessName: "Ada's bakery",
      resetDate: "May 1, 2026",
      usageUrl: "https://schmeide.app/usage",
    },
  }),

  paymentFailed: defineEmail({
    group: "money",
    name: "Payment failed",
    delivery: { kind: "always", reason: "billing" },
    content: ({
      businessName,
      amount,
      retryDate,
      billingUrl,
    }: {
      readonly businessName: string;
      readonly amount: string;
      readonly retryDate: string;
      readonly billingUrl: string;
    }) => ({
      subject: `Payment failed for ${businessName}`,
      body: [
        `Your payment of ${amount} for ${businessName} did not go through.`,
        `Your live apps are still running. Update your payment method before ${retryDate} so your apps stay online.`,
      ],
      action: { label: "Update payment method", url: billingUrl },
    }),
    sample: {
      businessName: "Ada's bakery",
      amount: "$49.00",
      retryDate: "April 8, 2026",
      billingUrl: "https://schmeide.app/billing",
    },
  }),

  appsGoingOffline: defineEmail({
    group: "money",
    name: "Apps going offline on a date",
    delivery: { kind: "always", reason: "billing" },
    content: ({
      businessName,
      offlineDate,
      billingUrl,
    }: {
      readonly businessName: string;
      readonly offlineDate: string;
      readonly billingUrl: string;
    }) => ({
      subject: `Apps for ${businessName} go offline on ${offlineDate}`,
      body: [
        `Because billing for ${businessName} is overdue, its apps will go offline on ${offlineDate}.`,
        "While an app is offline, anyone who opens its address sees an error page instead of your app. Everything stored in your apps is kept, and updating your payment method keeps them online.",
      ],
      action: { label: "Update payment method", url: billingUrl },
    }),
    sample: {
      businessName: "Ada's bakery",
      offlineDate: "April 15, 2026",
      billingUrl: "https://schmeide.app/billing",
    },
  }),

  informationToBeDeleted: defineEmail({
    group: "money",
    name: "Information to be deleted on a date",
    delivery: { kind: "always", reason: "billing" },
    content: ({
      businessName,
      deleteDate,
      billingUrl,
    }: {
      readonly businessName: string;
      readonly deleteDate: string;
      readonly billingUrl: string;
    }) => ({
      subject: `Information for ${businessName} will be deleted on ${deleteDate}`,
      body: [
        `The apps and stored information for ${businessName} are scheduled to be permanently deleted on ${deleteDate}.`,
        `Once deleted, your apps, specs, and customer information cannot be recovered. Restart your plan or update billing before ${deleteDate} to keep everything.`,
      ],
      action: { label: "Review billing", url: billingUrl },
    }),
    sample: {
      businessName: "Ada's bakery",
      deleteDate: "May 15, 2026",
      billingUrl: "https://schmeide.app/billing",
    },
  }),

  planCanceled: defineEmail({
    group: "money",
    name: "Plan canceled",
    delivery: { kind: "always", reason: "billing" },
    content: ({
      businessName,
      endDate,
      billingUrl,
    }: {
      readonly businessName: string;
      readonly endDate: string;
      readonly billingUrl: string;
    }) => ({
      subject: `Plan canceled for ${businessName}`,
      body: [
        `The plan for ${businessName} has been canceled. Your apps will stay online until ${endDate}, and you will not be billed again.`,
        `After ${endDate}, your apps will go offline while your information is held for a grace period. You can restart your plan at any time from Billing.`,
      ],
      action: { label: "Open billing", url: billingUrl },
    }),
    sample: {
      businessName: "Ada's bakery",
      endDate: "April 30, 2026",
      billingUrl: "https://schmeide.app/billing",
    },
  }),

  // Domains
  domainManagerSteps: defineEmail({
    group: "domains",
    name: "Steps for the person who manages the domain",
    delivery: { kind: "always", reason: "requested" },
    content: ({
      requestedBy,
      businessName,
      domain,
      recordType,
      recordHost,
      recordValue,
      stepsUrl,
    }: {
      readonly requestedBy: string;
      readonly businessName: string;
      readonly domain: string;
      readonly recordType: string;
      readonly recordHost: string;
      readonly recordValue: string;
      readonly stepsUrl: string;
    }) => ({
      subject: `Domain setup steps for ${domain}`,
      body: [
        `${requestedBy} from ${businessName} asked us to send you the settings needed to connect ${domain} to their app on Schmeide.`,
        `Sign in to where ${domain} is managed and add this record:`,
      ],
      details: [
        { label: "Domain", value: domain },
        { label: "Type", value: recordType },
        { label: "Host", value: recordHost },
        { label: "Value", value: recordValue },
      ],
      action: { label: "View full setup steps", url: stepsUrl },
      note: "Changes to a domain can take a few hours to take effect. Once the record is in place, Schmeide finishes connecting the domain automatically.",
    }),
    sample: {
      requestedBy: "Ada Lovelace",
      businessName: "Ada's bakery",
      domain: "orders.adasbakery.com",
      recordType: "CNAME",
      recordHost: "orders",
      recordValue: "apps.schmeide.app",
      stepsUrl: "https://schmeide.app/help",
    },
  }),

  domainConnected: defineEmail({
    group: "domains",
    name: "Connected",
    delivery: { kind: "optional", defaultEnabled: true },
    content: ({
      appName,
      domain,
      appUrl,
    }: {
      readonly appName: string;
      readonly domain: string;
      readonly appUrl: string;
    }) => ({
      subject: `${domain} is connected to ${appName}`,
      body: [
        `${domain} is now connected and secured for ${appName}. Anyone who visits ${domain} goes straight to your live app.`,
      ],
      action: { label: "Open your app", url: appUrl },
    }),
    sample: {
      appName: "Order book",
      domain: "orders.adasbakery.com",
      appUrl: "https://orders.adasbakery.com",
    },
  }),

  domainNeedsAttention: defineEmail({
    group: "domains",
    name: "Needs attention",
    delivery: { kind: "always", reason: "domain" },
    content: ({
      appName,
      domain,
      issue,
      settingsUrl,
    }: {
      readonly appName: string;
      readonly domain: string;
      readonly issue: string;
      readonly settingsUrl: string;
    }) => ({
      subject: `${domain} needs attention`,
      body: [
        `Schmeide found a problem with ${domain} for ${appName}: ${issue}`,
        `Until this is fixed, visitors may not be able to reach ${appName} at ${domain}. Open Settings to see what to update.`,
      ],
      action: { label: "Check domain settings", url: settingsUrl },
    }),
    sample: {
      appName: "Order book",
      domain: "orders.adasbakery.com",
      issue: "The domain record no longer points to Schmeide.",
      settingsUrl: "https://schmeide.app/projects/7/settings",
    },
  }),

  domainConfirmOwnership: defineEmail({
    group: "domains",
    name: "Confirm you own it",
    delivery: { kind: "always", reason: "domain" },
    content: ({
      appName,
      domain,
      settingsUrl,
    }: {
      readonly appName: string;
      readonly domain: string;
      readonly settingsUrl: string;
    }) => ({
      subject: `Confirm you own ${domain}`,
      body: [
        `Before Schmeide can connect ${domain} to ${appName}, we need to confirm that you control the domain.`,
        "Open Settings to see the confirmation record to add where your domain is managed.",
      ],
      action: { label: "Confirm your domain", url: settingsUrl },
    }),
    sample: {
      appName: "Order book",
      domain: "orders.adasbakery.com",
      settingsUrl: "https://schmeide.app/projects/7/settings",
    },
  }),

  domainRenewalComing: defineEmail({
    group: "domains",
    name: "Renewal coming",
    delivery: { kind: "always", reason: "billing" },
    content: ({
      domain,
      renewalDate,
      amount,
      settingsUrl,
    }: {
      readonly domain: string;
      readonly renewalDate: string;
      readonly amount: string;
      readonly settingsUrl: string;
    }) => ({
      subject: `${domain} renews on ${renewalDate}`,
      body: [
        `Your domain ${domain} is set to renew automatically on ${renewalDate} for ${amount}, using the payment method on file.`,
        `If you want to keep ${domain}, you do not need to do anything. To stop renewal, open your domain settings before ${renewalDate}.`,
      ],
      action: { label: "Manage domain", url: settingsUrl },
    }),
    sample: {
      domain: "adasbakery.com",
      renewalDate: "May 20, 2026",
      amount: "$18.00",
      settingsUrl: "https://schmeide.app/projects/7/settings",
    },
  }),

  // Account
  emailChanged: defineEmail({
    group: "account",
    name: "Email changed",
    delivery: { kind: "always", reason: "security" },
    content: ({
      oldEmail,
      newEmail,
      accountUrl,
    }: {
      readonly oldEmail: string;
      readonly newEmail: string;
      readonly accountUrl: string;
    }) => ({
      subject: "Your Schmeide email address was changed",
      body: [
        `The email address on your Schmeide account changed from ${oldEmail} to ${newEmail}.`,
        `From now on, sign in with ${newEmail}. If you did not make this change, open your account right away or get in touch with us.`,
      ],
      action: { label: "Open your account", url: accountUrl },
    }),
    sample: {
      oldEmail: "ada@old-bakery.example",
      newEmail: "ada@adasbakery.com",
      accountUrl: "https://schmeide.app/account",
    },
  }),

  termsUpdated: defineEmail({
    group: "account",
    name: "Terms updated",
    delivery: { kind: "always", reason: "legal" },
    content: ({
      effectiveDate,
      summary,
      termsUrl,
    }: {
      readonly effectiveDate: string;
      readonly summary: string;
      readonly termsUrl: string;
    }) => ({
      subject: `Schmeide's terms are changing on ${effectiveDate}`,
      body: [
        `We updated Schmeide's terms. The new terms take effect on ${effectiveDate}.`,
        `What changed: ${summary}`,
      ],
      action: { label: "Read the updated terms", url: termsUrl },
    }),
    sample: {
      effectiveDate: "June 1, 2026",
      summary: "Clarified how long app information is kept after a plan is canceled.",
      termsUrl: "https://schmeide.app/terms",
    },
  }),

  accountDeleted: defineEmail({
    group: "account",
    name: "Account deleted",
    delivery: { kind: "always", reason: "security" },
    content: ({ email, helpUrl }: { readonly email: string; readonly helpUrl: string }) => ({
      subject: "Your Schmeide account has been deleted",
      body: [
        `Your Schmeide account (${email}) has been deleted. Your name, email address, and sign-in methods have been removed, and you have been signed out everywhere.`,
        "If you did not delete your account, get in touch with us right away.",
      ],
      action: { label: "Get in touch", url: helpUrl },
    }),
    sample: {
      email: "ada@adasbakery.com",
      helpUrl: "https://schmeide.app/help",
    },
  }),

  securityIncident: defineEmail({
    group: "account",
    name: "Security notice",
    delivery: { kind: "always", reason: "security" },
    content: ({
      businessName,
      incidentTitle,
      summary,
      affectedApps,
      dataAffected,
      actionsTaken,
      ownerGuidance,
      appsUrl,
    }: {
      readonly businessName: string;
      readonly incidentTitle: string;
      readonly summary: string;
      readonly affectedApps: string;
      readonly dataAffected: string;
      readonly actionsTaken: string;
      readonly ownerGuidance: string;
      readonly appsUrl: string;
    }) => ({
      subject: `Security notice for ${businessName}: ${incidentTitle}`,
      body: [
        `We are writing about a security incident that touched one or more apps for ${businessName}.`,
        `What happened: ${summary}`,
        `What Schmeide did: ${actionsTaken}`,
        `What you may need to do: ${ownerGuidance}`,
      ],
      details: [
        { label: "Affected apps", value: affectedApps },
        { label: "Information involved", value: dataAffected },
      ],
      action: { label: "Open your apps", url: appsUrl },
      note: "If you have questions or need help deciding whether to inform your own customers, reach out to us on the Help page.",
    }),
    sample: {
      businessName: "Ada's bakery",
      incidentTitle: "Unintended file download window",
      summary:
        "A software library used by your app allowed certain uploaded receipts to be fetched without signing in between April 2 and April 3.",
      affectedApps: "Order book (keeps: customer names, delivery addresses, order history)",
      dataAffected: "Uploaded receipt files and order details kept by the affected apps.",
      actionsTaken:
        "We updated the affected library across all running apps and closed the download path.",
      ownerGuidance:
        "Review the records kept in your affected apps and decide whether you need to tell your own customers or your local privacy authority.",
      appsUrl: "https://schmeide.app/",
    },
  }),

  appTakenOffline: defineEmail({
    group: "account",
    name: "App taken offline",
    delivery: { kind: "always", reason: "legal" },
    content: ({
      appName,
      businessName,
      reasonLabel,
      explanation,
      whatYouCanDo,
      appUrl,
    }: {
      readonly appName: string;
      readonly businessName: string;
      readonly reasonLabel: string;
      readonly explanation: string;
      readonly whatYouCanDo: string;
      readonly appUrl: string;
    }) => ({
      subject: `${appName} was taken offline`,
      body: [
        `Schmeide took ${appName} for ${businessName} offline after reviewing a report.`,
        `What we found: ${explanation}`,
        `What you can do: ${whatYouCanDo}`,
      ],
      details: [
        { label: "App", value: appName },
        { label: "Reason", value: reasonLabel },
      ],
      action: { label: "Review and appeal", url: appUrl },
      note: "Your app's saved information has not been deleted. You cannot put the app back online or change it until Schmeide restores it.",
    }),
    sample: {
      appName: "Order book",
      businessName: "Ada's bakery",
      reasonLabel: "Copies someone else's work",
      explanation:
        "The storefront page uses product photos copied from another bakery's catalog without permission.",
      whatYouCanDo:
        "Open your app's home page to send an appeal if you believe this was a mistake or if you have permission to use the material.",
      appUrl: "https://schmeide.app/projects/7",
    },
  }),

  appealOutcome: defineEmail({
    group: "account",
    name: "Appeal decision",
    delivery: { kind: "always", reason: "legal" },
    content: ({
      appName,
      decisionLabel,
      outcome,
      appUrl,
    }: {
      readonly appName: string;
      readonly decisionLabel: string;
      readonly outcome: string;
      readonly appUrl: string;
    }) => ({
      subject: `Update on your appeal for ${appName}`,
      body: [
        `We reviewed your appeal for ${appName}.`,
        `Decision: ${decisionLabel}`,
        `Details: ${outcome}`,
      ],
      action: { label: "Open your app", url: appUrl },
    }),
    sample: {
      appName: "Order book",
      decisionLabel: "Restored",
      outcome:
        "You provided proof that you own the photos. Your app has been restored with all of its saved information intact.",
      appUrl: "https://schmeide.app/projects/7",
    },
  }),

  businessRepeatWarning: defineEmail({
    group: "account",
    name: "Repeat policy warning",
    delivery: { kind: "always", reason: "legal" },
    content: ({
      businessName,
      upheldCount,
      suspensionThreshold,
      helpUrl,
    }: {
      readonly businessName: string;
      readonly upheldCount: number;
      readonly suspensionThreshold: number;
      readonly helpUrl: string;
    }) => ({
      subject: `Warning for ${businessName}: repeated policy notices`,
      body: [
        `${businessName} now has ${upheldCount} upheld policy notices or refused requests on Schmeide.`,
        `If ${businessName} reaches ${suspensionThreshold}, we will suspend the business so no new apps or changes can be built.`,
      ],
      action: { label: "Open Help", url: helpUrl },
      note: "Review Schmeide's acceptable use rules before building further apps or changes.",
    }),
    sample: {
      businessName: "Ada's bakery",
      upheldCount: 2,
      suspensionThreshold: 3,
      helpUrl: "https://schmeide.app/help",
    },
  }),

  businessSuspendedForReports: defineEmail({
    group: "account",
    name: "Business suspended for repeated violations",
    delivery: { kind: "always", reason: "legal" },
    content: ({
      businessName,
      upheldCount,
      helpUrl,
    }: {
      readonly businessName: string;
      readonly upheldCount: number;
      readonly helpUrl: string;
    }) => ({
      subject: `${businessName} has been suspended`,
      body: [
        `${businessName} has been suspended after ${upheldCount} upheld policy notices or refused requests on Schmeide.`,
        "While suspended, members cannot open the business or build changes. Reach out through Help if you believe this was a mistake.",
      ],
      action: { label: "Open Help", url: helpUrl },
    }),
    sample: {
      businessName: "Ada's bakery",
      upheldCount: 3,
      helpUrl: "https://schmeide.app/help",
    },
  }),

  reportDecision: defineEmail({
    group: "account",
    name: "Decision on your report",
    delivery: { kind: "always", reason: "legal" },
    content: ({
      appAddress,
      decision,
      reportUrl,
    }: {
      readonly appAddress: string;
      readonly decision: string;
      readonly reportUrl: string;
    }) => ({
      subject: `Update on your report about ${appAddress}`,
      body: [
        `Thank you for reporting ${appAddress}. We have finished reviewing your report.`,
        `Decision: ${decision}`,
      ],
      action: { label: "Read about reporting", url: reportUrl },
      note: "For privacy reasons, we do not share details about the person or business behind an app.",
    }),
    sample: {
      appAddress: "https://example-shop.apps.schmeide.app",
      decision: "We upheld the report and took the app offline.",
      reportUrl: "https://schmeide.app/report",
    },
  }),

  businessClosing: defineEmail({
    group: "account",
    name: "Business scheduled to close",
    delivery: { kind: "always", reason: "security" },
    content: ({
      businessName,
      offlineDate,
      deleteDate,
      businessUrl,
    }: {
      readonly businessName: string;
      readonly offlineDate: string;
      readonly deleteDate: string;
      readonly businessUrl: string;
    }) => ({
      subject: `${businessName} is scheduled to close`,
      body: [
        `An owner asked to close ${businessName} on Schmeide.`,
        `Your apps will stay online until ${offlineDate}, then go offline. Everything the business owns—its apps, code, uploaded files, and saved information—will be permanently deleted on ${deleteDate}.`,
        `Download a copy of your apps and saved information before ${deleteDate}. You can undo this and keep ${businessName} open from your Business page at any time before ${deleteDate}.`,
      ],
      details: [
        { label: "Business", value: businessName },
        { label: "Apps go offline", value: offlineDate },
        { label: "Permanent deletion", value: deleteDate },
      ],
      action: { label: "Open business settings", url: businessUrl },
      note: "If you did not ask to close this business, open your Business page right away to undo it.",
    }),
    sample: {
      businessName: "Ada's bakery",
      offlineDate: "May 1, 2026",
      deleteDate: "May 31, 2026",
      businessUrl: "https://schmeide.app/business",
    },
  }),

  businessReopened: defineEmail({
    group: "account",
    name: "Business closure canceled",
    delivery: { kind: "always", reason: "security" },
    content: ({
      businessName,
      businessUrl,
    }: {
      readonly businessName: string;
      readonly businessUrl: string;
    }) => ({
      subject: `${businessName} is staying open`,
      body: [
        `The scheduled closure of ${businessName} has been canceled.`,
        "Your apps and saved information will stay active and nothing will be deleted.",
      ],
      action: { label: "Open business settings", url: businessUrl },
    }),
    sample: {
      businessName: "Ada's bakery",
      businessUrl: "https://schmeide.app/business",
    },
  }),

  businessClosed: defineEmail({
    group: "account",
    name: "Business closed and deleted",
    delivery: { kind: "always", reason: "security" },
    content: ({
      businessName,
      helpUrl,
    }: {
      readonly businessName: string;
      readonly helpUrl: string;
    }) => ({
      subject: `${businessName} has been closed and deleted`,
      body: [
        `${businessName} and everything it owned on Schmeide—its apps, saved information, uploaded files, and team invitations—have been permanently deleted.`,
        "Your personal Schmeide account is still open. If you did not expect this, get in touch with us right away.",
      ],
      action: { label: "Get in touch", url: helpUrl },
    }),
    sample: {
      businessName: "Ada's bakery",
      helpUrl: "https://schmeide.app/help",
    },
  }),

  appInactiveWarning: defineEmail({
    group: "account",
    name: "App inactive warning",
    delivery: { kind: "always", reason: "billing" },
    content: ({
      appName,
      businessName,
      offlineDate,
      appUrl,
    }: {
      readonly appName: string;
      readonly businessName: string;
      readonly offlineDate: string;
      readonly appUrl: string;
    }) => ({
      subject: `${appName} will go offline on ${offlineDate}`,
      body: [
        `${appName} for ${businessName} has not been used for several months, so it is scheduled to go offline on ${offlineDate}.`,
        `Visit your app or make a change before ${offlineDate} to keep it online. Everything stored in your app stays safe even if it goes offline.`,
      ],
      details: [
        { label: "App", value: appName },
        { label: "Business", value: businessName },
        { label: "Goes offline", value: offlineDate },
      ],
      action: { label: "Open your app", url: appUrl },
    }),
    sample: {
      appName: "Order book",
      businessName: "Ada's bakery",
      offlineDate: "June 1, 2026",
      appUrl: "https://schmeide.app/projects/7",
    },
  }),

  appOfflineForInactivity: defineEmail({
    group: "account",
    name: "App taken offline for inactivity",
    delivery: { kind: "always", reason: "billing" },
    content: ({
      appName,
      businessName,
      offlineDate,
      deleteDate,
      appUrl,
    }: {
      readonly appName: string;
      readonly businessName: string;
      readonly offlineDate: string;
      readonly deleteDate: string;
      readonly appUrl: string;
    }) => ({
      subject: `${appName} was taken offline for inactivity`,
      body: [
        `${appName} for ${businessName} went offline on ${offlineDate} because it had not been used.`,
        `Your app and its saved information are still kept. Open your app's home page and choose "Bring it back" before ${deleteDate} to put it back online.`,
      ],
      details: [
        { label: "App", value: appName },
        { label: "Offline since", value: offlineDate },
        { label: "Scheduled deletion", value: deleteDate },
      ],
      action: { label: "Bring your app back", url: appUrl },
    }),
    sample: {
      appName: "Order book",
      businessName: "Ada's bakery",
      offlineDate: "June 1, 2026",
      deleteDate: "August 30, 2026",
      appUrl: "https://schmeide.app/projects/7",
    },
  }),

  appDeletionWarning: defineEmail({
    group: "account",
    name: "App scheduled for deletion",
    delivery: { kind: "always", reason: "billing" },
    content: ({
      appName,
      businessName,
      deleteDate,
      appUrl,
    }: {
      readonly appName: string;
      readonly businessName: string;
      readonly deleteDate: string;
      readonly appUrl: string;
    }) => ({
      subject: `${appName} will be permanently deleted on ${deleteDate}`,
      body: [
        `${appName} for ${businessName} has been offline and is scheduled to be permanently deleted on ${deleteDate}.`,
        `Once deleted, your app, its settings, and its saved information cannot be recovered. Open your app before ${deleteDate} to download a copy of your information or bring it back online.`,
      ],
      details: [
        { label: "App", value: appName },
        { label: "Business", value: businessName },
        { label: "Permanent deletion", value: deleteDate },
      ],
      action: { label: "Open your app", url: appUrl },
    }),
    sample: {
      appName: "Order book",
      businessName: "Ada's bakery",
      deleteDate: "August 30, 2026",
      appUrl: "https://schmeide.app/projects/7",
    },
  }),
} as const;

export type EmailId = keyof typeof emailTemplates;

export type EmailParams<K extends EmailId> = (typeof emailTemplates)[K]["sample"];
