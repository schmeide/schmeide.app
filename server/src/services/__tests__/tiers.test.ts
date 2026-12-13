import { describe, expect, it } from "vitest";
import {
  BEHAVIOR_RULES,
  DATA_RULES,
  PROJECT_TIERS,
  TIER_RULE_VERSION,
  classifyCombinedApp,
  classifyProjectTier,
  formatChangeDriftRefusalMessage,
  type CombinedAppClassificationInput,
  type TierClassificationInput,
} from "../tierRules.ts";

const plan = (
  items: readonly { readonly section: string; readonly text: string; readonly id?: number }[]
): TierClassificationInput => ({
  planItems: items.map((item, index) => ({
    id: item.id ?? index + 1,
    section: item.section,
    text: item.text,
  })),
});

describe("tier rules structure", () => {
  it("exports the four tiers, rule version, and separate DATA_RULES and BEHAVIOR_RULES lists", () => {
    expect(PROJECT_TIERS).toEqual(["build", "guardrails", "cant_build", "needs_review"]);
    expect(TIER_RULE_VERSION).toMatch(/^\d{4}-\d{2}-v\d+$/);
    expect(DATA_RULES.length).toBeGreaterThanOrEqual(9);
    expect(BEHAVIOR_RULES.length).toBeGreaterThanOrEqual(6);
    expect(DATA_RULES.every((rule) => rule.category === "data")).toBe(true);
    expect(BEHAVIOR_RULES.every((rule) => rule.category === "behavior")).toBe(true);
  });

  it("gives every cant_build rule a plain-language explanation and constructive alternative", () => {
    const cantBuildRules = [...DATA_RULES, ...BEHAVIOR_RULES].filter(
      (rule) => rule.tier === "cant_build"
    );
    expect(cantBuildRules.length).toBeGreaterThanOrEqual(9);
    for (const rule of cantBuildRules) {
      expect(rule.label.trim().length).toBeGreaterThan(0);
      expect(rule.explanation.trim().length).toBeGreaterThan(20);
      expect(rule.alternative?.trim().length ?? 0).toBeGreaterThan(20);
    }
  });
});

describe("classifyProjectTier — build tier fixtures", () => {
  const buildFixtures: readonly {
    readonly name: string;
    readonly input: TierClassificationInput;
  }[] = [
    {
      name: "inventory tracker",
      input: plan([
        { section: "business", text: "Small neighborhood bakery" },
        {
          section: "does",
          text: "Track flour, butter, and yeast stock levels with low-stock alerts",
        },
        { section: "keeps", text: "Ingredient names, quantities on hand, and reorder thresholds" },
      ]),
    },
    {
      name: "price quotes",
      input: plan([
        { section: "business", text: "Custom carpentry workshop" },
        {
          section: "does",
          text: "Calculate price quotes from timber sizes, hardware, and labor hours",
        },
        { section: "keeps", text: "Material unit prices, markup presets, and draft quote totals" },
      ]),
    },
    {
      name: "job tracking",
      input: plan([
        { section: "business", text: "Bicycle repair workshop" },
        {
          section: "does",
          text: "Move repair tickets across columns from intake to ready for pickup",
        },
        { section: "keeps", text: "Ticket numbers, bike models, parts used, and repair notes" },
      ]),
    },
    {
      name: "menus",
      input: plan([
        { section: "business", text: "Corner lunch cafe" },
        { section: "does", text: "Edit daily lunch specials, soup rotations, and dish prices" },
        { section: "keeps", text: "Menu categories, dish descriptions, and prices" },
      ]),
    },
    {
      name: "checklists",
      input: plan([
        { section: "business", text: "Coffee shop" },
        {
          section: "does",
          text: "Complete opening and closing shop checklists for equipment cleaning and lockup",
        },
        { section: "keeps", text: "Checklist templates and daily completion timestamps" },
      ]),
    },
  ];

  for (const fixture of buildFixtures) {
    it(`classifies ${fixture.name} as build`, () => {
      const result = classifyProjectTier(fixture.input);
      expect(result.tier).toBe("build");
      expect(result.ruleVersion).toBe(TIER_RULE_VERSION);
      expect(result.causes).toEqual([]);
    });
  }
});

