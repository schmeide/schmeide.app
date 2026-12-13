import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { copy } from "../data/copy";
import {
  useRefreshProjects,
  useTRPC,
  type Answer,
  type AnswerChangePreview,
  type HeadsUpItem,
  type Interview,
  type PlanItem,
  type Project,
  type Question,
} from "../trpc";
import { classifyError } from "../utils/apiError";
import { clearPendingRebuildMode, peekPendingRebuildMode } from "../utils/rebuildWalkthrough";
import {
  clearPendingInputs,
  formatPlanItemWithSource,
  peekPendingInputs,
  type SelectableProposal,
} from "../utils/uploads";
import { AttachmentInput } from "./AttachmentInput";
import { ErrorNote } from "./ErrorNote";
import { HeadsUpDisclaimer, HeadsUpList } from "./HeadsUpList";
import { NoteForm } from "./NoteForm";
import { AnswerForm, ITEM_MAX, ReadBackStep } from "./ReadBack";
import { RebuildSystemWalkthrough } from "./RebuildSystemWalkthrough";
import { useDraft } from "./useDraft";
import { Working } from "./Working";

import stepStyles from "./Step.module.css";
import styles from "./InterviewStep.module.css";

const SECTIONS = ["business", "who", "does", "rules", "screens", "keeps", "replaces"] as const;
const DEPTHS = ["thorough", "quick"] as const;
type Depth = Interview["depth"];
const YES = "yes";
const NO = "no";

const answerText = (answer: Answer): string => {
  switch (answer.type) {
    case "choices":
      return new Intl.ListFormat(undefined, { type: "conjunction" }).format(answer.values);
    case "yes_no":
      return answer.value ? copy.interview.yes : copy.interview.no;
    case "text":
      return answer.value;
    case "you_decide":
      return copy.interview.answerYouDecide;
  }
};

type QuestionProps = {
  readonly question: Question;
  readonly busy: boolean;
  // Move focus to the question when it appears after an answer, not on the first page load.
  readonly focus: boolean;
  // Present when editing an earlier answer: pre-fills the old answer instead of reading a draft.
  readonly initial?: Answer | null;
  readonly submitLabel?: string;
  readonly onCancel?: () => void;
  readonly onAnswer: (answer: Answer) => void;
};

const initialPicked = (initial?: Answer | null): readonly string[] => {
  if (!initial) return [];
  if (initial.type === "choices") return initial.values;
  if (initial.type === "yes_no") return [initial.value ? YES : NO];
  return [];
};

const initialWords = (initial?: Answer | null): string =>
  initial?.type === "text" ? initial.value : "";

// One question as a form. Every question can also be answered in the person's own words, or
// handed to Schmeide with “You decide”.
function QuestionForm({
  question,
  busy,
  focus,
  initial,
  submitLabel,
  onCancel,
  onAnswer,
}: QuestionProps) {
  const editing = initial !== undefined;
  const errorId = useId();
  const questionId = useId();
  const whyId = useId();
  const groupName = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const fields = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<readonly string[]>(() => initialPicked(initial));
  // Own words not yet sent are kept as a draft; one restored to a question with choices reopens
  // "Other" so it shows. When editing an earlier answer, local state starts from the saved answer.
  const [draftWords, setDraftWords] = useDraft(`answer:${question.id}`);
  const [editWords, setEditWords] = useState(() => initialWords(initial));
  const words = editing ? editWords : draftWords;
  const setWords = editing ? setEditWords : setDraftWords;
  const [other, setOther] = useState(() =>
    editing
      ? question.kind !== "text" && initial?.type === "text"
      : question.kind !== "text" && draftWords !== ""
  );
  // Only auto-focus the "Other" text box when the user toggles it on, not on initial edit mount.
  const [focusOther, setFocusOther] = useState(false);
  const [missing, setMissing] = useState(false);
  // Only as it appears: a note sent while it waits leaves focus with the note.
  const focusOnMount = useRef(focus);
  useEffect(() => {
    if (focusOnMount.current) heading.current?.focus();
  }, []);

  const many = question.kind === "pick_many";
  const choices = question.kind === "yes_no" ? [YES, NO] : question.choices;
  const label = (choice: string) =>
    question.kind !== "yes_no" ? choice : choice === YES ? copy.interview.yes : copy.interview.no;
  const toggle = (choice: string, on: boolean) => {
    setMissing(false);
    if (!many) {
      setPicked([choice]);
      setOther(false);
    } else {
      setPicked(on ? [...picked, choice] : picked.filter((value) => value !== choice));
    }
  };

  const answer = (): Answer | null => {
    const own = words.trim();
    if (question.kind === "text") return own ? { type: "text", value: own } : null;
    if (other && own) {
      // Choices plus the person's own words go together as words, so nothing is dropped.
      return { type: "text", value: [...picked, own].join("; ") };
    }
    if (other || picked.length === 0) return null;
    return question.kind === "yes_no"
      ? { type: "yes_no", value: picked[0] === YES }
      : { type: "choices", values: [...picked] };
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const given = answer();
    setMissing(!given);
    if (given) onAnswer(given);
    else fields.current?.querySelector<HTMLElement>("input, textarea")?.focus();
  };

  const youDecideMarked =
    editing && initial?.type === "you_decide" && picked.length === 0 && !other;

  return (
    <form onSubmit={onSubmit} className={stepStyles.form} noValidate>
      <fieldset
        className={styles.question}
        disabled={busy}
        aria-labelledby={questionId}
        aria-describedby={
          [question.why ? whyId : "", missing ? errorId : ""].filter(Boolean).join(" ") || undefined
        }
      >
        <h3 id={questionId} ref={heading} tabIndex={-1} className={styles.questionHeading}>
          {question.text}
        </h3>
        {question.why && (
          <p id={whyId} className={stepStyles.muted}>
            {question.why}
          </p>
        )}
        {editing && initial?.type === "you_decide" && (
          <p className={stepStyles.muted}>{copy.interview.youDecideCurrent}</p>
        )}
        <div ref={fields} className={styles.choices}>
          {question.kind === "text" ? (
            <textarea
              aria-label={copy.interview.answerLabel}
              rows={3}
              maxLength={2000}
              value={words}
              aria-invalid={missing}
              onChange={(event) => {
                setWords(event.target.value);
                setMissing(false);
              }}
            />
          ) : (
            <>
              {choices.map((choice) => (
                <label key={choice} className={styles.choice}>
                  <input
                    type={many ? "checkbox" : "radio"}
                    name={groupName}
                    checked={picked.includes(choice)}
                    onChange={(event) => toggle(choice, event.target.checked)}
                  />
                  {label(choice)}
                </label>
              ))}
              <label className={styles.choice}>
                <input
                  type={many ? "checkbox" : "radio"}
                  name={groupName}
                  checked={other}
                  onChange={(event) => {
                    setMissing(false);
                    setOther(event.target.checked);
                    setFocusOther(event.target.checked);
                    if (!many) setPicked([]);
                  }}
                />
                {copy.interview.other}
              </label>
              {other && (
                <input
                  type="text"
                  aria-label={copy.interview.otherLabel}
                  maxLength={500}
                  value={words}
                  aria-invalid={missing}
                  autoFocus={focusOther}
                  onChange={(event) => {
                    setWords(event.target.value);
                    setMissing(false);
                  }}
                />
              )}
            </>
          )}
        </div>
      </fieldset>
      {missing && (
        <p id={errorId} role="alert">
          {copy.interview.needAnswer}
        </p>
      )}
      <div className={stepStyles.actions}>
        <button type="submit" data-variant="primary" disabled={busy}>
          {submitLabel ?? copy.interview.continue}
        </button>
        <button
          type="button"
          disabled={busy}
          aria-pressed={editing ? youDecideMarked : undefined}
          onClick={() => onAnswer({ type: "you_decide" })}
        >
          {copy.interview.youDecide}
        </button>
        {onCancel && (
          <button type="button" disabled={busy} onClick={onCancel}>
            {copy.interview.keepOldAnswer}
          </button>
        )}
        <span className={stepStyles.muted}>{copy.interview.youDecideHint}</span>
      </div>
    </form>
  );
}

