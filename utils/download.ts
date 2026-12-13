import { apiUrl } from "./apiUrl";
import { businessHeaders } from "./chosenBusiness";

export type DownloadResult =
  { readonly ok: true } | { readonly ok: false; readonly message: string };

const cleanSlug = (value: string): string =>
  value.replace(/[^a-z0-9-]+/gi, "-").replace(/^-+|-+$/g, "");

export const fallbackArchiveName = (slug: string, suffix: string): string =>
  `${cleanSlug(slug) || "app"}-${suffix}`;

const filenameFromHeader = (header: string | null, fallbackFilename: string): string => {
  const match = header ? /filename="([^"]+)"/i.exec(header) : null;
  return match?.[1] || fallbackFilename;
};

const readErrorMessage = async (response: Response, fallback: string): Promise<string> => {
  try {
    const body = (await response.json()) as { readonly error?: { readonly message?: string } };
    if (typeof body.error?.message === "string" && body.error.message.trim() !== "") {
      return body.error.message;
    }
  } catch {
    // Non-JSON response; use the plain-language fallback.
  }
  return fallback;
};

// Fetches an authenticated file from the API and triggers a browser download via a Blob URL.
export const downloadFromApi = async (
  path: string,
  fallbackFilename: string,
  fallbackError: string
): Promise<DownloadResult> => {
  try {
    const response = await fetch(apiUrl(path), {
      credentials: "include",
      headers: businessHeaders(),
    });
    if (!response.ok) {
      return { ok: false, message: await readErrorMessage(response, fallbackError) };
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement("a");
      link.href = url;
      link.download = filenameFromHeader(
        response.headers.get("content-disposition"),
        fallbackFilename
      );
      link.click();
    } finally {
      URL.revokeObjectURL(url);
    }
    return { ok: true };
  } catch {
    return { ok: false, message: fallbackError };
  }
};
