import { describe, expect, it } from "vitest";
import { AA_TEXT, AA_UI, contrastRatio, isHexColor } from "../contrast.ts";
import {
  AXES,
  DEFAULT_POINT,
  FULL_REGION,
  HARMONIES,
  PAIRINGS,
  createRng,
  design,
  designName,
  designSummary,
  distance,
  hexToHueChroma,
  hueDistance,
  oklchToHex,
  piecesFromDesign,
  pointForStyle,
  sample,
  type Axis,
  type DesignPoint,
  type DesignRegion,
} from "../designSpace.ts";
import { COLOR_TOKENS, STYLES, THEMES } from "../designStyles.ts";
import { NARROWEST_PHONE_PX } from "../mobileCheck.ts";

const AAA_TEXT = 7;

const randomPoint = (rand: () => number): DesignPoint => ({
  axes: Object.fromEntries(AXES.map((axis) => [axis, rand()])) as Record<Axis, number>,
  hue: Math.floor(rand() * 360),
  harmony: HARMONIES[Math.floor(rand() * HARMONIES.length)],
});

const allSame = (value: number, hue: number, harmony: DesignPoint["harmony"]): DesignPoint => ({
  axes: Object.fromEntries(AXES.map((axis) => [axis, value])) as Record<Axis, number>,
  hue,
  harmony,
});

describe("designSpace constants", () => {
  it("defines ten axes, four harmonies, and 21 OFL font pairings spanning voice 0 to 1", () => {
    expect(AXES).toEqual([
      "shape",
      "chroma",
      "warmth",
      "mood",
      "density",
      "weight",
      "depth",
      "voice",
      "energy",
      "play",
    ]);
    expect(HARMONIES).toEqual(["analogous", "complementary", "triadic", "split"]);
    expect(PAIRINGS).toHaveLength(21);
    expect(PAIRINGS[0].voice).toBe(0);
    expect(PAIRINGS[PAIRINGS.length - 1].voice).toBe(1);
  });
});

describe("design() contrast guarantees", () => {
  it("holds WCAG contrast targets for 2,000 random points and extreme corners in both themes", () => {
    const rand = createRng(20261121);
    const points: DesignPoint[] = [
      allSame(0, 0, "analogous"),
      allSame(1, 60, "complementary"),
      allSame(1, 180, "triadic"),
      allSame(1, 300, "split"),
      allSame(0.5, 45, "analogous"),
      {
        axes: {
          shape: 1,
          chroma: 1,
          warmth: 1,
          mood: 1,
          density: 1,
          weight: 1,
          depth: 1,
          voice: 1,
          energy: 1,
          play: 1,
        },
        hue: 90,
        harmony: "complementary",
      },
    ];
    for (let i = 0; i < 2000; i++) points.push(randomPoint(rand));

    const failures: string[] = [];
    for (let index = 0; index < points.length; index++) {
      const point = points[index];
      const generated = design(point);
      for (const theme of THEMES) {
        const c = generated.colors[theme];
        for (const token of COLOR_TOKENS) {
          if (!isHexColor(c[token])) {
            failures.push(`point ${index} (${theme}): ${token} is not hex (${c[token]})`);
          }
        }
        const checks: readonly (readonly [string, string, string, number])[] = [
          ["text on bg", c.text, c.bg, AAA_TEXT],
          ["text on surface", c.text, c.surface, AAA_TEXT],
          ["textMuted on bg", c.textMuted, c.bg, AA_TEXT],
          ["textMuted on surface", c.textMuted, c.surface, AA_TEXT],
          ["accent on bg", c.accent, c.bg, AA_TEXT],
          ["accent on surface", c.accent, c.surface, AA_TEXT],
          ["accentText on accent", c.accentText, c.accent, AA_TEXT],
          ["danger on bg", c.danger, c.bg, AA_TEXT],
          ["danger on surface", c.danger, c.surface, AA_TEXT],
          ["controlBorder on bg", c.controlBorder, c.bg, AA_UI],
          ["controlBorder on surface", c.controlBorder, c.surface, AA_UI],
          ["focus on bg", c.focus, c.bg, AA_UI],
          ["focus on surface", c.focus, c.surface, AA_UI],
          ["onHighlight on highlight", c.onHighlight, c.highlight, AA_TEXT],
        ];
        for (const [label, fg, bg, min] of checks) {
          const ratio = contrastRatio(fg, bg);
          if (ratio < min) {
            failures.push(
              `point ${index} (${theme}, hue=${point.hue}): ${label} (${fg} on ${bg}) is ${ratio.toFixed(2)}, needs ${min}`
            );
          }
        }
      }
      if (failures.length >= 10) break;
    }

    expect(failures).toEqual([]);
  });
});