type DepthProps = { readonly depth: Depth; readonly onChange: (depth: Depth) => void };

// The choice of how deep the questions go, made before they start.
function DepthChoice({ depth, onChange }: DepthProps) {
  const hintId = useId();
  return (
    <fieldset className={styles.question}>
      <legend>{copy.interview.depthLegend}</legend>
      <div className={styles.choices}>
        {DEPTHS.map((each) => (
          <div key={each}>
            <label className={styles.choice}>
              <input
                type="radio"
                name="depth"
                checked={depth === each}
                aria-describedby={`${hintId}-${each}`}
                onChange={() => onChange(each)}
              />
              {copy.interview.depths[each]}
            </label>
            <p id={`${hintId}-${each}`} className={stepStyles.muted}>
              {copy.interview.depthHints[each]}
            </p>
          </div>
        ))}
      </div>
    </fieldset>
  );
}

type PlanProps = {
  readonly projectId: number;
  readonly interview: Interview;
  // Ids of the items added by the latest answer.
  readonly fresh: ReadonlySet<number>;
  // The interview is open, so the plan can be edited by hand; busy while a turn is in flight.
  readonly editable: boolean;
  readonly busy: boolean;
  // Says what an edit changed; `added` is an item the person put in, which no answer added.
  readonly onChange: (said: string, added?: number) => void;
  // When jumping from a line on the spec back to its plan item (#51), focus and scroll to it.
  readonly focusPlanItemId?: number | null;
  readonly onFocusPlanItemConsumed?: () => void;
};

// How long a removed item can be put back; it waits while its Undo has focus.
const UNDO_MS = 10_000;

