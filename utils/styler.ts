// Pure state machine, sample extractor, accessible value text, and CSS variable mapper for the
// UI Styler (#346). Needs no React.
import {
  AXES,
  AXIS_SPECS,
  DEFAULT_POINT,
  FULL_REGION,
  HARMONIES,
  design,
  designName,
  designSummary,
  distance,
  hexToHueChroma,
  normalizeHue,
  sample,
  sampleOne,
  type Axis,
  type AxisRegion,
  type DesignPoint,
  type DesignRegion,
  type FontPairing,
  type GeneratedDesign,
  type Harmony,
  type Theme,
} from "./designSpace";
import { parseMarkdown, type Block } from "./markdown";

export type SampleRecord = {
  readonly title: string;
  readonly detail: string;
  readonly amount: string;
  readonly status: string;
};

export type AppSample = {
  readonly name: string;
  readonly nav: readonly string[];
  readonly heading: string;
  readonly records: readonly SampleRecord[];
  readonly formTitle: string;
  readonly fieldLabel: string;
  readonly fieldPlaceholder: string;
  readonly selectLabel: string;
  readonly selectOptions: readonly string[];
};

const stripMarkdown = (text: string): string =>
  text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .trim();

const shortLabel = (raw: string): string => {
  const clean = stripMarkdown(raw);
  const beforeSep = clean.split(/[:—–-]\s+/)[0]?.trim() ?? clean;
  const words = beforeSep.split(/\s+/).slice(0, 3).join(" ");
  return words.length > 24 ? `${words.slice(0, 23).trimEnd()}…` : words;
};

const itemsUnderHeading = (
  blocks: readonly Block[],
  names: readonly string[]
): readonly string[] => {
  const targets = new Set(names.map((name) => name.toLowerCase()));
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.kind === "heading" && targets.has(block.text.trim().toLowerCase())) {
      const next = blocks[i + 1];
      if (next?.kind === "list") return next.items;
    }
  }
  return [];
};

const DEFAULT_NAV = ["Overview", "Records", "Schedule", "Settings"] as const;
const DEFAULT_STATUSES = ["Ready", "In progress", "Waiting"] as const;
const DEFAULT_AMOUNTS = ["$120.00", "$85.50", "$240.00"] as const;
const DEFAULT_DETAILS = ["Updated today", "Assigned to Sam", "Due Friday"] as const;

export const extractAppSample = (name: string, spec: string | null): AppSample => {
  const blocks = spec ? parseMarkdown(spec) : [];
  const screenItems = itemsUnderHeading(blocks, ["screens", "pages", "views"]);
  const featureItems = itemsUnderHeading(blocks, ["features", "what it does", "records"]);

  const rawNav = (screenItems.length > 0 ? screenItems : featureItems)
    .map(shortLabel)
    .filter(Boolean)
    .slice(0, 4);
  const nav = rawNav.length >= 2 ? rawNav : [...DEFAULT_NAV];
  const heading = nav[0] ?? "Records";

  const recordSources = (featureItems.length > 0 ? featureItems : screenItems)
    .map(stripMarkdown)
    .filter(Boolean);
  const records: SampleRecord[] = [0, 1, 2].map((index) => {
    const raw = recordSources[index];
    const title = raw
      ? raw.length > 48
        ? `${raw.slice(0, 47).trimEnd()}…`
        : raw
      : `${heading} #${index + 101}`;
    return {
      title,
      detail: DEFAULT_DETAILS[index],
      amount: DEFAULT_AMOUNTS[index],
      status: DEFAULT_STATUSES[index],
    };
  });

  return {
    name,
    nav,
    heading,
    records,
    formTitle: `Add to ${heading.toLowerCase()}`,
    fieldLabel: "Name",
    fieldPlaceholder: `New ${heading.toLowerCase()} item`,
    selectLabel: "Status",
    selectOptions: [...DEFAULT_STATUSES],
  };
};

