// Generative design engine (#345): every app's look is a point on ten axes (0..1), an accent hue
// (0..359 deg), and a color harmony. Pure: computes tokens, OKLCH palettes solved for WCAG contrast
// in both themes, piece descriptions, and region sampling avoiding existing apps of the business.
import { contrastRatio, isHexColor } from "./contrast.ts";
import type { Colors, Style, Theme } from "./designStyles.ts";

export const AXES = [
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
] as const;
export type Axis = (typeof AXES)[number];
export type AxisValues = Readonly<Record<Axis, number>>;

export type AxisSpec = {
  readonly low: string;
  readonly high: string;
  readonly drives: string;
};

export const AXIS_SPECS: Readonly<Record<Axis, AxisSpec>> = {
  shape: {
    low: "angular",
    high: "rounded",
    drives: "radius (square to pill), blob or cut decoration",
  },
  chroma: {
    low: "muted",
    high: "vivid",
    drives: "accent and neutral chroma, accent header band",
  },
  warmth: {
    low: "cool",
    high: "warm",
    drives: "neutral hue (250 deg to 60 deg), background tint",
  },
  mood: {
    low: "light",
    high: "dark",
    drives: "default theme",
  },
  density: {
    low: "airy",
    high: "compact",
    drives: "spacing unit, type-scale ratio, line height, tap size (never under 44px)",
  },
  weight: {
    low: "hairline",
    high: "heavy",
    drives: "border width (1-3px), heading weight, hard offset shadows when also layered",
  },
  depth: {
    low: "flat",
    high: "layered",
    drives: "shadow blur and opacity, how far cards overlap the header band",
  },
  voice: {
    low: "plain",
    high: "expressive",
    drives: "font pairing along 21 OFL pairings, heading tracking",
  },
  energy: {
    low: "still",
    high: "lively",
    drives: "motion duration (120-240ms), hover lift, reveal, decorations",
  },
  play: {
    low: "ordered",
    high: "playful",
    drives: "seeded irregularity: chip tilt, card offsets, hanging indent, asymmetric grid",
  },
};

export const HARMONIES = ["analogous", "complementary", "triadic", "split"] as const;
export type Harmony = (typeof HARMONIES)[number];

export const HARMONY_OFFSETS: Readonly<Record<Harmony, number>> = {
  analogous: 35,
  complementary: 180,
  triadic: 120,
  split: 150,
};

export type FontPairing = {
  readonly voice: number;
  readonly heading: string;
  readonly body: string;
  readonly maxWeight: number;
  readonly headingFallback: "sans-serif" | "serif";
};

