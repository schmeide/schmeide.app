import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState, type DragEvent } from "react";

import { copy } from "../data/copy";
import { useTRPC, type PlanItem, type Project } from "../trpc";
import {
  ACCEPT_EXPORTS,
  buildWalkthroughPlanItems,
  OWNERSHIP_CHECK_RULE_ID,
  partitionWalkthrough,
  validateExportFile,
  type ScreenNeedDecision,
  type WalkthroughExportField,
  type WalkthroughScreen,
} from "../utils/rebuildWalkthrough";
import {
  ACCEPT_PICTURES,
  defaultAltFromFilename,
  FILE_NAME_MAX,
  MAX_ATTACHED_FILES,
  uploadProjectFile,
  validateUploadFile,
} from "../utils/uploads";
import { ErrorNote } from "./ErrorNote";
import { Working } from "./Working";

import styles from "./RebuildSystemWalkthrough.module.css";

type ScreenItem = WalkthroughScreen & {
  readonly fileId: number | null;
  readonly previewUrl: string | null;
};

type ExportUploadState =
  | { readonly phase: "idle" }
  | { readonly phase: "uploading"; readonly name: string }
  | { readonly phase: "reading"; readonly name: string; readonly fileId: number }
  | {
      readonly phase: "ready";
      readonly name: string;
      readonly fileId: number;
    }
  | {
      readonly phase: "unreadable";
      readonly name: string;
      readonly fileId: number | null;
      readonly message: string;
    };

type Props = {
  readonly project: Pick<Project, "id" | "name">;
  readonly onItemsAdded?: (items: readonly PlanItem[]) => void;
  readonly onBack?: () => void;
};

const DECISIONS: readonly ScreenNeedDecision[] = ["keep", "differently", "leave_behind"] as const;

let nextScreenKey = 1;
const makeScreenKey = () => `rebuild-screen-${nextScreenKey++}`;

let nextFieldKey = 1;
const makeFieldKey = () => `rebuild-field-${nextFieldKey++}`;

const createPreview = (file: File): string | null => {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return null;
  return URL.createObjectURL(file);
};

const revokePreview = (url: string | null): void => {
  if (!url) return;
  if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
  URL.revokeObjectURL(url);
};