export type CurrentDesignInfo = {
  readonly point: DesignPoint;
  readonly reason: string;
  readonly region?: DesignRegion;
};

export type StartingPick = {
  readonly id: string;
  readonly point: DesignPoint;
  readonly name: string;
  readonly summary: string;
  readonly isOurPick: boolean;
  readonly reason: string | null;
};

const clamp01 = (value: number): number => Math.min(Math.max(value, 0), 1);

const regionAround = (point: DesignPoint): DesignRegion => ({
  axes: Object.fromEntries(
    AXES.map((axis) => [axis, { center: point.axes[axis], spread: 0.35 }])
  ) as Readonly<Record<Axis, AxisRegion>>,
  hue: { center: point.hue, spread: 90 },
  harmonies: HARMONIES,
});

export const sameDesignPoint = (a: DesignPoint, b: DesignPoint): boolean =>
  a.harmony === b.harmony && distance(a, b) < 1e-4;

export const startingPicks = (
  current: CurrentDesignInfo | null,
  projectId: number,
  defaultReason: string
): readonly StartingPick[] => {
  const firstPoint = current ? design(current.point).point : DEFAULT_POINT;
  const region = current?.region ?? regionAround(firstPoint);
  const seed = Math.max(1, projectId * 2654435761) >>> 0;

  const drawn = [...sample(region, 2, [firstPoint], { minDistance: 0.45, seed })];
  while (drawn.length < 2) {
    const nextSeed = (seed + (drawn.length + 1) * 97) >>> 0;
    const avoid = [firstPoint, ...drawn];
    const fromRegion = sample(region, 1, avoid, { minDistance: 0.25, seed: nextSeed })[0];
    drawn.push(fromRegion ?? sampleOne(FULL_REGION, avoid, nextSeed));
  }

  return [firstPoint, drawn[0], drawn[1]].map((point, index) => {
    const generated = design(point);
    return {
      id: `pick-${index}`,
      point: generated.point,
      name: designName(generated),
      summary: designSummary(generated),
      isOurPick: index === 0,
      reason: index === 0 ? (current?.reason ?? defaultReason) : null,
    };
  });
};

const capitalize = (text: string): string =>
  text.length > 0 ? text[0].toUpperCase() + text.slice(1) : text;

export const axisValueText = (axis: Axis, value: number): string => {
  const pct = Math.round(clamp01(value) * 100);
  const spec = AXIS_SPECS[axis];
  if (pct > 55) return `${capitalize(spec.high)}, ${pct}%`;
  if (pct < 45) return `${capitalize(spec.low)}, ${pct}%`;
  return `Balanced, ${pct}%`;
};

const HUE_NAMES: readonly (readonly [number, string])[] = [
  [15, "red"],
  [40, "orange"],
  [65, "amber"],
  [95, "yellow"],
  [140, "green"],
  [175, "teal"],
  [205, "cyan"],
  [245, "blue"],
  [275, "indigo"],
  [310, "purple"],
  [345, "magenta"],
  [360, "red"],
];

export const hueValueText = (hue: number): string => {
  const degrees = Math.round(normalizeHue(hue));
  const match = HUE_NAMES.find(([limit]) => degrees < limit);
  const color = match ? match[1] : "red";
  return `${degrees} degrees, ${color}`;
};

// Local/self-hosted font stacks only: never triggers remote font requests.
const previewHeadingFont = (pairing: FontPairing): string => {
  if (pairing.headingFallback === "serif") {
    return pairing.voice >= 0.7
      ? '"Young Serif", "Iowan Old Style", Georgia, serif'
      : '"Iowan Old Style", "Palatino Linotype", Georgia, serif';
  }
  return pairing.voice <= 0.25
    ? 'system-ui, -apple-system, "Segoe UI", sans-serif'
    : '"Figtree", ui-sans-serif, system-ui, sans-serif';
};

