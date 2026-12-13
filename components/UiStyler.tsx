import { useId, useMemo, useReducer, type CSSProperties } from "react";

import { copy } from "../data/copy";
import type { Design, Project } from "../trpc";
import { appName } from "../utils/appName";
import { AXES, HARMONIES, design, type DesignPoint, type Theme } from "../utils/designSpace";
import {
  axisValueText,
  canRedo,
  canUndo,
  createStylerState,
  currentPoint,
  extractAppSample,
  hueValueText,
  recentLooks,
  sameDesignPoint,
  stylerReducer,
} from "../utils/styler";
import { ErrorNote } from "./ErrorNote";
import { LiveSample } from "./LiveSample";
import { Working } from "./Working";

import stepStyles from "./Step.module.css";
import styles from "./UiStyler.module.css";

type Props = {
  readonly project: Project;
  readonly mode: "setup" | "live";
  readonly current: Design["current"];
  readonly choosing?: boolean;
  readonly onChoose: (point: DesignPoint) => void;
  readonly isSaving: boolean;
  readonly saveError: { readonly message: string } | null;
};

const swatchStyle = (color: string): CSSProperties => ({ "--swatch": color }) as CSSProperties;

const validPickerHex = (value: string, fallback: string): string =>
  /^#[0-9a-f]{6}$/i.test(value.trim()) ? value.trim() : fallback;

