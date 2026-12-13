import { useId, useState } from "react";

import { copy } from "../data/copy";
import type { UploadOwner, UploadPurpose } from "../utils/uploads";

import styles from "./WhosePrompt.module.css";

type Props = {
  readonly itemLabel: string;
  readonly allowInApp?: boolean;
  readonly busy?: boolean;
  readonly onChoose: (owner: UploadOwner, purpose: UploadPurpose) => void;
  readonly onCancel?: () => void;
};

// Asked once per picture or website address before anything is uploaded or read.
export function WhosePrompt({
  itemLabel,
  allowInApp = false,
  busy = false,
  onChoose,
  onCancel,
}: Props) {
  const titleId = useId();
  const mineHintId = useId();
  const otherHintId = useId();
  const inAppHintId = useId();
  const [putInApp, setPutInApp] = useState(false);

  return (
    <section aria-labelledby={titleId} className={styles.prompt}>
      <h4 id={titleId} className={styles.title}>
        {copy.attachments.whose.title}
      </h4>
      <p className={styles.subtitle}>{copy.attachments.whose.forItem(itemLabel)}</p>
      {allowInApp && (
        <div className={styles.inApp}>
          <label className={styles.checkboxLabel}>
            <input
              type="checkbox"
              checked={putInApp}
              disabled={busy}
              aria-describedby={inAppHintId}
              onChange={(event) => setPutInApp(event.target.checked)}
            />
            {copy.attachments.inAppCheckbox}
          </label>
          <p id={inAppHintId} className={styles.hint}>
            {copy.attachments.inAppHint}
          </p>
        </div>
      )}
      <div className={styles.choices}>
        <div className={styles.choice}>
          <button
            type="button"
            data-variant="primary"
            disabled={busy}
            aria-describedby={mineHintId}
            onClick={() => onChoose("mine", allowInApp && putInApp ? "in_app" : "reference")}
          >
            {copy.attachments.whose.mine}
          </button>
          <p id={mineHintId} className={styles.hint}>
            {copy.attachments.whose.mineHint}
          </p>
        </div>
        <div className={styles.choice}>
          <button
            type="button"
            disabled={busy || (allowInApp && putInApp)}
            aria-describedby={otherHintId}
            onClick={() => onChoose("someone_else", "reference")}
          >
            {copy.attachments.whose.someoneElse}
          </button>
          <p id={otherHintId} className={styles.hint}>
            {copy.attachments.whose.someoneElseHint}
          </p>
        </div>
      </div>
      {onCancel && (
        <div className={styles.footer}>
          <button type="button" disabled={busy} onClick={onCancel}>
            {copy.attachments.whose.cancel}
          </button>
        </div>
      )}
    </section>
  );
}
