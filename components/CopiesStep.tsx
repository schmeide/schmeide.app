import { useState } from "react";

import { copy } from "../data/copy";
import type { Project } from "../trpc";
import { apiUrl } from "../utils/apiUrl";
import { businessHeaders } from "../utils/chosenBusiness";
import { Working } from "./Working";

import styles from "./CopiesStep.module.css";
import stepStyles from "./Step.module.css";

type DownloadState = "idle" | "preparing" | "ready";

const filenameFromHeader = (header: string | null, fallbackSlug: string): string => {
  const match = header ? /filename="([^"]+)"/i.exec(header) : null;
  if (match?.[1]) return match[1];
  const clean = fallbackSlug.replace(/[^a-z0-9-]+/gi, "-").replace(/^-+|-+$/g, "");
  return `${clean || "app"}-code.zip`;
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

// Lets the owner download a clean zip archive of the app's built code, confirming state beside its
// own button, with a note about app information downloads (#58 / #85).
export function CopiesStep({ project }: { readonly project: Project }) {
  const copyOf = copy.project.copies;
  const [state, setState] = useState<DownloadState>("idle");
  const [error, setError] = useState<string | null>(null);

  const downloadCode = async () => {
    setState("preparing");
    setError(null);
    try {
      const response = await fetch(apiUrl(`/projects/${project.id}/code.zip`), {
        credentials: "include",
        headers: businessHeaders(),
      });
      if (!response.ok) {
        setError(await readErrorMessage(response, copyOf.failed));
        setState("idle");
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = filenameFromHeader(
          response.headers.get("content-disposition"),
          project.slug
        );
        link.click();
      } finally {
        URL.revokeObjectURL(url);
      }
      setState("ready");
    } catch {
      setError(copyOf.failed);
      setState("idle");
    }
  };

  return (
    <section aria-labelledby="copies" className={stepStyles.step}>
      <h2 id="copies">{copyOf.title}</h2>
      <p className={stepStyles.muted}>{copyOf.intro}</p>
      <div className={stepStyles.actions}>
        <button type="button" onClick={() => void downloadCode()} disabled={state === "preparing"}>
          {copyOf.downloadCode}
        </button>
        <span role="status" className={styles.status}>
          {state === "preparing" ? (
            <Working>{copyOf.preparing}</Working>
          ) : state === "ready" ? (
            copyOf.ready
          ) : (
            ""
          )}
        </span>
      </div>
      {error && (
        <p role="alert" className={`${stepStyles.fieldError} ${styles.error}`}>
          {error}
        </p>
      )}
      <p className={styles.note}>{copyOf.informationNote}</p>
    </section>
  );
}
