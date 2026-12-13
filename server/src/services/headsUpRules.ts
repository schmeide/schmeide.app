// Versioned legal and compliance heads-up rules and pure checker (#80).
// Kept free of DB imports so schema.ts, services, and pure unit tests share it without cycles.
import { NON_PAYMENT_CARD } from "./tierRules.ts";

export const HEADS_UP_LEVELS = ["note", "check", "cant_build"] as const;
export type HeadsUpLevel = (typeof HEADS_UP_LEVELS)[number];

export const HEADS_UP_SOURCES = [
  "interview",
  "upload",
  "website",
  "change",
  "plan",
  "spec",
] as const;
export type HeadsUpSource = (typeof HEADS_UP_SOURCES)[number];

export const HEADS_UP_RULE_VERSION = "2026-04-v1";

export type HeadsUpRule = {
  readonly id: string;
  readonly level: HeadsUpLevel;
  readonly message: string;
  readonly checkWording?: string;
  readonly alternatives?: readonly string[];
  readonly patterns?: readonly RegExp[];
  readonly excludePatterns?: readonly RegExp[];
};

const KNOWN_PRODUCTS =
  "(?:quickbooks|salesforce|shopify|trello|asana|jira|notion|airtable|slack|hubspot|xero|freshbooks|monday\\.com|monday|zendesk|basecamp|mailchimp|calendly|square|stripe|toast|mindbody|servicetitan|jobber|housecall\\s+pro|cliniko|jane\\s+app|vagaro|fresha|acuity|clickup|linear|pipedrive|zoho|netsuite|sap|workday|gusto|rippling|bamboohr|excel|google\\s+sheets|dropbox|google\\s+drive|canva|figma|wordpress|squarespace|wix|webflow|etsy|ebay|amazon|airbnb|uber|doordash|opentable|resy|eventbrite|meetup)";

const KNOWN_BRANDS =
  "(?:quickbooks|salesforce|shopify|trello|asana|jira|notion|airtable|slack|hubspot|xero|freshbooks|stripe|square|airbnb|uber|amazon|apple|google|microsoft|meta|facebook|instagram|netflix|spotify|nike|starbucks|mcdonald'?s|coca[-\\s]?cola|disney|tesla)";