const previewBodyFont = (pairing: FontPairing): string =>
  pairing.voice <= 0.2
    ? 'system-ui, -apple-system, "Segoe UI", sans-serif'
    : '"Figtree", ui-sans-serif, system-ui, sans-serif';

export const designStyleVars = (
  generated: GeneratedDesign,
  theme: Theme
): Readonly<Record<string, string>> => {
  const colors = generated.colors[theme];
  const cardBorder = generated.point.axes.weight > 0.6 ? colors.text : colors.border;
  const shadow = generated.heavy
    ? `${generated.shadowOffset}px ${generated.shadowOffset}px 0 ${colors.text}`
    : generated.shadow;
  return {
    "--d-bg": colors.bg,
    "--d-surface": colors.surface,
    "--d-text": colors.text,
    "--d-text-muted": colors.textMuted,
    "--d-border": colors.border,
    "--d-card-border": cardBorder,
    "--d-control-border": colors.controlBorder,
    "--d-accent": colors.accent,
    "--d-accent-text": colors.accentText,
    "--d-danger": colors.danger,
    "--d-focus": colors.focus,
    "--d-highlight": colors.highlight,
    "--d-on-highlight": colors.onHighlight,
    "--d-radius": `${generated.radius.m}px`,
    "--d-radius-s": `${generated.radius.s}px`,
    "--d-radius-button": `${generated.radius.button}px`,
    "--d-border-width": `${generated.borderWidth}px`,
    "--d-shadow": shadow,
    "--d-overlap": `${generated.overlap}px`,
    "--d-space-1": `${generated.space[1]}px`,
    "--d-space-2": `${generated.space[2]}px`,
    "--d-space-3": `${generated.space[3]}px`,
    "--d-space-4": `${generated.space[4]}px`,
    "--d-space-6": `${generated.space[6]}px`,
    "--d-space-8": `${generated.space[8]}px`,
    "--d-tap": `${generated.space.tap}px`,
    "--d-scale-s": `${generated.scale.s}rem`,
    "--d-scale-m": `${generated.scale.m}rem`,
    "--d-scale-l": `${generated.scale.l}rem`,
    "--d-scale-xl": `${Math.min(generated.scale.xl, 1.85)}rem`,
    "--d-line-height": String(generated.lineHeight),
    "--d-numbers": generated.numbers,
    "--d-font-heading": previewHeadingFont(generated.pairing),
    "--d-font-body": previewBodyFont(generated.pairing),
    "--d-heading-weight": String(generated.headingWeight),
    "--d-heading-case": generated.uppercaseHeadings ? "uppercase" : "none",
    "--d-heading-tracking": generated.headingTracking,
    "--d-duration": `${generated.duration}ms`,
    "--d-lift": `${generated.lift}px`,
    "--d-tilt": `${generated.tilt}deg`,
    "--d-shift": `${Math.min(generated.shift, 16)}px`,
    "--d-hang": `${Math.min(generated.hang, 14)}px`,
  };
};

export type StylerMode =
  "picks" | "fine_tuning" | "surprise" | "brand_applied" | "chosen" | "skipped";

export type PreviewViewport = "phone" | "computer";
export type ThemeChoice = "auto" | Theme;

export type HistoryEntry = {
  readonly id: number;
  readonly point: DesignPoint;
  readonly label: string;
};

export type StylerState = {
  readonly projectId: number;
  readonly mode: StylerMode;
  readonly picks: readonly StartingPick[];
  readonly history: readonly HistoryEntry[];
  readonly index: number;
  readonly nextId: number;
  readonly seen: readonly DesignPoint[];
  readonly surpriseCount: number;
  readonly brandHex: string;
  readonly brandError: boolean;
  readonly viewport: PreviewViewport;
  readonly themeOverride: ThemeChoice;
  readonly announcement: string;
};

