import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { copy } from "../data/copy";
import { useTRPC, type HeadsUpItem, type HeadsUpLevel, type ProjectHeadsUps } from "../trpc";
import { pathTo } from "../utils/routes";
import { ErrorNote } from "./ErrorNote";
import { Link } from "./Link";

import styles from "./HeadsUpList.module.css";

// Accepts both project-level HeadsUpItem (from projects.headsUps) and ad-hoc matches (from
// projects.checkHeadsUp) where confirmation metadata may not yet be attached.
export type HeadsUpDisplayItem = Omit<HeadsUpItem, "confirmed" | "confirmedAt" | "confirmedBy"> & {
  readonly confirmed?: boolean;
  readonly confirmedAt?: Date | null;
  readonly confirmedBy?: string | null;
};

const confirmedDate = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});

export const formatHeadsUpDate = (value: Date): string => confirmedDate.format(value);

function LevelIcon({ level }: { readonly level: HeadsUpLevel }) {
  if (level === "note") {
    return (
      <svg
        aria-hidden="true"
        focusable="false"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={styles.icon}
      >
        <circle cx="8" cy="8" r="6.25" />
        <path d="M8 7.25v3.5" />
        <circle cx="8" cy="4.75" r="0.5" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (level === "check") {
    return (
      <svg
        aria-hidden="true"
        focusable="false"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={styles.icon}
      >
        <path d="M8 1.75 2.75 4v4c0 3.1 2.2 5.4 5.25 6.25 3.05-.85 5.25-3.15 5.25-6.25V4L8 1.75Z" />
        <path d="m5.75 8.25 1.5 1.5 3-3.25" />
      </svg>
    );
  }
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={styles.icon}
    >
      <circle cx="8" cy="8" r="6.25" />
      <path d="m3.75 3.75 8.5 8.5" />
    </svg>
  );
}

// Standing reminder that heads-ups are general information, not legal advice (#50).
export function HeadsUpDisclaimer() {
  return (
    <p className={styles.disclaimer}>
      {copy.project.headsUps.disclaimer}{" "}
      <Link to={pathTo("acceptableUse")}>{copy.project.headsUps.acceptableUseLink}</Link>
    </p>
  );
}

type Props = {
  readonly items: readonly HeadsUpDisplayItem[];
  readonly projectId?: number;
  readonly title?: string;
  readonly compact?: boolean;
  readonly showDisclaimer?: boolean;
  readonly disabled?: boolean;
  readonly onPickAlternative?: (alternative: string) => void;
  readonly onConfirmed?: (updated: ProjectHeadsUps) => void;
};

// Displays calm, plain-language Note, Check, and Can't build heads-ups with both an icon and a
// visible word, interactive Check confirmations, and constructive alternatives (#50).
export function HeadsUpList({
  items,
  projectId,
  title,
  compact = false,
  showDisclaimer = true,
  disabled = false,
  onPickAlternative,
  onConfirmed,
}: Props) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const headingId = useId();
  const [pendingRuleId, setPendingRuleId] = useState<string | null>(null);
  const [localConfirmed, setLocalConfirmed] = useState<ReadonlyMap<string, Date | null>>(
    () => new Map()
  );

  const confirmCheck = useMutation(
    trpc.projects.confirmCheck.mutationOptions({
      onSuccess: (updated, variables) => {
        if (projectId !== undefined) {
          queryClient.setQueryData(trpc.projects.headsUps.queryKey({ id: projectId }), updated);
          void queryClient.invalidateQueries({
            queryKey: trpc.projects.needsAttention.queryKey(),
          });
        }
        const matched = updated.confirmations.find((entry) => entry.ruleId === variables.ruleId);
        setLocalConfirmed((current) => {
          const next = new Map(current);
          next.set(variables.ruleId, matched?.confirmedAt ?? null);
          return next;
        });
        onConfirmed?.(updated);
      },
      onSettled: () => {
        setPendingRuleId(null);
      },
    })
  );

  if (items.length === 0) return null;

  const onTickCheck = (ruleId: string) => {
    if (projectId === undefined || confirmCheck.isPending) return;
    setPendingRuleId(ruleId);
    confirmCheck.mutate({ id: projectId, ruleId });
  };

  const content = (
    <>
      {title && (
        <h4 id={headingId} className={styles.title}>
          {title}
        </h4>
      )}
      <ul className={styles.list}>
        {items.map((item, index) => {
          const locallyConfirmed = localConfirmed.has(item.ruleId);
          const isConfirmed = Boolean(item.confirmed || locallyConfirmed);
          const confirmedAt = item.confirmedAt ?? localConfirmed.get(item.ruleId) ?? null;
          const confirmingThis = confirmCheck.isPending && pendingRuleId === item.ruleId;

          return (
            <li
              key={`${item.ruleId}-${item.planItemId ?? index}`}
              className={styles.card}
              data-level={item.level}
            >
              <div className={styles.header}>
                <span className={styles.badge}>
                  <LevelIcon level={item.level} />
                  <span>{copy.project.headsUps.levels[item.level]}</span>
                </span>
              </div>
              <p className={styles.message}>{item.message}</p>

              {item.level === "check" && item.checkWording && (
                <>
                  {isConfirmed ? (
                    <>
                      <p className={styles.confirmed}>
                        <svg
                          aria-hidden="true"
                          focusable="false"
                          width="16"
                          height="16"
                          viewBox="0 0 16 16"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          className={styles.icon}
                        >
                          <path d="m3.5 8.5 3 3 6-6.5" />
                        </svg>
                        <span>
                          {confirmedAt
                            ? copy.project.headsUps.confirmedOn(formatHeadsUpDate(confirmedAt))
                            : copy.project.headsUps.confirmed}
                        </span>
                      </p>
                      <p className={styles.confirmedWording}>{item.checkWording}</p>
                    </>
                  ) : (
                    <label className={styles.checkLabel}>
                      <input
                        type="checkbox"
                        checked={false}
                        disabled={disabled || projectId === undefined || confirmCheck.isPending}
                        onChange={(event) => {
                          if (event.target.checked) onTickCheck(item.ruleId);
                        }}
                      />
                      <span>
                        {confirmingThis ? copy.project.headsUps.confirming : item.checkWording}
                      </span>
                    </label>
                  )}
                </>
              )}

              {item.level === "cant_build" && item.alternatives && item.alternatives.length > 0 && (
                <div className={styles.alternatives}>
                  <p className={styles.alternativesHeading}>
                    {copy.project.headsUps.alternativesHeading}
                  </p>
                  {onPickAlternative ? (
                    <ul className={styles.alternativesList}>
                      {item.alternatives.map((alternative) => (
                        <li key={alternative}>
                          <button
                            type="button"
                            className={styles.alternativeButton}
                            disabled={disabled}
                            onClick={() => onPickAlternative(alternative)}
                          >
                            {alternative}
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <ul className={styles.alternativesPlain}>
                      {item.alternatives.map((alternative) => (
                        <li key={alternative}>{alternative}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <ErrorNote error={confirmCheck.error} />
      {showDisclaimer && <HeadsUpDisclaimer />}
    </>
  );

  if (title) {
    return (
      <section
        aria-labelledby={headingId}
        className={styles.container}
        data-compact={compact || undefined}
      >
        {content}
      </section>
    );
  }

  return (
    <div className={styles.container} data-compact={compact || undefined}>
      {content}
    </div>
  );
}
