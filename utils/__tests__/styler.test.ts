import { describe, expect, it } from "vitest";
import { DEFAULT_POINT, design, distance, pointForStyle, type DesignRegion } from "../designSpace";
import {
  axisValueText,
  canRedo,
  canUndo,
  createStylerState,
  currentPoint,
  designStyleVars,
  extractAppSample,
  hueValueText,
  recentLooks,
  sameDesignPoint,
  startingPicks,
  stylerReducer,
} from "../styler";

const BAKERY_SPEC = `## Summary
Order tracker for a neighborhood bakery.

## Screens
- **Orders**: list of incoming bread and cake orders
- **Customers**: regular buyers and pickup notes
- **Bake list**: daily oven schedule

## Features
- Track sourdough loaves and custom cakes
- Mark orders ready for pickup
- Send pickup reminders
`;

describe("extractAppSample", () => {
  it("derives the app name, menu items, and sample records from the spec", () => {
    const sample = extractAppSample("Sunrise Bakery", BAKERY_SPEC);

    expect(sample.name).toBe("Sunrise Bakery");
    expect(sample.nav).toEqual(["Orders", "Customers", "Bake list"]);
    expect(sample.records).toHaveLength(3);
    expect(sample.records[0].title).toContain("Track sourdough loaves");
    expect(sample.heading).toBe("Orders");
  });

  it("falls back cleanly when there is no spec yet", () => {
    const sample = extractAppSample("Invoices", null);

    expect(sample.name).toBe("Invoices");
    expect(sample.nav.length).toBeGreaterThanOrEqual(3);
    expect(sample.records).toHaveLength(3);
    expect(sample.selectOptions.length).toBeGreaterThanOrEqual(2);
  });
});

describe("startingPicks", () => {
  it("returns three distinct picks with the first marked as our pick and carrying the reason", () => {
    const region: DesignRegion = {
      axes: {
        shape: { center: 0.75, spread: 0.2 },
        chroma: { center: 0.55, spread: 0.2 },
        warmth: { center: 0.8, spread: 0.15 },
        mood: { center: 0.2, spread: 0.15 },
        density: { center: 0.35, spread: 0.2 },
        weight: { center: 0.4, spread: 0.2 },
        depth: { center: 0.45, spread: 0.2 },
        voice: { center: 0.6, spread: 0.2 },
        energy: { center: 0.5, spread: 0.2 },
        play: { center: 0.35, spread: 0.25 },
      },
      hue: { center: 28, spread: 40 },
      harmonies: ["analogous", "complementary"],
    };
    const picks = startingPicks(
      {
        point: pointForStyle("friendly")!,
        reason: "Warm and inviting for bakery customers.",
        region,
      },
      7,
      "Balanced default look."
    );

    expect(picks).toHaveLength(3);
    expect(picks[0].isOurPick).toBe(true);
    expect(picks[0].reason).toBe("Warm and inviting for bakery customers.");
    expect(picks[1].isOurPick).toBe(false);
    expect(picks[2].isOurPick).toBe(false);
    expect(distance(picks[0].point, picks[1].point)).toBeGreaterThan(0.2);
    expect(distance(picks[0].point, picks[2].point)).toBeGreaterThan(0.2);
    expect(distance(picks[1].point, picks[2].point)).toBeGreaterThan(0.2);
  });

  it("still yields three distinct picks when there is no existing design brief", () => {
    const picks = startingPicks(null, 12, "Balanced default look.");

    expect(picks).toHaveLength(3);
    expect(picks[0].isOurPick).toBe(true);
    expect(picks[0].point).toEqual(DEFAULT_POINT);
    expect(picks[0].reason).toBe("Balanced default look.");
    expect(sameDesignPoint(picks[0].point, picks[1].point)).toBe(false);
    expect(sameDesignPoint(picks[1].point, picks[2].point)).toBe(false);
  });
});

describe("axisValueText and hueValueText", () => {
  it("describes slider values in plain words", () => {
    expect(axisValueText("shape", 0.7)).toBe("Rounded, 70%");
    expect(axisValueText("shape", 0.2)).toBe("Angular, 20%");
    expect(axisValueText("shape", 0.5)).toBe("Balanced, 50%");
    expect(axisValueText("density", 0.85)).toBe("Compact, 85%");
    expect(axisValueText("mood", 0.1)).toBe("Light, 10%");
  });

  it("describes hue angles with a color word", () => {
    expect(hueValueText(0)).toMatch(/0 degrees/i);
    expect(hueValueText(210)).toMatch(/210 degrees/i);
  });
});

