import { copy } from "../data/copy";
import type { FileReadResult, PlanSection, ProjectFile, WebsiteReadResult } from "../trpc";
import { apiUrl } from "./apiUrl";
import { BUSINESS_HEADER, businessHeaders } from "./chosenBusiness";

const MB = 1024 * 1024;
export const MAX_PICTURE_BYTES = 5 * MB;
export const MAX_DOCUMENT_BYTES = 10 * MB;
export const MAX_ATTACHED_FILES = 10;
export const PLAN_ITEM_MAX = 300;
export const FILE_NAME_MAX = 200;

export const ACCEPT_ALL = "image/*,.pdf,.csv,.xlsx";
export const ACCEPT_PICTURES = "image/*";

export type UploadOwner = "mine" | "someone_else";
export type UploadPurpose = "reference" | "in_app";
export type FileKind = "picture" | "document";

export type UploadedFile = ProjectFile;

const PICTURE_MIMES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
]);

const DOCUMENT_MIMES: ReadonlySet<string> = new Set([
  "application/pdf",
  "text/csv",
  "application/csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

const GENERIC_MIMES: ReadonlySet<string> = new Set([
  "",
  "application/octet-stream",
  "application/vnd.ms-excel",
]);

const EXTENSION_KIND: Readonly<Record<string, FileKind>> = {
  ".png": "picture",
  ".jpg": "picture",
  ".jpeg": "picture",
  ".webp": "picture",
  ".pdf": "document",
  ".csv": "document",
  ".xlsx": "document",
};

const EXTENSION_MIME: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".csv": "text/csv",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
};

const detectKind = (file: Pick<File, "name" | "type">): FileKind | null => {
  const mime = file.type.split(";")[0].trim().toLowerCase();
  if (PICTURE_MIMES.has(mime)) return "picture";
  if (DOCUMENT_MIMES.has(mime)) return "document";
  if (GENERIC_MIMES.has(mime)) {
    return EXTENSION_KIND[extensionOf(file.name)] ?? null;
  }
  return null;
};

const contentTypeFor = (file: Pick<File, "name" | "type">): string => {
  const mime = file.type.split(";")[0].trim().toLowerCase();
  if (PICTURE_MIMES.has(mime) || DOCUMENT_MIMES.has(mime)) return mime;
  return EXTENSION_MIME[extensionOf(file.name)] ?? "application/octet-stream";
};

export type ValidationResult =
  | { readonly ok: true; readonly kind: FileKind }
  | {
      readonly ok: false;
      readonly reason: "empty" | "unsupported_type" | "too_large";
      readonly message: string;
    };

export const validateUploadFile = (
  file: Pick<File, "name" | "type" | "size">,
  options: { readonly picturesOnly?: boolean } = {}
): ValidationResult => {
  const picturesOnly = options.picturesOnly ?? false;
  if (file.size === 0) {
    return { ok: false, reason: "empty", message: copy.attachments.errors.empty };
  }
  const kind = detectKind(file);
  if (!kind || (picturesOnly && kind !== "picture")) {
    return {
      ok: false,
      reason: "unsupported_type",
      message: picturesOnly
        ? copy.attachments.errors.unsupportedPictures
        : copy.attachments.errors.unsupportedAll,
    };
  }
  const limit = kind === "picture" ? MAX_PICTURE_BYTES : MAX_DOCUMENT_BYTES;
  if (file.size > limit) {
    return {
      ok: false,
      reason: "too_large",
      message: picturesOnly
        ? copy.attachments.errors.tooLargePictures
        : copy.attachments.errors.tooLargeAll,
    };
  }
  return { ok: true, kind };
};

export const defaultAltFromFilename = (filename: string): string => {
  const base = filename.split(/[/\\]/).at(-1)?.trim() ?? "";
  return base.slice(0, FILE_NAME_MAX) || "picture";
};

export class UploadError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "UploadError";
    this.code = code;
  }
}

