import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type FormEvent } from "react";

import { copy } from "../data/copy";
import { useTRPC, type Project } from "../trpc";
import { classifyError } from "../utils/apiError";
import { appName } from "../utils/appName";
import { helpPath } from "../utils/routes";
import { ErrorNote } from "./ErrorNote";
import { Link } from "./Link";
import { Working } from "./Working";

import stepStyles from "./Step.module.css";
import styles from "./AskPanel.module.css";

// Match ASK_QUESTION_MAX in server/src/db/schema.ts.
const QUESTION_MAX = 2000;

type Props = {
  readonly project: Project;
  // Fills the change request box with a suggested draft and moves focus to it.
  readonly onSuggestChange: (draft: string) => void;
};

const paragraphs = (text: string): readonly string[] =>
  text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);

// Answers an owner's questions about their app from its spec, history, and built code.
// Styled as structured Q&A entries (newest first), never chat bubbles (#339, #49).
export function AskPanel({ project, onSuggestChange }: Props) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const headingId = useId();
  const fieldId = useId();
  const errorId = useId();
  const field = useRef<HTMLTextAreaElement>(null);

  const [text, setText] = useState("");
  const [missing, setMissing] = useState(false);

  const listQuery = useQuery(trpc.ask.list.queryOptions({ id: project.id }));
  const ask = useMutation(
    trpc.ask.question.mutationOptions({
      onSuccess: () => {
        setText("");
        setMissing(false);
        void queryClient.invalidateQueries({
          queryKey: trpc.ask.list.queryKey({ id: project.id }),
        });
      },
    })
  );

  const name = appName(project);
  const questions = listQuery.data?.questions ?? [];
  const examples = listQuery.data?.examples ?? [];
  const dailyLimit = listQuery.data?.dailyLimit ?? 50;
  const usedToday = listQuery.data?.usedToday ?? 0;
  const remaining = Math.max(0, dailyLimit - usedToday);
  const errorKind = ask.error ? classifyError(ask.error) : null;
  const limitReached = usedToday >= dailyLimit || errorKind === "tooMany";
  const retryableFailure =
    errorKind === "unavailable" || errorKind === "unreachable" || errorKind === "other";

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = text.trim();
    setMissing(trimmed === "");
    if (trimmed === "") {
      field.current?.focus();
      return;
    }
    ask.mutate({ id: project.id, text: trimmed });
  };

  const pickExample = (example: string) => {
    setText(example);
    setMissing(false);
    field.current?.focus();
  };

  const teamHref = helpPath({
    projectId: project.id,
    subject: copy.project.ask.askTeamSubject(name),
  });

  return (
    <section aria-labelledby={headingId} className={stepStyles.step}>
      <h2 id={headingId}>{copy.project.ask.title}</h2>
      <p className={stepStyles.muted}>{copy.project.ask.intro}</p>

      {limitReached && (
        <div role="status" className={`${stepStyles.warning} ${styles.limit}`}>
          <p>{copy.project.ask.limitReached(dailyLimit)}</p>
          <p>
            <Link to={teamHref}>{copy.project.ask.askTeam}</Link>
          </p>
        </div>
      )}

      <form onSubmit={onSubmit} className={stepStyles.form} noValidate>
        <label htmlFor={fieldId}>{copy.project.ask.label}</label>
        <textarea
          ref={field}
          id={fieldId}
          rows={2}
          required
          maxLength={QUESTION_MAX}
          value={text}
          disabled={ask.isPending}
          onChange={(event) => {
            setText(event.target.value);
            setMissing(false);
          }}
          placeholder={copy.project.ask.placeholder}
          aria-invalid={missing || undefined}
          aria-describedby={missing ? errorId : undefined}
        />
        {missing && (
          <p id={errorId} className={stepStyles.fieldError}>
            {copy.project.ask.missing}
          </p>
        )}
        <div className={stepStyles.actions}>
          <button type="submit" disabled={ask.isPending || limitReached}>
            {ask.isPending ? copy.project.ask.asking : copy.project.ask.submit}
          </button>
          {!limitReached && listQuery.isSuccess && remaining <= 10 && (
            <span className={styles.remaining}>
              {copy.project.ask.remaining(remaining, dailyLimit)}
            </span>
          )}
        </div>
        {ask.isPending && (
          <div role="status" className={styles.thinking}>
            <Working>{copy.project.ask.thinking}</Working>
          </div>
        )}
        {ask.error &&
          !limitReached &&
          (retryableFailure ? (
            <p role="alert" className={stepStyles.fieldError}>
              {copy.project.ask.failed}
            </p>
          ) : (
            <ErrorNote error={ask.error} />
          ))}
      </form>

      <ErrorNote error={listQuery.error} />

      {questions.length === 0 && examples.length > 0 && (
        <div className={styles.examples}>
          <p className={styles.examplesTitle}>{copy.project.ask.examplesTitle}</p>
          <ul className={styles.exampleList}>
            {examples.map((example) => (
              <li key={example}>
                <button
                  type="button"
                  className={styles.example}
                  disabled={ask.isPending || limitReached}
                  onClick={() => pickExample(example)}
                >
                  {example}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {questions.length > 0 && (
        <ol aria-label={copy.project.ask.listLabel} className={styles.list}>
          {questions.map((entry) => {
            const suggested = entry.suggestedChange;
            return (
              <li key={entry.id} className={styles.item}>
                <article className={styles.entry}>
                  <div className={styles.questionBlock}>
                    <span className={styles.label}>{copy.project.ask.questionHeading}</span>
                    <p className={styles.questionText}>{entry.question}</p>
                  </div>
                  <div className={styles.answerBlock}>
                    <span className={styles.label}>{copy.project.ask.answerHeading}</span>
                    {paragraphs(entry.answer).map((part, index) => (
                      <p key={index} className={styles.answerText}>
                        {part}
                      </p>
                    ))}
                  </div>
                  {!entry.couldAnswer && (
                    <div className={styles.callout}>
                      <p>{copy.project.ask.couldNotAnswer}</p>
                      <Link
                        to={helpPath({
                          projectId: project.id,
                          subject: copy.project.ask.askTeamSubject(name),
                          message: copy.project.ask.askTeamMessage(entry.question, entry.answer),
                        })}
                      >
                        {copy.project.ask.askTeam}
                      </Link>
                    </div>
                  )}
                  {suggested && (
                    <div className={styles.suggestion}>
                      <p className={styles.suggestHeading}>{copy.project.ask.suggestHeading}</p>
                      <p className={styles.suggestText}>{suggested}</p>
                      <button type="button" onClick={() => onSuggestChange(suggested)}>
                        {copy.project.ask.requestChange}
                      </button>
                    </div>
                  )}
                </article>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