// The plan the answers are building: four sections, each with how complete it is. While the
// interview is open each item can be reworded, removed or moved to later, and each section added
// to. No model is asked; the interviewer reads the plan on its next turn.
function Plan({
  projectId,
  interview,
  fresh,
  editable,
  busy,
  onChange,
  focusPlanItemId = null,
  onFocusPlanItemConsumed,
}: PlanProps) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const refresh = useRefreshProjects();
  const headsUpsQuery = useQuery(trpc.projects.headsUps.queryOptions({ id: projectId }));
  const prefix = useId();
  const [rewording, setRewording] = useState<number | null>(null);
  const [adding, setAdding] = useState<PlanItem["section"] | null>(null);
  const [removed, setRemoved] = useState<PlanItem | null>(null);
  const [holding, setHolding] = useState(false);
  const update = useMutation(trpc.interview.updateItem.mutationOptions());
  const move = useMutation(trpc.interview.updateItem.mutationOptions());
  const remove = useMutation(trpc.interview.removeItem.mutationOptions());
  const add = useMutation(trpc.interview.addItem.mutationOptions());
  const undo = useMutation(trpc.interview.addItem.mutationOptions());
  const saving =
    busy ||
    update.isPending ||
    move.isPending ||
    remove.isPending ||
    add.isPending ||
    undo.isPending;

  // The control to focus once it is on screen and enabled: an item's Reword, or a section's Add.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const target = focusNext.current && document.getElementById(focusNext.current);
    if (target instanceof HTMLButtonElement && !target.disabled) {
      target.focus();
      focusNext.current = null;
    }
  });
  useEffect(() => {
    if (!removed || holding) return;
    const timer = setTimeout(() => setRemoved(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [removed, holding]);

  const itemControl = (id: number) => `${prefix}-item-${id}`;
  const addControl = (section: string) => `${prefix}-add-${section}`;
  useEffect(() => {
    if (focusPlanItemId === null || !editable) return;
    const itemElement = document.getElementById(`plan-item-${focusPlanItemId}`);
    if (itemElement) {
      itemElement.scrollIntoView?.({ block: "center" });
    }
    const control = document.getElementById(`${prefix}-item-${focusPlanItemId}`);
    if (control instanceof HTMLButtonElement && !control.disabled) {
      control.focus();
      onFocusPlanItemConsumed?.();
    }
  }, [focusPlanItemId, editable, interview.items, onFocusPlanItemConsumed, prefix]);
  // The edits return the item, not the interview, so the plan is patched in place.
  const patch = (change: (items: Interview["items"]) => Interview["items"]) => {
    queryClient.setQueryData(
      trpc.interview.get.queryKey({ id: projectId }),
      (old) => old && { ...old, items: change(old.items) }
    );
    // The first edit of a reviewed project sends it back to describing.
    void refresh();
  };
  const put = (next: PlanItem) =>
    patch((items) => items.map((each) => (each.id === next.id ? next : each)));
  const begin = () => {
    for (const mutation of [update, move, remove, add, undo]) mutation.reset();
    setRewording(null);
    setAdding(null);
  };

  const onReword = (item: PlanItem) => (text: string) =>
    update.mutate(
      { id: projectId, itemId: item.id, text },
      {
        onSuccess: (next) => {
          put(next);
          setRewording(null);
          focusNext.current = itemControl(next.id);
          onChange(copy.interview.reworded(next.text));
        },
      }
    );
  const onMove = (item: PlanItem) => {
    begin();
    const phase = item.phase === "later" ? "day_one" : "later";
    move.mutate(
      { id: projectId, itemId: item.id, phase },
      {
        onSuccess: (next) => {
          put(next);
          focusNext.current = itemControl(next.id);
          onChange(
            (phase === "later" ? copy.interview.movedLater : copy.interview.movedDayOne)(next.text)
          );
        },
      }
    );
  };
  const onRemove = (item: PlanItem, after: string) => {
    begin();
    remove.mutate(
      { id: projectId, itemId: item.id },
      {
        onSuccess: (gone) => {
          patch((items) => items.filter((each) => each.id !== gone.id));
          setRemoved(gone);
          focusNext.current = after;
          onChange(copy.interview.removed(gone.text));
        },
      }
    );
  };
  const putIn = (item: PlanItem, said: string) => {
    patch((items) => [...items, item]);
    focusNext.current = itemControl(item.id);
    onChange(said, item.id);
  };
  const onUndo = (gone: PlanItem) => {
    begin();
    undo.mutate(
      { id: projectId, section: gone.section, text: gone.text, phase: gone.phase },
      {
        onSuccess: (back) => {
          setRemoved(null);
          setHolding(false);
          putIn(back, copy.interview.putBack(back.text));
        },
      }
    );
  };
  const onAdd = (section: PlanItem["section"]) => (text: string) =>
    add.mutate(
      { id: projectId, section, text },
      {
        onSuccess: (item) => {
          setAdding(null);
          putIn(item, copy.interview.addedByYou(item.text));
        },
      }
    );

  const tags = (item: PlanItem): readonly string[] => [
    ...(fresh.has(item.id) ? [copy.interview.tagNew] : []),
    ...(item.source === "schmeide" ? [copy.interview.tagSchmeide] : []),
    ...(item.phase === "later" ? [copy.interview.tagLater] : []),
  ];

  const reading = (item: PlanItem, after: string) => (
    <>
      {item.text}
      {tags(item).map((tag) => (
        <span
          key={tag}
          className={styles.tag}
          data-new={tag === copy.interview.tagNew || undefined}
        >
          {tag}
        </span>
      ))}
      {editable && (
        <div className={styles.itemActions}>
          <button
            type="button"
            id={itemControl(item.id)}
            className={stepStyles.mark}
            aria-label={copy.interview.rewordName(item.text)}
            disabled={saving}
            onClick={() => {
              begin();
              setRewording(item.id);
            }}
          >
            {copy.interview.reword}
          </button>
          <button
            type="button"
            className={stepStyles.mark}
            aria-label={copy.interview.removeName(item.text)}
            disabled={saving}
            onClick={() => onRemove(item, after)}
          >
            {copy.interview.remove}
          </button>
          <button
            type="button"
            className={stepStyles.mark}
            aria-label={(item.phase === "later"
              ? copy.interview.moveDayOneName
              : copy.interview.moveLaterName)(item.text)}
            disabled={saving}
            onClick={() => onMove(item)}
          >
            {item.phase === "later" ? copy.interview.moveDayOne : copy.interview.moveLater}
          </button>
        </div>
      )}
    </>
  );

  const itemIds = new Set(interview.items.map((item) => item.id));
  const headsUpsByPlanItem = new Map<number, HeadsUpItem[]>();
  const generalHeadsUps: HeadsUpItem[] = [];
  for (const headsUp of headsUpsQuery.data?.headsUps ?? []) {
    if (typeof headsUp.planItemId === "number" && itemIds.has(headsUp.planItemId)) {
      const existing = headsUpsByPlanItem.get(headsUp.planItemId);
      if (existing) existing.push(headsUp);
      else headsUpsByPlanItem.set(headsUp.planItemId, [headsUp]);
    } else {
      generalHeadsUps.push(headsUp);
    }
  }

  return (
    <section aria-labelledby="plan" className={styles.plan}>
      <h3 id="plan">{copy.interview.planTitle(interview.items.length)}</h3>
      <ErrorNote error={move.error ?? remove.error ?? undo.error} />
      {SECTIONS.map((section) => {
        const items = interview.items.filter((item) => item.section === section);
        const given = section === "replaces";
        const name = copy.interview.sections[section];
        if (given && items.length === 0 && removed?.section !== section) return null;
        return (
          <div key={section} className={styles.section}>
            <h4>
              {name}{" "}
              {!given && (
                <span className={styles.sectionStatus}>
                  {copy.interview.sectionStatus[interview.sections[section]]}
                </span>
              )}
            </h4>
            {items.length ? (
              <ul>
                {items.map((item, index) => {
                  const itemHeadsUps = headsUpsByPlanItem.get(item.id) ?? [];
                  return (
                    <li key={item.id} id={`plan-item-${item.id}`}>
                      {rewording === item.id ? (
                        <>
                          <AnswerForm
                            label={copy.interview.rewordName(item.text)}
                            initial={item.text}
                            submit={update.isPending ? copy.interview.saving : copy.interview.save}
                            busy={saving}
                            maxLength={ITEM_MAX}
                            line
                            onSend={onReword(item)}
                            onCancel={() => {
                              setRewording(null);
                              focusNext.current = itemControl(item.id);
                            }}
                          />
                          <ErrorNote error={update.error} />
                        </>
                      ) : (
                        <>
                          {reading(
                            item,
                            items[index + 1]
                              ? itemControl(items[index + 1].id)
                              : addControl(section)
                          )}
                          {itemHeadsUps.length > 0 && (
                            <HeadsUpList
                              items={itemHeadsUps}
                              projectId={projectId}
                              compact
                              showDisclaimer={false}
                              disabled={saving}
                            />
                          )}
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className={stepStyles.muted}>{copy.interview.sectionEmpty}</p>
            )}
            {removed?.section === section && (
              <p>
                <span>{copy.interview.removed(removed.text)}</span>{" "}
                <button
                  type="button"
                  className={stepStyles.mark}
                  aria-label={copy.interview.undoName(removed.text)}
                  disabled={saving}
                  onFocus={() => setHolding(true)}
                  onBlur={() => setHolding(false)}
                  onClick={() => onUndo(removed)}
                >
                  {copy.interview.undo}
                </button>
              </p>
            )}
            {editable &&
              (adding === section ? (
                <>
                  <AnswerForm
                    label={copy.interview.addName(name)}
                    submit={add.isPending ? copy.interview.adding : copy.interview.add}
                    busy={saving}
                    maxLength={ITEM_MAX}
                    line
                    onSend={onAdd(section)}
                    onCancel={() => {
                      setAdding(null);
                      focusNext.current = addControl(section);
                    }}
                  />
                  <ErrorNote error={add.error} />
                </>
              ) : (
                <button
                  type="button"
                  id={addControl(section)}
                  className={`${stepStyles.mark} ${styles.add}`}
                  aria-label={copy.interview.addName(name)}
                  disabled={saving}
                  onClick={() => {
                    begin();
                    setAdding(section);
                  }}
                >
                  {copy.interview.addSomething}
                </button>
              ))}
          </div>
        );
      })}
      {generalHeadsUps.length > 0 ? (
        <HeadsUpList
          items={generalHeadsUps}
          projectId={projectId}
          title={copy.project.headsUps.planGeneralTitle}
          compact
          disabled={saving}
        />
      ) : (
        headsUpsByPlanItem.size > 0 && (
          <div className={styles.section}>
            <HeadsUpDisclaimer />
          </div>
        )
      )}
    </section>
  );
}

type RestartProps = {
  readonly need: string;
  readonly answers: number;
  readonly items: number;
  readonly busy: boolean;
  readonly onRestart: (need: string) => void;
};

// The prompt the questions follow from, and a way to change it and start them over. The warning
// sits beside the button that clears, so it is read before anything is lost.
function Restart({ need, answers, items, busy, onRestart }: RestartProps) {
  const fieldId = useId();
  const errorId = useId();
  const change = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  const [words, setWords] = useState(need);
  const [missing, setMissing] = useState(false);
  // Set when the form is closed by hand, so focus goes back to the button that opened it.
  const closed = useRef(false);
  useEffect(() => {
    if (!editing && closed.current) change.current?.focus();
  }, [editing]);
  const close = () => {
    closed.current = true;
    setEditing(false);
    setMissing(false);
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = words.trim();
    setMissing(!text);
    if (text) onRestart(text);
  };

  if (!editing) {
    return (
      <div className={styles.restart}>
        {need && (
          <details>
            <summary>{copy.project.showNeed}</summary>
            <p className={stepStyles.need}>{need}</p>
          </details>
        )}
        <div className={stepStyles.actions}>
          <button
            type="button"
            ref={change}
            disabled={busy}
            onClick={() => {
              setWords(need);
              setEditing(true);
            }}
          >
            {copy.interview.changeNeed}
          </button>
        </div>
      </div>
    );
  }
  return (
    <form onSubmit={onSubmit} className={stepStyles.form} noValidate>
      <label htmlFor={fieldId}>{copy.interview.needLabel}</label>
      <textarea
        id={fieldId}
        rows={4}
        maxLength={2000}
        value={words}
        autoFocus
        aria-invalid={missing}
        aria-describedby={missing ? errorId : undefined}
        onChange={(event) => {
          setWords(event.target.value);
          setMissing(false);
        }}
      />
      {missing && (
        <p id={errorId} role="alert">
          {copy.interview.needEmpty}
        </p>
      )}
      <p className={stepStyles.warning}>{copy.interview.restartWarning(answers, items)}</p>
      <div className={stepStyles.actions}>
        <button type="submit" data-variant="primary" disabled={busy}>
          {copy.interview.restart}
        </button>
        <button type="button" onClick={close}>
          {copy.interview.keepQuestions}
        </button>
      </div>
    </form>
  );
}

type PendingPreview = Extract<AnswerChangePreview, { readonly applied: false }>;

type AnswerEditState =
  | { readonly status: "reading" }
  | {
      readonly status: "editing";
      readonly question: Question;
      readonly draft: Answer;
      readonly error: { readonly message: string } | null;
    }
  | {
      readonly status: "previewing";
      readonly question: Question;
      readonly draft: Answer;
    }
  | {
      readonly status: "preview";
      readonly question: Question;
      readonly preview: PendingPreview;
      readonly error: { readonly message: string } | null;
      readonly stale: boolean;
    }
  | {
      readonly status: "applying";
      readonly question: Question;
      readonly preview: PendingPreview;
    };

type AnswerTrailProps = {
  readonly questions: readonly Question[];
  readonly editable: boolean;
  readonly busy: boolean;
  readonly editState: AnswerEditState;
  readonly focusAnswerId: number | null;
  readonly onFocusConsumed: () => void;
  readonly onStartEdit: (question: Question) => void;
  readonly onCancelEdit: (questionId: number) => void;
  readonly onSubmitChange: (question: Question, answer: Answer) => void;
  readonly onApplyPreview: (question: Question, preview: PendingPreview) => void;
};

// Earlier answers and notes in order. While the plan is open, each answered question can be
// changed with a named preview of what changes in the plan before anything is applied (#328).
function AnswerTrail({
  questions,
  editable,
  busy,
  editState,
  focusAnswerId,
  onFocusConsumed,
  onStartEdit,
  onCancelEdit,
  onSubmitChange,
  onApplyPreview,
}: AnswerTrailProps) {
  const prefix = useId();
  const previewTitleId = useId();
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const answerControl = (id: number) => `${prefix}-answer-${id}`;

  const previewId = editState.status === "preview" ? editState.preview.changeId : null;
  useEffect(() => {
    if (previewId) previewHeading.current?.focus();
  }, [previewId]);

  useEffect(() => {
    if (focusAnswerId === null || busy) return;
    const target = document.getElementById(answerControl(focusAnswerId));
    if (target instanceof HTMLButtonElement && !target.disabled) {
      target.focus();
      onFocusConsumed();
    }
  });

  const hasEditableAnswers = editable && questions.some((question) => !question.note);

  return (
    <details className={styles.answers}>
      <summary className={styles.answersSummary}>
        <span>{copy.interview.answersTitle(questions.length)}</span>
        {hasEditableAnswers && (
          <span className={styles.answersHint}>{copy.interview.answersHint}</span>
        )}
      </summary>
      <dl>
        {questions.map((question) => {
          const active =
            editable && editState.status !== "reading" && editState.question.id === question.id;
          return (
            <div key={question.id} className={styles.answerItem}>
              <dt>{question.note ? copy.interview.noteAdded : question.text}</dt>
              {active ? (
                <dd className={styles.answerEdit}>
                  {editState.status === "editing" && (
                    <div>
                      <QuestionForm
                        key={`${question.id}-edit`}
                        question={question}
                        initial={editState.draft}
                        busy={busy}
                        focus
                        submitLabel={copy.interview.previewChange}
                        onAnswer={(next) => onSubmitChange(question, next)}
                        onCancel={() => onCancelEdit(question.id)}
                      />
                      {editState.error &&
                        (classifyError(editState.error) === "unavailable" ? (
                          <p role="alert" className={stepStyles.fieldError}>
                            {copy.interview.changeFailed}
                          </p>
                        ) : (
                          <ErrorNote error={editState.error} />
                        ))}
                    </div>
                  )}
                  {editState.status === "previewing" && (
                    <div role="status" className={stepStyles.muted}>
                      <Working>{copy.interview.workingOutChange}</Working>
                    </div>
                  )}
                  {(editState.status === "preview" || editState.status === "applying") && (
                    <section aria-labelledby={previewTitleId} className={styles.preview}>
                      <h4
                        id={previewTitleId}
                        ref={previewHeading}
                        tabIndex={-1}
                        className={styles.previewHeading}
                      >
                        {copy.interview.previewTitle}
                      </h4>
                      <p className={stepStyles.muted}>
                        {copy.interview.previewNewAnswer(answerText(editState.preview.answer))}
                      </p>
                      {editState.preview.diff.added.length > 0 && (
                        <div className={styles.previewGroup}>
                          <h5>{copy.interview.previewAddedTitle}</h5>
                          <ul>
                            {editState.preview.diff.added.map((item, index) => (
                              <li key={`${item.section}-${index}`}>
                                {item.text}
                                {item.phase === "later" && (
                                  <span className={styles.tag}>{copy.interview.tagLater}</span>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {editState.preview.diff.reworded.length > 0 && (
                        <div className={styles.previewGroup}>
                          <h5>{copy.interview.previewRewordedTitle}</h5>
                          <ul>
                            {editState.preview.diff.reworded.map((item) => (
                              <li key={item.id}>
                                {copy.interview.previewRewordedItem(item.before, item.after)}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {editState.preview.diff.removed.length > 0 && (
                        <div className={styles.previewGroup}>
                          <h5>{copy.interview.previewRemovedTitle}</h5>
                          <ul>
                            {editState.preview.diff.removed.map((item) => (
                              <li key={item.id}>{item.text}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {editState.preview.replacesWaiting && (
                        <p className={stepStyles.muted}>{copy.interview.previewReplacesWaiting}</p>
                      )}
                      {editState.preview.asksFollowUp && (
                        <p className={stepStyles.muted}>{copy.interview.previewAsksFollowUp}</p>
                      )}
                      {editState.status === "applying" && (
                        <div role="status" className={stepStyles.muted}>
                          <Working>{copy.interview.applyingChange}</Working>
                        </div>
                      )}
                      {editState.status === "preview" && editState.stale && (
                        <p role="alert" className={stepStyles.warning}>
                          {copy.interview.previewStale}
                        </p>
                      )}
                      {editState.status === "preview" && !editState.stale && editState.error && (
                        <ErrorNote error={editState.error} />
                      )}
                      <div className={stepStyles.actions}>
                        {editState.status === "preview" && editState.stale ? (
                          <button
                            type="button"
                            data-variant="primary"
                            disabled={busy}
                            onClick={() => onSubmitChange(question, editState.preview.answer)}
                          >
                            {copy.interview.refreshPreview}
                          </button>
                        ) : (
                          <button
                            type="button"
                            data-variant="primary"
                            disabled={busy}
                            onClick={() => onApplyPreview(question, editState.preview)}
                          >
                            {copy.interview.useNewAnswer}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onCancelEdit(question.id)}
                        >
                          {copy.interview.keepOldAnswer}
                        </button>
                      </div>
                    </section>
                  )}
                </dd>
              ) : (
                <dd>
                  <span className={styles.answerValue}>
                    {question.answer && answerText(question.answer)}
                  </span>
                  {editable && !question.note && question.answer && (
                    <button
                      type="button"
                      id={answerControl(question.id)}
                      className={stepStyles.mark}
                      aria-label={copy.interview.changeAnswerName(question.text)}
                      disabled={busy || editState.status !== "reading"}
                      onClick={() => onStartEdit(question)}
                    >
                      {copy.interview.changeAnswer}
                    </button>
                  )}
                </dd>
              )}
            </div>
          );
        })}
      </dl>
    </details>
  );
}

type Props = {
  readonly project: Project;
  readonly interview: Interview;
  // The spec exists and the person asked to change what it was written from.
  readonly editing: boolean;
  readonly onEditingChange: (editing: boolean) => void;
  readonly onWriteMyself: () => void;
  readonly specFailed: Project["specError"];
  readonly focusPlanItemId?: number | null;
  readonly onFocusPlanItemConsumed?: () => void;
};

// Describes the app by answering questions: one question at a time on one side, and the plan the
// answers are building on the other. The plan is the subject of the page, not a transcript.
export function InterviewStep({
  project,
  interview,
  editing,
  onEditingChange,
  onWriteMyself,
  specFailed,
  focusPlanItemId = null,
  onFocusPlanItemConsumed,
}: Props) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const refresh = useRefreshProjects();
  // The item ids from before the latest turn; null until a turn has been taken on this page.
  const [known, setKnown] = useState<ReadonlySet<number> | null>(null);
  const [needPlan, setNeedPlan] = useState(false);
  // The plan is said back before the spec is written from it.
  const [checking, setChecking] = useState(false);
  const store = (next: Interview) => {
    queryClient.setQueryData(trpc.interview.get.queryKey({ id: project.id }), next);
    // An answer that changes the plan can send a reviewed project back to describing.
    void refresh();
  };
  const start = useMutation(trpc.interview.start.mutationOptions({ onSuccess: store }));
  const answer = useMutation(trpc.interview.answer.mutationOptions({ onSuccess: store }));
  const restart = useMutation(trpc.interview.restart.mutationOptions({ onSuccess: store }));
  const setDepth = useMutation(trpc.interview.setDepth.mutationOptions({ onSuccess: store }));
  const note = useMutation(trpc.interview.addNote.mutationOptions());
  const addFromAttachment = useMutation(trpc.interview.addItem.mutationOptions());
  const previewChange = useMutation(trpc.interview.previewChange.mutationOptions());
  const applyChange = useMutation(trpc.interview.applyChange.mutationOptions());
  const [initialPending] = useState(() => peekPendingInputs(project.id));
  const [rebuilding, setRebuilding] = useState(() => peekPendingRebuildMode());
  useEffect(() => {
    clearPendingInputs(project.id);
    clearPendingRebuildMode();
  }, [project.id]);
  const [editState, setEditState] = useState<AnswerEditState>({ status: "reading" });
  const [focusAnswerId, setFocusAnswerId] = useState<number | null>(null);
  const [depth, setChosenDepth] = useState<Depth>(interview.depth);
  const generate = useMutation(
    trpc.projects.generateSpec.mutationOptions({ onSettled: () => refresh() })
  );
  // What the latest edit of the plan changed, said until the next turn.
  const [said, setSaid] = useState<string | null>(null);
  const remember = () => {
    setKnown(new Set(interview.items.map((item) => item.id)));
    setSaid(null);
  };
  const onPlanChange = (message: string, addedId?: number) => {
    setSaid(message);
    if (addedId !== undefined) setKnown((was) => was && new Set([...was, addedId]));
  };
  const onAddProposals = async (proposals: readonly SelectableProposal[]) => {
    const created: PlanItem[] = [];
    for (const proposal of proposals) {
      const item = await addFromAttachment.mutateAsync({
        id: project.id,
        section: proposal.section,
        text: formatPlanItemWithSource(proposal.text, proposal.sourceLabel),
      });
      created.push(item);
    }
    if (created.length > 0) {
      queryClient.setQueryData(
        trpc.interview.get.queryKey({ id: project.id }),
        (old) => old && { ...old, items: [...old.items, ...created] }
      );
      setSaid(copy.interview.added(created.map((item) => item.text)));
      void refresh();
    }
  };

  const onWalkthroughItemsAdded = (created: readonly PlanItem[]) => {
    if (created.length === 0) return;
    setSaid(copy.interview.added(created.map((item) => item.text)));
    void refresh();
  };

  const reviewing = project.status === "spec_ready";
  const open = project.status === "draft" || (reviewing && editing);
  const started = interview.current !== null || interview.questions.length > 0;
  const thinking = start.isPending || answer.isPending || restart.isPending || setDepth.isPending;
  const reconciling = previewChange.isPending || applyChange.isPending;
  // A note or answer change in flight holds everything else too, so the model never works from a stale trail.
  const busy = thinking || note.isPending || reconciling;
  const failure = answer.error ?? start.error ?? restart.error ?? setDepth.error;
  const unavailable = failure !== null && classifyError(failure) === "unavailable";
  const fresh = new Set(
    known ? interview.items.filter((item) => !known.has(item.id)).map((item) => item.id) : []
  );
  const added = interview.items.filter((item) => fresh.has(item.id)).map((item) => item.text);

  const onStart = () => {
    remember();
    start.mutate({ id: project.id });
  };
  const onFirstStart = () => {
    remember();
    start.mutate({ id: project.id, depth });
  };
  const otherDepth: Depth = interview.depth === "thorough" ? "quick" : "thorough";
  const onAnswer = (question: Question) => (given: Answer) => {
    remember();
    answer.mutate({ id: project.id, questionId: question.id, answer: given });
  };
  // Says what the note changed: added items are announced as for an answer; anything else is said.
  const onNote = (text: string, sent: (changed: boolean) => void) => {
    remember();
    const before = interview.items;
    note.mutate(
      { id: project.id, text },
      {
        onSuccess: (next) => {
          store(next);
          const changed =
            next.items.length !== before.length ||
            next.items.some(
              (item, index) => item.id !== before[index].id || item.text !== before[index].text
            );
          const added = next.items.some((item) => !before.some((was) => was.id === item.id));
          if (!changed) setSaid(copy.interview.noteUnchanged);
          else if (!added) setSaid(copy.interview.noteChanged);
          sent(changed);
        },
      }
    );
  };
  const onStartEdit = (question: Question) => {
    if (!question.answer) return;
    setEditState({ status: "editing", question, draft: question.answer, error: null });
  };
  const onCancelEdit = (questionId: number) => {
    setEditState({ status: "reading" });
    setFocusAnswerId(questionId);
  };
  const onSubmitChange = (question: Question, nextAnswer: Answer) => {
    setEditState({ status: "previewing", question, draft: nextAnswer });
    previewChange.mutate(
      { id: project.id, questionId: question.id, answer: nextAnswer },
      {
        onSuccess: (result) => {
          if (result.applied) {
            store(result.interview);
            setSaid(copy.interview.changeUnchanged);
            setEditState({ status: "reading" });
            setFocusAnswerId(question.id);
          } else {
            setEditState({
              status: "preview",
              question,
              preview: result,
              error: null,
              stale: false,
            });
          }
        },
        onError: (error) => {
          setEditState({ status: "editing", question, draft: nextAnswer, error });
        },
      }
    );
  };
  const onApplyPreview = (question: Question, preview: PendingPreview) => {
    setEditState({ status: "applying", question, preview });
    applyChange.mutate(
      { id: project.id, changeId: preview.changeId },
      {
        onSuccess: (next) => {
          remember();
          store(next);
          setSaid(
            copy.interview.changeApplied({
              added: preview.diff.added.map((item) => item.text),
              reworded: preview.diff.reworded.map((item) => item.after),
              removed: preview.diff.removed.map((item) => item.text),
            })
          );
          setEditState({ status: "reading" });
          setFocusAnswerId(question.id);
        },
        onError: (error) => {
          const stale = classifyError(error) === "conflict";
          if (stale) void queryClient.invalidateQueries();
          setEditState({ status: "preview", question, preview, error, stale });
        },
      }
    );
  };
  const onRestart = (need: string) => {
    remember();
    setEditState({ status: "reading" });
    restart.mutate({ id: project.id, need });
  };
  const onCheck = () => {
    const ready = interview.items.some((item) => item.section === "does");
    setNeedPlan(!ready);
    setChecking(ready);
  };
  const onWriteSpec = () =>
    generate.mutate({ id: project.id }, { onSuccess: () => onEditingChange(false) });

  if (open && checking) {
    return (
      <>
        <ReadBackStep
          project={project}
          writing={generate.isPending}
          onWriteSpec={onWriteSpec}
          onBack={() => setChecking(false)}
        />
        <ErrorNote error={generate.error} />
      </>
    );
  }

  return (
    <section aria-labelledby="features" className={stepStyles.step}>
      <h2 id="features" className={styles.stepTitle}>
        {copy.project.featuresTitle}
      </h2>
      {/* One polite announcement per answer or edit, so the plan's changes are heard as well as seen. */}
      <p role="status" className={styles.announce}>
        {said ?? (added.length > 0 && copy.interview.added(added))}
      </p>
      <div className={styles.layout} data-open={open || undefined}>
        {open && rebuilding && (
          <div className={styles.ask}>
            <RebuildSystemWalkthrough
              project={project}
              onItemsAdded={onWalkthroughItemsAdded}
              onBack={() => setRebuilding(false)}
            />
          </div>
        )}
        {open && !rebuilding && (
          <div className={styles.ask}>
            {specFailed && <p role="alert">{copy.project.specFailed[specFailed]}</p>}
            {project.status === "draft" && started && !restart.isPending && (
              <Restart
                need={project.need}
                answers={interview.questions.length}
                items={interview.items.length}
                busy={busy}
                onRestart={onRestart}
              />
            )}
            {reviewing && (
              <p className={stepStyles.warning}>
                {project.specSections
                  ? copy.interview.editSpecInPlaceNote
                  : copy.interview.discardWarning}
              </p>
            )}
            {!started && !thinking && (
              <>
                <p>{copy.interview.intro}</p>
                <DepthChoice depth={depth} onChange={setChosenDepth} />
                <div className={stepStyles.actions}>
                  <button type="button" data-variant="primary" onClick={onFirstStart}>
                    {copy.interview.start}
                  </button>
                  <button type="button" onClick={onWriteMyself}>
                    {copy.interview.writeMyself}
                  </button>
                </div>
              </>
            )}
            {started && (
              <div className={stepStyles.actions}>
                <span className={stepStyles.muted}>{copy.interview.depthNow[interview.depth]}</span>
                {interview.stage && (
                  <span className={stepStyles.muted}>
                    {copy.interview.stageNow(interview.stage)}
                  </span>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setDepth.mutate({ id: project.id, depth: otherDepth })}
                >
                  {copy.interview.switchDepth[otherDepth]}
                </button>
              </div>
            )}
            {interview.current && (
              <QuestionForm
                key={interview.current.id}
                question={interview.current}
                busy={busy}
                focus={known !== null}
                onAnswer={onAnswer(interview.current)}
              />
            )}
            {thinking && (
              <p role="status" className={stepStyles.muted}>
                <Working>{started ? copy.interview.thinking : copy.interview.starting}</Working>
              </p>
            )}
            {unavailable ? (
              <div role="alert">
                <p>{copy.interview.unavailable}</p>
                {/* An answer is sent again from its own form; a missing question is asked for here. */}
                {!interview.current && (
                  <button type="button" onClick={onStart}>
                    {copy.interview.retry}
                  </button>
                )}
              </div>
            ) : (
              <ErrorNote error={failure} />
            )}
            {started && !interview.current && !thinking && !unavailable && (
              <p>{interview.finished ? copy.interview.finished : copy.interview.paused}</p>
            )}
            {started && !interview.current && !interview.finished && !thinking && !unavailable && (
              <button type="button" disabled={busy} onClick={onStart}>
                {copy.interview.resume}
              </button>
            )}
            {started && (
              <NoteForm
                projectId={project.id}
                busy={thinking}
                sending={note.isPending}
                error={note.error}
                onSend={onNote}
              />
            )}
            <div className={stepStyles.actions}>
              <button type="button" disabled={busy} onClick={() => setRebuilding(true)}>
                {copy.rebuild.openWalkthrough}
              </button>
            </div>
            <AttachmentInput
              projectId={project.id}
              mode="interview"
              allowWebsite
              initialPendingFiles={initialPending?.files}
              initialPendingWebsite={initialPending?.website}
              onAddToPlan={onAddProposals}
            />
          </div>
        )}
        <Plan
          projectId={project.id}
          interview={interview}
          fresh={fresh}
          editable={open}
          busy={busy}
          onChange={onPlanChange}
          focusPlanItemId={focusPlanItemId}
          onFocusPlanItemConsumed={onFocusPlanItemConsumed}
        />
      </div>
      {interview.questions.length > 0 && (
        <AnswerTrail
          questions={interview.questions}
          editable={open}
          busy={busy}
          editState={editState}
          focusAnswerId={focusAnswerId}
          onFocusConsumed={() => setFocusAnswerId(null)}
          onStartEdit={onStartEdit}
          onCancelEdit={onCancelEdit}
          onSubmitChange={onSubmitChange}
          onApplyPreview={onApplyPreview}
        />
      )}
      {open && started && (
        <>
          <div className={stepStyles.actions}>
            <button
              type="button"
              data-variant={interview.current ? undefined : "primary"}
              disabled={busy}
              onClick={onCheck}
            >
              {copy.readBack.open}
            </button>
            <button type="button" onClick={onWriteMyself}>
              {copy.interview.writeMyself}
            </button>
            {reviewing && (
              <button type="button" onClick={() => onEditingChange(false)}>
                {copy.project.cancelEdit}
              </button>
            )}
          </div>
          {needPlan && <p role="alert">{copy.interview.needPlan}</p>}
          <ErrorNote error={generate.error} />
        </>
      )}
    </section>
  );
}