describe("design() determinism and invariants", () => {
  it("produces identical output for the same point", () => {
    const point: DesignPoint = {
      axes: {
        shape: 0.72,
        chroma: 0.62,
        warmth: 0.55,
        mood: 0.2,
        density: 0.45,
        weight: 0.35,
        depth: 0.7,
        voice: 0.7,
        energy: 0.6,
        play: 0.6,
      },
      hue: 205,
      harmony: "complementary",
    };

    expect(design(point)).toEqual(design(point));
  });

  it("holds body size 16px, tap targets >= 44px, motion < 250ms, and border 1-3px across the space", () => {
    const rand = createRng(42);
    for (let i = 0; i < 200; i++) {
      const generated = design(randomPoint(rand));
      expect(generated.scale.m).toBe(1);
      expect(generated.scale.s).toBeGreaterThanOrEqual(0.875);
      expect(generated.space.tap).toBeGreaterThanOrEqual(44);
      expect(generated.space[2]).toBeGreaterThanOrEqual(8);
      expect(generated.space.pageWidth).toBeGreaterThan(NARROWEST_PHONE_PX);
      expect(generated.duration).toBeGreaterThanOrEqual(120);
      expect(generated.duration).toBeLessThan(250);
      expect(generated.borderWidth).toBeGreaterThanOrEqual(1);
      expect(generated.borderWidth).toBeLessThanOrEqual(3);
    }
  });

  it("maps mood, shape, weight/depth, voice, and seeded play tilt accurately", () => {
    const dark = design(allSame(0.8, 120, "analogous"));
    const light = design(allSame(0.2, 120, "analogous"));
    expect(dark.defaultTheme).toBe("dark");
    expect(light.defaultTheme).toBe("light");

    const pill = design({ ...DEFAULT_POINT, axes: { ...DEFAULT_POINT.axes, shape: 0.9 } });
    expect(pill.radius.button).toBe(999);

    const heavyLayered = design({
      ...DEFAULT_POINT,
      axes: { ...DEFAULT_POINT.axes, weight: 0.9, depth: 0.8 },
    });
    expect(heavyLayered.heavy).toBe(true);
    expect(heavyLayered.shadow).toContain("var(--text)");

    const flat = design({ ...DEFAULT_POINT, axes: { ...DEFAULT_POINT.axes, depth: 0.05 } });
    expect(flat.shadow).toBe("none");

    const condensed = design({ ...DEFAULT_POINT, axes: { ...DEFAULT_POINT.axes, voice: 0.75 } });
    expect(condensed.headingFont).toContain("Barlow Condensed");
    expect(condensed.uppercaseHeadings).toBe(true);

    const evenHue = design({
      axes: { ...DEFAULT_POINT.axes, play: 0.8 },
      hue: 200,
      harmony: "analogous",
    });
    const oddHue = design({
      axes: { ...DEFAULT_POINT.axes, play: 0.8 },
      hue: 201,
      harmony: "analogous",
    });
    expect(evenHue.tilt).toBeLessThan(0);
    expect(oddHue.tilt).toBeGreaterThan(0);
    expect(Math.abs(evenHue.tilt)).toBeCloseTo(Math.abs(oddHue.tilt), 5);
  });

  it("describes pieces cleanly and enforces play guardrails", () => {
    const playful = design({
      axes: {
        shape: 0.8,
        chroma: 0.7,
        warmth: 0.8,
        mood: 0.2,
        density: 0.3,
        weight: 0.4,
        depth: 0.7,
        voice: 0.7,
        energy: 0.7,
        play: 0.8,
      },
      hue: 25,
      harmony: "complementary",
    });
    const pieces = piecesFromDesign(playful);
    expect(Object.keys(pieces).sort()).toEqual(
      ["button", "empty", "form", "frame", "menu", "table"].sort()
    );
    expect(pieces.frame.toLowerCase()).toContain("reading order");
    expect(pieces.frame.toLowerCase()).toContain("one column on phones");
    expect(pieces.table.toLowerCase()).toContain("never rotate running text");
    expect(pieces.button.toLowerCase()).toContain("prefers-reduced-motion");
    expect(designName(playful).length).toBeGreaterThan(3);
    expect(designSummary(playful).length).toBeGreaterThan(20);
  });
});