export type StylerAction =
  | { readonly type: "SELECT_PICK"; readonly index: number }
  | { readonly type: "SURPRISE" }
  | { readonly type: "SET_AXIS"; readonly axis: Axis; readonly value: number }
  | { readonly type: "SET_HUE"; readonly hue: number }
  | { readonly type: "SET_HARMONY"; readonly harmony: Harmony }
  | { readonly type: "SET_BRAND_HEX"; readonly hex: string }
  | { readonly type: "APPLY_BRAND"; readonly hex: string }
  | { readonly type: "UNDO" }
  | { readonly type: "REDO" }
  | { readonly type: "JUMP_TO"; readonly index: number }
  | { readonly type: "CHOOSE" }
  | { readonly type: "SKIP" }
  | { readonly type: "SET_VIEWPORT"; readonly viewport: PreviewViewport }
  | { readonly type: "SET_THEME"; readonly theme: Theme };

const MAX_HISTORY = 30;
const MAX_RECENT_LOOKS = 5;

export const createStylerState = (options: {
  readonly projectId: number;
  readonly current: CurrentDesignInfo | null;
  readonly defaultReason: string;
  readonly brandColors?: readonly string[];
}): StylerState => {
  const picks = startingPicks(options.current, options.projectId, options.defaultReason);
  const initialPoint = picks[0].point;
  return {
    projectId: options.projectId,
    mode: "picks",
    picks,
    history: [{ id: 0, point: initialPoint, label: picks[0].name }],
    index: 0,
    nextId: 1,
    seen: picks.map((pick) => pick.point),
    surpriseCount: 0,
    brandHex: options.brandColors?.[0] ?? "",
    brandError: false,
    viewport: "phone",
    themeOverride: "auto",
    announcement: "",
  };
};

export const currentPoint = (state: StylerState): DesignPoint => state.history[state.index].point;
export const canUndo = (state: StylerState): boolean => state.index > 0;
export const canRedo = (state: StylerState): boolean => state.index < state.history.length - 1;

export type RecentLook = {
  readonly historyIndex: number;
  readonly id: number;
  readonly point: DesignPoint;
  readonly label: string;
  readonly active: boolean;
};

// Returns up to the last 5 distinct looks in history so the person can jump back in one click.
export const recentLooks = (state: StylerState): readonly RecentLook[] => {
  const selected: RecentLook[] = [];
  for (let i = state.history.length - 1; i >= 0 && selected.length < MAX_RECENT_LOOKS; i--) {
    const entry = state.history[i];
    if (selected.some((item) => sameDesignPoint(item.point, entry.point))) continue;
    selected.push({
      historyIndex: i,
      id: entry.id,
      point: entry.point,
      label: entry.label,
      active: i === state.index,
    });
  }
  return selected.reverse();
};

const pushPoint = (
  state: StylerState,
  rawPoint: DesignPoint,
  mode: StylerMode,
  announcement: string,
  extra?: Partial<Pick<StylerState, "surpriseCount" | "brandHex" | "brandError" | "themeOverride">>
): StylerState => {
  const generated = design(rawPoint);
  const point = generated.point;
  const branch = state.history.slice(0, state.index + 1);
  const entry: HistoryEntry = { id: state.nextId, point, label: designName(generated) };
  const combined = [...branch, entry];
  const trimmed =
    combined.length > MAX_HISTORY ? combined.slice(combined.length - MAX_HISTORY) : combined;
  const seen = state.seen.some((prior) => sameDesignPoint(prior, point))
    ? state.seen
    : [...state.seen, point];
  return {
    ...state,
    ...extra,
    mode,
    history: trimmed,
    index: trimmed.length - 1,
    nextId: state.nextId + 1,
    seen,
    announcement,
  };
};

