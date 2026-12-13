import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";

import { copy } from "../data/copy";
import {
  useTRPC,
  type MovingOverState,
  type MovingOverStepId,
  type MovingOverStepStatus,
} from "../trpc";
import { helpPath, pathTo } from "../utils/routes";
import { ErrorNote } from "./ErrorNote";
import { Link } from "./Link";

import stepStyles from "./Step.module.css";
import styles from "./MovingOverChecklist.module.css";

type ChecklistProps = {
  readonly projectId: number;
  readonly appUrl?: string | null;
  readonly appName?: string;
  // When embedded inside another step card (like BuildStep), use h3 and inset styling.
  readonly embedded?: boolean;
};

type StepItemProps = {
  readonly projectId: number;
  readonly stepId: MovingOverStepId;
  readonly status: MovingOverStepStatus;
  readonly replaces: readonly string[];
  readonly appUrl: string | null;
  readonly appName?: string;
  readonly busy: boolean;
  readonly onSetStatus: (step: MovingOverStepId, status: MovingOverStepStatus) => void;
};

function MovingOverStepItem({
  projectId,
  stepId,
  status,
  replaces,
  appUrl,
  appName,
  busy,
  onSetStatus,
}: StepItemProps) {
  const copyOf = copy.project.movingOver;
  const stepCopy = copyOf.steps[stepId];
  const pending = status === "pending";

  return (
    <li className={styles.item} data-status={status}>
      <div className={styles.stepHeader}>
        <span className={styles.stepTitleRow}>
          <span className={styles.stepTitle}>{stepCopy.title}</span>
        </span>
        <span className={styles.badge} data-status={status}>
          {copyOf.status[status]}
        </span>
      </div>

      <p className={styles.note}>{stepCopy.note}</p>

      {stepId === "import_data" && replaces.length > 0 && (
        <div className={styles.exportBox}>
          <p className={styles.exportTitle}>{copyOf.steps.import_data.exportTitle}</p>
          <ol className={styles.exportSteps}>
            {copyOf.steps.import_data.exportSteps.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
        </div>
      )}

      <div className={styles.stepActions}>
        {stepId === "try_app" && appUrl && (
          <a
            href={appUrl}
            target="_blank"
            rel="noreferrer"
            className={styles.actionLink}
            onClick={() => {
              if (pending) onSetStatus("try_app", "done");
            }}
          >
            {copy.project.openApp} {copy.project.opensInNewTab}
          </a>
        )}

        {stepId === "import_data" && (
          <>
            <Link
              to={`${pathTo("projectSettings", { id: projectId })}#copies`}
              className={styles.actionLink}
            >
              {copyOf.actions.openSettingsCopies}
            </Link>
            <Link
              to={helpPath({
                projectId,
                subject: copyOf.importHelpSubject(appName),
              })}
              className={styles.actionLink}
            >
              {copyOf.actions.askForImportHelp}
            </Link>
          </>
        )}

        {stepId === "choose_users" && (
          <Link
            to={`${pathTo("projectSettings", { id: projectId })}#access`}
            className={styles.actionLink}
          >
            {copyOf.actions.openSettingsAccess}
          </Link>
        )}

        {stepId === "connect_domain" && (
          <Link
            to={`${pathTo("projectSettings", { id: projectId })}#address`}
            className={styles.actionLink}
          >
            {copyOf.actions.openSettingsAddress}
          </Link>
        )}

        {pending ? (
          <>
            {stepId === "choose_users" ? (
              <button
                type="button"
                className={styles.stepButton}
                disabled={busy}
                onClick={() => onSetStatus("choose_users", "done")}
              >
                {copyOf.actions.justMe}
              </button>
            ) : (
              <button
                type="button"
                className={styles.stepButton}
                disabled={busy}
                onClick={() => onSetStatus(stepId, "done")}
              >
                {copyOf.actions.markDone}
              </button>
            )}
            <button
              type="button"
              className={stepStyles.mark}
              disabled={busy}
              onClick={() => onSetStatus(stepId, "skipped")}
            >
              {copyOf.actions.skip}
            </button>
          </>
        ) : (
          <button
            type="button"
            className={stepStyles.mark}
            disabled={busy}
            onClick={() => onSetStatus(stepId, "pending")}
          >
            {copyOf.actions.undo}
          </button>
        )}
      </div>
    </li>
  );
}

// Structured "Moving over" checklist shown after the first build finishes and on the app's home
// until it is completed and dismissed (#73).
export function MovingOverChecklist({
  projectId,
  appUrl = null,
  appName,
  embedded = false,
}: ChecklistProps) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const headingId = useId();
  const copyOf = copy.project.movingOver;

  const queryOptions = trpc.projects.movingOver.queryOptions({ id: projectId });
  const query = useQuery(queryOptions);

  const syncCache = (next: MovingOverState) => {
    queryClient.setQueryData(queryOptions.queryKey, next);
    void queryClient.invalidateQueries({ queryKey: trpc.projects.list.queryKey() });
  };

  const setStep = useMutation(
    trpc.projects.setMovingOverStep.mutationOptions({
      onSuccess: syncCache,
    })
  );
  const setDismissed = useMutation(
    trpc.projects.setMovingOverDismissed.mutationOptions({
      onSuccess: syncCache,
    })
  );

  const data = query.data;
  if (!data || data.dismissed) return null;

  const busy = setStep.isPending || setDismissed.isPending;
  const Heading = embedded ? "h3" : "h2";
  const stepList = (
    <ol aria-labelledby={headingId} className={styles.list}>
      {data.steps.map((step) => (
        <MovingOverStepItem
          key={step.id}
          projectId={projectId}
          stepId={step.id}
          status={step.status}
          replaces={data.replaces}
          appUrl={appUrl}
          appName={appName}
          busy={busy}
          onSetStatus={(stepId, status) => setStep.mutate({ id: projectId, step: stepId, status })}
        />
      ))}
    </ol>
  );

  return (
    <section aria-labelledby={headingId} className={embedded ? styles.embedded : styles.section}>
      <div className={styles.header}>
        <div className={styles.headingGroup}>
          <Heading id={headingId} className={styles.title}>
            {copyOf.title}
          </Heading>
          <p className={styles.progress} data-status={data.status}>
            {copyOf.progress(data.completedCount, data.totalCount)}
          </p>
        </div>
        <button
          type="button"
          className={stepStyles.mark}
          disabled={busy}
          onClick={() => setDismissed.mutate({ id: projectId, dismissed: true })}
        >
          {setDismissed.isPending ? copyOf.dismissing : copyOf.dismiss}
        </button>
      </div>

      <p className={styles.intro}>
        {data.status === "all_done" ? copyOf.allDoneNote : copyOf.intro}
      </p>

      <ErrorNote error={setStep.error ?? setDismissed.error} />

      {data.status === "all_done" ? (
        <details className={styles.reviewDetails}>
          <summary>{copyOf.reviewSteps}</summary>
          {stepList}
        </details>
      ) : (
        stepList
      )}
    </section>
  );
}