export type UploadProjectFileOptions = {
  readonly projectId: number;
  readonly file: File;
  readonly owner: UploadOwner;
  readonly purpose?: UploadPurpose;
  readonly name?: string;
  readonly businessId?: number | null;
  readonly fetchImpl?: typeof fetch;
};

const parseUploadBody = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    return null;
  }
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

const hydrateFile = (raw: Readonly<Record<string, unknown>>): UploadedFile => ({
  id: Number(raw.id),
  projectId: Number(raw.projectId),
  uploadedBy: typeof raw.uploadedBy === "string" ? raw.uploadedBy : null,
  owner: raw.owner === "mine" ? "mine" : "someone_else",
  purpose: raw.purpose === "in_app" ? "in_app" : "reference",
  type: raw.type as UploadedFile["type"],
  size: Number(raw.size),
  originalName: String(raw.originalName ?? ""),
  displayName: String(raw.displayName ?? ""),
  createdAt: raw.createdAt instanceof Date ? raw.createdAt : new Date(String(raw.createdAt)),
  updatedAt: raw.updatedAt instanceof Date ? raw.updatedAt : new Date(String(raw.updatedAt)),
});

export const uploadProjectFile = async ({
  projectId,
  file,
  owner,
  purpose = "reference",
  name,
  businessId,
  fetchImpl = fetch,
}: UploadProjectFileOptions): Promise<UploadedFile> => {
  const params = new URLSearchParams({
    name: (name ?? file.name).trim() || defaultAltFromFilename(file.name),
    owner,
    purpose,
  });
  const business =
    typeof businessId === "number" ? { [BUSINESS_HEADER]: String(businessId) } : businessHeaders();
  const response = await fetchImpl(apiUrl(`/projects/${projectId}/files?${params.toString()}`), {
    method: "POST",
    credentials: "include",
    headers: {
      ...business,
      "content-type": contentTypeFor(file),
    },
    body: file,
  });
  const data = await parseUploadBody(response);
  if (response.ok && isRecord(data) && isRecord(data.file)) {
    return hydrateFile(data.file);
  }
  const errorBody = isRecord(data) && isRecord(data.error) ? data.error : null;
  const code = typeof errorBody?.code === "string" ? errorBody.code : "failed";
  const message =
    typeof errorBody?.message === "string" && errorBody.message
      ? errorBody.message
      : copy.attachments.errors.uploadFailed;
  throw new UploadError(code, message);
};

export type ProposalGroup = "business_details" | PlanSection;

export type SelectableProposal = {
  readonly id: string;
  readonly section: PlanSection;
  readonly group: ProposalGroup;
  readonly text: string;
  readonly sourceLabel: string;
  readonly checked: boolean;
};

type RawProposal = { readonly section: PlanSection; readonly text: string };

export const formatProposalItems = (
  proposals: readonly RawProposal[],
  sourceLabel: string
): readonly SelectableProposal[] =>
  proposals.map((item, index) => ({
    id: `${item.section}:${index}:${item.text}`,
    section: item.section,
    group: item.section,
    text: item.text,
    sourceLabel,
    checked: true,
  }));

export const hostFromAddress = (address: string): string => {
  try {
    const withScheme = /^https?:\/\//i.test(address) ? address : `https://${address}`;
    return new URL(withScheme).hostname.replace(/^www\./i, "") || address;
  } catch {
    return address;
  }
};

type ReadWebsiteSuccess = Extract<WebsiteReadResult, { readonly status: "read" }>;