describe("sample()", () => {
  const bakeryRegion: DesignRegion = {
    axes: {
      shape: { center: 0.8, spread: 0.15 },
      chroma: { center: 0.55, spread: 0.2 },
      warmth: { center: 0.85, spread: 0.1 },
      mood: { center: 0.2, spread: 0.15 },
      density: { center: 0.35, spread: 0.15 },
      weight: { center: 0.4, spread: 0.2 },
      depth: { center: 0.45, spread: 0.2 },
      voice: { center: 0.65, spread: 0.2 },
      energy: { center: 0.6, spread: 0.2 },
      play: { center: 0.45, spread: 0.25 },
    },
    hue: { center: 25, spread: 30 },
    harmonies: ["analogous", "complementary"],
  };

  it("draws points strictly inside the region", () => {
    const points = sample(bakeryRegion, 10, [], { minDistance: 0.3, seed: 101 });
    expect(points).toHaveLength(10);

    for (const point of points) {
      for (const axis of AXES) {
        const { center, spread } = bakeryRegion.axes[axis];
        expect(point.axes[axis]).toBeGreaterThanOrEqual(Math.max(0, center - spread) - 1e-9);
        expect(point.axes[axis]).toBeLessThanOrEqual(Math.min(1, center + spread) + 1e-9);
      }
      expect(hueDistance(point.hue, bakeryRegion.hue!.center)).toBeLessThanOrEqual(
        bakeryRegion.hue!.spread + 1e-9
      );
      expect(bakeryRegion.harmonies).toContain(point.harmony);
    }
  });

  it("rejects candidates closer than minDistance to avoid points and to each other", () => {
    const existing = sample(FULL_REGION, 5, [], { minDistance: 1.0, seed: 7 });
    const drawn = sample(FULL_REGION, 8, existing, { minDistance: 1.0, seed: 99 });
    expect(drawn).toHaveLength(8);

    for (const candidate of drawn) {
      for (const prior of existing) {
        expect(distance(candidate, prior)).toBeGreaterThanOrEqual(1.0);
      }
    }
    for (let i = 0; i < drawn.length; i++) {
      for (let j = i + 1; j < drawn.length; j++) {
        expect(distance(drawn[i], drawn[j])).toBeGreaterThanOrEqual(1.0);
      }
    }
  });

  it("is deterministic for a given seed and stops cleanly when a region is saturated", () => {
    const a = sample(bakeryRegion, 4, [], { minDistance: 0.35, seed: 555 });
    const b = sample(bakeryRegion, 4, [], { minDistance: 0.35, seed: 555 });
    expect(a).toEqual(b);

    const tinyRegion: DesignRegion = {
      axes: Object.fromEntries(AXES.map((axis) => [axis, { center: 0.5, spread: 0.01 }])) as Record<
        Axis,
        { center: number; spread: number }
      >,
      hue: { center: 180, spread: 1 },
      harmonies: ["analogous"],
    };
    const [first] = sample(tinyRegion, 1, [], { minDistance: 0.5, seed: 1 });
    expect(first).toBeDefined();
    expect(sample(tinyRegion, 1, [first], { minDistance: 0.5, seed: 2, maxTries: 100 })).toEqual(
      []
    );
  });
});

describe("pointForStyle()", () => {
  it("maps every legacy style id to a distinct DesignPoint that solves cleanly", () => {
    const points = STYLES.map((style) => pointForStyle(style.id));
    for (const point of points) {
      expect(point).toBeDefined();
      const generated = design(point!);
      expect(
        contrastRatio(generated.colors.light.text, generated.colors.light.bg)
      ).toBeGreaterThanOrEqual(AAA_TEXT);
      expect(
        contrastRatio(generated.colors.dark.text, generated.colors.dark.bg)
      ).toBeGreaterThanOrEqual(AAA_TEXT);
    }
    expect(new Set(points.map((p) => JSON.stringify(p))).size).toBe(STYLES.length);
    expect(pointForStyle("unknown-style")).toBeUndefined();
  });
});

describe("hexToHueChroma()", () => {
  it("recovers hue and chroma axis values from in-gamut OKLCH hex colors", () => {
    for (const [targetHue, targetChroma] of [
      [25, 0.6],
      [150, 0.4],
      [220, 0.3],
      [310, 0.5],
    ] as const) {
      const hex = oklchToHex(0.55, 0.05 + (0.2 - 0.05) * targetChroma, targetHue);
      const parsed = hexToHueChroma(hex);
      expect(parsed).not.toBeNull();
      expect(hueDistance(parsed!.hue, targetHue)).toBeLessThan(3);
      expect(Math.abs(parsed!.chroma - targetChroma)).toBeLessThan(0.05);
    }
    expect(hexToHueChroma("#cc3311")!.chroma).toBeGreaterThan(0.7);
    expect(hexToHueChroma("#687882")!.chroma).toBeLessThan(0.2);
  });

  it("handles neutral grays cleanly and rejects non-hex input", () => {
    expect(hexToHueChroma("#808080")).toEqual({ hue: 0, chroma: 0 });
    expect(hexToHueChroma("#ffffff")).toEqual({ hue: 0, chroma: 0 });
    expect(hexToHueChroma("not-a-color")).toBeNull();
    expect(hexToHueChroma("#123")).toBeNull();
  });
});
