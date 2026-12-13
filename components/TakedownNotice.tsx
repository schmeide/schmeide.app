import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";

import { copy } from "../data/copy";
import { useTRPC, type Project } from "../trpc";
import { ErrorNote } from "./ErrorNote";
import { Working } from "./Working";

import errorStyles from "./ErrorNote.module.css";
import styles from "./TakedownNotice.module.css";

const MODERATION_TEXT_MAX = 4000;

type Props = {
  readonly project: Project;
};

// Shown on the app's home when Schmeide took it offline, or after an appeal outcome is recorded.
export function TakedownNotice({ project }: Props) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const headingId = useId();
  const appealFieldId = useId();
  const appealErrorId = useId();

  const [appealText, setAppealText] = useState("");
  const [missingAppeal, setMissingAppeal] = useState(false);

  const moderationQuery = useQuery(trpc.projects.moderation.queryOptions({ id: project.id }));
  const appealMutation = useMutation(
    trpc.projects.appealTakedown.mutationOptions({
      onSuccess: () => {
        setAppealText("");
        setMissingAppeal(false);
        return queryClient.invalidateQueries({ queryKey: trpc.projects.pathKey() });
      },
    })
  );

  const moderation = moderationQuery.data ?? null;
  const takenOffline = project.status === "taken_offline";
  const hasRecordedOutcome = Boolean(moderation?.appealOutcome);

  if (!moderation || (!takenOffline && !hasRecordedOutcome)) {
    return null;
  }

  const text = copy.moderation.owner;
  const reasonLabel = copy.moderation.reasons[moderation.reason];
  const statusLabel = text.statusLabels[moderation.status];

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = appealText.trim();
    if (!trimmed) {
      setMissingAppeal(true);
      return;
    }
    setMissingAppeal(false);
    appealMutation.mutate({ id: project.id, message: trimmed });
  };

  return (
    <section
      aria-labelledby={headingId}
      className={styles.notice}
      data-tone={takenOffline ? "danger" : "resolved"}
    >
      <div className={styles.header}>
        <h2 id={headingId} className={styles.title}>
          {takenOffline ? text.title : text.resolvedTitle}
        </h2>
        <span className={styles.badge} data-status={moderation.status}>
          {statusLabel}
        </span>
      </div>

      <dl className={styles.facts}>
        <div className={styles.fact}>
          <dt>{text.reasonLabel}</dt>
          <dd>{reasonLabel}</dd>
        </div>
        <div className={styles.fact}>
          <dt>{text.explanationLabel}</dt>
          <dd>{moderation.explanation}</dd>
        </div>
        {moderation.appealText && (
          <div className={styles.fact}>
            <dt>{text.yourAppealLabel}</dt>
            <dd>{moderation.appealText}</dd>
          </div>
        )}
        {moderation.appealOutcome && (
          <div className={styles.fact}>
            <dt>{text.outcomeLabel}</dt>
            <dd>{moderation.appealOutcome}</dd>
          </div>
        )}
      </dl>

      {takenOffline && <p className={styles.note}>{text.dataKept}</p>}
      {takenOffline && moderation.isCopyingDispute && (
        <p className={styles.copyingNote}>{text.copyingNotice}</p>
      )}

      {takenOffline && moderation.status === "appealed" && (
        <div role="status" className={styles.pendingBox}>
          <h3>{text.appealPendingTitle}</h3>
          <p>{text.appealPendingBody}</p>
        </div>
      )}

      {takenOffline && moderation.canAppeal && (
        <form onSubmit={onSubmit} noValidate className={styles.form}>
          <h3 className={styles.appealHeading}>{text.appealTitle}</h3>
          <label htmlFor={appealFieldId}>{text.appealLabel}</label>
          <textarea
            id={appealFieldId}
            rows={4}
            maxLength={MODERATION_TEXT_MAX}
            placeholder={text.appealPlaceholder}
            value={appealText}
            disabled={appealMutation.isPending}
            aria-invalid={missingAppeal || undefined}
            aria-describedby={missingAppeal ? appealErrorId : undefined}
            onChange={(event) => {
              setAppealText(event.target.value);
              setMissingAppeal(false);
            }}
          />
          {missingAppeal && (
            <p id={appealErrorId} role="alert" className={errorStyles.error}>
              {text.appealMissing}
            </p>
          )}
          <div className={styles.actions}>
            <button type="submit" data-variant="primary" disabled={appealMutation.isPending}>
              {appealMutation.isPending ? <Working>{text.appealing}</Working> : text.appealAction}
            </button>
          </div>
          <ErrorNote error={appealMutation.error} />
        </form>
      )}
    </section>
  );
}