export const formatWebsiteProposals = (
  result: Pick<ReadWebsiteSuccess, "address" | "proposals">
): readonly SelectableProposal[] => {
  const sourceLabel = hostFromAddress(result.address);
  const details: SelectableProposal[] = [];

  if (result.proposals.whose === "mine") {
    const { businessName, logoUrl, colors, offers } = result.proposals;
    if (businessName) {
      details.push({
        id: `business_details:name:${businessName}`,
        section: "business",
        group: "business_details",
        text: `Business name: ${businessName}`,
        sourceLabel,
        checked: true,
      });
    }
    if (logoUrl) {
      details.push({
        id: `business_details:logo:${sourceLabel}`,
        section: "business",
        group: "business_details",
        text: `Logo found on ${sourceLabel}`,
        sourceLabel,
        checked: true,
      });
    }
    if (colors.length > 0) {
      details.push({
        id: `business_details:colors:${colors.join(",")}`,
        section: "business",
        group: "business_details",
        text: `Brand colors: ${colors.join(", ")}`,
        sourceLabel,
        checked: true,
      });
    }
    offers.forEach((offer, index) => {
      details.push({
        id: `business_details:offer:${index}:${offer}`,
        section: "business",
        group: "business_details",
        text: `Offers: ${offer}`,
        sourceLabel,
        checked: true,
      });
    });
  }

  return [...details, ...formatProposalItems(result.proposals.features, sourceLabel)];
};

export const formatPlanItemWithSource = (text: string, sourceLabel: string): string => {
  const cleanText = text.trim();
  const cleanSource = sourceLabel.trim();
  if (!cleanSource) return cleanText.slice(0, PLAN_ITEM_MAX);
  const suffix = ` (from ${cleanSource})`;
  if (cleanText.endsWith(suffix)) return cleanText.slice(0, PLAN_ITEM_MAX);
  if (cleanText.length + suffix.length <= PLAN_ITEM_MAX) return `${cleanText}${suffix}`;
  const available = Math.max(1, PLAN_ITEM_MAX - suffix.length - 1);
  return `${cleanText.slice(0, available).trimEnd()}…${suffix}`;
};

type WebsiteFailureReason = Extract<WebsiteReadResult, { readonly status: "failed" }>["reason"];
type FileFailureReason = Extract<FileReadResult, { readonly status: "failed" }>["reason"];

export const mapWebsiteError = (reason: WebsiteFailureReason): string => {
  switch (reason) {
    case "needs_sign_in":
    case "blocks_readers":
      return copy.attachments.errors.websiteBlocked;
    case "unreachable":
    case "refused_address":
      return copy.attachments.errors.websiteUnreachable;
    case "nothing_found":
      return copy.attachments.errors.websiteNothingFound;
  }
};

export const mapFileReadError = (reason: FileFailureReason, fallback?: string): string => {
  switch (reason) {
    case "unreadable":
      return copy.attachments.errors.unreadablePicture;
    case "unreadable_file":
      return copy.attachments.errors.unreadableFile;
    case "nothing_found":
      return copy.attachments.errors.nothingFoundFile;
    case "unavailable":
      return fallback || copy.attachments.errors.unavailableFile;
  }
};

export type QueuedPicture = {
  readonly file: File;
  readonly displayName: string;
  readonly owner: UploadOwner | null;
};

export type PendingStartInputs = {
  readonly files: readonly QueuedPicture[];
  readonly website: string;
};

const pendingByProject = new Map<number, PendingStartInputs>();

export const setPendingInputs = (projectId: number, inputs: PendingStartInputs): void => {
  const website = inputs.website.trim();
  if (inputs.files.length === 0 && website === "") {
    pendingByProject.delete(projectId);
    return;
  }
  pendingByProject.set(projectId, { files: [...inputs.files], website });
};

export const peekPendingInputs = (projectId: number): PendingStartInputs | null =>
  pendingByProject.get(projectId) ?? null;

export const consumePendingInputs = (projectId: number): PendingStartInputs | null => {
  const found = pendingByProject.get(projectId) ?? null;
  if (found) pendingByProject.delete(projectId);
  return found;
};

export const clearPendingInputs = (projectId: number): void => {
  pendingByProject.delete(projectId);
};
