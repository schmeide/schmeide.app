import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { copy } from "../data/copy";
import { useRefreshProjects, useTRPC, type Project } from "../trpc";
import { formatEstimate } from "../utils/estimate";
import { AttachmentInput } from "./AttachmentInput";
import { ErrorNote } from "./ErrorNote";

import stepStyles from "./Step.module.css";

const ESTIMATE_DEBOUNCE_MS = 150;

type Props = {
  readonly project: Project;
  // The text lives with the page, so it survives a move between the app's views.
  readonly request: string;
  readonly onRequestChange: (request: string) => void;
  readonly note?: string;
  // Changed when something else wrote the request, such as "Ask for a fix": the box takes the
  // focus so it can be read and sent.
  readonly focusSignal?: number;
};

// A box to request a change. It is also the way to retry a failed build and to bring an offline
// app back; while a build runs, the change waits its turn.
export function ChangeForm({ project, request, onRequestChange, note, focusSignal = 0 }: Props) {
  const trpc = useTRPC();
  const refresh = useRefreshProjects();
  const field = useRef<HTMLTextAreaElement>(null);
  const [missing, setMissing] = useState(false);
  const [fileIds, setFileIds] = useState<readonly number[]>([]);
  const [uploading, setUploading] = useState(false);
  const [attachmentKey, setAttachmentKey] = useState(0);
  const trimmed = request.trim();
  const [debouncedRequest, setDebouncedRequest] = useState("");
  useEffect(() => {
    if (trimmed === "") return;
    const timer = setTimeout(() => setDebouncedRequest(trimmed), ESTIMATE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [trimmed]);
  const activeRequest = trimmed === "" ? "" : debouncedRequest;
  const estimate = useQuery(
    trpc.projects.estimateChange.queryOptions(
      { id: project.id, request: activeRequest },
      { enabled: activeRequest.length > 0 }
    )
  );
  // A frame later: a move to the changes view first gives the focus to the page's heading.
  useEffect(() => {
    if (focusSignal === 0) return;
    const frame = requestAnimationFrame(() => field.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focusSignal]);
  const change = useMutation(
    trpc.projects.requestChange.mutationOptions({
      onSuccess: () => {
        onRequestChange("");
        setFileIds([]);
        setAttachmentKey((value) => value + 1);
      },
      onSettled: () => refresh(),
    })
  );
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = request.trim();
    setMissing(text === "");
    if (text === "") {
      field.current?.focus();
      return;
    }
    change.mutate({
      id: project.id,
      request,
      ...(fileIds.length > 0 ? { fileIds: [...fileIds] } : {}),
    });
  };
  const describedBy = [missing ? "change-request-error" : "", note ? "change-note" : ""]
    .filter(Boolean)
    .join(" ");

  return (
    <form onSubmit={onSubmit} className={stepStyles.form} noValidate>
      <p className={stepStyles.muted}>
        {project.status === "failed"
          ? copy.project.changeRetryIntro
          : project.status === "building"
            ? copy.project.changeQueueIntro
            : copy.project.changeIntro}
      </p>
      <label htmlFor="change-request">{copy.project.changeLabel}</label>
      <textarea
        ref={field}
        id="change-request"
        rows={3}
        required
        maxLength={5000}
        value={request}
        onChange={(event) => {
          onRequestChange(event.target.value);
          setMissing(false);
        }}
        placeholder={copy.project.changePlaceholder}
        aria-invalid={missing || undefined}
        aria-describedby={describedBy || undefined}
      />
      {missing && (
        <p id="change-request-error" className={stepStyles.fieldError}>
          {copy.project.changeMissing}
        </p>
      )}
      {note && <p id="change-note">{note}</p>}
      {trimmed.length > 0 && estimate.data && (
        <p className={stepStyles.muted}>
          {copy.project.estimate.changeLabel(formatEstimate(estimate.data))}
        </p>
      )}
      <AttachmentInput
        key={attachmentKey}
        projectId={project.id}
        mode="change"
        allowWebsite={false}
        disabled={change.isPending}
        onAttachedIdsChange={setFileIds}
        onUploadingChange={setUploading}
      />
      <div className={stepStyles.actions}>
        <button type="submit" data-variant="primary" disabled={change.isPending || uploading}>
          {change.isPending ? copy.project.requesting : copy.project.requestChange}
        </button>
      </div>
      <ErrorNote error={change.error} />
    </form>
  );
}
