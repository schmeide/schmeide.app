import { z } from "zod";
import { BadInputError, DamagedFileError } from "./errors.ts";
import { isPicture, sniffType } from "./fileTypes.ts";
import { stripMetadata } from "./stripMetadata.ts";

// The page title, icon, main color, and logo a project's app is deployed with. Written into the
// app by the server on every deploy, so no agent tokens are spent and a later agent change cannot
// drop them.

export const TITLE_MAX = 100;
export const ICON_MAX_BYTES = 256 * 1024;
export const LOGO_MAX_BYTES = 512 * 1024;
// Fixed names in the app's frontend/public; the extension follows the content.
export const ICON_FILE = "site-icon";
export const LOGO_FILE = "site-logo";
// Stored in `files.original_name` for per-project logos so generic file listings ignore them.
export const LOGO_FILE_PREFIX = "__schmeide_logo__.";

const ICON_MIME = { png: "image/png", ico: "image/x-icon" } as const;
export type IconType = keyof typeof ICON_MIME;

export const LOGO_TYPES = ["png", "jpeg", "webp"] as const;
export type LogoType = (typeof LOGO_TYPES)[number];
export const LOGO_MIME: Readonly<Record<LogoType, string>> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

export const isLogoType = (value: string): value is LogoType =>
  (LOGO_TYPES as readonly string[]).includes(value);

export const logoFileName = (type: LogoType): string => `${LOGO_FILE_PREFIX}${type}`;
export const isLogoFileName = (name: string): boolean => name.startsWith(LOGO_FILE_PREFIX);

export const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ICO = Buffer.from([0x00, 0x00, 0x01, 0x00]);

// By content, never by the claimed type or file name. SVG (scriptable) is not accepted.
export const iconType = (bytes: Buffer): IconType | undefined =>
  bytes.subarray(0, PNG.length).equals(PNG)
    ? "png"
    : bytes.length > ICO.length && bytes.subarray(0, ICO.length).equals(ICO)
      ? "ico"
      : undefined;

const ICON_REJECTED = `The icon must be a PNG or ICO file of at most ${ICON_MAX_BYTES / 1024} KB`;
const LOGO_REJECTED = `The logo must be a PNG, JPEG, or WebP picture of at most ${LOGO_MAX_BYTES / 1024} KB`;
const COLOR_REJECTED = "Choose a 6-digit hex color like #2d6a4f";

export const siteSchema = z.object({
  id: z.number().int().positive(),
  // Empty means the project name.
  title: z.string().trim().max(TITLE_MAX),
  // Base64 file content; null removes the icon, undefined keeps it.
  icon: z
    .base64()
    .max(Math.ceil(ICON_MAX_BYTES / 3) * 4, ICON_REJECTED)
    .refine((data) => {
      const bytes = Buffer.from(data, "base64");
      return bytes.length <= ICON_MAX_BYTES && iconType(bytes) !== undefined;
    }, ICON_REJECTED)
    .nullable()
    .optional(),
});

export const brandColorSchema = z.string().trim().regex(HEX_COLOR_PATTERN, COLOR_REJECTED);

export const lookSchema = z.object({
  id: z.number().int().positive(),
  // 6-digit hex color; null clears the project's main color, undefined keeps it.
  brandColor: brandColorSchema.nullable().optional(),
  // Base64 PNG, JPEG, or WebP; null removes the logo, undefined keeps it.
  logo: z
    .base64()
    .min(1, LOGO_REJECTED)
    .max(Math.ceil(LOGO_MAX_BYTES / 3) * 4, LOGO_REJECTED)
    .refine((data) => {
      const bytes = Buffer.from(data, "base64");
      if (bytes.length === 0 || bytes.length > LOGO_MAX_BYTES) return false;
      const type = sniffType(bytes);
      return type !== undefined && isPicture(type);
    }, LOGO_REJECTED)
    .nullable()
    .optional(),
});

