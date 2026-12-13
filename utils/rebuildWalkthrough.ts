import { copy } from "../data/copy";
import type { PlanSection } from "../trpc";
import { formatPlanItemWithSource, MAX_DOCUMENT_BYTES, PLAN_ITEM_MAX } from "./uploads";

export const OWNERSHIP_CHECK_RULE_ID = "check.own_site_or_system" as const;
export const ACCEPT_EXPORTS = ".csv,.xlsx";

export type ScreenNeedDecision = "keep" | "differently" | "leave_behind";

export type WalkthroughProposal = {
  readonly section: PlanSection;
  readonly text: string;
};

export type WalkthroughScreen = {
  readonly key: string;
  readonly displayName: string;
  readonly whatYouDo: string;
  readonly decision: ScreenNeedDecision;
  readonly changeNote: string;
  readonly proposals: readonly WalkthroughProposal[];
  readonly status: "uploading" | "reading" | "ready" | "unreadable";
  readonly errorMessage: string | null;
};

export type WalkthroughExportField = {
  readonly id: string;
  readonly text: string;
  readonly sourceName: string;
  readonly keep: boolean;
};

export type WalkthroughPlanItem = {
  readonly section: PlanSection;
  readonly text: string;
};

export type WalkthroughPartition = {
  readonly keptScreens: readonly WalkthroughScreen[];
  readonly leftBehindScreens: readonly WalkthroughScreen[];
  readonly keptFields: readonly WalkthroughExportField[];
  readonly leftBehindFields: readonly WalkthroughExportField[];
  readonly allScreensLeftBehind: boolean;
  readonly hasLeftBehind: boolean;
};

const EXPORT_MIMES: ReadonlySet<string> = new Set([
  "text/csv",
  "application/csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

const GENERIC_EXPORT_MIMES: ReadonlySet<string> = new Set([
  "",
  "application/octet-stream",
  "application/vnd.ms-excel",
]);

const EXPORT_EXTENSIONS: ReadonlySet<string> = new Set([".csv", ".xlsx"]);

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
};

export type ExportValidationResult =
  { readonly ok: true } | { readonly ok: false; readonly message: string };

export const validateExportFile = (
  file: Pick<File, "name" | "type" | "size">
): ExportValidationResult => {
  if (file.size === 0) {
    return { ok: false, message: copy.rebuild.errors.emptyExport };
  }
  const mime = file.type.split(";")[0].trim().toLowerCase();
  const ext = extensionOf(file.name);
  const validType =
    EXPORT_MIMES.has(mime) || (GENERIC_EXPORT_MIMES.has(mime) && EXPORT_EXTENSIONS.has(ext));
  if (!validType) {
    return { ok: false, message: copy.rebuild.errors.unsupportedExport };
  }
  if (file.size > MAX_DOCUMENT_BYTES) {
    return { ok: false, message: copy.rebuild.errors.tooLargeExport };
  }
  return { ok: true };
};

export const partitionWalkthrough = (
  screens: readonly WalkthroughScreen[],
  exportFields: readonly WalkthroughExportField[]
): WalkthroughPartition => {
  const keptScreens = screens.filter((screen) => screen.decision !== "leave_behind");
  const leftBehindScreens = screens.filter((screen) => screen.decision === "leave_behind");
  const keptFields = exportFields.filter((field) => field.keep);
  const leftBehindFields = exportFields.filter((field) => !field.keep);
  return {
    keptScreens,
    leftBehindScreens,
    keptFields,
    leftBehindFields,
    allScreensLeftBehind: screens.length > 0 && keptScreens.length === 0,
    hasLeftBehind: leftBehindScreens.length > 0 || leftBehindFields.length > 0,
  };
};

const clampPlanText = (text: string): string => {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= PLAN_ITEM_MAX) return clean;
  return `${clean.slice(0, PLAN_ITEM_MAX - 1).trimEnd()}…`;
};

const formatScreenPlanText = (screen: WalkthroughScreen): string => {
  const name = screen.displayName.trim() || "Screen";
  const whatYouDo = screen.whatYouDo.trim();
  const changeNote = screen.decision === "differently" ? screen.changeNote.trim() : "";
  const base = whatYouDo ? `${name}: ${whatYouDo}` : name;
  const full = changeNote ? `${base} (change: ${changeNote})` : base;
  return clampPlanText(full);
};

export const buildWalkthroughPlanItems = (
  screens: readonly WalkthroughScreen[],
  exportFields: readonly WalkthroughExportField[]
): readonly WalkthroughPlanItem[] => {
  const { keptScreens, keptFields } = partitionWalkthrough(screens, exportFields);
  const items: WalkthroughPlanItem[] = [];
  const seen = new Set<string>();

  const pushUnique = (section: PlanSection, text: string) => {
    const clean = text.trim();
    if (!clean) return;
    const dedupeKey = `${section}:${clean.toLowerCase()}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    items.push({ section, text: clean });
  };

  for (const screen of keptScreens) {
    pushUnique("screens", formatScreenPlanText(screen));
    const sourceLabel = screen.displayName.trim() || "Screen";
    for (const proposal of screen.proposals) {
      pushUnique(proposal.section, formatPlanItemWithSource(proposal.text, sourceLabel));
    }
  }

  for (const field of keptFields) {
    pushUnique("keeps", formatPlanItemWithSource(field.text, field.sourceName));
  }

  return items;
};

let pendingRebuildMode = false;

export const setPendingRebuildMode = (active: boolean): void => {
  pendingRebuildMode = active;
};

export const peekPendingRebuildMode = (): boolean => pendingRebuildMode;

export const consumePendingRebuildMode = (): boolean => {
  const current = pendingRebuildMode;
  pendingRebuildMode = false;
  return current;
};

export const clearPendingRebuildMode = (): void => {
  pendingRebuildMode = false;
};
