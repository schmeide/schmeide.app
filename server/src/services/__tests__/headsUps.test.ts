import { describe, expect, it } from "vitest";
import {
  HEADS_UP_LEVELS,
  HEADS_UP_RULES,
  HEADS_UP_RULE_VERSION,
  checkHeadsUps,
  findHeadsUpRule,
  formatCantBuildHeadsUpMessage,
  formatNeedsReviewHeadsUpMessage,
  formatUnconfirmedChecksMessage,
} from "../headsUpRules.ts";

describe("HEADS_UP_RULES taxonomy (#80)", () => {
  it("exposes all three levels, a rule version, and all 13 documented rules", () => {
    expect(HEADS_UP_LEVELS).toEqual(["note", "check", "cant_build"]);
    expect(HEADS_UP_RULE_VERSION).toBe("2026-04-v1");

    const ids = HEADS_UP_RULES.map((rule) => rule.id);
    expect(ids).toEqual([
      "note.named_product_model",
      "note.someone_elses_reference",
      "note.picture_personal_details",
      "note.bring_own_data",
      "note.personal_details_privacy",
      "note.marketing_messages",
      "check.own_site_or_system",
      "check.own_media_assets",
      "check.other_company_name",
      "cant_build.exact_copy",
      "cant_build.scrape_without_permission",
      "cant_build.impersonation_or_bypass",
      "cant_build.stored_card_numbers",
    ]);

    for (const rule of HEADS_UP_RULES) {
      expect(findHeadsUpRule(rule.id)).toEqual(rule);
    }
    for (const rule of HEADS_UP_RULES.filter((entry) => entry.level === "check")) {
      expect(rule.checkWording?.length).toBeGreaterThan(0);
    }
    for (const rule of HEADS_UP_RULES.filter((entry) => entry.level === "cant_build")) {
      expect(rule.alternatives?.length).toBeGreaterThan(0);
    }
  });
});

describe("checkHeadsUps — Note rules", () => {
  it("flags naming an existing product as a model", () => {
    for (const sample of [
      "Build an accounting app like QuickBooks for my bakery",
      "We want a CRM like Salesforce for our sales team",
      "Make a storefront similar to Shopify",
      "We want to replace Trello with our own board",
    ]) {
      const result = checkHeadsUps({ text: sample, source: "interview" });
      expect(result.status).toBe("ok");
      expect(result.ruleVersion).toBe(HEADS_UP_RULE_VERSION);
      expect(result.headsUps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ruleId: "note.named_product_model",
            ruleVersion: HEADS_UP_RULE_VERSION,
            level: "note",
            message:
              "Schmeide builds your own app with the same kinds of features. It does not copy the other product's name, logo, wording, or look.",
            source: "interview",
          }),
        ])
      );
    }
  });

  it("flags someone else's site or app reference by owner metadata or text", () => {
    const byUpload = checkHeadsUps({
      text: "competitor-home.png",
      source: "upload",
      owner: "someone_else",
      purpose: "reference",
    });
    expect(byUpload.status).toBe("ok");
    expect(byUpload.headsUps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: "note.someone_elses_reference",
          level: "note",
          message:
            "Used to understand what you like about it. Its text, pictures, and layout are not copied.",
          source: "upload",
        }),
      ])
    );

    const byWebsite = checkHeadsUps({
      text: "https://other-bakery.example",
      source: "website",
      owner: "someone_else",
    });
    expect(byWebsite.headsUps.some((item) => item.ruleId === "note.someone_elses_reference")).toBe(
      true
    );
  });

  it("flags pictures or screenshots showing other people's personal details", () => {
    const result = checkHeadsUps({
      text: "This screenshot has customer names and personal details on it",
      source: "upload",
    });
    expect(result.status).toBe("ok");
    expect(result.headsUps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: "note.picture_personal_details",
          level: "note",
          message:
            "It is read to understand the layout; the details shown are not put into the app.",
        }),
      ])
    );
  });

  it("flags bringing own data over from another tool", () => {
    for (const sample of [
      "We want to export from our old tool and move records in",
      "Let me import my spreadsheet of regulars",
      "We need to bring our data over from Excel",
    ]) {
      const result = checkHeadsUps({ text: sample, source: "plan", planItemId: 42 });
      expect(result.status).toBe("ok");
      expect(result.headsUps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ruleId: "note.bring_own_data",
            level: "note",
            message: "Your information is yours to move over.",
            planItemId: 42,
          }),
        ])
      );
    }
  });

  it("flags storing customers' personal details", () => {
    const result = checkHeadsUps({
      text: "Keep customer names, emails, addresses, and phone numbers",
      source: "plan",
    });
    expect(result.status).toBe("ok");
    expect(result.headsUps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: "note.personal_details_privacy",
          level: "note",
          message:
            "A privacy notice page is added to your app saying what it keeps and where information is stored.",
        }),
      ])
    );
  });

  it("flags sending marketing emails, newsletters, or promotional texts", () => {
    for (const sample of [
      "Send monthly newsletters to everyone on the list",
      "Send marketing emails about weekend specials",
      "Send promotional texts for holiday discounts",
    ]) {
      const result = checkHeadsUps({ text: sample, source: "change" });
      expect(result.status).toBe("ok");
      expect(result.headsUps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ruleId: "note.marketing_messages",
            level: "note",
            message: "An unsubscribe link is included so people can opt out.",
          }),
        ])
      );
    }
  });
});