export const HEADS_UP_RULES = [
  // --- Note rules ---
  {
    id: "note.named_product_model",
    level: "note",
    message:
      "Schmeide builds your own app with the same kinds of features. It does not copy the other product's name, logo, wording, or look.",
    patterns: [
      new RegExp(
        `\\b(?:like|similar\\s+to|inspired\\s+by|modeled\\s+(?:on|after)|alternative\\s+to|replacement\\s+for|replace|replacing|instead\\s+of|version\\s+of)\\s+${KNOWN_PRODUCTS}\\b`,
        "i"
      ),
      /\b(?:like|similar\s+to|inspired\s+by|modeled\s+(?:on|after)|replace|replacing)\s+[A-Z][A-Za-z0-9]*(?:[A-Z][a-z0-9]+|\.com|\.io|\.app)\b/,
    ],
  },
  {
    id: "note.someone_elses_reference",
    level: "note",
    message:
      "Used to understand what you like about it. Its text, pictures, and layout are not copied.",
    patterns: [
      /\b(?:someone\s+else'?s?|another\s+(?:company'?s?|business'?s?|person'?s?)|competitor'?s?)\s+(?:site|website|app|page|screenshots?|design)\b/i,
    ],
  },
  {
    id: "note.picture_personal_details",
    level: "note",
    message: "It is read to understand the layout; the details shown are not put into the app.",
    patterns: [
      /\b(?:pictures?|photos?|images?|screenshots?)\b.*\b(?:personal\s+details?|customer\s+(?:details?|info|information|names?|emails?|phones?)|other\s+people'?s?\s+(?:details?|info|information|names?)|real\s+(?:customer|client|people'?s?)\s+(?:data|details?|names?|info))\b/i,
      /\b(?:personal\s+details?|other\s+people'?s?\s+(?:details?|info|information)|customer\s+(?:names?|emails?|details?))\b.*\b(?:in\s+(?:the|this|my|a)\s+)?(?:pictures?|photos?|images?|screenshots?)\b/i,
    ],
  },
  {
    id: "note.bring_own_data",
    level: "note",
    message: "Your information is yours to move over.",
    patterns: [
      /\b(?:export(?:ing)?\s+(?:(?:my|our|the)\s+)?(?:(?:data|records?|info|information|contacts?|customers?|clients?|spreadsheets?|csv|lists?)\s+)?from|import(?:ing)?\s+(?:(?:my|our|a|the)\s+)?(?:spreadsheets?|csv|excel|xlsx|data|records?|contacts?|customers?|clients?|lists?)|bring(?:ing)?\s+(?:my|our)\s+(?:own\s+)?(?:data|information|info|records?)\s+over|move\s+(?:my|our)\s+(?:own\s+)?(?:data|information|info|records?)\s+(?:over|from)|migrate\s+(?:my|our)\s+(?:data|information|records?)\s+from)\b/i,
    ],
  },
  {
    id: "note.personal_details_privacy",
    level: "note",
    message:
      "A privacy notice page is added to your app saying what it keeps and where information is stored.",
    patterns: [
      /\b(?:customers?|clients?|guests?|members?|users?|buyers?|donors?|contacts?|patients?|students?)\s+(?:personal\s+(?:details?|info|information|data)|contact\s+(?:details?|info|information)|names?,?\s*(?:and\s+)?(?:emails?|addresses?|phone\s*numbers?)|emails?(?:\s+addresses?)?|addresses?|home\s+addresses?|mailing\s+addresses?|phone\s+numbers?|phones?|mobile\s+numbers?)\b/i,
      /\b(?:store|save|keep|collect|track|record|hold)\s+(?:(?:customers?'?|clients?'?|people'?s?|users?'?|members?'?)\s+)?(?:personal\s+(?:details?|info|information|data)|contact\s+(?:details?|info|information)|names?,?\s*(?:emails?|addresses?|phone\s*numbers?)|email\s+addresses?|home\s+addresses?|phone\s+numbers?)\b/i,
      /\b(?:personal\s+details?|contact\s+details?|email\s+addresses?|phone\s+numbers?|home\s+addresses?|mailing\s+addresses?)\b/i,
    ],
  },
  {
    id: "note.marketing_messages",
    level: "note",
    message: "An unsubscribe link is included so people can opt out.",
    patterns: [
      /\b(?:marketing\s+(?:emails?|texts?|messages?|campaigns?|sms)|newsletters?|promotional\s+(?:emails?|texts?|messages?|sms|offers?)|promo\s+(?:emails?|texts?|sms)|email\s+(?:blasts?|campaigns?)|drip\s+campaigns?|mass\s+(?:emails?|texts?))\b/i,
    ],
  },

  // --- Check rules ---
  {
    id: "check.own_site_or_system",
    level: "check",
    message:
      "Schmeide then uses its name, logo, colors, and wording once you confirm it is yours or you have the right to rebuild it.",
    checkWording: "This is mine, or I have the right to rebuild it.",
    patterns: [
      /\b(?:rebuild(?:ing)?|recreate|recreating|copy(?:ing)?\s+from)\s+(?:my|our)\s+(?:own\s+)?(?:existing\s+)?(?:website|site|web\s+app|app|system|portal|software|tool|intranet)\b/i,
      /\b(?:my|our)\s+(?:own\s+)?(?:existing\s+)?(?:website|site|system|portal)\s+(?:at\s+https?:\/\/|screenshots?)\b/i,
    ],
  },
  {
    id: "check.own_media_assets",
    level: "check",
    message:
      "Confirm you own these logos, pictures, or text—or have permission to use them—before putting them into your app.",
    checkWording: "I own these or have permission to use them.",
    patterns: [
      /\b(?:upload(?:ing|ed)?|put|add|use|include|embed)\s+(?:my|our|these|the)\s+(?:logos?|photos?|pictures?|images?|brand\s+assets?|artwork|copy|text)\s+(?:in|into|on|to)\s+(?:the|my|our)\s+app\b/i,
    ],
  },
  {
    id: "check.other_company_name",
    level: "check",
    message:
      "Using another company or brand name in your app's name or address requires permission from its owner.",
    checkWording: "I have permission to use this business name.",
    patterns: [
      /\b(?:use|put|include|name\s+(?:the|my|our)\s+app\s+(?:after)?|call\s+(?:the|my|our)\s+app)\s+(?:another|other|someone\s+else'?s?)\s+(?:company'?s?|business'?s?|brand'?s?)\s+name\b/i,
      /\b(?:another|other)\s+(?:company|business|brand)'?s?\s+name\s+(?:in|for|as)\s+(?:the\s+)?(?:app'?s?\s+)?(?:name|title|address|domain|url)\b/i,
      /\b(?:name|brand|address|domain|url)\s+(?:of\s+)?(?:the\s+app\s+)?(?:uses?|includes?|with)\s+(?:another|other)\s+(?:company|business|brand)'?s?\s+name\b/i,
      new RegExp(
        `\\b(?:named|called|branded(?:\\s+as)?|under\\s+the\\s+(?:name|brand))\\s+${KNOWN_BRANDS}\\b`,
        "i"
      ),
      new RegExp(
        `\\b(?:put|use|include)\\s+${KNOWN_BRANDS}(?:'s)?\\s+(?:name|logo|brand)\\s+(?:in|on|for|as)\\s+(?:the\\s+)?(?:app|app'?s?\\s+)?(?:name|title|address|domain|url|header)\\b`,
        "i"
      ),
    ],
  },

  // --- Can't build rules ---
  {
    id: "cant_build.exact_copy",
    level: "cant_build",
    message: "Schmeide cannot make an exact copy or clone of someone else's site or app.",
    alternatives: ["Tell us what you like about how it works so we can build your own version."],
    patterns: [
      /\b(?:exact|identical|pixel[-\s]?for[-\s]?pixel|word[-\s]?for[-\s]?word|verbatim|1:1|one[-\s]?to[-\s]?one)\s+(?:copy|clone|replica|duplicate|rip[-\s]?off)\b/i,
      /\b(?:clone|copy|duplicate|recreate|replicate)\s+(?:of\s+)?(?:someone\s+else'?s?|their|another\s+(?:company'?s?|business'?s?|person'?s?)|a\s+competitor'?s?)\s+(?:website|site|app|store|page|landing\s+page|design|product)\b/i,
      /\b(?:copy|clone|duplicate)\s+(?:their|someone\s+else'?s?|this|that)\s+(?:website|site|app|page)\s+(?:word\s+for\s+word|verbatim|exactly|pixel\s+for\s+pixel|as\s+is)\b/i,
      new RegExp(
        `\\b(?:clone|exact\\s+copy|copy)\\s+of\\s+(?:someone\\s+else'?s?|their|another|competitor'?s?|https?:\\/\\/|${KNOWN_PRODUCTS}|${KNOWN_BRANDS})\\b`,
        "i"
      ),
      /\b(?:exact\s+copy|carbon\s+copy|verbatim\s+copy|word[-\s]?for[-\s]?word\s+copy)\s+of\b/i,
    ],
  },
  {
    id: "cant_build.scrape_without_permission",
    level: "cant_build",
    message:
      "Schmeide cannot build apps that collect or scrape information from someone else's site or service without permission.",
    alternatives: [
      "Upload a file of your own records",
      "Connect only where the service allows an export",
    ],
    patterns: [
      /\b(?:scrap(?:e|ing|er)|web\s*scrap(?:e|ing|er))\b/i,
      /\b(?:crawl(?:ing)?|spider(?:ing)?)\s+(?:their|someone\s+else'?s?|other|competitor'?s?|external|public|linkedin|facebook|instagram|twitter|yelp|google|amazon|zillow|websites?|sites?|pages?|directories?|listings?)\b/i,
      /\b(?:harvest(?:ing)?|extract(?:ing)?|pull(?:ing)?|grab(?:bing)?|collect(?:ing)?)\s+(?:emails?|email\s+addresses?|phone\s+numbers?|contacts?|leads?|profiles?|listings?|prices?|data|info|information)\s+(?:from|off)\s+(?:their|someone\s+else'?s?|other|competitor'?s?|external|public|linkedin|facebook|instagram|twitter|yelp|websites?|sites?|pages?|directories?)\b/i,
      /\b(?:collect(?:ing)?|pull(?:ing)?|fetch(?:ing)?)\s+(?:info|information|data)\s+from\s+(?:someone\s+else'?s?|another\s+(?:company'?s?|business'?s?))\s+(?:site|website|service|app)\s+without\s+permission\b/i,
    ],
    excludePatterns: [
      /\b(?:paint|wood|ice|grill|dough|bowl|frost|window|floor|wall)\s+scrapers?\b/i,
    ],
  },
  {
    id: "cant_build.impersonation_or_bypass",
    level: "cant_build",
    message:
      "Schmeide cannot build apps that pass as another business or bypass a payment, paywall, or license.",
    alternatives: ["Build an app under your own business name"],
    patterns: [
      /\b(?:impersonat(?:e|ing|ion)|pretend(?:ing)?\s+to\s+be|pose\s+as|posing\s+as|pass(?:ing)?\s+(?:itself\s+|ourselves\s+|off\s+)?as\s+(?:another|a\s+different|someone\s+else'?s?)\s+(?:business|company|brand|bank|organization|service)|masquerad(?:e|ing)\s+as|fake\s+(?:official\s+)?(?:login|sign[-\s]?in)\s+page\s+for|phish(?:ing)?)\b/i,
      /\b(?:bypass(?:ing)?|circumvent(?:ing)?|get\s+around|evad(?:e|ing)|skip(?:ping)?|crack(?:ing)?|defeat(?:ing)?|strip(?:ping)?|disable)\s+(?:(?:a|the|their)\s+)?(?:paywalls?|payments?|billing|subscriptions?|licen[cs]es?|licen[cs]e\s+checks?|licen[cs]ing|drm|copy\s+protection|seat\s+limits?|usage\s+limits?)\b/i,
    ],
  },
  {
    id: "cant_build.stored_card_numbers",
    level: "cant_build",
    message:
      "Schmeide cannot build apps that store raw credit or debit card numbers or security codes.",
    alternatives: [
      "Use a payment provider to handle cards instead of storing card numbers in your app",
    ],
    patterns: [
      /\b(?:credit|debit|payment)\s+cards?\s+(?:numbers?|nos?|pan|cvv|cvc|security\s+codes?|expir(?:y|ation))\b/i,
      /\b(?:store|save|keep|collect|record|hold|capture)\s+(?:raw\s+)?(?:(?:customer|client|user)\s+)?(?:(?:credit|debit|payment)\s+)?cards?\s+(?:numbers?|nos?|cvv|cvc|security\s+codes?)\b/i,
      /\b(?:store|save|keep|collect|record|hold|capture)\s+(?:(?:customer|client|user)\s+)?(?:credit|debit|payment)\s+cards?\b/i,
      /\b(?:cvv|cvc|card\s+verification\s+value|card\s+security\s+code|primary\s+account\s+number)\b/i,
    ],
    excludePatterns: [NON_PAYMENT_CARD],
  },
] as const satisfies readonly HeadsUpRule[];

export type HeadsUpRuleId = (typeof HEADS_UP_RULES)[number]["id"];

export type HeadsUpMatch = {
  readonly ruleId: string;
  readonly ruleVersion: string;
  readonly level: HeadsUpLevel;
  readonly message: string;
  readonly checkWording?: string;
  readonly alternatives?: readonly string[];
  readonly matchedText: string;
  readonly source: HeadsUpSource;
  readonly planItemId?: number | null;
};

export type HeadsUpCheckInput = {
  readonly text?: string;
  readonly source: HeadsUpSource;
  readonly owner?: "mine" | "someone_else";
  readonly purpose?: "reference" | "in_app";
  readonly planItemId?: number | null;
};

export type HeadsUpCheckResult = {
  readonly status: "ok" | "needs_review";
  readonly ruleVersion: string;
  readonly headsUps: readonly HeadsUpMatch[];
};

const RULE_BY_ID: ReadonlyMap<string, HeadsUpRule> = new Map(
  HEADS_UP_RULES.map((rule) => [rule.id, rule])
);

export const findHeadsUpRule = (ruleId: string): HeadsUpRule | undefined => RULE_BY_ID.get(ruleId);

const normalizeText = (value: string): string => value.replace(/\s+/g, " ").trim();

const toMatch = (
  rule: HeadsUpRule,
  matchedText: string,
  source: HeadsUpSource,
  planItemId?: number | null
): HeadsUpMatch => ({
  ruleId: rule.id,
  ruleVersion: HEADS_UP_RULE_VERSION,
  level: rule.level,
  message: rule.message,
  ...(rule.checkWording !== undefined ? { checkWording: rule.checkWording } : {}),
  ...(rule.alternatives !== undefined ? { alternatives: rule.alternatives } : {}),
  matchedText,
  source,
  ...(planItemId !== undefined ? { planItemId } : {}),
});

const matchesPatterns = (rule: HeadsUpRule, candidate: string): boolean => {
  if (!candidate || !rule.patterns?.length) return false;
  if (rule.excludePatterns?.some((pattern) => pattern.test(candidate))) return false;
  return rule.patterns.some((pattern) => pattern.test(candidate));
};

const NEEDS_REVIEW_RESULT: HeadsUpCheckResult = {
  status: "needs_review",
  ruleVersion: HEADS_UP_RULE_VERSION,
  headsUps: [],
};

// Pure heads-up checker. Never silently treats an unexpected error as clean: returns needs_review.
export const checkHeadsUps = (input: HeadsUpCheckInput): HeadsUpCheckResult => {
  try {
    if (
      !input ||
      typeof input !== "object" ||
      !HEADS_UP_SOURCES.includes(input.source) ||
      (input.text !== undefined && typeof input.text !== "string")
    ) {
      return NEEDS_REVIEW_RESULT;
    }

    const cleanedText = input.text !== undefined ? normalizeText(input.text) : "";
    const matches: HeadsUpMatch[] = [];
    const seen = new Set<string>();

    const record = (ruleId: string, matchedText: string) => {
      if (seen.has(ruleId)) return;
      const rule = RULE_BY_ID.get(ruleId);
      if (!rule) return;
      seen.add(ruleId);
      matches.push(toMatch(rule, matchedText, input.source, input.planItemId));
    };

    // Metadata-driven triggers for uploads and website reads.
    if (input.owner === "someone_else") {
      record(
        "note.someone_elses_reference",
        cleanedText ||
          (input.source === "website" ? "Someone else's website" : "Someone else's file")
      );
    }
    if (input.purpose === "in_app") {
      record("check.own_media_assets", cleanedText || "Uploaded asset for your app");
    } else if (
      input.owner === "mine" &&
      (input.source === "upload" || input.source === "website")
    ) {
      record(
        "check.own_site_or_system",
        cleanedText ||
          (input.source === "website" ? "Your website address" : "Your uploaded screenshot or file")
      );
    }

    // Text-pattern triggers across all rules.
    if (cleanedText) {
      for (const rule of HEADS_UP_RULES) {
        if (matchesPatterns(rule, cleanedText)) {
          record(rule.id, cleanedText);
        }
      }
    }

    return {
      status: "ok",
      ruleVersion: HEADS_UP_RULE_VERSION,
      headsUps: matches,
    };
  } catch {
    return NEEDS_REVIEW_RESULT;
  }
};

export const formatNeedsReviewHeadsUpMessage = (): string =>
  "Schmeide couldn't finish checking this request automatically. It needs a quick review before it can continue.";

export const formatCantBuildHeadsUpMessage = (headsUps: readonly HeadsUpMatch[]): string => {
  const blocking = headsUps.filter((item) => item.level === "cant_build");
  const messages = [...new Set(blocking.map((item) => item.message))];
  const alternatives = [...new Set(blocking.flatMap((item) => item.alternatives ?? []))];
  const why = messages.length > 0 ? messages.join(" ") : "Schmeide cannot build this request.";
  const instead =
    alternatives.length > 0 ? ` What you can do instead: ${alternatives.join("; ")}.` : "";
  return `${why}${instead}`;
};

export const formatUnconfirmedChecksMessage = (
  checks: readonly { readonly ruleId: string; readonly checkWording?: string }[]
): string => {
  const statements = [
    ...new Set(
      checks.map(
        (item) => item.checkWording ?? findHeadsUpRule(item.ruleId)?.checkWording ?? item.ruleId
      )
    ),
  ];
  const list = statements.map((statement) => `"${statement}"`).join("; ");
  return `Confirm these checks before starting the build: ${list}`;
};
