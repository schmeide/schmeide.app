import type { ReactNode } from "react";

import { copy } from "../data/copy";
import type { ProjectTierInfo, TierCause } from "../trpc";

import styles from "./TierSummary.module.css";

type Props = {
  readonly tier: ProjectTierInfo;
  readonly onFixItem?: (planItemId: number) => void;
  readonly fixDisabled?: boolean;
  readonly children?: ReactNode;
};

const relevantCauses = (info: ProjectTierInfo): readonly TierCause[] => {
  if (info.tier === "build") return [];
  const matching = info.causes.filter((cause) => cause.tier === info.tier);
  return matching.length > 0 ? matching : info.causes;
};

// Shows the project's classification tier under "Before you approve" in plain words, naming the
// exact plan items or spreadsheet columns that triggered it and constructive alternatives when
// Schmeide cannot build it as planned (#263).
export function TierSummary({ tier, onFixItem, fixDisabled = false, children }: Props) {
  const text = copy.project.tier;
  const causes = relevantCauses(tier);
  const alternatives =
    tier.tier === "cant_build"
      ? [
          ...new Set(
            causes
              .map((cause) => cause.alternative)
              .filter((value): value is string => Boolean(value))
          ),
        ]
      : [];

  return (
    <section aria-labelledby="tier-summary" className={styles.box} data-tier={tier.tier}>
      <div className={styles.header}>
        <h3 id="tier-summary">{text.title}</h3>
        <span className={styles.badge}>{text.labels[tier.tier]}</span>
      </div>
      <p className={styles.summary}>{text.summary[tier.tier]}</p>

      {tier.tier !== "build" && causes.length > 0 && (
        <>
          <h4 className={styles.subheading}>{text.causesHeading[tier.tier]}</h4>
          <ul className={styles.list}>
            {causes.map((cause, index) => {
              const { planItemId } = cause;
              return (
                <li
                  key={`${cause.ruleId}-${planItemId ?? index}-${cause.matchedText}`}
                  className={styles.causeRow}
                >
                  <div className={styles.causeBody}>
                    <span className={styles.causeLabel}>{cause.label}</span>
                    {cause.matchedText && (
                      <p className={styles.causeMeta}>
                        {text.causeMatch(text.sources[cause.source], cause.matchedText)}
                      </p>
                    )}
                    {tier.tier === "cant_build" && (
                      <p className={styles.causeExplanation}>{cause.explanation}</p>
                    )}
                  </div>
                  {onFixItem && typeof planItemId === "number" && (
                    <button
                      type="button"
                      className={styles.fix}
                      disabled={fixDisabled}
                      aria-label={copy.project.specFixItemName(cause.matchedText || cause.label)}
                      onClick={() => onFixItem(planItemId)}
                    >
                      {copy.project.specFixItem}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {alternatives.length > 0 && (
        <>
          <h4 className={styles.subheading}>{text.alternativesHeading}</h4>
          <ul className={styles.list}>
            {alternatives.map((alternative) => (
              <li key={alternative}>{alternative}</li>
            ))}
          </ul>
        </>
      )}
      {children}
    </section>
  );
}