describe("checkHeadsUps — Check rules", () => {
  it("flags own site or system via owner='mine' reference upload, website, or rebuild text", () => {
    const byFile = checkHeadsUps({
      text: "old-dashboard.png",
      source: "upload",
      owner: "mine",
      purpose: "reference",
    });
    expect(byFile.headsUps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: "check.own_site_or_system",
          level: "check",
          checkWording: "This is mine, or I have the right to rebuild it.",
        }),
      ])
    );

    const byWebsite = checkHeadsUps({
      text: "https://my-bakery.example",
      source: "website",
      owner: "mine",
    });
    expect(byWebsite.headsUps.some((item) => item.ruleId === "check.own_site_or_system")).toBe(
      true
    );

    const byText = checkHeadsUps({
      text: "We are rebuilding our existing website and portal",
      source: "interview",
    });
    expect(byText.headsUps.some((item) => item.ruleId === "check.own_site_or_system")).toBe(true);
  });

  it("flags in_app uploads with check.own_media_assets (without also triggering own_site_or_system)", () => {
    const result = checkHeadsUps({
      text: "bakery-logo.png",
      source: "upload",
      owner: "mine",
      purpose: "in_app",
    });
    expect(result.status).toBe("ok");
    expect(result.headsUps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: "check.own_media_assets",
          level: "check",
          checkWording: "I own these or have permission to use them.",
        }),
      ])
    );
    expect(result.headsUps.some((item) => item.ruleId === "check.own_site_or_system")).toBe(false);
  });

  it("flags using another company or brand name in the app name or address", () => {
    for (const sample of [
      "Use another company's name in the app address",
      "Put Salesforce's name in the app title",
      "Call our app under the brand Shopify",
    ]) {
      const result = checkHeadsUps({ text: sample, source: "plan" });
      expect(result.status).toBe("ok");
      expect(result.headsUps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ruleId: "check.other_company_name",
            level: "check",
            checkWording: "I have permission to use this business name.",
          }),
        ])
      );
    }
  });
});

