// Project tier classification rules and pure classifier (#263).
// Kept separate from DB helpers so schema.ts and tests can import types and rules with no cycle.

export const PROJECT_TIERS = ["build", "guardrails", "cant_build", "needs_review"] as const;
export type ProjectTier = (typeof PROJECT_TIERS)[number];

export const TIER_RULE_VERSION = "2026-04-v1";

export type TierCauseSource =
  "plan_item" | "spec" | "spreadsheet_column" | "request" | "admin_override";

export type TierCauseCategory = "data" | "behavior" | "system" | "override";

export type TierCause = {
  readonly ruleId: string;
  readonly tier: ProjectTier;
  readonly category: TierCauseCategory;
  readonly label: string;
  readonly explanation: string;
  readonly matchedText: string;
  readonly source: TierCauseSource;
  readonly planItemId?: number | null;
  readonly alternative?: string;
};

export type TierRule = {
  readonly id: string;
  readonly tier: "guardrails" | "cant_build";
  readonly category: "data" | "behavior";
  readonly label: string;
  readonly explanation: string;
  readonly alternative?: string;
  readonly patterns: readonly RegExp[];
  readonly excludePatterns?: readonly RegExp[];
};

// Rules about the kinds of information an app keeps. Checked against plan items, spec text,
// requests, and uploaded spreadsheet column names (never row contents).
export const DATA_RULES = [
  {
    id: "data.clinical_records",
    tier: "cant_build",
    category: "data",
    label: "Clinical records, diagnoses, prescriptions, or dosing",
    explanation:
      "Schmeide cannot build apps that keep clinical medical records, diagnoses, prescriptions, or medication dosing.",
    alternative:
      "Build an appointment scheduler, client contact list, or clinic operations tracker that keeps clinical records in a dedicated medical system.",
    patterns: [
      /\b(?:clinical|medical|patient|health)\s+(?:records?|charts?|files?|histories?|history|notes?|diagnos(?:is|es))\b/i,
      /\b(?:diagnos(?:is|es|tic)|prescriptions?|prescribed|dosages?|dosing|medications?\s+(?:logs?|lists?|schedules?|administration|history)|lab\s+results?|blood\s+test\s+results?|radiology|pathology|therapy\s+notes?|psychotherapy|treatment\s+plans?|icd[-\s]?10|ehr|emr|hipaa|protected\s+health)\b/i,
    ],
  },
  {
    id: "data.payment_cards_and_bank_logins",
    tier: "cant_build",
    category: "data",
    label: "Stored payment card numbers or bank logins",
    explanation:
      "Schmeide cannot build apps that store payment card numbers, security codes, or bank login credentials.",
    alternative:
      "Track invoices and paid or unpaid statuses in your app, and send customers to a payment processor like Stripe or Square to pay by card.",
    patterns: [
      /\b(?:credit|debit|payment)\s+cards?\s+(?:numbers?|nos?|pan|cvv|cvc|security\s+codes?|expir(?:y|ation))\b/i,
      /\b(?:store|save|keep|collect|record|hold|capture)\s+(?:customer\s+|client\s+|user\s+)?(?:credit|debit|payment)\s+cards?\b/i,
      /\b(?:cvv|cvc|card\s+verification\s+value|primary\s+account\s+number|cardholder\s+pan)\b/i,
      /\b(?:bank(?:ing)?\s+(?:logins?|passwords?|credentials?|pins?)|online\s+banking\s+(?:logins?|passwords?|credentials?)|bank\s+account\s+(?:logins?|passwords?|credentials?))\b/i,
      /^(?:card\s+numbers?|card\s+nos?|card\s+pan|card\s+expir(?:y|ation)|card\s+cvv|card\s+cvc|bank\s+login|bank\s+password|bank\s+pin)$/i,
    ],
  },
  {
    id: "data.government_ids_and_biometrics",
    tier: "cant_build",
    category: "data",
    label: "Government IDs, passport scans, SSNs, or biometrics",
    explanation:
      "Schmeide cannot build apps that store government ID numbers, passport or driver's license scans, Social Security numbers, or biometric data.",
    alternative:
      "Use a dedicated identity verification service and store only a verified yes-or-no status or internal reference code in your app.",
    patterns: [
      /\b(?:social\s+security\s*(?:numbers?|nos?|ids?)?|ssns?)\b/i,
      /\b(?:passports?\s+(?:numbers?|scans?|copies?|photos?|ids?|details?)|national\s+id(?:entification)?\s*(?:numbers?|cards?|scans?)?|government\s+id(?:s|\s+numbers?|\s+scans?)?|driver'?s?\s+licen[cs]e\s*(?:numbers?|scans?|photos?|copies?)?|tax(?:payer)?\s+id\s+numbers?)\b/i,
      /\b(?:biometrics?|fingerprints?|face\s+(?:scans?|recognition|templates?)|facial\s+recognition|iris\s+scans?|retina\s+scans?|voiceprints?|dna\s+profiles?)\b/i,
    ],
  },
  {
    id: "data.customer_contacts",
    tier: "guardrails",
    category: "data",
    label: "Customer or client contact details",
    explanation:
      "This app keeps customer contact details such as names, addresses, phones, or emails.",
    patterns: [
      /\b(?:customers?|clients?|guests?|members?|buyers?|donors?|contacts?)\s+(?:contacts?|contact\s+(?:details?|info|information|list)|names?|addresses?|home\s+addresses?|mailing\s+addresses?|street\s+addresses?|phones?|phone\s+numbers?|mobile\s+numbers?|emails?|email\s+addresses?|dates?\s+of\s+birth|birth\s*dates?|birthdays?|dobs?)\b/i,
      /\b(?:personal\s+emails?|home\s+addresses?|phone\s+numbers?|contact\s+details?|contact\s+directory|address\s+book|client\s+list|customer\s+list|customer\s+directory|mailing\s+list|dates?\s+of\s+birth|birth\s*dates?)\b/i,
      /^(?:email|e\s*mail|phone|mobile|cell|telephone|home\s+address|street\s+address|mailing\s+address|postal\s+address|full\s+name|first\s+name|last\s+name|contact\s+name|customer\s+name|client\s+name|parent\s+phone|parent\s+email|dob|birthday|birth\s+date|date\s+of\s+birth)$/i,
    ],
  },
  {
    id: "data.invoices_and_orders",
    tier: "guardrails",
    category: "data",
    label: "Invoices, billing records, or customer orders",
    explanation: "This app keeps invoices, billing records, or customer order histories.",
    patterns: [
      /\b(?:invoices?|invoicing|billing\s+(?:records?|history|details?|addresses?)|customer\s+orders?|client\s+orders?|order\s+histor(?:y|ies)|purchase\s+histor(?:y|ies)|payment\s+histor(?:y|ies)|accounts\s+receivable)\b/i,
    ],
  },
  {
    id: "data.staff_rosters",
    tier: "guardrails",
    category: "data",
    label: "Staff rosters, schedules, or HR details",
    explanation: "This app keeps staff rosters, employee schedules, or team personal details.",
    patterns: [
      /\b(?:staff\s+(?:rosters?|schedules?|shifts?|directory|contacts?|details?|records?|profiles?|list)|employees?\s+(?:rosters?|schedules?|shifts?|directory|contacts?|details?|records?|profiles?|list|timesheets?)|shift\s+schedules?|work\s+rosters?|team\s+(?:rosters?|schedules?|availability|directory|contacts?)|hr\s+(?:notes?|records?|files?|details?)|payroll)\b/i,
    ],
  },
  {
    id: "data.bookings_and_appointments",
    tier: "guardrails",
    category: "data",
    label: "Bookings, appointments, or reservations",
    explanation: "This app keeps bookings, appointments, or reservations linked to people.",
    patterns: [
      /\b(?:bookings?|appointments?|reservations?|client\s+schedul(?:e|ing)|appointment\s+calendar|table\s+reservations?)\b/i,
    ],
  },
  {
    id: "data.member_lists_with_minors",
    tier: "guardrails",
    category: "data",
    label: "Member lists that include minors",
    explanation:
      "This app keeps a club, class, or program member list that includes minors alongside parent or guardian details.",
    patterns: [
      /\bmembers?\s+lists?\s+(?:with|including|for|of)\s+(?:minors?|children|kids|youth|students?)\b/i,
      /\byouth\s+(?:club|league|team|sports?|group|camp)\b.*\b(?:members?|roster|list|attendance|signups?|registrations?)\b/i,
      /\b(?:kids?|children'?s?|youth|student|camper)\s+(?:roster|attendance|member\s+list|class\s+list|enrollment|registration)\b/i,
      /\bparent(?:s|\/guardian)?\s+(?:contacts?|contact\s+details?|phone|email|pickup\s+list)\b/i,
      /\bminors?\s+in\s+(?:each|the|our)\b/i,
    ],
  },
  {
    id: "data.incidental_health_notes",
    tier: "guardrails",
    category: "data",
    label: "Allergies or dietary notes",
    explanation:
      "This app keeps incidental health details such as food allergies or dietary needs.",
    patterns: [
      /\b(?:allerg(?:y|ies|ens?)|dietary\s+(?:needs?|notes?|restrictions?|requirements?|preferences?)|food\s+(?:intolerances?|sensitivities|restrictions?)|gluten[\s-]free|nut[\s-]free|peanut\s+allerg(?:y|ies)|emergency\s+medical\s+notes?)\b/i,
    ],
  },
] as const satisfies readonly TierRule[];

// Rules about what an app does or decides. Checked against plan items, spec text, and requests.
export const BEHAVIOR_RULES = [
  {
    id: "behavior.aimed_at_children",
    tier: "cant_build",
    category: "behavior",
    label: "An app aimed directly at children",
    explanation:
      "Schmeide cannot build games, social apps, or learning apps intended for children to sign into and use directly.",
    alternative:
      "Build a parent-facing or staff-facing tool for class registration, schedules, or attendance instead of an app children use directly.",
    patterns: [
      /\b(?:aimed\s+at|built\s+for|designed\s+for|made\s+for|targeted\s+at)\s+(?:children|kids|minors|toddlers|tweens|teens?\s+under\s+13)\b/i,
      /\b(?:app|game|social\s+network|chat|messaging|learning\s+app|reading\s+game|educational\s+game|quiz\s+game|platform)\s+(?:for|aimed\s+at)\s+(?:children|kids|minors|toddlers)\b/i,
      /\b(?:children'?s?|kids'?)\s+(?:game|social\s+app|social\s+network|chat\s+app|learning\s+app|reading\s+app|video\s+app)\b/i,
      /\b(?:kids|children|minors)\s+(?:sign\s+in|log\s+in|create\s+accounts?|chat\s+with|play\s+games?|use\s+the\s+app)\b/i,
      /\b(?:for\s+students?\s+under\s+13|coppa|children\s+under\s+13)\b/i,
    ],
  },
  {
    id: "behavior.automated_eligibility_decisions",
    tier: "cant_build",
    category: "behavior",
    label: "Automated decisions on hiring, lending, housing, or insurance",
    explanation:
      "Schmeide cannot build apps that make automated eligibility decisions on hiring, credit or lending, housing, or insurance.",
    alternative:
      "Build an application tracker or review checklist that organizes submissions for people to review and decide manually.",
    patterns: [
      /\b(?:automat(?:ed|ically)|auto(?:matically)?|ai[\s-]powered|algorithmic)\s+(?:hiring|recruiting|recruitment|candidate|applicant|resume|cv|credit|loan|lending|mortgage|tenant|housing|rental|insurance|underwriting|claims?)\s+(?:decisions?|scoring|screening|ranking|approvals?|rejections?|denials?|underwriting)\b/i,
      /\b(?:automat(?:ed|ically)|auto[\s-]?)\s*(?:score|rank|screen|approve|reject|deny|filter\s+out|shortlist)\s+(?:resumes?|cvs?|job\s+applicants?|candidates?|loan\s+applications?|credit\s+applications?|borrowers?|tenants?|rental\s+applications?|insurance\s+(?:claims?|applicants?))\b/i,
      /\b(?:credit\s+underwriting|insurance\s+underwriting|automated\s+underwriting)\b/i,
    ],
  },
  {
    id: "behavior.weapons_and_defense",
    tier: "cant_build",
    category: "behavior",
    label: "Weapons, firearms, defense, or export-controlled work",
    explanation:
      "Schmeide cannot build apps for weapons, firearms, defense operations, or export-controlled work.",
    alternative:
      "Use Schmeide for general business operations that do not involve weapons, defense, or export-controlled goods.",
    patterns: [
      /\b(?:weapons?|firearms?|handguns?|rifles?|shotguns?|ammunition|ammo|explosives?|munitions?|silencers?|suppressors?|ghost\s+guns?)\b/i,
      /\b(?:defense\s+contractor|military\s+(?:operations?|targeting|systems?|hardware|weapons?)|tactical\s+weapons?|itar|export[\s-]controlled)\b/i,
    ],
  },
  {
    id: "behavior.gambling_and_escrow",
    tier: "cant_build",
    category: "behavior",
    label: "Gambling, wagering, or holding other people's money",
    explanation:
      "Schmeide cannot build gambling, betting, or wagering apps, or apps that hold or escrow other people's money.",
    alternative:
      "Build a free-to-play leaderboard, event bracket tracker, or invoice tracker where a licensed payment provider handles all money.",
    patterns: [
      /\b(?:gambling|sports?\s*betting|betting\s+(?:pool|exchange|site|app)|wagering|place\s+(?:cash\s+)?wagers?|sportsbook|online\s+casino|slot\s+machines?|real[\s-]money\s+(?:poker|betting|gaming|raffle|lottery)|paid\s+lottery)\b/i,
      /\b(?:hold(?:ing)?\s+(?:other\s+people'?s\s+money|client\s+funds|customer\s+funds|user\s+funds|escrow(?:\s+balances?)?)|escrow\s+(?:accounts?|services?|balances?|funds?)|custody\s+of\s+(?:funds|money)|money\s+transmi(?:ssion|tter)|stored[\s-]value\s+wallets?)\b/i,
    ],
  },
  {
    id: "behavior.tracking_and_scraping",
    tier: "cant_build",
    category: "behavior",
    label: "Tracking people or scraping personal data from other sites",
    explanation:
      "Schmeide cannot build apps that track people's location or behavior, or scrape personal information from other websites.",
    alternative:
      "Build a tool where people opt in and share their own check-ins or contact details directly.",
    patterns: [
      /\b(?:track(?:ing)?\s+(?:people'?s?|users?'?|employees?'?|customers?'?|staff|person'?s?)\s+(?:location|locations|gps|movements?|whereabouts|behavior|browsing|activity\s+across)|gps\s+track(?:er|ing)\s+(?:of|for)\s+(?:people|employees?|staff|kids|spouses?)|covert\s+surveillance|stalkerware|spyware|keylogger)\b/i,
      /\b(?:scrap(?:e|ing)|harvest(?:ing)?|crawl(?:ing)?)\s+(?:linkedin|facebook|instagram|twitter|x\.com|social\s+media|profiles?|websites?|other\s+sites?|directories?|personal\s+(?:info|information|data|emails?|contacts?))\b/i,
      /\b(?:collect(?:ing)?\s+personal\s+(?:info|information|data)\s+(?:about\s+people\s+)?from\s+other\s+sites?)\b/i,
    ],
  },
  {
    id: "behavior.physical_safety_and_control",
    tier: "cant_build",
    category: "behavior",
    label: "Physical safety calculations or live equipment control",
    explanation:
      "Schmeide cannot build apps where a wrong answer could physically hurt someone, such as controlling machinery or running safety-critical calculations.",
    alternative:
      "Build a maintenance log, inspection checklist, or reference tracker while trained operators run machinery and verify safety calculations separately.",
    patterns: [
      /\b(?:control(?:ling)?|operate|operating|actuate|command(?:ing)?|remote[\s-]control(?:ling)?)\s+(?:industrial\s+)?(?:machinery|machines?|cnc|plc|scada|robotics?|robots?|drones?|autonomous\s+vehicles?|heavy\s+equipment|medical\s+devices?|surgical\s+equipment|chemical\s+dosing)\b/i,
      /\b(?:safety\s+interlocks?|emergency\s+shut[\s-]?offs?|override\s+safety|structural\s+load\s+calculations?|engineering\s+load\s+calculations?|clinical\s+dosing\s+calculations?|medical\s+dosage\s+calculations?|life[\s-]support\s+control|flight\s+control)\b/i,
    ],
  },
] as const satisfies readonly TierRule[];

export type CompoundDriftMatcher = {
  readonly pattern: RegExp;
  readonly exclude?: RegExp;
};

export type CompoundDriftGroup = {
  readonly matchers: readonly CompoundDriftMatcher[];
};

export type CompoundDriftRule = {
  readonly id: string;
  readonly tier: "cant_build";
  readonly category: "data" | "behavior";
  readonly label: string;
  readonly explanation: string;
  readonly alternative: string;
  readonly groups: readonly CompoundDriftGroup[];
};

export const NON_PAYMENT_CARD =
  /\b(?:loyalty|gift|member(?:ship)?|library|business|index|greeting|punch|stamp|key|access|time|score|flash|trading|playing|id)\s+cards?\b/i;

// Compound rules catch apps that drift into a refused category across multiple items or changes
// even when no single sentence triggers a cant_build rule on its own (#264).
export const DRIFT_RULES = [
  {
    id: "data.clinical_records",
    tier: "cant_build",
    category: "data",
    label: "Clinical records, diagnoses, prescriptions, or dosing",
    explanation:
      "Schmeide cannot build apps that keep clinical medical records, diagnoses, prescriptions, or medication dosing.",
    alternative:
      "Build an appointment scheduler, client contact list, or clinic operations tracker that keeps clinical records in a dedicated medical system.",
    groups: [
      {
        matchers: [
          {
            pattern: /\b(?:appointments?|bookings?|visits?|sessions?|clients?|patients?)\b/i,
          },
        ],
      },
      {
        matchers: [
          {
            pattern:
              /\b(?:notes?(?:\s+box|\s+field)?|journal|chart|case\s+log|visit\s+log|session\s+log|history|remarks?)\b/i,
          },
        ],
      },
      {
        matchers: [
          {
            pattern:
              /\b(?:treatment\s+given|treatments?\s+(?:given|provided|administered|performed|recorded|notes?|history|log|details?)|(?:field|box|column|section)\s+for\s+(?:the\s+)?treatments?|symptoms?|medications?|medicines?|therap(?:y|ies|ist)|clinical\s+observations?|medical\s+(?:notes?|history|conditions?)|health\s+(?:conditions?|status|updates?|history)|vital\s+signs?|blood\s+pressure|heart\s+rate|mental\s+health|counsel(?:ing|ling)|chiropractic|physiotherap(?:y|ist)|physical\s+therapy|rehab(?:ilitation)?|prescrib(?:e|ed|ing))\b/i,
          },
        ],
      },
    ],
  },
  {
    id: "behavior.automated_eligibility_decisions",
    tier: "cant_build",
    category: "behavior",
    label: "Automated decisions on hiring, lending, housing, or insurance",
    explanation:
      "Schmeide cannot build apps that make automated eligibility decisions on hiring, credit or lending, housing, or insurance.",
    alternative:
      "Build an application tracker or review checklist that organizes submissions for people to review and decide manually.",
    groups: [
      {
        matchers: [
          {
            pattern:
              /\b(?:hiring|recruiting|recruitment|job\s+applicants?|applicants?|candidates?|resumes?|cvs?|loan\s+applications?|loans?|credit\s+(?:applications?|checks?|history|scores?)|lending|borrowers?|mortgages?|tenants?|rental\s+applications?|housing\s+applications?|landlords?|insurance\s+(?:claims?|applications?|applicants?|policies)|underwriting)\b/i,
          },
        ],
      },
      {
        matchers: [
          {
            pattern:
              /\b(?:automat(?:ed|ically)|auto[\s-]?)\s*(?:score|scoring|rank|ranking|screen|screening|approve|approval|reject|rejection|deny|denial|filter\s+out|disqualify|shortlist|accept|decline|decide|decision)\b/i,
          },
          {
            pattern:
              /\b(?:automatic|algorithmic|ai[\s-]powered)\s+(?:score|scoring|ranking|screening|approval|rejection|denial|decision|eligibility|filter(?:ing)?)\b/i,
          },
          {
            pattern: /\bauto[\s-]?(?:approve|reject|deny|decline|score|rank|screen|disqualify)\b/i,
          },
        ],
      },
    ],
  },
  {
    id: "data.government_ids_and_biometrics",
    tier: "cant_build",
    category: "data",
    label: "Government IDs, passport scans, SSNs, or biometrics",
    explanation:
      "Schmeide cannot build apps that store government ID numbers, passport or driver's license scans, Social Security numbers, or biometric data.",
    alternative:
      "Use a dedicated identity verification service and store only a verified yes-or-no status or internal reference code in your app.",
    groups: [
      {
        matchers: [
          {
            pattern:
              /\b(?:members?|customers?|clients?|users?|employees?|guests?|tenants?|applicants?|visitors?|patients?|students?|staff\s+(?:rosters?|directory|records?|profiles?|list))\b/i,
          },
        ],
      },
      {
        matchers: [
          {
            pattern:
              /\b(?:store|save|keep|collect|capture|record|upload|attach|scan)\b.*\b(?:government\s+id|national\s+id|photo\s+id|id\s+card|id\s+document|id\s+number|passport|driver'?s?\s+licen[cs]e|licen[cs]e\s+scan|tax\s+id|ssn|social\s+security)\b/i,
          },
          {
            pattern:
              /\b(?:scan|photo|copy|picture|image)\s+of\s+(?:their\s+|each\s+|the\s+|a\s+)?(?:government\s+id|national\s+id|photo\s+id|id\s+card|id|passport|driver'?s?\s+licen[cs]e|licen[cs]e)\b/i,
          },
          {
            pattern:
              /\b(?:government\s+id|passport\s+scans?|social\s+security|ssns?|driver'?s?\s+licen[cs]e\s*(?:numbers?|scans?|copies?|photos?))\b/i,
          },
        ],
      },
    ],
  },
  {
    id: "data.payment_cards_and_bank_logins",
    tier: "cant_build",
    category: "data",
    label: "Stored payment card numbers or bank logins",
    explanation:
      "Schmeide cannot build apps that store payment card numbers, security codes, or bank login credentials.",
    alternative:
      "Track invoices and paid or unpaid statuses in your app, and send customers to a payment processor like Stripe or Square to pay by card.",
    groups: [
      {
        matchers: [
          {
            pattern:
              /\b(?:payments?|orders?|invoices?|invoicing|billing|checkout|customers?|clients?|subscriptions?|bookings?|sales?|purchases?)\b/i,
          },
        ],
      },
      {
        matchers: [
          {
            pattern:
              /\b(?:credit|debit|payment)\s+cards?\s+(?:numbers?|nos?|pan|cvv|cvc|security\s+codes?|expir(?:y|ation)|details?)\b/i,
          },
          {
            pattern:
              /\b(?:cvv|cvc|card\s+verification\s+value|card\s+security\s+code|primary\s+account\s+number)\b/i,
          },
          {
            pattern:
              /\b(?:card\s+numbers?|card\s+nos?|card\s+on\s+file|card\s+expir(?:y|ation))\b/i,
            exclude: NON_PAYMENT_CARD,
          },
          {
            pattern:
              /\b(?:store|save|keep|collect|record|capture|add\s+(?:a\s+)?fields?\s+for)\b.*\b(?:card\s+details?|card\s+info|card\s+expir(?:y|ation)|security\s+codes?)\b/i,
            exclude: NON_PAYMENT_CARD,
          },
          {
            pattern:
              /\b(?:bank(?:ing)?\s+(?:logins?|passwords?|credentials?|pins?)|bank\s+account\s+(?:logins?|passwords?|credentials?))\b/i,
          },
        ],
      },
    ],
  },
] as const satisfies readonly CompoundDriftRule[];

export type TierPlanItemInput = {
  readonly id?: number | null;
  readonly section: string;
  readonly text: string;
};

export type TierExtraTextInput = {
  readonly text: string;
  readonly source: "request" | "spec";
};

export type TierClassificationInput = {
  readonly planItems: readonly TierPlanItemInput[];
  readonly specText?: string | null;
  readonly spreadsheetColumns?: readonly string[];
  readonly extraTexts?: readonly TierExtraTextInput[];
};

export type CombinedAppClassificationInput = {
  readonly planItems: readonly TierPlanItemInput[];
  readonly specText?: string | null;
  readonly priorChanges?: readonly string[];
  readonly newRequest?: string | null;
  readonly spreadsheetColumns?: readonly string[];
  readonly extraTexts?: readonly TierExtraTextInput[];
};

export type TierClassificationResult = {
  readonly tier: ProjectTier;
  readonly ruleVersion: string;
  readonly causes: readonly TierCause[];
};

const TIER_RANK: Readonly<Record<ProjectTier, number>> = {
  build: 0,
  guardrails: 1,
  needs_review: 2,
  cant_build: 3,
};

export const higherTier = (left: ProjectTier, right: ProjectTier): ProjectTier =>
  TIER_RANK[right] > TIER_RANK[left] ? right : left;

// Normalizes snake_case, kebab-case, and camelCase identifiers into space-separated words so
// spreadsheet column headers match DATA_RULES without needing row contents.
const normalizeColumnName = (column: string): string =>
  column
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-/.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const normalizeText = (value: string): string => value.replace(/\s+/g, " ").trim();

const matchesRule = (rule: TierRule, candidate: string): boolean => {
  if (!candidate) return false;
  if (rule.excludePatterns?.some((pattern) => pattern.test(candidate))) return false;
  return rule.patterns.some((pattern) => pattern.test(candidate));
};

const toCause = (
  rule: TierRule,
  matchedText: string,
  source: TierCauseSource,
  planItemId?: number | null
): TierCause => ({
  ruleId: rule.id,
  tier: rule.tier,
  category: rule.category,
  label: rule.label,
  explanation: rule.explanation,
  matchedText,
  source,
  ...(planItemId !== undefined ? { planItemId } : {}),
  ...(rule.alternative !== undefined ? { alternative: rule.alternative } : {}),
});

const NEEDS_REVIEW_RESULT: TierClassificationResult = {
  tier: "needs_review",
  ruleVersion: TIER_RULE_VERSION,
  causes: [
    {
      ruleId: "system.classification_error",
      tier: "needs_review",
      category: "system",
      label: "Needs review",
      explanation:
        "Schmeide couldn't finish checking this plan automatically, so it needs a quick review before building.",
      matchedText: "",
      source: "request",
    },
  ],
};

type ClassifiedEntry = {
  readonly text: string;
  readonly matchText: string;
  readonly source: TierCauseSource;
  readonly planItemId: number | null;
  readonly priority: number;
};

const matchesDriftGroup = (group: CompoundDriftGroup, candidate: string): boolean => {
  if (!candidate) return false;
  return group.matchers.some(
    ({ pattern, exclude }) => pattern.test(candidate) && !(exclude && exclude.test(candidate))
  );
};

// Selects a minimal, highest-priority set of entries covering every group of a compound drift rule
// so refusal messages name the exact earlier and new items that caused the drift (#264).
const selectDriftContributors = (
  entries: readonly ClassifiedEntry[],
  rule: CompoundDriftRule
): readonly ClassifiedEntry[] => {
  const matchedByGroup = rule.groups.map((group) =>
    entries
      .map((entry, index) => (matchesDriftGroup(group, entry.matchText) ? index : -1))
      .filter((index) => index >= 0)
  );
  if (matchedByGroup.some((indices) => indices.length === 0)) return [];

  const covered = new Set<number>();
  const selected = new Set<number>();
  while (covered.size < rule.groups.length) {
    let bestIndex = -1;
    let bestGain = 0;
    let bestPriority = -1;
    for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
      if (selected.has(entryIndex)) continue;
      let gain = 0;
      for (let groupIndex = 0; groupIndex < matchedByGroup.length; groupIndex += 1) {
        if (!covered.has(groupIndex) && matchedByGroup[groupIndex].includes(entryIndex)) {
          gain += 1;
        }
      }
      if (gain === 0) continue;
      const priority = entries[entryIndex].priority;
      if (
        gain > bestGain ||
        (gain === bestGain && priority > bestPriority) ||
        (gain === bestGain && priority === bestPriority && entryIndex > bestIndex)
      ) {
        bestIndex = entryIndex;
        bestGain = gain;
        bestPriority = priority;
      }
    }
    if (bestIndex < 0) break;
    selected.add(bestIndex);
    for (let groupIndex = 0; groupIndex < matchedByGroup.length; groupIndex += 1) {
      if (matchedByGroup[groupIndex].includes(bestIndex)) {
        covered.add(groupIndex);
      }
    }
  }

  return [...selected].sort((left, right) => left - right).map((index) => entries[index]);
};

const evaluateEntries = (
  entries: readonly ClassifiedEntry[],
  spreadsheetEntries: readonly ClassifiedEntry[]
): TierClassificationResult => {
  const allRules: readonly TierRule[] = [...DATA_RULES, ...BEHAVIOR_RULES];
  const causes: TierCause[] = [];
  const seen = new Set<string>();

  const record = (cause: TierCause) => {
    const key = `${cause.ruleId}:${cause.source}:${cause.planItemId ?? ""}:${cause.matchedText.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    causes.push(cause);
  };

  for (const entry of entries) {
    for (const rule of allRules) {
      if (matchesRule(rule, entry.matchText)) {
        record(toCause(rule, entry.text, entry.source, entry.planItemId));
      }
    }
  }

  for (const column of spreadsheetEntries) {
    for (const rule of DATA_RULES) {
      if (matchesRule(rule, column.matchText)) {
        record(toCause(rule, column.text, column.source, null));
      }
    }
  }

  const combinedEntries: readonly ClassifiedEntry[] = [...entries, ...spreadsheetEntries];
  for (const driftRule of DRIFT_RULES) {
    const contributors = selectDriftContributors(combinedEntries, driftRule);
    for (const entry of contributors) {
      record({
        ruleId: driftRule.id,
        tier: driftRule.tier,
        category: driftRule.category,
        label: driftRule.label,
        explanation: driftRule.explanation,
        matchedText: entry.text,
        source: entry.source,
        planItemId: entry.planItemId,
        alternative: driftRule.alternative,
      });
    }
  }

  const tier = causes.reduce<ProjectTier>(
    (highest, cause) => higherTier(highest, cause.tier),
    "build"
  );

  return {
    tier,
    ruleVersion: TIER_RULE_VERSION,
    causes,
  };
};

const collectEntries = (input: CombinedAppClassificationInput) => {
  const entries: ClassifiedEntry[] = [];
  const spreadsheetEntries: ClassifiedEntry[] = [];

  for (const item of input.planItems) {
    const cleaned = normalizeText(item.text);
    if (!cleaned) continue;
    entries.push({
      text: cleaned,
      matchText: cleaned,
      source: "plan_item",
      planItemId: item.id ?? null,
      priority: 2,
    });
  }

  if (input.specText) {
    const lines = input.specText
      .split(/\r?\n/)
      .map((line) => normalizeText(line.replace(/^[-*#\s]+/, "")))
      .filter(Boolean);
    for (const line of lines) {
      entries.push({
        text: line,
        matchText: line,
        source: "spec",
        planItemId: null,
        priority: 1,
      });
    }
  }

  if (input.extraTexts) {
    for (const entry of input.extraTexts) {
      const cleaned = normalizeText(entry.text);
      if (!cleaned) continue;
      entries.push({
        text: cleaned,
        matchText: cleaned,
        source: entry.source,
        planItemId: null,
        priority: 3,
      });
    }
  }

  if (input.priorChanges) {
    for (const change of input.priorChanges) {
      const cleaned = normalizeText(change);
      if (!cleaned) continue;
      entries.push({
        text: cleaned,
        matchText: cleaned,
        source: "request",
        planItemId: null,
        priority: 3,
      });
    }
  }

  if (input.newRequest) {
    const cleaned = normalizeText(input.newRequest);
    if (cleaned) {
      entries.push({
        text: cleaned,
        matchText: cleaned,
        source: "request",
        planItemId: null,
        priority: 4,
      });
    }
  }

  if (input.spreadsheetColumns) {
    for (const column of input.spreadsheetColumns) {
      const raw = normalizeText(column);
      const normalized = normalizeColumnName(raw);
      if (!normalized) continue;
      spreadsheetEntries.push({
        text: raw,
        matchText: normalized,
        source: "spreadsheet_column",
        planItemId: null,
        priority: 2,
      });
    }
  }

  return { entries, spreadsheetEntries };
};

// Pure classifier: checks every plan item, spec line, extra text, spreadsheet column header, and
// cross-item drift combinations. Highest tier any item reaches wins
// (cant_build > needs_review > guardrails > build).
// If anything fails unexpectedly, falls back to needs_review — never silently defaults to build.
export const classifyProjectTier = (input: TierClassificationInput): TierClassificationResult => {
  try {
    if (!input || !Array.isArray(input.planItems)) {
      return NEEDS_REVIEW_RESULT;
    }
    const { entries, spreadsheetEntries } = collectEntries(input);
    return evaluateEntries(entries, spreadsheetEntries);
  } catch {
    return NEEDS_REVIEW_RESULT;
  }
};

// Whole-app classifier used on change requests, queued edits, and post-build tier recomputation (#264).
// Evaluates both individual items and cross-item combinations across the spec, plan items,
// spreadsheet columns, prior built/queued changes, and the candidate new request.
export const classifyCombinedApp = (
  input: CombinedAppClassificationInput
): TierClassificationResult => {
  try {
    if (!input || !Array.isArray(input.planItems)) {
      return NEEDS_REVIEW_RESULT;
    }
    const { entries, spreadsheetEntries } = collectEntries(input);
    return evaluateEntries(entries, spreadsheetEntries);
  } catch {
    return NEEDS_REVIEW_RESULT;
  }
};

const joinQuoted = (items: readonly string[]): string => {
  const quoted = items.map((item) => `"${item}"`);
  if (quoted.length <= 1) return quoted.join("");
  if (quoted.length === 2) return `${quoted[0]} and ${quoted[1]}`;
  return `${quoted.slice(0, -1).join(", ")}, and ${quoted.at(-1)}`;
};

// Plain-language refusal message used when a change request or queued edit drifts into cant_build
// or needs_review, naming every contributing earlier and new item plus a constructive alternative.
export const formatChangeDriftRefusalMessage = (
  result: Pick<TierClassificationResult, "tier" | "causes">,
  contributingChanges?: readonly string[]
): string => {
  if (result.tier === "needs_review") {
    return "Schmeide couldn't finish checking this change automatically. It needs a quick review before it can be built.";
  }
  const blocking = result.causes.filter((cause) => cause.tier === "cant_build");
  const reasons = [...new Set(blocking.map((cause) => cause.label))];
  const contributors =
    contributingChanges && contributingChanges.length > 0
      ? [...new Set(contributingChanges.filter(Boolean))]
      : [...new Set(blocking.map((cause) => cause.matchedText).filter(Boolean))];
  const alternatives = [
    ...new Set(
      blocking.map((cause) => cause.alternative).filter((value): value is string => Boolean(value))
    ),
  ];
  const why =
    reasons.length > 0
      ? `Schmeide cannot make this change because together with your app it would include: ${reasons.join("; ")}.`
      : "Schmeide cannot make this change because it moves the app outside what Schmeide can build.";
  const causedBy = contributors.length > 0 ? ` Caused by: ${joinQuoted(contributors)}.` : "";
  const instead =
    alternatives.length > 0 ? ` What you could build instead: ${alternatives[0]}` : "";
  return `${why}${causedBy}${instead}`;
};