export function RebuildSystemWalkthrough({ project, onItemsAdded, onBack }: Props) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const headingId = useId();
  const screensHeadingId = useId();
  const screensPickerId = useId();
  const exportHeadingId = useId();
  const exportPickerId = useId();
  const leftBehindHeadingId = useId();
  const ownershipHelpId = useId();

  const headsUpsQuery = useQuery(trpc.projects.headsUps.queryOptions({ id: project.id }));
  const confirmCheck = useMutation(trpc.projects.confirmCheck.mutationOptions());
  const readFileMutation = useMutation(trpc.files.read.mutationOptions());
  const deleteFileMutation = useMutation(trpc.files.delete.mutationOptions());
  const addItemMutation = useMutation(trpc.interview.addItem.mutationOptions());

  const [confirmedHere, setConfirmedHere] = useState(false);
  const [screens, setScreens] = useState<readonly ScreenItem[]>([]);
  const [screenValidationError, setScreenValidationError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const [exportState, setExportState] = useState<ExportUploadState>({ phase: "idle" });
  const [exportFields, setExportFields] = useState<readonly WalkthroughExportField[]>([]);
  const [exportValidationError, setExportValidationError] = useState<string | null>(null);

  const [checkedSubmit, setCheckedSubmit] = useState(false);
  const [submitWarning, setSubmitWarning] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [addedMessage, setAddedMessage] = useState<string | null>(null);

  const screensRef = useRef(screens);
  useEffect(() => {
    screensRef.current = screens;
  }, [screens]);

  useEffect(() => {
    return () => {
      for (const screen of screensRef.current) {
        revokePreview(screen.previewUrl);
      }
    };
  }, []);

  const alreadyConfirmed =
    (headsUpsQuery.data?.confirmations.some((item) => item.ruleId === OWNERSHIP_CHECK_RULE_ID) ??
      false) ||
    (headsUpsQuery.data?.headsUps.some(
      (item) => item.ruleId === OWNERSHIP_CHECK_RULE_ID && item.confirmed
    ) ??
      false);
  const ownershipConfirmed = alreadyConfirmed || confirmedHere;

  const updateScreen = useCallback((key: string, updater: (screen: ScreenItem) => ScreenItem) => {
    setScreens((current) => current.map((entry) => (entry.key === key ? updater(entry) : entry)));
  }, []);

  const readFileAsync = readFileMutation.mutateAsync;

  const uploadAndReadScreen = useCallback(
    async (key: string, file: File, initialName: string) => {
      try {
        const uploaded = await uploadProjectFile({
          projectId: project.id,
          file,
          owner: "mine",
          purpose: "reference",
          name: initialName,
        });
        updateScreen(key, (entry) => ({
          ...entry,
          fileId: uploaded.id,
          displayName: uploaded.displayName,
          status: "reading",
          errorMessage: null,
        }));
        try {
          const result = await readFileAsync({ id: project.id, fileId: uploaded.id });
          if (result.status === "failed") {
            updateScreen(key, (entry) => ({
              ...entry,
              status: "unreadable",
              proposals: [],
              errorMessage: copy.rebuild.screenUnreadable,
            }));
            return;
          }
          updateScreen(key, (entry) => ({
            ...entry,
            status: "ready",
            proposals: result.proposals,
            errorMessage: null,
          }));
        } catch {
          updateScreen(key, (entry) => ({
            ...entry,
            status: "unreadable",
            proposals: [],
            errorMessage: copy.rebuild.screenUnreadable,
          }));
        }
      } catch {
        updateScreen(key, (entry) => ({
          ...entry,
          status: "unreadable",
          proposals: [],
          errorMessage: copy.rebuild.screenUnreadable,
        }));
      }
    },
    [project.id, readFileAsync, updateScreen]
  );

  const addScreenshots = (incoming: readonly File[]) => {
    if (incoming.length === 0) return;
    setScreenValidationError(null);
    setAddedMessage(null);
    setSubmitWarning(null);

    if (screens.length + incoming.length > MAX_ATTACHED_FILES) {
      setScreenValidationError(copy.attachments.tooMany(MAX_ATTACHED_FILES));
      return;
    }

    const queued: { readonly item: ScreenItem; readonly file: File }[] = [];
    for (const file of incoming) {
      const check = validateUploadFile(file, { picturesOnly: true });
      if (!check.ok) {
        setScreenValidationError(check.message);
        continue;
      }
      const displayName = defaultAltFromFilename(file.name);
      queued.push({
        file,
        item: {
          key: makeScreenKey(),
          fileId: null,
          previewUrl: createPreview(file),
          displayName,
          whatYouDo: "",
          decision: "keep",
          changeNote: "",
          proposals: [],
          status: "uploading",
          errorMessage: null,
        },
      });
    }

    if (queued.length === 0) return;
    setScreens((current) => [...current, ...queued.map((entry) => entry.item)]);
    for (const entry of queued) {
      void uploadAndReadScreen(entry.item.key, entry.file, entry.item.displayName);
    }
  };

  const removeScreen = (screen: ScreenItem) => {
    if (screen.fileId !== null) {
      deleteFileMutation.mutate({ id: project.id, fileId: screen.fileId });
    }
    revokePreview(screen.previewUrl);
    setScreens((current) => current.filter((entry) => entry.key !== screen.key));
  };

  const handleExportUpload = async (file: File | undefined) => {
    if (!file) return;
    setExportValidationError(null);
    setAddedMessage(null);
    setSubmitWarning(null);

    const check = validateExportFile(file);
    if (!check.ok) {
      setExportValidationError(check.message);
      return;
    }

    const displayName = defaultAltFromFilename(file.name);
    setExportState({ phase: "uploading", name: displayName });

    try {
      const uploaded = await uploadProjectFile({
        projectId: project.id,
        file,
        owner: "mine",
        purpose: "reference",
        name: displayName,
      });
      setExportState({ phase: "reading", name: uploaded.displayName, fileId: uploaded.id });
      try {
        const result = await readFileAsync({ id: project.id, fileId: uploaded.id });
        if (result.status === "failed") {
          setExportState({
            phase: "unreadable",
            name: uploaded.displayName,
            fileId: uploaded.id,
            message: copy.rebuild.exportUnreadable,
          });
          setExportFields([]);
          return;
        }
        const rawColumns =
          result.table && result.table.columns.length > 0
            ? result.table.columns
            : result.proposals.map((item) => item.text);
        if (rawColumns.length === 0) {
          setExportState({
            phase: "unreadable",
            name: uploaded.displayName,
            fileId: uploaded.id,
            message: copy.rebuild.exportUnreadable,
          });
          setExportFields([]);
          return;
        }
        setExportFields(
          rawColumns.map((column) => ({
            id: makeFieldKey(),
            text: column,
            sourceName: uploaded.displayName,
            keep: true,
          }))
        );
        setExportState({ phase: "ready", name: uploaded.displayName, fileId: uploaded.id });
      } catch {
        setExportState({
          phase: "unreadable",
          name: uploaded.displayName,
          fileId: uploaded.id,
          message: copy.rebuild.exportUnreadable,
        });
        setExportFields([]);
      }
    } catch {
      setExportState({
        phase: "unreadable",
        name: displayName,
        fileId: null,
        message: copy.rebuild.errors.uploadFailed,
      });
      setExportFields([]);
    }
  };

  const removeExport = () => {
    if (
      (exportState.phase === "ready" || exportState.phase === "unreadable") &&
      exportState.fileId !== null
    ) {
      deleteFileMutation.mutate({ id: project.id, fileId: exportState.fileId });
    }
    setExportState({ phase: "idle" });
    setExportFields([]);
  };

  const handleOwnershipChange = (checked: boolean) => {
    if (!checked || ownershipConfirmed || confirmCheck.isPending) return;
    confirmCheck.mutate(
      { id: project.id, ruleId: OWNERSHIP_CHECK_RULE_ID },
      {
        onSuccess: (next) => {
          setConfirmedHere(true);
          queryClient.setQueryData(trpc.projects.headsUps.queryKey({ id: project.id }), next);
        },
      }
    );
  };

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(true);
  };

  const onDragLeave = () => setDragging(false);

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    addScreenshots(Array.from(event.dataTransfer?.files ?? []));
  };

  const partition = partitionWalkthrough(screens, exportFields);
  const readingInFlight =
    screens.some((screen) => screen.status === "uploading" || screen.status === "reading") ||
    exportState.phase === "uploading" ||
    exportState.phase === "reading";

  const handleAddToPlan = async () => {
    setCheckedSubmit(true);
    setSubmitWarning(null);
    addItemMutation.reset();
    setAddedMessage(null);

    if (partition.allScreensLeftBehind) {
      setSubmitWarning(copy.rebuild.allLeftBehind);
      return;
    }

    const missingAnswers = partition.keptScreens.some(
      (screen) =>
        screen.whatYouDo.trim() === "" ||
        (screen.decision === "differently" && screen.changeNote.trim() === "")
    );
    if (missingAnswers) {
      setSubmitWarning(copy.rebuild.fixMissingFields);
      return;
    }

    const planItems = buildWalkthroughPlanItems(screens, exportFields);
    if (planItems.length === 0) {
      setSubmitWarning(copy.rebuild.nothingToAdd);
      return;
    }

    setSubmitting(true);
    try {
      const created: PlanItem[] = [];
      for (const item of planItems) {
        const saved = await addItemMutation.mutateAsync({
          id: project.id,
          section: item.section,
          text: item.text,
        });
        created.push(saved);
      }
      queryClient.setQueryData(
        trpc.interview.get.queryKey({ id: project.id }),
        (old) => old && { ...old, items: [...old.items, ...created] }
      );
      onItemsAdded?.(created);
      setAddedMessage(
        copy.rebuild.addedSummary(partition.keptScreens.length, partition.keptFields.length)
      );
      setCheckedSubmit(false);
    } catch {
      // Handled via addItemMutation.error in ErrorNote.
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section aria-labelledby={headingId} className={styles.container}>
      <div className={styles.header}>
        <h3 id={headingId} className={styles.title}>
          {copy.rebuild.title}
        </h3>
        {onBack && (
          <button type="button" onClick={onBack}>
            {copy.rebuild.backToInterview}
          </button>
        )}
      </div>

      <p className={styles.expectations}>{copy.rebuild.expectations}</p>

      <div className={styles.step}>
        <h4 className={styles.stepHeading}>{copy.rebuild.ownershipHeading}</h4>
        <label className={styles.checkRow}>
          <input
            type="checkbox"
            checked={ownershipConfirmed}
            disabled={ownershipConfirmed || confirmCheck.isPending}
            aria-describedby={ownershipHelpId}
            onChange={(event) => handleOwnershipChange(event.target.checked)}
          />
          {copy.rebuild.ownershipCheckbox}
        </label>
        <p id={ownershipHelpId} className={styles.helpBox}>
          {copy.rebuild.ownershipHelp}
        </p>
        {confirmCheck.isPending && (
          <div role="status" className={styles.muted}>
            <Working>{copy.rebuild.ownershipConfirming}</Working>
          </div>
        )}
        {ownershipConfirmed && (
          <p role="status" className={styles.muted}>
            {copy.rebuild.ownershipConfirmed}
          </p>
        )}
        <ErrorNote error={confirmCheck.error} />
        {!ownershipConfirmed && <p className={styles.muted}>{copy.rebuild.ownershipLockedNote}</p>}
      </div>

      {ownershipConfirmed && (
        <>
          <section aria-labelledby={screensHeadingId} className={styles.step}>
            <h4 id={screensHeadingId} className={styles.stepHeading}>
              {copy.rebuild.screensHeading}
            </h4>
            <p className={styles.muted}>{copy.rebuild.screensIntro}</p>

            <div
              className={styles.dropzone}
              data-dragging={dragging || undefined}
              onDragOver={onDragOver}
              onDragLeave={onDragLeave}
              onDrop={onDrop}
            >
              <p className={styles.dropHint}>{copy.rebuild.screensDropHint}</p>
              <label htmlFor={screensPickerId} className={styles.pickerLabel}>
                <span>{copy.rebuild.screensChoose}</span>
                <input
                  id={screensPickerId}
                  type="file"
                  accept={ACCEPT_PICTURES}
                  multiple
                  disabled={submitting}
                  onChange={(event) => {
                    addScreenshots(Array.from(event.target.files ?? []));
                    event.target.value = "";
                  }}
                />
              </label>
              <p className={styles.muted}>{copy.rebuild.screensAccepted}</p>
            </div>

            {screenValidationError && (
              <p role="alert" className={styles.error}>
                {screenValidationError}
              </p>
            )}

            {screens.length === 0 ? (
              <p className={styles.muted}>{copy.rebuild.screensEmpty}</p>
            ) : (
              partition.keptScreens.length > 0 && (
                <ul className={styles.list}>
                  {partition.keptScreens.map((screen) => {
                    const whatId = `${screen.key}-what`;
                    const whatErrorId = `${screen.key}-what-error`;
                    const noteId = `${screen.key}-note`;
                    const noteErrorId = `${screen.key}-note-error`;
                    const whatMissing = checkedSubmit && screen.whatYouDo.trim() === "";
                    const noteMissing =
                      checkedSubmit &&
                      screen.decision === "differently" &&
                      screen.changeNote.trim() === "";
                    const fullScreen = screens.find((entry) => entry.key === screen.key);
                    const previewUrl = fullScreen?.previewUrl ?? null;

                    return (
                      <li key={screen.key} className={styles.card}>
                        <div className={styles.cardHeader}>
                          {previewUrl ? (
                            <img
                              src={previewUrl}
                              alt={screen.displayName}
                              width={72}
                              height={72}
                              className={styles.thumb}
                            />
                          ) : (
                            <span className={styles.badgeThumb} aria-hidden="true">
                              IMG
                            </span>
                          )}
                          <input
                            type="text"
                            className={styles.nameField}
                            aria-label={copy.rebuild.screenNameLabel}
                            maxLength={FILE_NAME_MAX}
                            value={screen.displayName}
                            disabled={submitting}
                            onChange={(event) =>
                              updateScreen(screen.key, (entry) => ({
                                ...entry,
                                displayName: event.target.value,
                              }))
                            }
                          />
                          <button
                            type="button"
                            aria-label={copy.rebuild.screenRemoveName(screen.displayName)}
                            disabled={submitting}
                            onClick={() => {
                              if (fullScreen) removeScreen(fullScreen);
                            }}
                          >
                            {copy.rebuild.screenRemove}
                          </button>
                        </div>

                        {screen.status === "uploading" && (
                          <div role="status" className={styles.muted}>
                            <Working>{copy.rebuild.screenUploading}</Working>
                          </div>
                        )}

                        {screen.status === "reading" && (
                          <div role="status" className={styles.muted}>
                            <Working>{copy.rebuild.screenReading}</Working>
                          </div>
                        )}

                        {screen.status === "unreadable" && screen.errorMessage && (
                          <p role="alert" className={styles.warning}>
                            {screen.errorMessage}
                          </p>
                        )}

                        {screen.status === "ready" && screen.proposals.length > 0 && (
                          <div className={styles.extracted}>
                            <p className={styles.extractedTitle}>
                              {copy.rebuild.screenExtractedTitle}
                            </p>
                            <ul className={styles.extractedList}>
                              {screen.proposals.map((proposal, index) => (
                                <li key={`${proposal.section}-${index}`}>{proposal.text}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        <div className={styles.field}>
                          <label htmlFor={whatId}>{copy.rebuild.whatYouDoLabel}</label>
                          <input
                            id={whatId}
                            type="text"
                            maxLength={220}
                            placeholder={copy.rebuild.whatYouDoPlaceholder}
                            value={screen.whatYouDo}
                            disabled={submitting}
                            aria-invalid={whatMissing}
                            aria-describedby={whatMissing ? whatErrorId : undefined}
                            onChange={(event) =>
                              updateScreen(screen.key, (entry) => ({
                                ...entry,
                                whatYouDo: event.target.value,
                              }))
                            }
                          />
                          {whatMissing && (
                            <p id={whatErrorId} role="alert" className={styles.error}>
                              {copy.rebuild.whatYouDoMissing}
                            </p>
                          )}
                        </div>

                        <fieldset className={styles.fieldset} disabled={submitting}>
                          <legend>{copy.rebuild.stillNeedLegend}</legend>
                          {DECISIONS.map((choice) => (
                            <label key={choice} className={styles.radioRow}>
                              <input
                                type="radio"
                                name={`need-${screen.key}`}
                                checked={screen.decision === choice}
                                onChange={() =>
                                  updateScreen(screen.key, (entry) => ({
                                    ...entry,
                                    decision: choice,
                                  }))
                                }
                              />
                              {copy.rebuild.decisions[choice]}
                            </label>
                          ))}
                        </fieldset>

                        {screen.decision === "differently" && (
                          <div className={styles.field}>
                            <label htmlFor={noteId}>{copy.rebuild.changeNoteLabel}</label>
                            <input
                              id={noteId}
                              type="text"
                              maxLength={220}
                              placeholder={copy.rebuild.changeNotePlaceholder}
                              value={screen.changeNote}
                              disabled={submitting}
                              aria-invalid={noteMissing}
                              aria-describedby={noteMissing ? noteErrorId : undefined}
                              onChange={(event) =>
                                updateScreen(screen.key, (entry) => ({
                                  ...entry,
                                  changeNote: event.target.value,
                                }))
                              }
                            />
                            {noteMissing && (
                              <p id={noteErrorId} role="alert" className={styles.error}>
                                {copy.rebuild.changeNoteMissing}
                              </p>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )
            )}
          </section>

          <section aria-labelledby={exportHeadingId} className={styles.step}>
            <h4 id={exportHeadingId} className={styles.stepHeading}>
              {copy.rebuild.exportHeading}
              <span className={styles.optionalTag}>{copy.rebuild.exportOptional}</span>
            </h4>
            <p className={styles.muted}>{copy.rebuild.exportIntro}</p>

            <label htmlFor={exportPickerId} className={styles.pickerLabel}>
              <span>{copy.rebuild.exportChoose}</span>
              <input
                id={exportPickerId}
                type="file"
                accept={ACCEPT_EXPORTS}
                disabled={submitting}
                onChange={(event) => {
                  const picked = event.target.files?.[0];
                  void handleExportUpload(picked);
                  event.target.value = "";
                }}
              />
            </label>
            <p className={styles.muted}>{copy.rebuild.exportAccepted}</p>

            {exportValidationError && (
              <p role="alert" className={styles.error}>
                {exportValidationError}
              </p>
            )}

            {exportState.phase === "uploading" && (
              <div role="status" className={styles.muted}>
                <Working>{copy.rebuild.exportUploading}</Working>
              </div>
            )}

            {exportState.phase === "reading" && (
              <div role="status" className={styles.muted}>
                <Working>{copy.rebuild.exportReading}</Working>
              </div>
            )}

            {exportState.phase === "unreadable" && (
              <div className={styles.exportCard}>
                <div className={styles.exportHeader}>
                  <strong>{exportState.name}</strong>
                  <button type="button" disabled={submitting} onClick={removeExport}>
                    {copy.rebuild.exportRemove}
                  </button>
                </div>
                <p role="alert" className={styles.warning}>
                  {exportState.message}
                </p>
              </div>
            )}

            {exportState.phase === "ready" && (
              <div className={styles.exportCard}>
                <div className={styles.exportHeader}>
                  <strong>{exportState.name}</strong>
                  <button type="button" disabled={submitting} onClick={removeExport}>
                    {copy.rebuild.exportRemove}
                  </button>
                </div>
                <p className={styles.muted}>{copy.rebuild.exportKeptNote}</p>
                <fieldset className={styles.fieldset} disabled={submitting}>
                  <legend>{copy.rebuild.exportFieldsLegend}</legend>
                  <p className={styles.muted}>{copy.rebuild.exportFieldsHint}</p>
                  <div className={styles.exportFields}>
                    {exportFields.map((field) => (
                      <label key={field.id} className={styles.checkRow}>
                        <input
                          type="checkbox"
                          checked={field.keep}
                          onChange={(event) =>
                            setExportFields((current) =>
                              current.map((entry) =>
                                entry.id === field.id
                                  ? { ...entry, keep: event.target.checked }
                                  : entry
                              )
                            )
                          }
                        />
                        {field.text}
                      </label>
                    ))}
                  </div>
                </fieldset>
              </div>
            )}
          </section>

          {partition.hasLeftBehind && (
            <section aria-labelledby={leftBehindHeadingId} className={styles.leftBehind}>
              <h4 id={leftBehindHeadingId} className={styles.stepHeading}>
                {copy.rebuild.leftBehindHeading}
              </h4>
              <p className={styles.muted}>{copy.rebuild.leftBehindIntro}</p>

              {partition.allScreensLeftBehind && (
                <p role="status" className={styles.warning}>
                  {copy.rebuild.allLeftBehind}
                </p>
              )}

              {partition.leftBehindScreens.length > 0 && (
                <div className={styles.leftBehindGroup}>
                  <h5 className={styles.leftBehindSubheading}>
                    {copy.rebuild.leftBehindScreensTitle}
                  </h5>
                  <ul className={styles.leftBehindList}>
                    {partition.leftBehindScreens.map((screen) => (
                      <li key={screen.key} className={styles.leftBehindItem}>
                        <span>{screen.displayName}</span>
                        <button
                          type="button"
                          aria-label={copy.rebuild.bringBackName(screen.displayName)}
                          disabled={submitting}
                          onClick={() =>
                            updateScreen(screen.key, (entry) => ({
                              ...entry,
                              decision: "keep",
                            }))
                          }
                        >
                          {copy.rebuild.bringBack}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {partition.leftBehindFields.length > 0 && (
                <div className={styles.leftBehindGroup}>
                  <h5 className={styles.leftBehindSubheading}>
                    {copy.rebuild.leftBehindFieldsTitle}
                  </h5>
                  <ul className={styles.leftBehindList}>
                    {partition.leftBehindFields.map((field) => (
                      <li key={field.id} className={styles.leftBehindItem}>
                        <span>{field.text}</span>
                        <button
                          type="button"
                          aria-label={copy.rebuild.bringBackName(field.text)}
                          disabled={submitting}
                          onClick={() =>
                            setExportFields((current) =>
                              current.map((entry) =>
                                entry.id === field.id ? { ...entry, keep: true } : entry
                              )
                            )
                          }
                        >
                          {copy.rebuild.bringBack}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}

          <div className={styles.actions}>
            <button
              type="button"
              data-variant="primary"
              disabled={submitting || readingInFlight || partition.allScreensLeftBehind}
              onClick={() => void handleAddToPlan()}
            >
              {submitting ? copy.rebuild.addingToPlan : copy.rebuild.addToPlan}
            </button>
            {submitting && (
              <span role="status" className={styles.muted}>
                <Working>{copy.rebuild.addingToPlan}</Working>
              </span>
            )}
          </div>

          {submitWarning && (
            <p role="alert" className={styles.warning}>
              {submitWarning}
            </p>
          )}
          <ErrorNote error={addItemMutation.error} />
          {addedMessage && (
            <p role="status" className={styles.success}>
              {addedMessage}
            </p>
          )}
        </>
      )}
    </section>
  );
}