// 21 OFL font pairings ordered from plain utilitarian sans (0) to expressive display serif (1).
export const PAIRINGS: readonly FontPairing[] = [
  { voice: 0.0, heading: "Inter", body: "Inter", maxWeight: 700, headingFallback: "sans-serif" },
  {
    voice: 0.05,
    heading: "IBM Plex Sans",
    body: "IBM Plex Sans",
    maxWeight: 700,
    headingFallback: "sans-serif",
  },
  {
    voice: 0.1,
    heading: "Public Sans",
    body: "Public Sans",
    maxWeight: 700,
    headingFallback: "sans-serif",
  },
  { voice: 0.15, heading: "Geist", body: "Geist", maxWeight: 700, headingFallback: "sans-serif" },
  {
    voice: 0.2,
    heading: "Manrope",
    body: "Manrope",
    maxWeight: 700,
    headingFallback: "sans-serif",
  },
  {
    voice: 0.25,
    heading: "Figtree",
    body: "Figtree",
    maxWeight: 700,
    headingFallback: "sans-serif",
  },
  {
    voice: 0.3,
    heading: "DM Sans",
    body: "DM Sans",
    maxWeight: 700,
    headingFallback: "sans-serif",
  },
  {
    voice: 0.35,
    heading: "Plus Jakarta Sans",
    body: "Plus Jakarta Sans",
    maxWeight: 700,
    headingFallback: "sans-serif",
  },
  {
    voice: 0.4,
    heading: "Outfit",
    body: "Outfit",
    maxWeight: 700,
    headingFallback: "sans-serif",
  },
  {
    voice: 0.45,
    heading: "Space Grotesk",
    body: "Inter",
    maxWeight: 700,
    headingFallback: "sans-serif",
  },
  { voice: 0.5, heading: "Sora", body: "Sora", maxWeight: 700, headingFallback: "sans-serif" },
  {
    voice: 0.55,
    heading: "Source Serif 4",
    body: "Libre Franklin",
    maxWeight: 700,
    headingFallback: "serif",
  },
  {
    voice: 0.6,
    heading: "Newsreader",
    body: "Public Sans",
    maxWeight: 600,
    headingFallback: "serif",
  },
  {
    voice: 0.65,
    heading: "Literata",
    body: "Source Sans 3",
    maxWeight: 700,
    headingFallback: "serif",
  },
  { voice: 0.7, heading: "Fraunces", body: "Figtree", maxWeight: 600, headingFallback: "serif" },
  {
    voice: 0.75,
    heading: "Barlow Condensed",
    body: "Barlow",
    maxWeight: 700,
    headingFallback: "sans-serif",
  },
  {
    voice: 0.8,
    heading: "Bricolage Grotesque",
    body: "Inter",
    maxWeight: 800,
    headingFallback: "sans-serif",
  },
  {
    voice: 0.85,
    heading: "Young Serif",
    body: "Figtree",
    maxWeight: 400,
    headingFallback: "serif",
  },
  {
    voice: 0.9,
    heading: "Instrument Serif",
    body: "Instrument Sans",
    maxWeight: 400,
    headingFallback: "serif",
  },
  {
    voice: 0.95,
    heading: "Playfair Display",
    body: "Mulish",
    maxWeight: 700,
    headingFallback: "serif",
  },
  { voice: 1.0, heading: "Gloock", body: "Work Sans", maxWeight: 400, headingFallback: "serif" },
];

export type DesignPoint = {
  readonly axes: AxisValues;
  readonly hue: number;
  readonly harmony: Harmony;
};

export type AxisRegion = {
  readonly center: number;
  readonly spread: number;
};

export type HueRegion = {
  readonly center: number;
  readonly spread: number;
};

export type DesignRegion = {
  readonly axes: Readonly<Record<Axis, AxisRegion>>;
  readonly hue?: HueRegion;
  readonly harmonies?: readonly Harmony[];
};

export type SampleOptions = {
  readonly minDistance?: number;
  readonly seed?: number;
  readonly maxTries?: number;
};

export type GeneratedDesign = {
  readonly point: DesignPoint;
  readonly defaultTheme: Theme;
  readonly radius: { readonly s: number; readonly m: number; readonly button: number };
  readonly unit: number;
  readonly space: {
    readonly 1: number;
    readonly 2: number;
    readonly 3: number;
    readonly 4: number;
    readonly 6: number;
    readonly 8: number;
    readonly tap: number;
    readonly pageWidth: number;
  };
  readonly scale: {
    readonly s: number;
    readonly m: number;
    readonly l: number;
    readonly xl: number;
  };
  readonly lineHeight: number;
  readonly numbers: "tabular-nums" | "normal";
  readonly pairing: FontPairing;
  readonly headingFont: string;
  readonly bodyFont: string;
  readonly headingWeight: number;
  readonly uppercaseHeadings: boolean;
  readonly headingTracking: string;
  readonly borderWidth: number;
  readonly shadow: string;
  readonly heavy: boolean;
  readonly shadowOffset: number;
  readonly overlap: number;
  readonly accentBand: boolean;
  readonly duration: number;
  readonly lift: number;
  readonly blob: boolean;
  readonly cut: boolean;
  readonly tilt: number;
  readonly shift: number;
  readonly hang: number;
  readonly asymmetric: boolean;
  readonly colors: Readonly<Record<Theme, Colors>>;
};