// Shown in Settings only when the moving-over checklist has been dismissed, so the person can
// bring it back to the app's home (#73).
export function MovingOverRestore({ projectId }: { readonly projectId: number }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const headingId = useId();
  const copyOf = copy.project.movingOver;

  const queryOptions = trpc.projects.movingOver.queryOptions({ id: projectId });
  const query = useQuery(queryOptions);
  const restore = useMutation(
    trpc.projects.setMovingOverDismissed.mutationOptions({
      onSuccess: (next) => {
        queryClient.setQueryData(queryOptions.queryKey, next);
        void queryClient.invalidateQueries({ queryKey: trpc.projects.list.queryKey() });
      },
    })
  );

  if (!query.data?.dismissed) return null;

  return (
    <section aria-labelledby={headingId} className={stepStyles.step}>
      <h2 id={headingId}>{copyOf.restoreTitle}</h2>
      <p className={stepStyles.muted}>{copyOf.restoreIntro}</p>
      <div className={stepStyles.actions}>
        <button
          type="button"
          disabled={restore.isPending}
          onClick={() => restore.mutate({ id: projectId, dismissed: false })}
        >
          {restore.isPending ? copyOf.restoring : copyOf.restoreButton}
        </button>
      </div>
      <ErrorNote error={restore.error} />
    </section>
  );
}
