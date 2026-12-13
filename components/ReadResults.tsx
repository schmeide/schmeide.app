import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import { copy } from "../data/copy";
import { useTRPC } from "../trpc";
import type { ProposalGroup, SelectableProposal } from "../utils/uploads";
import { HeadsUpList, type HeadsUpDisplayItem } from "./HeadsUpList";
import { Working } from "./Working";

import styles from "./ReadResults.module.css";

const GROUP_ORDER: readonly ProposalGroup[] = [
  "business_details",
  "business",
  "who",
  "does",
  "rules",
  "screens",
  "keeps",
  "replaces",
];

const groupLabel = (group: ProposalGroup): string =>
  group === "business_details"
    ? copy.attachments.results.businessDetails
    : copy.interview.sections[group];

type Props = {
  readonly sourceLabel: string;
  readonly ownershipNote: string;
  readonly extraNote?: string | null;
  readonly proposals: readonly SelectableProposal[];
  readonly headsUps?: readonly HeadsUpDisplayItem[];
  readonly projectId?: number;
  readonly onAddToPlan: (selected: readonly SelectableProposal[]) => Promise<void>;
  readonly onDismiss: () => void;
};

// "Here's what we read": nothing enters the plan unseen. Every item starts ticked so the person
// can untick anything wrong and add the rest to their plan in one click.
export function ReadResults({
  sourceLabel,
  ownershipNote,
  extraNote = null,
  proposals,
  headsUps = [],
  projectId,
  onAddToPlan,
  onDismiss,
}: Props) {
  const trpc = useTRPC();
  const titleId = useId();
  const needsConfirmationLookup =
    projectId !== undefined && headsUps.some((item) => item.level === "check" && !item.confirmed);
  const projectHeadsUps = useQuery(
    trpc.projects.headsUps.queryOptions(
      { id: projectId ?? 0 },
      { enabled: needsConfirmationLookup }
    )
  );
  const confirmationsByRule = new Map(
    (projectHeadsUps.data?.confirmations ?? []).map((entry) => [entry.ruleId, entry])
  );
  const resolvedHeadsUps: readonly HeadsUpDisplayItem[] = headsUps.map((item) => {
    const confirmation = confirmationsByRule.get(item.ruleId);
    if (!confirmation || item.confirmed) return item;
    return {
      ...item,
      confirmed: true,
      confirmedAt: confirmation.confirmedAt,
      confirmedBy: confirmation.confirmedBy,
    };
  });
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(
    () => new Set(proposals.filter((item) => item.checked).map((item) => item.id))
  );
  const [adding, setAdding] = useState(false);
  const [addedCount, setAddedCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggle = (id: string, on: boolean) => {
    setError(null);
    setCheckedIds((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const selected = proposals.filter((item) => checkedIds.has(item.id));
  const groups = GROUP_ORDER.map((group) => ({
    group,
    items: proposals.filter((item) => item.group === group),
  })).filter((entry) => entry.items.length > 0);

  const handleAdd = async () => {
    if (selected.length === 0) {
      setError(copy.attachments.results.noneTicked);
      return;
    }
    setAdding(true);
    setError(null);
    try {
      await onAddToPlan(selected);
      setAddedCount(selected.length);
    } catch (caught: unknown) {
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : copy.attachments.errors.unavailableFile
      );
    } finally {
      setAdding(false);
    }
  };

  if (addedCount !== null) {
    return (
      <section aria-labelledby={titleId} className={styles.card}>
        <div className={styles.header}>
          <h4 id={titleId} className={styles.title}>
            {copy.attachments.results.title}
          </h4>
          <span className={styles.source}>{copy.attachments.results.fromSource(sourceLabel)}</span>
        </div>
        <p role="status" className={styles.status}>
          {copy.attachments.results.added(addedCount)}
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby={titleId} className={styles.card}>
      <div className={styles.header}>
        <h4 id={titleId} className={styles.title}>
          {copy.attachments.results.title}
        </h4>
        <span className={styles.source}>{copy.attachments.results.fromSource(sourceLabel)}</span>
      </div>
      <p className={styles.note}>{ownershipNote}</p>
      {extraNote && <p className={styles.intro}>{extraNote}</p>}
      <p className={styles.intro}>{copy.attachments.results.intro}</p>
      {groups.map(({ group, items }) => (
        <div key={group} className={styles.group}>
          <h5 className={styles.groupTitle}>{groupLabel(group)}</h5>
          <ul className={styles.list}>
            {items.map((item) => (
              <li key={item.id}>
                <label className={styles.item}>
                  <input
                    type="checkbox"
                    checked={checkedIds.has(item.id)}
                    disabled={adding}
                    onChange={(event) => toggle(item.id, event.target.checked)}
                  />
                  <span>{item.text}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {resolvedHeadsUps.length > 0 && (
        <HeadsUpList
          items={resolvedHeadsUps}
          projectId={projectId}
          title={copy.project.headsUps.readResultsTitle}
          compact
          disabled={adding}
        />
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <button
          type="button"
          data-variant="primary"
          disabled={adding || selected.length === 0}
          onClick={() => void handleAdd()}
        >
          {adding ? (
            <Working>{copy.attachments.results.adding}</Working>
          ) : (
            copy.attachments.results.addToPlan
          )}
        </button>
        <button type="button" disabled={adding} onClick={onDismiss}>
          {copy.attachments.results.dismiss}
        </button>
      </div>
    </section>
  );
}