const clamp = (value: number, lo: number, hi: number): number => Math.min(Math.max(value, lo), hi);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const round2 = (value: number): number => Math.round(value * 100) / 100;
const round3 = (value: number): number => Math.round(value * 1000) / 1000;

export const normalizeHue = (hue: number): number => ((hue % 360) + 360) % 360;

export const hueDistance = (a: number, b: number): number => {
  const diff = Math.abs(normalizeHue(a) - normalizeHue(b));
  return Math.min(diff, 360 - diff);
};

// Mulberry32 deterministic PRNG, matching the prototype.
export const createRng = (seed: number): (() => number) => {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// ---- OKLCH to sRGB and contrast solver ----

const oklchToLinearRgb = (L: number, C: number, h: number): readonly [number, number, number] => {
  const rad = (h * Math.PI) / 180;
  const a = C * Math.cos(rad);
  const b = C * Math.sin(rad);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
};

const inGamut = (rgb: readonly [number, number, number]): boolean =>
  rgb.every((c) => c >= -1e-4 && c <= 1 + 1e-4);

const linearToSrgb = (c: number): number => {
  const clamped = clamp(c, 0, 1);
  return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
};

const srgbByteToLinear = (byte: number): number => {
  const v = byte / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

const bytesLuminance = (r: number, g: number, b: number): number =>
  0.2126 * srgbByteToLinear(r) + 0.7152 * srgbByteToLinear(g) + 0.0722 * srgbByteToLinear(b);

const hexLuminance = (hex: string): number =>
  bytesLuminance(
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16)
  );

const lumContrast = (a: number, b: number): number =>
  a >= b ? (a + 0.05) / (b + 0.05) : (b + 0.05) / (a + 0.05);

const oklchToBytes = (L: number, C: number, h: number): readonly [number, number, number] => {
  const lightness = clamp(L, 0, 1);
  let chroma = Math.max(0, C);
  if (chroma > 0 && !inGamut(oklchToLinearRgb(lightness, chroma, h))) {
    let lo = 0;
    let hi = chroma;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToLinearRgb(lightness, mid, h))) lo = mid;
      else hi = mid;
    }
    chroma = lo;
  }
  const [r, g, b] = oklchToLinearRgb(lightness, chroma, h);
  return [
    Math.round(linearToSrgb(r) * 255),
    Math.round(linearToSrgb(g) * 255),
    Math.round(linearToSrgb(b) * 255),
  ];
};