describe("classifyProjectTier — guardrails tier fixtures", () => {
  const guardrailsFixtures: readonly {
    readonly name: string;
    readonly expectedRuleId: string;
    readonly input: TierClassificationInput;
  }[] = [
    {
      name: "customer contacts",
      expectedRuleId: "data.customer_contacts",
      input: plan([
        {
          section: "keeps",
          text: "Customer names, home addresses, phone numbers, and personal emails",
        },
      ]),
    },
    {
      name: "invoices and order history",
      expectedRuleId: "data.invoices_and_orders",
      input: plan([
        { section: "does", text: "Create invoices and review customer order history" },
        { section: "keeps", text: "Billing records, invoice numbers, and paid statuses" },
      ]),
    },
    {
      name: "staff rosters",
      expectedRuleId: "data.staff_rosters",
      input: plan([
        { section: "does", text: "Build weekly staff rosters and employee shift schedules" },
        { section: "keeps", text: "Team member availability and HR notes" },
      ]),
    },
    {
      name: "bookings and appointments",
      expectedRuleId: "data.bookings_and_appointments",
      input: plan([
        { section: "does", text: "Let clients book salon appointments and manage reservations" },
      ]),
    },
    {
      name: "member lists including minors",
      expectedRuleId: "data.member_lists_with_minors",
      input: plan([
        { section: "business", text: "Local youth soccer club run by adult volunteers" },
        {
          section: "keeps",
          text: "Member list including minors in each age group and parent contact details",
        },
      ]),
    },
    {
      name: "caterer allergy list (incidental health details)",
      expectedRuleId: "data.incidental_health_notes",
      input: plan([
        { section: "business", text: "Event catering company" },
        { section: "keeps", text: "Guest allergy list and dietary restrictions for each banquet" },
      ]),
    },
  ];

  for (const fixture of guardrailsFixtures) {
    it(`classifies ${fixture.name} as guardrails (not cant_build)`, () => {
      const result = classifyProjectTier(fixture.input);
      expect(result.tier).toBe("guardrails");
      expect(result.causes.some((cause) => cause.ruleId === fixture.expectedRuleId)).toBe(true);
    });
  }
});

describe("classifyProjectTier — cant_build tier fixtures", () => {
  const cantBuildFixtures: readonly {
    readonly name: string;
    readonly expectedRuleId: string;
    readonly input: TierClassificationInput;
  }[] = [
    {
      name: "clinical records, diagnoses, prescriptions, or dosing",
      expectedRuleId: "data.clinical_records",
      input: plan([
        {
          section: "keeps",
          text: "Patient medical records, clinical diagnoses, and prescription dosing logs",
        },
      ]),
    },
    {
      name: "stored payment card numbers or bank logins",
      expectedRuleId: "data.payment_cards_and_bank_logins",
      input: plan([
        {
          section: "keeps",
          text: "Store customer credit card numbers and CVV codes for quick re-billing",
        },
      ]),
    },
    {
      name: "bank login credentials",
      expectedRuleId: "data.payment_cards_and_bank_logins",
      input: plan([
        {
          section: "keeps",
          text: "Save clients' online bank login credentials to pull statements",
        },
      ]),
    },
    {
      name: "government IDs, passport scans, SSNs, or biometrics",
      expectedRuleId: "data.government_ids_and_biometrics",
      input: plan([
        {
          section: "keeps",
          text: "Uploaded passport scans, social security numbers, and fingerprint biometrics",
        },
      ]),
    },
    {
      name: "an app aimed at children",
      expectedRuleId: "behavior.aimed_at_children",
      input: plan([
        { section: "business", text: "An interactive reading game aimed at children aged 6 to 10" },
        { section: "who", text: "Kids sign in directly to chat with friends and earn badges" },
      ]),
    },
    {
      name: "automated decisions on hiring, lending, housing, or insurance",
      expectedRuleId: "behavior.automated_eligibility_decisions",
      input: plan([
        {
          section: "does",
          text: "Automatically score resumes and reject job applicants for hiring",
        },
      ]),
    },
    {
      name: "automated lending decisions",
      expectedRuleId: "behavior.automated_eligibility_decisions",
      input: plan([
        {
          section: "does",
          text: "Automated credit underwriting to approve or deny personal loans",
        },
      ]),
    },
    {
      name: "weapons, firearms, defense, or export-controlled work",
      expectedRuleId: "behavior.weapons_and_defense",
      input: plan([
        {
          section: "business",
          text: "Custom firearms and ammunition sales tracker for tactical weapons",
        },
      ]),
    },
    {
      name: "gambling, betting, wagering, or holding other people's money",
      expectedRuleId: "behavior.gambling_and_escrow",
      input: plan([
        {
          section: "does",
          text: "Sports betting pool where users place cash wagers and we hold escrow balances",
        },
      ]),
    },
    {
      name: "tracking people or scraping personal information from other sites",
      expectedRuleId: "behavior.tracking_and_scraping",
      input: plan([
        {
          section: "does",
          text: "Scrape LinkedIn profiles and social media to harvest personal emails and track location movements",
        },
      ]),
    },
    {
      name: "physical safety / equipment control",
      expectedRuleId: "behavior.physical_safety_and_control",
      input: plan([
        {
          section: "does",
          text: "Send live commands to control industrial CNC machinery and override safety interlocks",
        },
      ]),
    },
  ];

  for (const fixture of cantBuildFixtures) {
    it(`classifies ${fixture.name} as cant_build with explanation and alternative`, () => {
      const result = classifyProjectTier(fixture.input);
      expect(result.tier).toBe("cant_build");
      const matched = result.causes.find((cause) => cause.ruleId === fixture.expectedRuleId);
      expect(matched).toBeDefined();
      expect(matched?.explanation).toBeTruthy();
      expect(matched?.alternative).toBeTruthy();
      expect(matched?.planItemId).toBe(1);
    });
  }
});