export const validateAndStripLogo = (
  base64: string
): { readonly type: LogoType; readonly bytes: Buffer } => {
  const raw = Buffer.from(base64, "base64");
  if (raw.length === 0 || raw.length > LOGO_MAX_BYTES) {
    throw new BadInputError(LOGO_REJECTED);
  }
  const type = sniffType(raw);
  if (!type || !isPicture(type) || !isLogoType(type)) {
    throw new BadInputError(LOGO_REJECTED);
  }
  try {
    return { type, bytes: stripMetadata(type, raw) };
  } catch (error) {
    if (error instanceof DamagedFileError) {
      throw new BadInputError(
        "We couldn't open this picture. Save it again or take a new one, then send it again."
      );
    }
    throw error;
  }
};

export const primaryBrandColor = (brandColors: readonly string[]): string | null => {
  for (const color of brandColors) {
    const trimmed = color.trim();
    if (HEX_COLOR_PATTERN.test(trimmed)) return trimmed.toLowerCase();
  }
  return null;
};

export const updateBrandColors = (
  existing: readonly string[],
  brandColor: string | null | undefined
): readonly string[] => {
  if (brandColor === undefined) return existing;
  if (brandColor === null) return [];
  const normalized = brandColor.trim().toLowerCase();
  return [normalized, ...existing.filter((color) => color.trim().toLowerCase() !== normalized)];
};

export const escapeHtml = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char
  );

const ANY_ICON_LINK = /[ \t]*<link\b[^>]*\brel=["']?(?:shortcut )?icon\b[^>]*>[ \t]*\n?/gi;
const OUR_ICON_LINK = new RegExp(`[ \\t]*<link\\b[^>]*/${ICON_FILE}\\.[^>]*>[ \\t]*\\n?`, "gi");

// Sets <title> and the icon link in an index.html. With an icon, it replaces any other icon link;
// without one, it removes only the link it added before, so the app is back to its own default.
export const withSite = (html: string, title: string, icon: IconType | undefined): string => {
  const titleTag = `<title>${escapeHtml(title)}</title>`;
  const titled = /<title\b[^>]*>[\s\S]*?<\/title>/i.test(html)
    ? html.replace(/<title\b[^>]*>[\s\S]*?<\/title>/i, () => titleTag)
    : html.replace(/<\/head>/i, () => `  ${titleTag}\n  </head>`);
  const unlinked = titled.replace(icon ? ANY_ICON_LINK : OUR_ICON_LINK, "");
  if (!icon) return unlinked;
  const link = `<link rel="icon" type="${ICON_MIME[icon]}" href="/${ICON_FILE}.${icon}" />`;
  return unlinked.replace(/<\/head>/i, () => `  ${link}\n  </head>`);
};

const ANY_THEME_COLOR = /[ \t]*<meta\b[^>]*\bname=["']?theme-color["']?[^>]*>[ \t]*\n?/gi;
const OUR_THEME_COLOR = /[ \t]*<meta\b[^>]*\bdata-schmeide-brand\b[^>]*>[ \t]*\n?/gi;
const OUR_BRAND_STYLE =
  /[ \t]*<style\b[^>]*\bid=["']?schmeide-brand["']?[^>]*>[\s\S]*?<\/style>[ \t]*\n?/gi;

// Injects or updates the project's main brand color (<meta name="theme-color"> and --brand-color)
// in index.html, or removes only what Schmeide previously injected when cleared.
export const withBrand = (html: string, brandColor: string | null | undefined): string => {
  const normalized =
    typeof brandColor === "string" && HEX_COLOR_PATTERN.test(brandColor.trim())
      ? brandColor.trim().toLowerCase()
      : null;
  const cleaned = html
    .replace(normalized ? ANY_THEME_COLOR : OUR_THEME_COLOR, "")
    .replace(OUR_BRAND_STYLE, "");
  if (!normalized) return cleaned;
  const meta = `<meta name="theme-color" content="${normalized}" data-schmeide-brand="true" />`;
  const style = `<style id="schmeide-brand">:root { --brand-color: ${normalized}; }</style>`;
  return cleaned.replace(/<\/head>/i, () => `  ${meta}\n    ${style}\n  </head>`);
};
