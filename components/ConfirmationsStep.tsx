import { useQuery } from "@tanstack/react-query";

import { copy } from "../data/copy";
import { useTRPC, type Project } from "../trpc";
import { ErrorNote } from "./ErrorNote";
import { formatHeadsUpDate } from "./HeadsUpList";

import stepStyles from "./Step.module.css";
import styles from "./ConfirmationsStep.module.css";

type Props = { readonly project: Project };

// Settings section listing every Check confirmation recorded for this app (#50).
export function ConfirmationsStep({ project }: Props) {
  const trpc = useTRPC();
  const query = useQuery(trpc.projects.headsUps.queryOptions({ id: project.id }));
  const confirmations = query.data?.confirmations ?? [];

  return (
    <section aria-labelledby="confirmations" className={stepStyles.step}>
      <h2 id="confirmations">{copy.project.headsUps.confirmations.title}</h2>
      <p className={stepStyles.muted}>{copy.project.headsUps.confirmations.intro}</p>
      <ErrorNote error={query.error} />
      {!query.isPending && !query.error && confirmations.length === 0 && (
        <p className={stepStyles.muted}>{copy.project.headsUps.confirmations.empty}</p>
      )}
      {confirmations.length > 0 && (
        <ul className={styles.list}>
          {confirmations.map((entry) => (
            <li key={entry.id} className={styles.item}>
              <p className={styles.wording}>{entry.wording}</p>
              <p className={styles.meta}>
                <span>
                  {copy.project.headsUps.confirmations.confirmedOn(
                    formatHeadsUpDate(entry.confirmedAt)
                  )}
                </span>
                <span>{copy.project.headsUps.confirmations.ruleVersion(entry.ruleVersion)}</span>
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
