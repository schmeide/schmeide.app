import { useState } from "react";

import { copy } from "../data/copy";
import type { Project } from "../trpc";
import { downloadFromApi, fallbackArchiveName } from "../utils/download";
import { pathTo } from "../utils/routes";
import { Link } from "./Link";
import { Working } from "./Working";

import styles from "./CopiesStep.module.css";
import stepStyles from "./Step.module.css";

type DownloadState = "idle" | "preparing" | "ready";

// Lets the owner download clean zip archives of the app's built code and stored information,
// confirming state beside each button, and links to the full Information view (#58 / #85).
export function CopiesStep({ project }: { readonly project: Project }) {
  const copyOf = copy.project.copies;
  const [codeState, setCodeState] = useState<DownloadState>("idle");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [dataState, setDataState] = useState<DownloadState>("idle");
  const [dataError, setDataError] = useState<string | null>(null);

  const downloadCode = async () => {
    setCodeState("preparing");
    setCodeError(null);
    const result = await downloadFromApi(
      `/projects/${project.id}/code.zip`,
      fallbackArchiveName(project.slug, "code.zip"),
      copyOf.failed
    );
    if (result.ok) {
      setCodeState("ready");
    } else {
      setCodeError(result.message);
      setCodeState("idle");
    }
  };

  const downloadInformation = async () => {
    setDataState("preparing");
    setDataError(null);
    const result = await downloadFromApi(
      `/projects/${project.id}/data.zip`,
      fallbackArchiveName(project.slug, "data.zip"),
      copyOf.informationFailed
    );
    if (result.ok) {
      setDataState("ready");
    } else {
      setDataError(result.message);
      setDataState("idle");
    }
  };

  return (
    <section aria-labelledby="copies" className={stepStyles.step}>
      <h2 id="copies">{copyOf.title}</h2>
      <p className={stepStyles.muted}>{copyOf.intro}</p>

      <div className={styles.group}>
        <div className={stepStyles.actions}>
          <button
            type="button"
            onClick={() => void downloadCode()}
            disabled={codeState === "preparing"}
          >
            {copyOf.downloadCode}
          </button>
          <span role="status" className={styles.status}>
            {codeState === "preparing" ? (
              <Working>{copyOf.preparing}</Working>
            ) : codeState === "ready" ? (
              copyOf.ready
            ) : (
              ""
            )}
          </span>
        </div>
        {codeError && (
          <p role="alert" className={`${stepStyles.fieldError} ${styles.error}`}>
            {codeError}
          </p>
        )}

        <div className={stepStyles.actions}>
          <button
            type="button"
            onClick={() => void downloadInformation()}
            disabled={dataState === "preparing"}
          >
            {copyOf.downloadInformation}
          </button>
          <span role="status" className={styles.status}>
            {dataState === "preparing" ? (
              <Working>{copyOf.preparing}</Working>
            ) : dataState === "ready" ? (
              copyOf.ready
            ) : (
              ""
            )}
          </span>
        </div>
        {dataError && (
          <p role="alert" className={`${stepStyles.fieldError} ${styles.error}`}>
            {dataError}
          </p>
        )}
      </div>

      <p className={styles.manageLink}>
        <Link to={pathTo("projectInformation", { id: project.id })}>
          {copyOf.manageInformation}
        </Link>
      </p>
    </section>
  );
}