export const stylerReducer = (state: StylerState, action: StylerAction): StylerState => {
  switch (action.type) {
    case "SELECT_PICK": {
      const pick = state.picks[action.index];
      if (!pick) return state;
      if (sameDesignPoint(currentPoint(state), pick.point)) {
        return { ...state, mode: "picks", brandError: false };
      }
      return pushPoint(state, pick.point, "picks", `Selected ${pick.name}.`, { brandError: false });
    }
    case "SURPRISE": {
      const nextCount = state.surpriseCount + 1;
      const seed = (state.projectId * 1009 + nextCount * 7919) >>> 0;
      const drawn = sampleOne(FULL_REGION, state.seen, seed);
      const name = designName(design(drawn));
      return pushPoint(state, drawn, "surprise", `Surprise look drawn: ${name}.`, {
        surpriseCount: nextCount,
        brandError: false,
      });
    }
    case "SET_AXIS": {
      const current = currentPoint(state);
      const value = Math.round(clamp01(action.value) * 100) / 100;
      if (Math.abs(current.axes[action.axis] - value) < 1e-4) return state;
      const next: DesignPoint = {
        ...current,
        axes: { ...current.axes, [action.axis]: value },
      };
      return pushPoint(state, next, "fine_tuning", axisValueText(action.axis, value), {
        brandError: false,
        ...(action.axis === "mood" ? { themeOverride: "auto" } : {}),
      });
    }
    case "SET_HUE": {
      const current = currentPoint(state);
      const hue = Math.round(normalizeHue(action.hue));
      if (Math.round(current.hue) === hue) return state;
      const next: DesignPoint = { ...current, hue };
      return pushPoint(state, next, "fine_tuning", `Accent color set to ${hueValueText(hue)}.`, {
        brandError: false,
      });
    }
    case "SET_HARMONY": {
      const current = currentPoint(state);
      if (current.harmony === action.harmony) return state;
      const next: DesignPoint = { ...current, harmony: action.harmony };
      return pushPoint(state, next, "fine_tuning", `Color harmony set to ${action.harmony}.`, {
        brandError: false,
      });
    }
    case "SET_BRAND_HEX":
      return { ...state, brandHex: action.hex, brandError: false };
    case "APPLY_BRAND": {
      const parsed = hexToHueChroma(action.hex);
      if (!parsed) return { ...state, brandHex: action.hex, brandError: true };
      const current = currentPoint(state);
      const next: DesignPoint = {
        ...current,
        hue: parsed.hue,
        axes: { ...current.axes, chroma: parsed.chroma },
      };
      return pushPoint(
        state,
        next,
        "brand_applied",
        `Brand color ${action.hex.trim()} applied with accessible contrast.`,
        { brandHex: action.hex.trim(), brandError: false }
      );
    }
    case "UNDO": {
      if (!canUndo(state)) return state;
      const index = state.index - 1;
      return {
        ...state,
        index,
        mode: "fine_tuning",
        brandError: false,
        announcement: `Undid change. Showing ${state.history[index].label}.`,
      };
    }
    case "REDO": {
      if (!canRedo(state)) return state;
      const index = state.index + 1;
      return {
        ...state,
        index,
        mode: "fine_tuning",
        brandError: false,
        announcement: `Redid change. Showing ${state.history[index].label}.`,
      };
    }
    case "JUMP_TO": {
      const entry = state.history[action.index];
      if (!entry || action.index === state.index) return state;
      return {
        ...state,
        index: action.index,
        mode: "fine_tuning",
        brandError: false,
        announcement: `Showing recent look: ${entry.label}.`,
      };
    }
    case "CHOOSE":
      return {
        ...state,
        mode: "chosen",
        brandError: false,
        announcement: `Saved ${state.history[state.index].label} look.`,
      };
    case "SKIP": {
      const pick = state.picks[0];
      if (sameDesignPoint(currentPoint(state), pick.point)) {
        return {
          ...state,
          mode: "skipped",
          brandError: false,
          announcement: `Keeping Schmeide's pick: ${pick.name}.`,
        };
      }
      return pushPoint(state, pick.point, "skipped", `Keeping Schmeide's pick: ${pick.name}.`, {
        brandError: false,
      });
    }
    case "SET_VIEWPORT":
      return { ...state, viewport: action.viewport };
    case "SET_THEME":
      return { ...state, themeOverride: action.theme };
  }
};