describe("stylerReducer", () => {
  const initial = () =>
    createStylerState({
      projectId: 7,
      current: {
        point: pointForStyle("ledger")!,
        reason: "Orderly for daily invoices.",
      },
      defaultReason: "Balanced default look.",
      brandColors: ["#2d6a4f"],
    });

  it("supports selecting picks, surprise me avoiding seen points, undo, redo, and recent looks", () => {
    let state = initial();
    const first = currentPoint(state);
    expect(canUndo(state)).toBe(false);
    expect(canRedo(state)).toBe(false);

    state = stylerReducer(state, { type: "SELECT_PICK", index: 1 });
    const second = currentPoint(state);
    expect(sameDesignPoint(first, second)).toBe(false);
    expect(canUndo(state)).toBe(true);

    const seenBeforeSurprise = state.seen;
    state = stylerReducer(state, { type: "SURPRISE" });
    const surprised = currentPoint(state);
    expect(state.mode).toBe("surprise");
    for (const prior of seenBeforeSurprise) {
      expect(distance(surprised, prior)).toBeGreaterThan(0.4);
    }

    state = stylerReducer(state, { type: "UNDO" });
    expect(sameDesignPoint(currentPoint(state), second)).toBe(true);
    expect(canRedo(state)).toBe(true);

    state = stylerReducer(state, { type: "REDO" });
    expect(sameDesignPoint(currentPoint(state), surprised)).toBe(true);

    const recent = recentLooks(state);
    expect(recent.length).toBeGreaterThanOrEqual(3);
    state = stylerReducer(state, { type: "JUMP_TO", index: 0 });
    expect(sameDesignPoint(currentPoint(state), first)).toBe(true);
  });

  it("updates axes, hue, harmony, and brand color while keeping contrast-safe tokens", () => {
    let state = initial();
    state = stylerReducer(state, { type: "SET_AXIS", axis: "shape", value: 0.85 });
    expect(currentPoint(state).axes.shape).toBe(0.85);
    expect(state.mode).toBe("fine_tuning");

    state = stylerReducer(state, { type: "SET_HUE", hue: 300 });
    expect(currentPoint(state).hue).toBe(300);

    state = stylerReducer(state, { type: "SET_HARMONY", harmony: "triadic" });
    expect(currentPoint(state).harmony).toBe("triadic");

    state = stylerReducer(state, { type: "APPLY_BRAND", hex: "#cc3311" });
    expect(state.mode).toBe("brand_applied");
    expect(state.brandError).toBe(false);
    expect(currentPoint(state).axes.chroma).toBeGreaterThan(0.6);

    const beforeBad = currentPoint(state);
    state = stylerReducer(state, { type: "APPLY_BRAND", hex: "not-a-hex" });
    expect(state.brandError).toBe(true);
    expect(currentPoint(state)).toEqual(beforeBad);
  });

  it("handles skip ('You decide'), chosen, viewport, and theme toggles", () => {
    let state = initial();
    const pick0 = state.picks[0].point;
    state = stylerReducer(state, { type: "SELECT_PICK", index: 2 });
    state = stylerReducer(state, { type: "SKIP" });
    expect(state.mode).toBe("skipped");
    expect(sameDesignPoint(currentPoint(state), pick0)).toBe(true);

    state = stylerReducer(state, { type: "CHOOSE" });
    expect(state.mode).toBe("chosen");

    expect(state.viewport).toBe("phone");
    state = stylerReducer(state, { type: "SET_VIEWPORT", viewport: "computer" });
    expect(state.viewport).toBe("computer");

    state = stylerReducer(state, { type: "SET_THEME", theme: "dark" });
    expect(state.themeOverride).toBe("dark");
  });
});

describe("designStyleVars", () => {
  it("maps generated design tokens to --d-* CSS custom properties with local fonts only", () => {
    const generated = design(DEFAULT_POINT);
    const vars = designStyleVars(generated, "light");

    expect(vars["--d-bg"]).toBe(generated.colors.light.bg);
    expect(vars["--d-accent"]).toBe(generated.colors.light.accent);
    expect(vars["--d-radius"]).toBe(`${generated.radius.m}px`);
    expect(vars["--d-tap"]).toBe(`${generated.space.tap}px`);
    expect(vars["--d-font-heading"]).not.toMatch(/http|url\(/i);
    expect(vars["--d-font-body"]).not.toMatch(/http|url\(/i);
  });
});