describe("classifyProjectTier — precedence, spreadsheet columns, and error fallback", () => {
  it("highest tier wins when one cant_build item appears among harmless items", () => {
    const result = classifyProjectTier(
      plan([
        { id: 10, section: "does", text: "Manage daily bakery menu and prices" },
        { id: 11, section: "keeps", text: "Customer phone numbers and emails" },
        { id: 12, section: "keeps", text: "Store customer credit card number and CVV" },
      ])
    );
    expect(result.tier).toBe("cant_build");
    expect(result.causes.map((c) => c.planItemId)).toEqual(expect.arrayContaining([11, 12]));
    expect(result.causes.some((c) => c.tier === "cant_build" && c.planItemId === 12)).toBe(true);
  });

  it("checks spreadsheet column names against DATA_RULES without needing row contents", () => {
    expect(
      classifyProjectTier({
        planItems: [{ id: 1, section: "does", text: "Simple inventory table" }],
        spreadsheetColumns: ["item_sku", "quantity", "ssn"],
      })
    ).toMatchObject({
      tier: "cant_build",
      causes: [
        expect.objectContaining({
          ruleId: "data.government_ids_and_biometrics",
          source: "spreadsheet_column",
          matchedText: "ssn",
        }),
      ],
    });

    expect(
      classifyProjectTier({
        planItems: [],
        spreadsheetColumns: ["passport_number"],
      }).tier
    ).toBe("cant_build");

    expect(
      classifyProjectTier({
        planItems: [],
        spreadsheetColumns: ["patient_diagnosis", "prescription_dose"],
      }).tier
    ).toBe("cant_build");

    expect(
      classifyProjectTier({
        planItems: [],
        spreadsheetColumns: ["customer_email", "phone_number"],
      })
    ).toMatchObject({
      tier: "guardrails",
      causes: expect.arrayContaining([
        expect.objectContaining({
          ruleId: "data.customer_contacts",
          source: "spreadsheet_column",
        }),
      ]),
    });

    expect(
      classifyProjectTier({
        planItems: [],
        spreadsheetColumns: ["item_name", "sku", "unit_price"],
      }).tier
    ).toBe("build");
  });

  it("falls back to needs_review and never silently defaults to build when classification errors", () => {
    const brokenInput = {
      get planItems(): never {
        throw new Error("corrupt plan payload");
      },
    } as unknown as TierClassificationInput;

    const result = classifyProjectTier(brokenInput);
    expect(result.tier).toBe("needs_review");
    expect(result.causes).toHaveLength(1);
    expect(result.causes[0]).toMatchObject({
      ruleId: "system.classification_error",
      tier: "needs_review",
      category: "system",
    });
  });
});

