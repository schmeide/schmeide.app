import { useId, type CSSProperties } from "react";

import { copy } from "../data/copy";
import type { GeneratedDesign, Theme } from "../utils/designSpace";
import { designStyleVars, type AppSample, type PreviewViewport } from "../utils/styler";

import styles from "./LiveSample.module.css";

type Props = {
  readonly sample: AppSample;
  readonly generated: GeneratedDesign;
  readonly theme: Theme;
  readonly viewport: PreviewViewport;
};

// A live, interactive sample of the owner's own app, drawn client-side from the generative
// design engine's tokens with no model call and no remote fonts.
export function LiveSample({ sample, generated, theme, viewport }: Props) {
  const inputId = useId();
  const selectId = useId();
  const vars = designStyleVars(generated, theme) as CSSProperties;
  const pillNav = generated.radius.button === 999;

  const frameClass = [styles.frame, viewport === "phone" ? styles.phone : styles.computer].join(
    " "
  );
  const headerClass = [
    styles.header,
    generated.accentBand ? styles.headerAccent : "",
    generated.cut ? styles.headerCut : "",
  ]
    .filter(Boolean)
    .join(" ");
  const bodyClass = [
    styles.body,
    generated.overlap > 0 ? styles.bodyOverlap : "",
    viewport === "computer" ? (generated.asymmetric ? styles.bodyAsymmetric : styles.bodyWide) : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={styles.stage}>
      <section
        aria-label={copy.project.styler.sampleLabel(sample.name)}
        className={frameClass}
        style={vars}
        data-viewport={viewport}
        data-theme={theme}
      >
        <header className={headerClass}>
          {generated.blob && <span aria-hidden="true" className={styles.blob} />}
          <p className={styles.appTitle}>{sample.name}</p>
          <nav aria-label={copy.project.styler.sampleNavLabel} className={styles.nav}>
            <ul className={styles.navList}>
              {sample.nav.map((item, index) => (
                <li key={item}>
                  <span
                    className={[
                      styles.navItem,
                      index === 0 ? (pillNav ? styles.navActivePill : styles.navActive) : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    aria-current={index === 0 ? "page" : undefined}
                  >
                    {item}
                  </span>
                </li>
              ))}
            </ul>
          </nav>
        </header>

        <div className={bodyClass}>
          <div className={styles.card}>
            <p className={styles.sectionHeading}>{sample.heading}</p>
            <ul className={styles.records}>
              {sample.records.map((record) => (
                <li key={record.title} className={styles.record}>
                  <div className={styles.recordText}>
                    <span className={styles.recordTitle}>{record.title}</span>
                    <span className={styles.recordDetail}>{record.detail}</span>
                  </div>
                  <div className={styles.recordMeta}>
                    <span className={styles.amount}>{record.amount}</span>
                    <span className={styles.chip}>{record.status}</span>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          <div
            className={[
              styles.card,
              viewport === "computer" && generated.shift > 0 ? styles.cardShifted : "",
            ]
              .filter(Boolean)
              .join(" ")}
          >
            <p className={styles.sectionHeading}>{sample.formTitle}</p>
            <div className={styles.form}>
              <div className={styles.field}>
                <label htmlFor={inputId} className={styles.label}>
                  {sample.fieldLabel}
                </label>
                <input
                  id={inputId}
                  type="text"
                  defaultValue=""
                  placeholder={sample.fieldPlaceholder}
                  className={styles.input}
                />
              </div>
              <div className={styles.field}>
                <label htmlFor={selectId} className={styles.label}>
                  {sample.selectLabel}
                </label>
                <select
                  id={selectId}
                  defaultValue={sample.selectOptions[0]}
                  className={styles.select}
                >
                  {sample.selectOptions.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </div>
              <div className={styles.buttons}>
                <button
                  type="button"
                  className={[styles.btnPrimary, generated.heavy ? styles.btnPrimaryHeavy : ""]
                    .filter(Boolean)
                    .join(" ")}
                >
                  {copy.project.styler.sampleButtons.primary}
                </button>
                <button type="button" className={styles.btnSecondary}>
                  {copy.project.styler.sampleButtons.secondary}
                </button>
                <button type="button" className={styles.btnDanger}>
                  {copy.project.styler.sampleButtons.danger}
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
