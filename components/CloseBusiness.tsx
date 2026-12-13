import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";

import { copy } from "../data/copy";
import {
  useRefreshBusiness,
  useTRPC,
  type BusinessDetails,
  type BusinessExitReason,
} from "../trpc";
import { downloadFromApi, fallbackArchiveName } from "../utils/download";
import { formatDate } from "../utils/formatDate";
import { navigate } from "../utils/navigation";
import { pathTo } from "../utils/routes";
import { ErrorNote } from "./ErrorNote";
import { useSession } from "./SessionProvider";

import styles from "./CloseBusiness.module.css";

const text = copy.businessPage.close;
const REASON_KEYS = Object.keys(text.reasons) as readonly BusinessExitReason[];

export function CloseBusiness({ business }: { readonly business: BusinessDetails }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { refresh: refreshSession } = useSession();
  const refreshBusiness = useRefreshBusiness();
  const statusQuery = useQuery(trpc.business.closure.queryOptions());

  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const [confirmingClose, setConfirmingClose] = useState(false);
  const [closeName, setCloseName] = useState("");
  const [closeMismatch, setCloseMismatch] = useState(false);
  const [reason, setReason] = useState<BusinessExitReason | "">("");
  const [feedback, setFeedback] = useState("");
  const closeNameField = useRef<HTMLInputElement>(null);

  const [confirmingDeleteNow, setConfirmingDeleteNow] = useState(false);
  const [deleteName, setDeleteName] = useState("");
  const [deleteMismatch, setDeleteMismatch] = useState(false);
  const [deleteUnderstood, setDeleteUnderstood] = useState(false);
  const [deleteCheckboxError, setDeleteCheckboxError] = useState(false);
  const deleteNameField = useRef<HTMLInputElement>(null);

  const scheduleClose = useMutation(
    trpc.business.close.mutationOptions({
      onSuccess: () => {
        setConfirmingClose(false);
        setCloseName("");
        setCloseMismatch(false);
        setReason("");
        setFeedback("");
        return refreshBusiness();
      },
    })
  );

  const reopen = useMutation(
    trpc.business.reopen.mutationOptions({
      onSuccess: () => {
        setConfirmingDeleteNow(false);
        setDeleteName("");
        setDeleteMismatch(false);
        setDeleteUnderstood(false);
        setDeleteCheckboxError(false);
        return refreshBusiness();
      },
    })
  );

  const deleteNow = useMutation(
    trpc.business.deleteNow.mutationOptions({
      onSuccess: async () => {
        await refreshSession();
        navigate(pathTo("apps"));
        await queryClient.invalidateQueries();
      },
      onError: () => {
        void refreshBusiness();
      },
    })
  );

  const handleDownload = async () => {
    setDownloading(true);
    setDownloadError(null);
    const result = await downloadFromApi(
      "/business/export.zip",
      fallbackArchiveName(business.name.toLowerCase(), "export.zip"),
      text.downloadFailed
    );
    setDownloading(false);
    if (!result.ok) {
      setDownloadError(result.message);
    }
  };

  const handleScheduleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (closeName.trim() !== business.name.trim()) {
      setCloseMismatch(true);
      closeNameField.current?.focus();
      return;
    }
    scheduleClose.mutate({
      confirmName: closeName.trim(),
      ...(reason ? { reason } : {}),
      ...(feedback.trim() ? { feedback: feedback.trim() } : {}),
    });
  };

  const handleDeleteNowSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (deleteName.trim() !== business.name.trim()) {
      setDeleteMismatch(true);
      deleteNameField.current?.focus();
      return;
    }
    if (!deleteUnderstood) {
      setDeleteCheckboxError(true);
      return;
    }
    deleteNow.mutate({ confirmName: deleteName.trim() });
  };

  const closureStatus = statusQuery.data;
  const closure = closureStatus?.closure ?? null;
  const isClosingOrDeleting =
    closureStatus?.state === "closing" || closureStatus?.state === "deleting";

  return (
    <section aria-labelledby="close-business" className={styles.card}>
      <ErrorNote error={statusQuery.error} />
      {isClosingOrDeleting && closure ? (
        <>
          <div className={styles.banner}>
            <h2 id="close-business">
              {closure.state === "deleting" ? text.deletingTitle : text.scheduledTitle}
            </h2>
            <p>
              {closure.state === "deleting"
                ? text.deletingSummary(business.name)
                : text.scheduledSummary(business.name)}
            </p>
            <dl className={styles.dates}>
              <div>
                <dt>{text.offlineDateLabel}</dt>
                <dd>{formatDate(closure.offlineAt)}</dd>
              </div>
              <div>
                <dt>{text.deleteDateLabel}</dt>
                <dd>{formatDate(closure.deleteAt)}</dd>
              </div>
            </dl>
            {closure.lastError && (
              <p role="alert" className={styles.fieldError}>
                <strong>{text.lastErrorLabel}:</strong> {closure.lastError}
              </p>
            )}
            <div className={styles.actions}>
              <button type="button" onClick={() => void handleDownload()} disabled={downloading}>
                {downloading ? text.downloading : text.downloadAgain}
              </button>
              {closure.state === "closing" && (
                <button
                  type="button"
                  data-variant="primary"
                  onClick={() => reopen.mutate()}
                  disabled={reopen.isPending || deleteNow.isPending}
                >
                  {reopen.isPending ? text.reopening : text.reopen}
                </button>
              )}
            </div>
            {downloadError && (
              <p role="alert" className={styles.fieldError}>
                {downloadError}
              </p>
            )}
            <ErrorNote error={reopen.error} />
          </div>

          <div className={styles.deleteNow}>
            <h3>{text.deleteNowTitle}</h3>
            <p>{text.deleteNowIntro}</p>
            {confirmingDeleteNow ? (
              <form onSubmit={handleDeleteNowSubmit} className={styles.form} noValidate>
                <label htmlFor="delete-business-name">
                  {text.deleteNowConfirmLabel(business.name)}
                </label>
                <input
                  id="delete-business-name"
                  ref={deleteNameField}
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  autoFocus
                  value={deleteName}
                  aria-invalid={deleteMismatch || undefined}
                  aria-describedby={deleteMismatch ? "delete-business-name-error" : undefined}
                  onChange={(event) => {
                    setDeleteName(event.target.value);
                    setDeleteMismatch(false);
                  }}
                />
                {deleteMismatch && (
                  <p id="delete-business-name-error" role="alert" className={styles.fieldError}>
                    {text.mismatch(business.name)}
                  </p>
                )}
                <label className={styles.checkboxLabel}>
                  <input
                    type="checkbox"
                    className={styles.checkbox}
                    checked={deleteUnderstood}
                    onChange={(event) => {
                      setDeleteUnderstood(event.target.checked);
                      setDeleteCheckboxError(false);
                    }}
                  />
                  <span>{text.deleteNowCheckbox}</span>
                </label>
                {deleteCheckboxError && (
                  <p role="alert" className={styles.fieldError}>
                    {text.deleteNowCheckboxError}
                  </p>
                )}
                <div className={styles.actions}>
                  <button type="submit" data-variant="danger" disabled={deleteNow.isPending}>
                    {deleteNow.isPending ? text.deleteNowWorking : text.deleteNowSubmit}
                  </button>
                  <button
                    type="button"
                    disabled={deleteNow.isPending}
                    onClick={() => {
                      setConfirmingDeleteNow(false);
                      setDeleteName("");
                      setDeleteMismatch(false);
                      setDeleteUnderstood(false);
                      setDeleteCheckboxError(false);
                    }}
                  >
                    {text.deleteNowCancel}
                  </button>
                </div>
                <ErrorNote error={deleteNow.error} />
              </form>
            ) : (
              <div className={styles.actions}>
                <button
                  type="button"
                  data-variant="danger"
                  onClick={() => setConfirmingDeleteNow(true)}
                  disabled={reopen.isPending || deleteNow.isPending}
                >
                  {text.deleteNowStart}
                </button>
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          <h2 id="close-business">{text.title}</h2>
          <p className={styles.intro}>{text.intro}</p>
          <ul className={styles.timeline}>
            {text.timeline.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <div className={styles.actions}>
            <button type="button" onClick={() => void handleDownload()} disabled={downloading}>
              {downloading ? text.downloading : text.downloadFirst}
            </button>
            {!confirmingClose && (
              <button type="button" data-variant="danger" onClick={() => setConfirmingClose(true)}>
                {text.start}
              </button>
            )}
          </div>
          {downloadError && (
            <p role="alert" className={styles.fieldError}>
              {downloadError}
            </p>
          )}
          {confirmingClose && (
            <form onSubmit={handleScheduleSubmit} className={styles.form} noValidate>
              <label htmlFor="close-business-reason">{text.reasonLabel}</label>
              <select
                id="close-business-reason"
                className={styles.select}
                value={reason}
                onChange={(event) => setReason(event.target.value as BusinessExitReason | "")}
              >
                <option value="">{text.reasonNone}</option>
                {REASON_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {text.reasons[key]}
                  </option>
                ))}
              </select>

              <label htmlFor="close-business-feedback">{text.feedbackLabel}</label>
              <textarea
                id="close-business-feedback"
                rows={3}
                placeholder={text.feedbackPlaceholder}
                value={feedback}
                onChange={(event) => setFeedback(event.target.value)}
              />

              <label htmlFor="close-business-name">{text.confirmLabel(business.name)}</label>
              <input
                id="close-business-name"
                ref={closeNameField}
                type="text"
                autoComplete="off"
                spellCheck={false}
                autoFocus
                value={closeName}
                aria-invalid={closeMismatch || undefined}
                aria-describedby={closeMismatch ? "close-business-name-error" : undefined}
                onChange={(event) => {
                  setCloseName(event.target.value);
                  setCloseMismatch(false);
                }}
              />
              {closeMismatch && (
                <p id="close-business-name-error" role="alert" className={styles.fieldError}>
                  {text.mismatch(business.name)}
                </p>
              )}

              <div className={styles.actions}>
                <button type="submit" data-variant="danger" disabled={scheduleClose.isPending}>
                  {scheduleClose.isPending ? text.closing : text.confirm}
                </button>
                <button
                  type="button"
                  disabled={scheduleClose.isPending}
                  onClick={() => {
                    setConfirmingClose(false);
                    setCloseName("");
                    setCloseMismatch(false);
                    setReason("");
                    setFeedback("");
                  }}
                >
                  {text.cancel}
                </button>
              </div>
              <ErrorNote error={scheduleClose.error} />
            </form>
          )}
        </>
      )}
    </section>
  );
}