// The UI Styler (#346): live sample of the owner's own app, three starting points, "Surprise me",
// undo/redo + recent looks, and plain-language sliders behind "Fine-tune". Shared between setup
// (SpecStep, before approving the spec) and live apps (LookStep).
export function UiStyler({
  project,
  mode,
  current,
  choosing = false,
  onChoose,
  isSaving,
  saveError,
}: Props) {
  const baseId = useId();
  const headingId = `${baseId}-heading`;
  const [state, dispatch] = useReducer(stylerReducer, undefined, () =>
    createStylerState({
      projectId: project.id,
      current: current
        ? { point: current.point, reason: current.reason, region: current.region }
        : null,
      defaultReason: copy.project.styler.defaultReason,
      brandColors: project.brandColors,
    })
  );

  const sample = useMemo(() => extractAppSample(appName(project), project.spec), [project]);

  const point = currentPoint(state);
  const generated = useMemo(() => design(point), [point]);
  const activeTheme: Theme =
    state.themeOverride === "auto" ? generated.defaultTheme : state.themeOverride;
  const recent = recentLooks(state);

  const unchanged =
    current !== null &&
    sameDesignPoint(point, current.point) &&
    (mode === "live" || current.chosenBy === "person");

  const sectionClass = mode === "setup" ? styles.setupCard : stepStyles.step;
  const headingText = mode === "setup" ? copy.project.styler.title : copy.project.look.title;

  if (choosing) {
    return (
      <section aria-labelledby={headingId} className={sectionClass}>
        {mode === "setup" ? (
          <h3 id={headingId}>{headingText}</h3>
        ) : (
          <h2 id={headingId}>{headingText}</h2>
        )}
        <div>
          <Working>{copy.project.styler.choosing}</Working>
        </div>
      </section>
    );
  }

  const handleUseLook = () => {
    onChoose(point);
    dispatch({ type: "CHOOSE" });
  };

  return (
    <section aria-labelledby={headingId} className={sectionClass}>
      <div className={styles.styler}>
        {mode === "setup" ? (
          <h3 id={headingId}>{headingText}</h3>
        ) : (
          <h2 id={headingId}>{headingText}</h2>
        )}

        {mode === "live" && current ? (
          <div>
            <p>
              {copy.project.look.current(current.name)} {current.summary}
            </p>
            <p className={stepStyles.muted}>
              {copy.project.look.why[current.chosenBy](current.reason)}
            </p>
          </div>
        ) : mode === "live" ? (
          <p>{copy.project.look.none}</p>
        ) : (
          <p className={stepStyles.muted}>{copy.project.styler.introSetup}</p>
        )}

        <p role="status" aria-live="polite" className={styles.srOnly}>
          {state.announcement}
        </p>

        <div className={styles.toolbar}>
          <div
            role="group"
            aria-label={copy.project.styler.viewportLabel}
            className={styles.toggleGroup}
          >
            {(["phone", "computer"] as const).map((viewport) => (
              <button
                key={viewport}
                type="button"
                className={styles.toggle}
                aria-pressed={state.viewport === viewport}
                onClick={() => dispatch({ type: "SET_VIEWPORT", viewport })}
              >
                {copy.project.styler.viewport[viewport]}
              </button>
            ))}
          </div>
          <div
            role="group"
            aria-label={copy.project.styler.themeLabel}
            className={styles.toggleGroup}
          >
            {(["light", "dark"] as const).map((theme) => (
              <button
                key={theme}
                type="button"
                className={styles.toggle}
                aria-pressed={activeTheme === theme}
                onClick={() => dispatch({ type: "SET_THEME", theme })}
              >
                {copy.project.styler.theme[theme]}
              </button>
            ))}
          </div>
        </div>

        <LiveSample
          sample={sample}
          generated={generated}
          theme={activeTheme}
          viewport={state.viewport}
        />

        <div className={styles.recentWrap}>
          <p className={styles.groupLabel}>{copy.project.styler.picksLegend}</p>
          <div role="group" aria-label={copy.project.styler.picksLegend} className={styles.picks}>
            {state.picks.map((pick, index) => {
              const pickDesign = design(pick.point);
              const pickColors = pickDesign.colors[activeTheme];
              const selected = sameDesignPoint(point, pick.point);
              return (
                <button
                  key={pick.id}
                  type="button"
                  className={styles.pickCard}
                  aria-pressed={selected}
                  onClick={() => dispatch({ type: "SELECT_PICK", index })}
                >
                  <span className={styles.pickHeader}>
                    {pick.isOurPick && (
                      <span className={styles.pickBadge}>{copy.project.styler.ourPick}</span>
                    )}
                    <span className={styles.swatches} aria-hidden="true">
                      <span className={styles.swatch} style={swatchStyle(pickColors.bg)} />
                      <span className={styles.swatch} style={swatchStyle(pickColors.accent)} />
                      <span className={styles.swatch} style={swatchStyle(pickColors.highlight)} />
                    </span>
                  </span>
                  <span className={styles.pickName}>{pick.name}</span>
                  {pick.reason && <span className={styles.pickReason}>{pick.reason}</span>}
                </button>
              );
            })}
          </div>
        </div>

        <div className={styles.controls}>
          <button type="button" onClick={() => dispatch({ type: "SURPRISE" })} disabled={isSaving}>
            {copy.project.styler.surprise}
          </button>
          <button
            type="button"
            onClick={() => dispatch({ type: "UNDO" })}
            disabled={!canUndo(state) || isSaving}
          >
            {copy.project.styler.undo}
          </button>
          <button
            type="button"
            onClick={() => dispatch({ type: "REDO" })}
            disabled={!canRedo(state) || isSaving}
          >
            {copy.project.styler.redo}
          </button>
        </div>

        {recent.length > 1 && (
          <div className={styles.recentWrap}>
            <p className={styles.groupLabel}>{copy.project.styler.recentLabel}</p>
            <div
              role="group"
              aria-label={copy.project.styler.recentLabel}
              className={styles.recent}
            >
              {recent.map((item) => {
                const itemColors = design(item.point).colors[activeTheme];
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={styles.recentButton}
                    aria-pressed={item.active}
                    onClick={() => dispatch({ type: "JUMP_TO", index: item.historyIndex })}
                  >
                    <span
                      className={styles.swatch}
                      style={swatchStyle(itemColors.accent)}
                      aria-hidden="true"
                    />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <details className={styles.fineTune}>
          <summary>{copy.project.styler.fineTune}</summary>
          <div className={styles.fineTuneBody}>
            <div className={styles.sliders}>
              {AXES.map((axis) => {
                const axisCopy = copy.project.styler.axes[axis];
                const sliderId = `${baseId}-axis-${axis}`;
                const percent = Math.round(point.axes[axis] * 100);
                return (
                  <div key={axis} className={styles.sliderField}>
                    <div className={styles.sliderHeader}>
                      <label htmlFor={sliderId}>{axisCopy.label}</label>
                      <span className={stepStyles.muted}>
                        {axisValueText(axis, point.axes[axis])}
                      </span>
                    </div>
                    <input
                      id={sliderId}
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={percent}
                      aria-valuetext={axisValueText(axis, point.axes[axis])}
                      className={styles.range}
                      onChange={(event) =>
                        dispatch({
                          type: "SET_AXIS",
                          axis,
                          value: Number(event.target.value) / 100,
                        })
                      }
                    />
                    <div className={styles.sliderPoles} aria-hidden="true">
                      <span>{axisCopy.low}</span>
                      <span>{axisCopy.high}</span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className={styles.colorSection}>
              <div className={styles.sliderField}>
                <div className={styles.sliderHeader}>
                  <label htmlFor={`${baseId}-hue`}>{copy.project.styler.hueLabel}</label>
                  <span className={stepStyles.muted}>{hueValueText(point.hue)}</span>
                </div>
                <input
                  id={`${baseId}-hue`}
                  type="range"
                  min={0}
                  max={359}
                  step={1}
                  value={Math.round(point.hue)}
                  aria-valuetext={hueValueText(point.hue)}
                  className={styles.hueRange}
                  onChange={(event) =>
                    dispatch({ type: "SET_HUE", hue: Number(event.target.value) })
                  }
                />
              </div>

              <div className={styles.recentWrap}>
                <p className={styles.groupLabel}>{copy.project.styler.harmonyLabel}</p>
                <div
                  role="group"
                  aria-label={copy.project.styler.harmonyLabel}
                  className={styles.toggleGroup}
                >
                  {HARMONIES.map((harmony) => (
                    <button
                      key={harmony}
                      type="button"
                      className={styles.toggle}
                      aria-pressed={point.harmony === harmony}
                      onClick={() => dispatch({ type: "SET_HARMONY", harmony })}
                    >
                      {copy.project.styler.harmonies[harmony]}
                    </button>
                  ))}
                </div>
              </div>

              <div className={styles.recentWrap}>
                <p className={styles.groupLabel}>{copy.project.styler.brandTitle}</p>
                <p className={stepStyles.muted}>{copy.project.styler.brandHint}</p>
                <div className={styles.brandRow}>
                  <input
                    type="color"
                    aria-label={copy.project.styler.brandPickerLabel}
                    value={validPickerHex(state.brandHex, generated.colors[activeTheme].accent)}
                    className={styles.colorPicker}
                    onChange={(event) => dispatch({ type: "APPLY_BRAND", hex: event.target.value })}
                  />
                  <input
                    type="text"
                    aria-label={copy.project.styler.brandHexLabel}
                    value={state.brandHex}
                    placeholder="#1f6f54"
                    className={styles.hexInput}
                    onChange={(event) =>
                      dispatch({ type: "SET_BRAND_HEX", hex: event.target.value })
                    }
                  />
                  <button
                    type="button"
                    onClick={() => dispatch({ type: "APPLY_BRAND", hex: state.brandHex })}
                  >
                    {copy.project.styler.brandApply}
                  </button>
                </div>
                {state.brandError && (
                  <p className={stepStyles.fieldError}>{copy.project.styler.brandInvalid}</p>
                )}
                {state.mode === "brand_applied" && !state.brandError && (
                  <p className={styles.statusNote}>{copy.project.styler.brandApplied}</p>
                )}
              </div>
            </div>

            <p className={stepStyles.muted}>
              {copy.project.styler.pairingNote(generated.pairing.heading, generated.pairing.body)}
            </p>
            <p className={stepStyles.muted}>{copy.project.styler.accessibleNote}</p>
          </div>
        </details>

        <p className={stepStyles.muted}>
          {mode === "setup" ? copy.project.styler.setupNote : copy.project.look.note}
        </p>

        {state.mode === "skipped" && mode === "setup" && (
          <p className={stepStyles.muted}>{copy.project.styler.skipped}</p>
        )}

        <ErrorNote error={saveError} />

        <div className={stepStyles.actions}>
          <button type="button" onClick={handleUseLook} disabled={unchanged || isSaving}>
            {isSaving ? (
              <Working>{copy.project.styler.savingLook}</Working>
            ) : (
              copy.project.styler.useLook
            )}
          </button>
          {mode === "setup" && (
            <button type="button" onClick={() => dispatch({ type: "SKIP" })} disabled={isSaving}>
              {copy.project.styler.youDecide}
            </button>
          )}
          {state.mode === "chosen" && !isSaving && !saveError && (
            <span className={styles.statusNote} aria-live="polite">
              {mode === "setup" ? copy.project.styler.savedSetup : copy.project.styler.savedLive}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
