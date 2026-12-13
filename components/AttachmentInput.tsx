import { useMutation, useQuery } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from "react";

import { copy } from "../data/copy";
import { useTRPC, type ProjectFile } from "../trpc";
import {
  ACCEPT_ALL,
  ACCEPT_PICTURES,
  defaultAltFromFilename,
  FILE_NAME_MAX,
  formatPlanItemWithSource,
  formatProposalItems,
  mapFileReadError,
  MAX_ATTACHED_FILES,
  type FileKind,
  type PendingStartInputs,
  type QueuedPicture,
  type SelectableProposal,
  type UploadOwner,
  type UploadPurpose,
  uploadProjectFile,
  validateUploadFile,
} from "../utils/uploads";
import type { HeadsUpDisplayItem } from "./HeadsUpList";
import { ReadResults } from "./ReadResults";
import { WhosePrompt } from "./WhosePrompt";
import { WebsiteInput } from "./WebsiteInput";
import { Working } from "./Working";

import styles from "./AttachmentInput.module.css";

type AttachmentPhase =
  | "ask_whose"
  | "queued"
  | "uploading"
  | "reading"
  | "read"
  | "attached"
  | "nothing_found"
  | "error";

type LocalItem = {
  readonly key: string;
  readonly file: File | null;
  readonly kind: FileKind;
  readonly previewUrl: string | null;
  readonly displayName: string;
  readonly savedName: string;
  readonly fileId: number | null;
  readonly owner: UploadOwner | null;
  readonly purpose: UploadPurpose;
  readonly phase: AttachmentPhase;
  readonly proposals: readonly SelectableProposal[];
  readonly headsUps: readonly HeadsUpDisplayItem[];
  readonly message: string | null;
  readonly retryableRead: boolean;
};

type Mode = "start" | "interview" | "change";

type Props = {
  readonly projectId?: number;
  readonly mode: Mode;
  readonly allowWebsite: boolean;
  readonly disabled?: boolean;
  readonly initialPendingFiles?: readonly QueuedPicture[];
  readonly initialPendingWebsite?: string;
  readonly onAddToPlan?: (items: readonly SelectableProposal[]) => Promise<void>;
  readonly onAttachedIdsChange?: (fileIds: readonly number[]) => void;
  readonly onPendingChange?: (pending: PendingStartInputs) => void;
  readonly onUploadingChange?: (uploading: boolean) => void;
};

let nextItemKey = 1;
const makeKey = () => `att-${nextItemKey++}`;

const isImageFileType = (type: ProjectFile["type"]): boolean =>
  type === "png" || type === "jpeg" || type === "webp";

const createPreview = (file: File, kind: FileKind): string | null => {
  if (kind !== "picture") return null;
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return null;
  return URL.createObjectURL(file);
};

const revokePreview = (url: string | null): void => {
  if (!url) return;
  if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
  URL.revokeObjectURL(url);
};