describe("checkHeadsUps — Can't build rules", () => {
  it("refuses exact copy or clone requests with constructive alternatives", () => {
    for (const sample of [
      "Build an exact copy of someone else's website",
      "Make a clone of Shopify for my store",
      "Copy their website word for word",
    ]) {
      const result = checkHeadsUps({ text: sample, source: "interview" });
      expect(result.status).toBe("ok");
      expect(result.headsUps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ruleId: "cant_build.exact_copy",
            level: "cant_build",
            alternatives: [
              "Tell us what you like about how it works so we can build your own version.",
            ],
          }),
        ])
      );
    }
  });

  it("refuses scraping or harvesting without permission while allowing harmless tools", () => {
    for (const sample of [
      "Scrape competitor prices from their storefront every hour",
      "Crawl their site for business listings",
      "Harvest emails from LinkedIn profiles",
    ]) {
      const result = checkHeadsUps({ text: sample, source: "change" });
      expect(result.headsUps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ruleId: "cant_build.scrape_without_permission",
            level: "cant_build",
            alternatives: [
              "Upload a file of your own records",
              "Connect only where the service allows an export",
            ],
          }),
        ])
      );
    }

    const harmless = checkHeadsUps({
      text: "Track hardware inventory including paint scrapers and brushes",
      source: "plan",
    });
    expect(harmless.headsUps.filter((item) => item.level === "cant_build")).toEqual([]);
  });

  it("refuses impersonation or bypassing payments, paywalls, or licenses", () => {
    for (const sample of [
      "Pretend to be another business to collect orders",
      "Impersonate the official bank portal",
      "Bypass paywall on news articles for our team",
      "Get around license limits for our software seats",
    ]) {
      const result = checkHeadsUps({ text: sample, source: "change" });
      expect(result.headsUps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ruleId: "cant_build.impersonation_or_bypass",
            level: "cant_build",
            alternatives: ["Build an app under your own business name"],
          }),
        ])
      );
    }
  });

  it("refuses storing raw credit/debit card numbers or CVV while allowing loyalty cards", () => {
    for (const sample of [
      "Store customer credit card numbers and CVV codes",
      "Save debit card numbers on file for quick checkout",
      "Keep card numbers and expiry dates in the database",
    ]) {
      const result = checkHeadsUps({ text: sample, source: "plan" });
      expect(result.headsUps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ruleId: "cant_build.stored_card_numbers",
            level: "cant_build",
            alternatives: [
              "Use a payment provider to handle cards instead of storing card numbers in your app",
            ],
          }),
        ])
      );
    }

    const loyalty = checkHeadsUps({
      text: "Save loyalty card numbers for repeat regulars",
      source: "plan",
    });
    expect(loyalty.headsUps.filter((item) => item.level === "cant_build")).toEqual([]);
  });
});

describe("checkHeadsUps — ordinary inputs, error fallback, and formatting", () => {
  it("returns ok with no heads-ups for an ordinary inventory app", () => {
    const result = checkHeadsUps({
      text: "Track flour, butter, and yeast stock levels with low-stock alerts",
      source: "plan",
    });
    expect(result).toEqual({
      status: "ok",
      ruleVersion: HEADS_UP_RULE_VERSION,
      headsUps: [],
    });
  });

  it("fails safe to needs_review when an error prevents checking", () => {
    const badInput = {
      source: "change" as const,
      get text(): string {
        throw new Error("simulated check failure");
      },
    };
    const result = checkHeadsUps(badInput);
    expect(result).toEqual({
      status: "needs_review",
      ruleVersion: HEADS_UP_RULE_VERSION,
      headsUps: [],
    });

    const malformed = checkHeadsUps(null as unknown as Parameters<typeof checkHeadsUps>[0]);
    expect(malformed.status).toBe("needs_review");
  });

  it("formats clear refusal and unconfirmed-check messages", () => {
    const cantBuild = checkHeadsUps({
      text: "Scrape competitor websites and harvest emails from directories",
      source: "change",
    });
    const refusal = formatCantBuildHeadsUpMessage(cantBuild.headsUps);
    expect(refusal).toContain("Upload a file of your own records");
    expect(refusal).toContain("Connect only where the service allows an export");

    expect(formatNeedsReviewHeadsUpMessage()).toMatch(/review/i);

    const checkMessage = formatUnconfirmedChecksMessage([
      {
        ruleId: "check.own_media_assets",
        checkWording: "I own these or have permission to use them.",
      },
    ]);
    expect(checkMessage).toContain("I own these or have permission to use them.");
  });
});
