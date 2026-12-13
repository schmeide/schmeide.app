import { useId, useState } from "react";

import { copy } from "../data/copy";
import type { Project } from "../trpc";

import styles from "./AddressStep.module.css";
import stepStyles from "./Step.module.css";

type AddressEntry = {
  readonly key: "live" | "staging";
  readonly label: string;
  readonly url: string;
};

type CopyState = "idle" | "copied" | "failed";

// One address row with an external "Open" link and a "Copy address" button confirming beside it.
function AddressRow({ entry }: { readonly entry: AddressEntry }) {
  const labelId = useId();
  const [status, setStatus] = useState<CopyState>("idle");
  const copyOf = copy.project.address;

  const onCopy = async () => {
    const ok = await Promise.resolve()
      .then(() => navigator.clipboard.writeText(entry.url))
      .then(
        () => true,
        () => false
      );
    setStatus(ok ? "copied" : "failed");
  };

  return (
    <li className={styles.item}>
      <div role="group" aria-labelledby={labelId}>
        <p id={labelId} className={styles.label}>
          {entry.label}
        </p>
        <p className={styles.url}>{entry.url}</p>
        <div className={stepStyles.actions}>
          <a href={entry.url} target="_blank" rel="noreferrer" className={styles.open}>
            {copyOf.open} <span className={styles.hint}>{copy.project.opensInNewTab}</span>
          </a>
          <button type="button" onClick={() => void onCopy()}>
            {copyOf.copy}
          </button>
          <span role="status" className={stepStyles.muted}>
            {status === "copied" ? copyOf.copied : status === "failed" ? copyOf.copyFailed : ""}
          </span>
        </div>
      </div>
    </li>
  );
}

// Where people open the app: live and staging addresses when running, or an offline/pending note,
// plus a plain-language note about connecting a custom domain later (#59).
export function AddressStep({ project }: { readonly project: Project }) {
  const copyOf = copy.project.address;
  const entries: readonly AddressEntry[] = [
    ...(project.previewUrl
      ? [{ key: "live" as const, label: copyOf.liveLabel, url: project.previewUrl }]
      : []),
    ...(project.stagingUrl
      ? [{ key: "staging" as const, label: copyOf.stagingLabel, url: project.stagingUrl }]
      : []),
  ];

  return (
    <section aria-labelledby="address" className={stepStyles.step}>
      <h2 id="address">{copyOf.title}</h2>
      <p className={stepStyles.muted}>{copyOf.intro}</p>
      {entries.length > 0 ? (
        <ul className={styles.list}>
          {entries.map((entry) => (
            <AddressRow key={entry.key} entry={entry} />
          ))}
        </ul>
      ) : (
        <p className={stepStyles.muted}>
          {project.status === "stopped" || project.status === "taken_offline"
            ? copyOf.offline
            : copyOf.notLiveYet}
        </p>
      )}
      <p className={styles.note}>{copyOf.customDomainNote}</p>
    </section>
  );
}