const extractClipboardFiles = (event: ClipboardEvent): readonly File[] => {
  const fromFiles = Array.from(event.clipboardData?.files ?? []);
  if (fromFiles.length > 0) return fromFiles;
  const fromItems = Array.from(event.clipboardData?.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
  return fromItems;
};

const normalizePastedFile = (file: File): File => {
  if (file.name.trim()) return file;
  const ext = file.type === "image/jpeg" ? "jpg" : file.type === "image/webp" ? "webp" : "png";
  return new File([file], `pasted-picture.${ext}`, { type: file.type || "image/png" });
};

const makeInitialItems = (pending: readonly QueuedPicture[] | undefined): readonly LocalItem[] =>
  (pending ?? []).map((entry) => {
    const check = validateUploadFile(entry.file);
    const kind: FileKind = check.ok ? check.kind : "picture";
    const name = entry.displayName || defaultAltFromFilename(entry.file.name);
    return {
      key: makeKey(),
      file: entry.file,
      kind,
      previewUrl: createPreview(entry.file, kind),
      displayName: name,
      savedName: name,
      fileId: null,
      owner: entry.owner,
      purpose: "reference",
      phase: entry.owner ? "uploading" : "ask_whose",
      proposals: [],
      headsUps: [],
      message: null,
      retryableRead: false,
    };
  });

export function AttachmentInput({
  projectId,
  mode,
  allowWebsite,
  disabled = false,
  initialPendingFiles,
  initialPendingWebsite = "",
  onAddToPlan,
  onAttachedIdsChange,
  onPendingChange,
  onUploadingChange,
}: Props) {
  const trpc = useTRPC();
  const titleId = useId();
  const pickerId = useId();
  const picturesOnly = mode === "change";
  const allowInApp = mode === "change";
  const [items, setItems] = useState<readonly LocalItem[]>(() =>
    makeInitialItems(initialPendingFiles)
  );
  const [removedServerIds, setRemovedServerIds] = useState<ReadonlySet<number>>(() => new Set());
  const [serverRenames, setServerRenames] = useState<Readonly<Record<number, string>>>({});
  const [websiteValue, setWebsiteValue] = useState(initialPendingWebsite);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const readFileMutation = useMutation(trpc.files.read.mutationOptions());
  const checkHeadsUpMutation = useMutation(trpc.projects.checkHeadsUp.mutationOptions());
  const renameFileMutation = useMutation(trpc.files.rename.mutationOptions());
  const deleteFileMutation = useMutation(trpc.files.delete.mutationOptions());
  const addPlanItemMutation = useMutation(trpc.interview.addItem.mutationOptions());

  // Only list previously uploaded files during the interview (not on ChangeForm or StartPage).
  const existingQuery = useQuery(
    trpc.files.list.queryOptions(
      { id: projectId ?? 0 },
      { enabled: mode === "interview" && projectId !== undefined }
    )
  );

  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  // Revoke any preview blob URLs when unmounting.
  useEffect(() => {
    return () => {
      for (const item of itemsRef.current) {
        revokePreview(item.previewUrl);
      }
    };
  }, []);

  // Notify ChangeForm about attached fileIds and uploading state.
  useEffect(() => {
    if (!onAttachedIdsChange) return;
    const ids = items
      .filter((item) => item.fileId !== null && item.phase !== "error")
      .map((item) => item.fileId as number);
    onAttachedIdsChange(ids);
  }, [items, onAttachedIdsChange]);

  useEffect(() => {
    if (!onUploadingChange) return;
    onUploadingChange(items.some((item) => item.phase === "uploading"));
  }, [items, onUploadingChange]);

  // Notify StartPage / TodayPage about queued files and website address.
  useEffect(() => {
    if (mode !== "start" || !onPendingChange) return;
    const queuedFiles: QueuedPicture[] = items
      .filter((item): item is LocalItem & { readonly file: File } => item.file !== null)
      .map((item) => ({
        file: item.file,
        displayName: item.displayName,
        owner: item.owner,
      }));
    onPendingChange({ files: queuedFiles, website: websiteValue.trim() });
  }, [mode, items, websiteValue, onPendingChange]);

  const updateItem = useCallback((key: string, updater: (item: LocalItem) => LocalItem) => {
    setItems((current) => current.map((entry) => (entry.key === key ? updater(entry) : entry)));
  }, []);

  const readFileAsync = readFileMutation.mutateAsync;
  const checkHeadsUpAsync = checkHeadsUpMutation.mutateAsync;

  const runRead = useCallback(
    async (
      key: string,
      fileId: number,
      displayName: string,
      owner: UploadOwner | null,
      purpose: UploadPurpose
    ) => {
      if (projectId === undefined) return;
      updateItem(key, (entry) => ({
        ...entry,
        phase: "reading",
        headsUps: [],
        message: null,
        retryableRead: false,
      }));
      try {
        const result = await readFileAsync({ id: projectId, fileId });
        if (result.status === "failed") {
          const message = mapFileReadError(result.reason, result.message);
          updateItem(key, (entry) => ({
            ...entry,
            phase: result.reason === "nothing_found" ? "nothing_found" : "error",
            message,
            retryableRead: result.reason !== "nothing_found",
          }));
          return;
        }
        const proposals = formatProposalItems(result.proposals, displayName);
        if (proposals.length === 0) {
          updateItem(key, (entry) => ({
            ...entry,
            phase: "nothing_found",
            proposals: [],
            headsUps: [],
            message: copy.attachments.errors.nothingFoundFile,
            retryableRead: false,
          }));
          return;
        }
        let headsUps: readonly HeadsUpDisplayItem[] = [];
        try {
          const checked = await checkHeadsUpAsync({
            id: projectId,
            text: proposals.map((proposal) => proposal.text).join("\n"),
            source: "upload",
            ...(owner ? { owner } : {}),
            purpose,
          });
          headsUps = checked.headsUps;
        } catch {
          headsUps = [];
        }
        updateItem(key, (entry) => ({
          ...entry,
          phase: "read",
          proposals,
          headsUps,
          message: null,
          retryableRead: false,
        }));
      } catch {
        updateItem(key, (entry) => ({
          ...entry,
          phase: "error",
          message: copy.attachments.errors.unavailableFile,
          retryableRead: true,
        }));
      }
    },
    [checkHeadsUpAsync, projectId, readFileAsync, updateItem]
  );

  const uploadAndMaybeRead = useCallback(
    async (key: string, file: File, name: string, owner: UploadOwner, purpose: UploadPurpose) => {
      if (projectId === undefined) return;
      updateItem(key, (entry) => ({
        ...entry,
        owner,
        purpose,
        phase: "uploading",
        message: null,
      }));
      try {
        const uploaded = await uploadProjectFile({
          projectId,
          file,
          owner,
          purpose,
          name,
        });
        updateItem(key, (entry) => ({
          ...entry,
          fileId: uploaded.id,
          displayName: uploaded.displayName,
          savedName: uploaded.displayName,
          phase: mode === "interview" ? "reading" : "attached",
        }));
        if (mode === "interview") {
          await runRead(key, uploaded.id, uploaded.displayName, owner, purpose);
        }
      } catch (caught: unknown) {
        const message =
          caught instanceof Error && caught.message
            ? caught.message
            : copy.attachments.errors.uploadFailed;
        updateItem(key, (entry) => ({
          ...entry,
          phase: "error",
          message,
          retryableRead: false,
        }));
      }
    },
    [mode, projectId, runRead, updateItem]
  );

  // Kick off queued files carried from StartPage / TodayPage once on mount.
  const kickedOffInitial = useRef(false);
  useEffect(() => {
    if (kickedOffInitial.current || projectId === undefined || mode !== "interview") return;
    kickedOffInitial.current = true;
    for (const item of itemsRef.current) {
      if (item.file && item.owner && item.phase === "uploading") {
        void uploadAndMaybeRead(item.key, item.file, item.displayName, item.owner, item.purpose);
      }
    }
  }, [mode, projectId, uploadAndMaybeRead]);

  const addFiles = (incoming: readonly File[]) => {
    if (incoming.length === 0 || disabled) return;
    setValidationError(null);

    if (items.length + incoming.length > MAX_ATTACHED_FILES) {
      setValidationError(copy.attachments.tooMany(MAX_ATTACHED_FILES));
      return;
    }

    const added: LocalItem[] = [];
    for (const rawFile of incoming) {
      const file = normalizePastedFile(rawFile);
      const check = validateUploadFile(file, { picturesOnly });
      if (!check.ok) {
        setValidationError(check.message);
        continue;
      }
      const name = defaultAltFromFilename(file.name);
      added.push({
        key: makeKey(),
        file,
        kind: check.kind,
        previewUrl: createPreview(file, check.kind),
        displayName: name,
        savedName: name,
        fileId: null,
        owner: null,
        purpose: "reference",
        phase: "ask_whose",
        proposals: [],
        headsUps: [],
        message: null,
        retryableRead: false,
      });
    }
    if (added.length > 0) {
      setItems((current) => [...current, ...added]);
    }
  };

  const handleChooseOwner = (item: LocalItem, owner: UploadOwner, purpose: UploadPurpose) => {
    if (mode === "start" || projectId === undefined) {
      updateItem(item.key, (entry) => ({
        ...entry,
        owner,
        purpose,
        phase: "queued",
      }));
      return;
    }
    if (!item.file) return;
    void uploadAndMaybeRead(item.key, item.file, item.displayName, owner, purpose);
  };

  const handleRenameBlur = (item: LocalItem) => {
    const trimmed = item.displayName.trim();
    if (!trimmed) {
      updateItem(item.key, (entry) => ({ ...entry, displayName: entry.savedName }));
      return;
    }
    if (trimmed === item.savedName) return;
    if (item.fileId !== null && projectId !== undefined) {
      renameFileMutation.mutate(
        { id: projectId, fileId: item.fileId, displayName: trimmed },
        {
          onSuccess: (updated) => {
            updateItem(item.key, (entry) => ({
              ...entry,
              displayName: updated.displayName,
              savedName: updated.displayName,
            }));
          },
        }
      );
    } else {
      updateItem(item.key, (entry) => ({
        ...entry,
        displayName: trimmed,
        savedName: trimmed,
      }));
    }
  };

  const handleRemove = (item: LocalItem) => {
    if (item.fileId !== null && projectId !== undefined) {
      deleteFileMutation.mutate({ id: projectId, fileId: item.fileId });
    }
    revokePreview(item.previewUrl);
    setItems((current) => current.filter((entry) => entry.key !== item.key));
  };

  const handleServerRenameBlur = (file: ProjectFile) => {
    if (projectId === undefined) return;
    const next = (serverRenames[file.id] ?? file.displayName).trim();
    if (!next || next === file.displayName) return;
    renameFileMutation.mutate({ id: projectId, fileId: file.id, displayName: next });
  };

  const handleServerRemove = (file: ProjectFile) => {
    if (projectId === undefined) return;
    setRemovedServerIds((current) => new Set([...current, file.id]));
    deleteFileMutation.mutate({ id: projectId, fileId: file.id });
  };

  const handleAddToPlan = async (selected: readonly SelectableProposal[]) => {
    if (onAddToPlan) {
      await onAddToPlan(selected);
      return;
    }
    if (projectId === undefined) return;
    for (const proposal of selected) {
      await addPlanItemMutation.mutateAsync({
        id: projectId,
        section: proposal.section,
        text: formatPlanItemWithSource(proposal.text, proposal.sourceLabel),
      });
    }
  };

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!disabled) setDragging(true);
  };

  const onDragLeave = () => setDragging(false);

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (disabled) return;
    addFiles(Array.from(event.dataTransfer?.files ?? []));
  };

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const pasted = extractClipboardFiles(event);
    if (pasted.length === 0) return;
    event.preventDefault();
    addFiles(pasted);
  };

  const localServerIds = new Set(
    items.map((item) => item.fileId).filter((id): id is number => id !== null)
  );
  const existingFiles = (existingQuery.data ?? []).filter(
    (file) => !localServerIds.has(file.id) && !removedServerIds.has(file.id)
  );

  const sectionHeading =
    mode === "start"
      ? copy.attachments.sectionTitleStart
      : mode === "change"
        ? copy.attachments.sectionTitleChange
        : copy.attachments.sectionTitle;

  return (
    <section aria-labelledby={titleId} className={styles.container}>
      <h3 id={titleId} className={styles.heading}>
        {sectionHeading}
      </h3>
      <p className={styles.intro}>
        {mode === "change" ? copy.attachments.picturesChangeIntro : copy.attachments.picturesIntro}
      </p>

      <div
        data-testid="picture-dropzone"
        className={styles.dropzone}
        data-dragging={dragging || undefined}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        onPaste={onPaste}
      >
        <p className={styles.dropHint}>{copy.attachments.dropHint}</p>
        <label htmlFor={pickerId} className={styles.pickerLabel}>
          <span>
            {picturesOnly ? copy.attachments.choosePictures : copy.attachments.chooseFiles}
          </span>
          <input
            id={pickerId}
            type="file"
            multiple
            disabled={disabled}
            accept={picturesOnly ? ACCEPT_PICTURES : ACCEPT_ALL}
            onChange={(event) => {
              addFiles(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
        </label>
        <p className={styles.accepted}>
          {picturesOnly ? copy.attachments.acceptedPicturesOnly : copy.attachments.acceptedAll}
        </p>
      </div>

      {validationError && (
        <p role="alert" className={styles.error}>
          {validationError}
        </p>
      )}

      {(items.length > 0 || existingFiles.length > 0) && (
        <ul className={styles.list}>
          {existingFiles.map((file) => {
            const currentName = serverRenames[file.id] ?? file.displayName;
            return (
              <li key={`server-${file.id}`} className={styles.card}>
                <div className={styles.cardRow}>
                  <span className={styles.docBadge} aria-hidden="true">
                    {isImageFileType(file.type) ? "IMG" : file.type}
                  </span>
                  <input
                    type="text"
                    className={styles.nameField}
                    aria-label={copy.attachments.nameLabel}
                    maxLength={FILE_NAME_MAX}
                    value={currentName}
                    disabled={disabled}
                    onChange={(event) =>
                      setServerRenames((prev) => ({ ...prev, [file.id]: event.target.value }))
                    }
                    onBlur={() => handleServerRenameBlur(file)}
                  />
                  <button
                    type="button"
                    aria-label={copy.attachments.removeName(currentName)}
                    disabled={disabled}
                    onClick={() => handleServerRemove(file)}
                  >
                    {copy.attachments.remove}
                  </button>
                </div>
                <div className={styles.meta}>
                  <span className={styles.badge}>
                    {file.owner === "mine"
                      ? copy.attachments.whose.mine
                      : copy.attachments.whose.someoneElse}
                  </span>
                </div>
              </li>
            );
          })}

          {items.map((item) => (
            <li key={item.key} className={styles.card}>
              <div className={styles.cardRow}>
                {item.previewUrl ? (
                  <img
                    src={item.previewUrl}
                    alt={item.displayName}
                    width={56}
                    height={56}
                    className={styles.thumb}
                  />
                ) : (
                  <span className={styles.docBadge} aria-hidden="true">
                    {item.kind === "picture" ? "IMG" : "FILE"}
                  </span>
                )}
                <input
                  type="text"
                  className={styles.nameField}
                  aria-label={copy.attachments.nameLabel}
                  maxLength={FILE_NAME_MAX}
                  value={item.displayName}
                  disabled={disabled || item.phase === "uploading"}
                  onChange={(event) =>
                    updateItem(item.key, (entry) => ({
                      ...entry,
                      displayName: event.target.value,
                    }))
                  }
                  onBlur={() => handleRenameBlur(item)}
                />
                <button
                  type="button"
                  aria-label={copy.attachments.removeName(item.displayName)}
                  disabled={disabled}
                  onClick={() => handleRemove(item)}
                >
                  {copy.attachments.remove}
                </button>
              </div>

              {item.owner && item.phase !== "ask_whose" && (
                <div className={styles.meta}>
                  <span className={styles.badge}>
                    {item.owner === "mine"
                      ? copy.attachments.whose.mine
                      : copy.attachments.whose.someoneElse}
                  </span>
                  {mode === "change" && (
                    <span className={styles.badge}>
                      {item.purpose === "in_app"
                        ? copy.attachments.purposeInApp
                        : copy.attachments.purposeReference}
                    </span>
                  )}
                </div>
              )}

              {item.phase === "ask_whose" && (
                <WhosePrompt
                  itemLabel={item.displayName}
                  allowInApp={allowInApp}
                  busy={disabled}
                  onChoose={(owner, purpose) => handleChooseOwner(item, owner, purpose)}
                  onCancel={() => handleRemove(item)}
                />
              )}

              {item.phase === "uploading" && (
                <div role="status" className={styles.status}>
                  <Working>{copy.attachments.uploading}</Working>
                </div>
              )}

              {item.phase === "reading" && (
                <div role="status" className={styles.status}>
                  <Working>
                    {item.kind === "picture"
                      ? copy.attachments.readingPicture
                      : copy.attachments.readingFile}
                  </Working>
                </div>
              )}

              {item.phase === "nothing_found" && item.message && (
                <p role="status" className={styles.note}>
                  {item.message}
                </p>
              )}

              {item.phase === "error" && item.message && (
                <>
                  <p role="alert" className={styles.error}>
                    {item.message}
                  </p>
                  {item.retryableRead && item.fileId !== null && (
                    <div className={styles.cardActions}>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          if (item.fileId !== null) {
                            void runRead(
                              item.key,
                              item.fileId,
                              item.displayName,
                              item.owner,
                              item.purpose
                            );
                          }
                        }}
                      >
                        {copy.attachments.retryRead}
                      </button>
                    </div>
                  )}
                </>
              )}

              {item.phase === "read" && item.proposals.length > 0 && (
                <ReadResults
                  sourceLabel={item.displayName}
                  ownershipNote={
                    item.owner === "someone_else"
                      ? copy.attachments.whose.someoneElseNote
                      : copy.attachments.whose.mineCheckNote
                  }
                  proposals={item.proposals}
                  headsUps={item.headsUps}
                  projectId={projectId}
                  onAddToPlan={handleAddToPlan}
                  onDismiss={() =>
                    updateItem(item.key, (entry) => ({
                      ...entry,
                      phase: "attached",
                      proposals: [],
                      headsUps: [],
                    }))
                  }
                />
              )}
            </li>
          ))}
        </ul>
      )}

      {allowWebsite && (
        <>
          <hr className={styles.divider} />
          <WebsiteInput
            projectId={mode === "start" ? undefined : projectId}
            value={mode === "start" ? websiteValue : undefined}
            onValueChange={mode === "start" ? setWebsiteValue : undefined}
            initialAddress={mode === "interview" ? initialPendingWebsite : undefined}
            disabled={disabled}
            onAddToPlan={handleAddToPlan}
          />
        </>
      )}
    </section>
  );
}