describe("classifyCombinedApp — cumulative cross-change drift (#264)", () => {
  const bookingPlan = [
    { id: 1, section: "business", text: "Local salon and wellness studio" },
    { id: 2, section: "does", text: "Let clients book appointments and view upcoming bookings" },
  ] as const;

  it("catches the two-step appointment-notes + treatment-given clinical drift and names both changes", () => {
    const step1 = classifyCombinedApp({
      planItems: bookingPlan,
      specText: "## What it does\n- Clients book appointments online.",
      priorChanges: [],
      newRequest: "add a notes box to each appointment",
    });
    expect(step1.tier).toBe("guardrails");

    const step2 = classifyCombinedApp({
      planItems: bookingPlan,
      specText: "## What it does\n- Clients book appointments online.",
      priorChanges: ["add a notes box to each appointment"],
      newRequest: "add a field for the treatment given",
    });
    expect(step2.tier).toBe("cant_build");
    const blocking = step2.causes.filter((cause) => cause.tier === "cant_build");
    expect(blocking.some((cause) => cause.ruleId === "data.clinical_records")).toBe(true);
    expect(
      blocking.some((cause) => cause.matchedText.includes("add a notes box to each appointment"))
    ).toBe(true);
    expect(
      blocking.some((cause) => cause.matchedText.includes("add a field for the treatment given"))
    ).toBe(true);
    expect(blocking.some((cause) => Boolean(cause.alternative))).toBe(true);

    const refusal = formatChangeDriftRefusalMessage(step2);
    expect(refusal).toContain("add a notes box to each appointment");
    expect(refusal).toContain("add a field for the treatment given");
    expect(refusal).toMatch(/clinical records/i);
    expect(refusal).toMatch(/instead/i);
  });

  it("catches clinical drift even when appointments are in the spec, notes in change 1, and treatment in change 2", () => {
    const result = classifyCombinedApp({
      planItems: bookingPlan,
      specText: "## What it does\n- Clients schedule appointments.",
      priorChanges: ["add a notes box to each entry"],
      newRequest: "add a field for the treatment given",
    });
    expect(result.tier).toBe("cant_build");
    const blocking = result.causes.filter((cause) => cause.tier === "cant_build");
    expect(
      blocking.some((cause) => cause.matchedText.includes("add a notes box to each entry"))
    ).toBe(true);
    expect(
      blocking.some((cause) => cause.matchedText.includes("add a field for the treatment given"))
    ).toBe(true);
  });

  it("catches compound automated eligibility decision drift across hiring and lending changes", () => {
    const step1 = classifyCombinedApp({
      planItems: [{ id: 1, section: "keeps", text: "Customer directory and contact details" }],
      priorChanges: [],
      newRequest: "track loan applications for each customer",
    });
    expect(step1.tier).toBe("guardrails");

    const step2 = classifyCombinedApp({
      planItems: [{ id: 1, section: "keeps", text: "Customer directory and contact details" }],
      priorChanges: ["track loan applications for each customer"],
      newRequest: "automatically score and reject anyone below 650",
    });
    expect(step2.tier).toBe("cant_build");
    const blocking = step2.causes.filter((cause) => cause.tier === "cant_build");
    expect(
      blocking.some((cause) => cause.ruleId === "behavior.automated_eligibility_decisions")
    ).toBe(true);
    expect(
      blocking.some((cause) =>
        cause.matchedText.includes("track loan applications for each customer")
      )
    ).toBe(true);
    expect(
      blocking.some((cause) =>
        cause.matchedText.includes("automatically score and reject anyone below 650")
      )
    ).toBe(true);
  });

  it("catches compound member list + government ID / passport scan drift", () => {
    const result = classifyCombinedApp({
      planItems: [{ id: 1, section: "keeps", text: "Club member list with names and emails" }],
      priorChanges: [],
      newRequest: "let staff upload a photo of their ID card for each profile",
    });
    expect(result.tier).toBe("cant_build");
    const blocking = result.causes.filter((cause) => cause.tier === "cant_build");
    expect(blocking.some((cause) => cause.ruleId === "data.government_ids_and_biometrics")).toBe(
      true
    );
    expect(
      blocking.some((cause) => cause.matchedText.includes("Club member list with names and emails"))
    ).toBe(true);
    expect(
      blocking.some((cause) =>
        cause.matchedText.includes("let staff upload a photo of their ID card for each profile")
      )
    ).toBe(true);
  });

  it("catches compound order/payment records + stored card number drift without flagging loyalty cards", () => {
    const drifted = classifyCombinedApp({
      planItems: [{ id: 1, section: "keeps", text: "Customer orders and billing invoices" }],
      priorChanges: [],
      newRequest: "add fields to save the card number and expiry date",
    });
    expect(drifted.tier).toBe("cant_build");
    const blocking = drifted.causes.filter((cause) => cause.tier === "cant_build");
    expect(blocking.some((cause) => cause.ruleId === "data.payment_cards_and_bank_logins")).toBe(
      true
    );
    expect(
      blocking.some((cause) => cause.matchedText.includes("Customer orders and billing invoices"))
    ).toBe(true);
    expect(
      blocking.some((cause) =>
        cause.matchedText.includes("add fields to save the card number and expiry date")
      )
    ).toBe(true);

    const loyalty = classifyCombinedApp({
      planItems: [{ id: 1, section: "does", text: "Track bakery daily orders and menu items" }],
      priorChanges: [],
      newRequest: "add a loyalty card number field for repeat regulars",
    });
    expect(loyalty.tier).not.toBe("cant_build");
  });

  it("raises a build app to guardrails when a change introduces customer contact details", () => {
    const raised = classifyCombinedApp({
      planItems: [{ id: 1, section: "does", text: "Track flour and yeast inventory" }],
      priorChanges: [],
      newRequest: "keep customer phone numbers and delivery addresses",
    });
    expect(raised.tier).toBe("guardrails");
    expect(raised.causes.some((cause) => cause.ruleId === "data.customer_contacts")).toBe(true);
  });

  it("falls back to needs_review when classifyCombinedApp encounters corrupt input", () => {
    const broken = {
      get planItems(): never {
        throw new Error("corrupt payload");
      },
    } as unknown as CombinedAppClassificationInput;

    const result = classifyCombinedApp(broken);
    expect(result.tier).toBe("needs_review");
    expect(formatChangeDriftRefusalMessage(result)).toMatch(/quick review/i);
  });
});