const bytesToHex = ([r, g, b]: readonly [number, number, number]): string =>
  `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;

export const oklchToHex = (L: number, C: number, h: number): string =>
  bytesToHex(oklchToBytes(L, C, h));

// Extracts the accent hue (0..359) and chroma axis (0..1) from a #rrggbb brand color so the
// generative engine can adopt the brand's hue and saturation while still solving contrast.
export const hexToHueChroma = (
  hex: string
): { readonly hue: number; readonly chroma: number } | null => {
  const trimmed = hex.trim();
  if (!isHexColor(trimmed)) return null;
  const r = srgbByteToLinear(parseInt(trimmed.slice(1, 3), 16));
  const g = srgbByteToLinear(parseInt(trimmed.slice(3, 5), 16));
  const b = srgbByteToLinear(parseInt(trimmed.slice(5, 7), 16));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bLab = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const okChroma = Math.hypot(a, bLab);
  if (okChroma < 1e-4) return { hue: 0, chroma: 0 };
  const hue = Math.round(normalizeHue((Math.atan2(bLab, a) * 180) / Math.PI)) % 360;
  const chroma = round3(clamp((okChroma - 0.05) / (0.2 - 0.05), 0, 1));
  return { hue, chroma };
};

const SOLVE_STEPS = 400;

const solveLightness = (
  C: number,
  h: number,
  against: readonly string[],
  target: number,
  darker: boolean,
  start?: number
): string => {
  const againstLums = against.map(hexLuminance);
  for (let i = 0; i <= SOLVE_STEPS; i++) {
    const L = darker ? 1 - i / SOLVE_STEPS : i / SOLVE_STEPS;
    if (start !== undefined && (darker ? L > start : L < start)) continue;
    const bytes = oklchToBytes(L, C, h);
    const lum = bytesLuminance(bytes[0], bytes[1], bytes[2]);
    if (againstLums.every((bgLum) => lumContrast(lum, bgLum) >= target)) {
      return bytesToHex(bytes);
    }
  }
  const preferred = darker ? "#000000" : "#ffffff";
  const alternate = darker ? "#ffffff" : "#000000";
  const minContrast = (color: string) =>
    Math.min(...against.map((background) => contrastRatio(color, background)));
  return minContrast(preferred) >= minContrast(alternate) ? preferred : alternate;
};

export type PaletteSpec = {
  readonly neutral: readonly [number, number];
  readonly accent: readonly [number, number];
  readonly highlight: readonly [number, number];
  readonly highlightL: number;
  readonly lightBg: readonly [number, number];
  readonly darkBg: readonly [number, number];
};

// Solves every color token in OKLCH so text (>= 7:1), muted/accent/danger/onHighlight (>= 4.5:1),
// and controlBorder/focus (>= 3:1) hold in both light and dark themes.
export const palette = (spec: PaletteSpec, dark: boolean): Colors => {
  const [hn, cn] = spec.neutral;
  const [ha, ca] = spec.accent;
  const [hh, chh] = spec.highlight;
  const bg = dark ? oklchToHex(spec.darkBg[0], cn * 1.6, hn) : oklchToHex(spec.lightBg[0], cn, hn);
  const surface = dark
    ? oklchToHex(spec.darkBg[1], cn * 1.6, hn)
    : oklchToHex(spec.lightBg[1], cn * 0.6, hn);
  const border = dark
    ? oklchToHex(spec.darkBg[1] + 0.085, cn * 1.6, hn)
    : oklchToHex(Math.min(...spec.lightBg) - 0.075, cn * 1.4, hn);
  const grounds: readonly string[] = [bg, surface];
  const text = solveLightness(cn * 1.5, hn, grounds, dark ? 11 : 12, !dark);
  const textMuted = solveLightness(cn * 1.8, hn, grounds, 4.8, !dark, dark ? 0.68 : 0.62);
  const controlBorder = solveLightness(cn * 2, hn, grounds, 3.2, !dark, dark ? 0.5 : 0.75);
  const accent = solveLightness(ca, ha, grounds, 4.7, !dark);
  const initialAccentText = dark ? bg : "#ffffff";
  const accentText =
    contrastRatio(accent, initialAccentText) >= 4.6
      ? initialAccentText
      : solveLightness(cn, hn, [accent], 4.6, dark);
  const danger = solveLightness(0.17, 27, grounds, 4.7, !dark);
  const focus = grounds.every((ground) => contrastRatio(accent, ground) >= 3.2)
    ? accent
    : solveLightness(ca, ha, grounds, 3.2, !dark);
  const highlight = oklchToHex(dark ? 0.82 : spec.highlightL, chh, hh);
  const initialOnHighlight = dark ? bg : text;
  const onHighlight =
    contrastRatio(highlight, initialOnHighlight) >= 4.6
      ? initialOnHighlight
      : solveLightness(cn, hn, [highlight], 4.6, true);
  return {
    bg,
    surface,
    text,
    textMuted,
    border,
    controlBorder,
    accent,
    accentText,
    danger,
    focus,
    highlight,
    onHighlight,
  };
};

// ---- Design synthesis from a point ----

const normalizePoint = (point: DesignPoint): DesignPoint => ({
  axes: Object.fromEntries(AXES.map((axis) => [axis, clamp(point.axes[axis], 0, 1)])) as AxisValues,
  hue: normalizeHue(point.hue),
  harmony: point.harmony,
});

export const design = (rawPoint: DesignPoint): GeneratedDesign => {
  const point = normalizePoint(rawPoint);
  const { axes: p, hue, harmony } = point;
  const r = lerp(0, 20, p.shape ** 1.3);
  const paletteSpec: PaletteSpec = {
    neutral: [lerp(250, 60, p.warmth), lerp(0.002, 0.03, p.chroma) * lerp(0.6, 1.2, p.warmth)],
    accent: [hue, lerp(0.05, 0.2, p.chroma)],
    highlight: [normalizeHue(hue + HARMONY_OFFSETS[harmony]), lerp(0.05, 0.18, p.chroma)],
    highlightL: lerp(0.93, 0.86, p.chroma),
    lightBg: [lerp(0.985, 0.95, p.warmth * p.chroma), 1.0],
    darkBg: [lerp(0.14, 0.24, p.chroma), lerp(0.19, 0.29, p.chroma)],
  };
  const ratio = lerp(1.333, 1.2, p.density) * lerp(0.97, 1.08, p.voice);
  const pairing = PAIRINGS.reduce((best, candidate) =>
    Math.abs(candidate.voice - p.voice) < Math.abs(best.voice - p.voice) ? candidate : best
  );
  const unit = Math.round(lerp(6, 3.5, p.density) * 2) / 2;
  const heavy = p.weight > 0.75 && p.depth > 0.5;
  const shadowOffset = Math.round(lerp(3, 6, p.depth));
  const shadowBlur = Math.round(lerp(0, 24, p.depth));
  const uppercaseHeadings = pairing.heading === "Barlow Condensed";
  const headingFallback =
    pairing.headingFallback === "serif" ? "Georgia, serif" : "system-ui, sans-serif";
  const rawTilt = p.play > 0.3 ? lerp(0, 2.5, (p.play - 0.3) / 0.7) : 0;
  const tiltSign = Math.floor(hue) % 2 === 1 ? 1 : -1;

  return {
    point,
    defaultTheme: p.mood > 0.7 ? "dark" : "light",
    radius: {
      s: Math.round(r * 0.5),
      m: Math.round(r),
      button: p.shape > 0.85 ? 999 : Math.round(r * 0.8),
    },
    unit,
    space: {
      1: Math.round(unit),
      2: Math.max(8, Math.round(unit * 2)),
      3: Math.round(unit * 3),
      4: Math.round(unit * 4),
      6: Math.round(unit * 6),
      8: Math.round(unit * 8),
      tap: Math.max(44, Math.round(lerp(52, 44, p.density))),
      pageWidth: Math.round(lerp(720, 1120, p.density) / 20) * 20,
    },
    scale: {
      s: 0.875,
      m: 1,
      l: round3(ratio ** 1.5),
      xl: round3(ratio ** 3.5),
    },
    lineHeight: round2(lerp(1.65, 1.45, p.density)),
    numbers: p.density > 0.55 ? "tabular-nums" : "normal",
    pairing,
    headingFont: `"${pairing.heading}", ${headingFallback}`,
    bodyFont: `"${pairing.body}", system-ui, sans-serif`,
    headingWeight: Math.min(pairing.maxWeight, Math.round(lerp(500, 800, p.weight) / 100) * 100),
    uppercaseHeadings,
    headingTracking: uppercaseHeadings ? "0.02em" : p.voice > 0.75 ? "-0.01em" : "0",
    borderWidth: Math.round(lerp(1, 3, p.weight)),
    shadow: heavy
      ? `${shadowOffset}px ${shadowOffset}px 0 var(--text)`
      : p.depth < 0.15
        ? "none"
        : `0 ${Math.round(shadowBlur / 3)}px ${shadowBlur}px rgb(0 0 0 / ${lerp(0.06, 0.16, p.depth).toFixed(2)})`,
    heavy,
    shadowOffset,
    overlap: p.depth > 0.55 ? Math.round(lerp(0, 40, (p.depth - 0.55) / 0.45)) : 0,
    accentBand: p.chroma > 0.55,
    duration: Math.round(lerp(120, 240, p.energy)),
    lift: Math.round(lerp(0, 3, p.energy * p.depth)),
    blob: p.shape > 0.7 && p.energy > 0.35,
    cut: p.shape < 0.2 && p.energy > 0.4,
    tilt: rawTilt === 0 ? 0 : round2(rawTilt * tiltSign),
    shift: Math.round(lerp(0, 36, p.play ** 1.5)),
    hang: Math.round(lerp(0, 28, Math.max(0, p.play - 0.4) / 0.6)),
    asymmetric: p.play > 0.5,
    colors: { light: palette(paletteSpec, false), dark: palette(paletteSpec, true) },
  };
};

// ---- Distance and region sampling ----

export const DEFAULT_MIN_DISTANCE = 0.5;
const DEFAULT_MAX_TRIES = 4000;

export const distance = (a: DesignPoint, b: DesignPoint): number => {
  const axisDistance = Math.sqrt(
    AXES.reduce((sum, axis) => sum + (a.axes[axis] - b.axes[axis]) ** 2, 0)
  );
  const normalizedHue = hueDistance(a.hue, b.hue) / 180;
  return axisDistance + normalizedHue * 0.6;
};

export const FULL_REGION: DesignRegion = {
  axes: Object.fromEntries(AXES.map((axis) => [axis, { center: 0.5, spread: 0.5 }])) as Readonly<
    Record<Axis, AxisRegion>
  >,
  harmonies: HARMONIES,
};

const drawCandidate = (region: DesignRegion, rand: () => number): DesignPoint => {
  const axes = Object.fromEntries(
    AXES.map((axis) => {
      const { center, spread } = region.axes[axis];
      const lo = clamp(center - spread, 0, 1);
      const hi = clamp(center + spread, 0, 1);
      return [axis, round3(lerp(lo, hi, rand()))];
    })
  ) as AxisValues;
  const hue = region.hue
    ? normalizeHue(round2(region.hue.center + (rand() * 2 - 1) * clamp(region.hue.spread, 0, 180)))
    : normalizeHue(round2(rand() * 360));
  const pool = region.harmonies && region.harmonies.length > 0 ? region.harmonies : HARMONIES;
  const harmony = pool[Math.floor(rand() * pool.length)];
  return { axes, hue, harmony };
};

// Draws up to `n` points inside `region`, rejecting any candidate closer than `minDistance` to
// `avoid` or to previously accepted points.
export const sample = (
  region: DesignRegion,
  n: number,
  avoid: readonly DesignPoint[] = [],
  options: SampleOptions = {}
): readonly DesignPoint[] => {
  const minDistance = options.minDistance ?? DEFAULT_MIN_DISTANCE;
  const maxTries = options.maxTries ?? DEFAULT_MAX_TRIES;
  const rand = createRng(options.seed ?? 20261121);
  const picked: DesignPoint[] = [];
  for (let tries = 0; picked.length < n && tries < maxTries; tries++) {
    const candidate = drawCandidate(region, rand);
    if (
      avoid.every((other) => distance(candidate, other) >= minDistance) &&
      picked.every((other) => distance(candidate, other) >= minDistance)
    ) {
      picked.push(candidate);
    }
  }
  return picked;
};

// Always returns one point inside `region`: first tries strict `minDistance`, then steps down if
// the region is already crowded, finally picking the candidate farthest from `avoid`.
export const sampleOne = (
  region: DesignRegion,
  avoid: readonly DesignPoint[] = [],
  seed = 20261121
): DesignPoint => {
  for (const factor of [1, 0.7, 0.45, 0.25]) {
    const [hit] = sample(region, 1, avoid, {
      minDistance: DEFAULT_MIN_DISTANCE * factor,
      seed,
      maxTries: 1000,
    });
    if (hit) return hit;
  }
  const rand = createRng(seed);
  let best = drawCandidate(region, rand);
  let bestDist =
    avoid.length === 0 ? Infinity : Math.min(...avoid.map((other) => distance(best, other)));
  for (let i = 0; i < 200; i++) {
    const candidate = drawCandidate(region, rand);
    const d =
      avoid.length === 0 ? Infinity : Math.min(...avoid.map((other) => distance(candidate, other)));
    if (d > bestDist) {
      best = candidate;
      bestDist = d;
    }
  }
  return best;
};

// ---- Legacy style mapping ----

export const STYLE_POINTS: Readonly<Record<string, DesignPoint>> = {
  calm: {
    axes: {
      shape: 0.65,
      chroma: 0.3,
      warmth: 0.45,
      mood: 0.2,
      density: 0.25,
      weight: 0.25,
      depth: 0.35,
      voice: 0.25,
      energy: 0.2,
      play: 0.1,
    },
    hue: 165,
    harmony: "analogous",
  },
  ledger: {
    axes: {
      shape: 0.25,
      chroma: 0.25,
      warmth: 0.2,
      mood: 0.2,
      density: 0.85,
      weight: 0.3,
      depth: 0.1,
      voice: 0.05,
      energy: 0.15,
      play: 0.0,
    },
    hue: 225,
    harmony: "analogous",
  },
  friendly: {
    axes: {
      shape: 0.9,
      chroma: 0.55,
      warmth: 0.85,
      mood: 0.15,
      density: 0.35,
      weight: 0.5,
      depth: 0.3,
      voice: 0.35,
      energy: 0.45,
      play: 0.25,
    },
    hue: 28,
    harmony: "analogous",
  },
  bold: {
    axes: {
      shape: 0.0,
      chroma: 0.75,
      warmth: 0.4,
      mood: 0.3,
      density: 0.45,
      weight: 0.95,
      depth: 0.65,
      voice: 0.75,
      energy: 0.5,
      play: 0.15,
    },
    hue: 230,
    harmony: "complementary",
  },
  editorial: {
    axes: {
      shape: 0.1,
      chroma: 0.2,
      warmth: 0.65,
      mood: 0.2,
      density: 0.2,
      weight: 0.2,
      depth: 0.05,
      voice: 0.6,
      energy: 0.1,
      play: 0.05,
    },
    hue: 220,
    harmony: "analogous",
  },
};

export const DEFAULT_POINT: DesignPoint = STYLE_POINTS.calm;

export const pointForStyle = (id: string): DesignPoint | undefined => STYLE_POINTS[id];

// ---- Plain-English descriptions and shared-piece guides ----

const prominentTraits = (axes: AxisValues): readonly string[] =>
  AXES.flatMap((axis) => {
    const value = axes[axis];
    if (value < 0.33) return [AXIS_SPECS[axis].low];
    if (value > 0.67) return [AXIS_SPECS[axis].high];
    return [];
  });

const capitalize = (text: string): string =>
  text.length > 0 ? text[0].toUpperCase() + text.slice(1) : text;

export const designName = (generated: GeneratedDesign): string => {
  const traits = prominentTraits(generated.point.axes).slice(0, 3);
  return traits.length > 0 ? capitalize(traits.join(", ")) : "Balanced";
};

export const designSummary = (generated: GeneratedDesign): string => {
  const { axes, harmony } = generated.point;
  const tone = axes.warmth > 0.6 ? "warm" : axes.warmth < 0.4 ? "cool" : "neutral";
  const corners =
    generated.radius.button === 999
      ? "pill buttons and rounded cards"
      : generated.radius.m <= 4
        ? "crisp square corners"
        : `${generated.radius.m}px rounded corners`;
  const density = axes.density > 0.6 ? "compact" : axes.density < 0.4 ? "airy" : "balanced";
  const themeNote = generated.defaultTheme === "dark" ? "dark-first" : "light-first";
  return `${capitalize(density)}, ${tone}, ${themeNote} look with ${generated.pairing.heading} over ${generated.pairing.body}, ${corners}, ${generated.borderWidth}px edges, and ${harmony} highlights.`;
};

export const piecesFromDesign = (generated: GeneratedDesign): Style["pieces"] => {
  const { axes } = generated.point;
  const headerBand = generated.accentBand
    ? "Top header band uses --accent background with --accent-text"
    : "Top header band uses --surface background with --text";
  const decoration = generated.blob
    ? " and a subtle decorative --highlight blob behind it (aria-hidden)"
    : generated.cut
      ? " with a subtle diagonal bottom clip-path edge"
      : "";
  const overlapNote =
    generated.overlap > 0
      ? ` The first card overlaps the header band by --band-overlap (${generated.overlap}px).`
      : "";
  const cardBorder = axes.weight > 0.6 ? "var(--text)" : "var(--border)";
  const cardSurface =
    generated.shadow === "none"
      ? `Cards and panels sit on --surface with a --border-width (${generated.borderWidth}px) solid ${cardBorder} border, --radius corners, and no shadow.`
      : `Cards and panels sit on --surface with a --border-width (${generated.borderWidth}px) solid ${cardBorder} border, --radius corners, and box-shadow: var(--shadow).`;
  const playFrameNote =
    generated.asymmetric || generated.shift > 0 || generated.hang > 0
      ? ` Playful offsets use --play-shift (${generated.shift}px) and --play-hang (${generated.hang}px)${generated.asymmetric ? " with an asymmetric 1.45fr / 1fr desktop grid" : ""}: play never changes reading order, never rotates running text, and collapses to one column on phones.`
      : "";
  const compact = axes.density > 0.55;
  const chipTiltNote =
    generated.tilt !== 0
      ? ` Status chips use --highlight fill with --on-highlight text and rotate: var(--play-tilt) (${generated.tilt}deg); never rotate running text.`
      : " Status chips use --highlight fill with --on-highlight text.";

  return {
    frame: `Centered layout capped at --page-width with --space-4 page padding and --space-6 between sections. ${headerBand}${decoration}.${overlapNote} ${cardSurface} Headings use --font-heading at weight --heading-weight${generated.uppercaseHeadings ? " in uppercase" : ""} with letter-spacing var(--heading-tracking).${playFrameNote}`,
    menu: `A bottom bar on a phone with tap targets at least --tap (${generated.space.tap}px) tall; a top bar inside the header on wide screens. The current place stands out with ${generated.radius.button === 999 ? "a filled pill (--accent with --accent-text)" : "a 2px --accent underline and weight 600"}; inactive places use --text-muted or inherit the header band color.`,
    table: `${
      compact
        ? "On wide screens, use a compact table with --text-s --text-muted headers, rows at least --tap tall, hairline --border between rows, and font-variant-numeric: var(--numbers) for figures; collapse to compact cards on phones."
        : "Prefer a list of cards (one record per card, title in --text-l and supporting details in --text-muted); where a table is needed, give cells --space-3 padding and hairline --border between rows."
    }${chipTiltNote}`,
    form: `${
      compact
        ? "Label above the field in --text-s weight 600; short fields sit two per row on screens 768px and up, one column on phones."
        : "One column with label above the field in --text-s weight 600 and --space-4 between fields."
    } Inputs and selects are at least --tap (${generated.space.tap}px) tall with --text-m (16px) text, --border-width solid --control-border, --radius-s corners, and a 3px --focus outline on :focus-visible.`,
    button: `Primary: --accent fill, --accent-text, --radius-button, at least --tap (${generated.space.tap}px) tall, weight 600${generated.heavy ? ", with a --border-width solid --text border and hard 3px offset shadow" : ""}. Secondary: transparent with --border-width solid --control-border. Danger: --danger text, set apart from primary. Transitions use --motion-duration (${generated.duration}ms) and hover lift --hover-lift (${generated.lift}px), both disabled under @media (prefers-reduced-motion: reduce).`,
    empty: `${compact ? "Left-aligned" : "Centered"} inside a --surface card with --space-8 padding: one clear sentence in --text-muted saying what will appear here, followed by the primary button to add the first item.`,
  };
};
