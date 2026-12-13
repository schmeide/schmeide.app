import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { copy } from "../data/copy";
import { useRefreshProjects, useTRPC, type Project, type ProjectConfirmation } from "../trpc";
import { formatEstimate } from "../utils/estimate";
import { AttachmentInput } from "./AttachmentInput";
import { ErrorNote } from "./ErrorNote";
import { HeadsUpList, type HeadsUpDisplayItem } from "./HeadsUpList";

import stepStyles from "./Step.module.css";

const ESTIMATE_DEBOUNCE_MS = 150;

type CheckedDraft = {
  readonly text: string;
  readonly status: "ok" | "needs_review";
  readonly headsUps: readonly HeadsUpDisplayItem[];
};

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
  const queryClient = useQueryClient();
  const refresh = useRefreshProjects();
  const field = useRef<HTMLTextAreaElement>(null);
  const [missing, setMissing] = useState(false);
  const [fileIds, setFileIds] = useState<readonly number[]>([]);
  const [uploading, setUploading] = useState(false);
  const [attachmentKey, setAttachmentKey] = useState(0);
  const [checkedDraft, setCheckedDraft] = useState<CheckedDraft | null>(null);
  const [confirmedRules, setConfirmedRules] = useState<ReadonlyMap<string, ProjectConfirmation>>(
    () => new Map()
  );
  const inFlightCheckRef = useRef<{
    readonly text: string;
    readonly promise: Promise<CheckedDraft | null>;
  } | null>(null);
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
  const currentChecked = checkedDraft && checkedDraft.text === trimmed ? checkedDraft : null;
  const hasCheckMatch = (currentChecked?.headsUps ?? []).some((item) => item.level === "check");
  const projectHeadsUps = useQuery(
    trpc.projects.headsUps.queryOptions({ id: project.id }, { enabled: hasCheckMatch })
  );
  const checkHeadsUp = useMutation(trpc.projects.checkHeadsUp.mutationOptions());

  // Merge confirmations already saved on the project with any confirmed inline in this form.
  const allConfirmations = new Map<string, ProjectConfirmation>();
  for (const entry of projectHeadsUps.data?.confirmations ?? []) {
    allConfirmations.set(entry.ruleId, entry);
  }
  for (const [ruleId, entry] of confirmedRules) {
    allConfirmations.set(ruleId, entry);
  }

  const displayedHeadsUps: readonly HeadsUpDisplayItem[] = (currentChecked?.headsUps ?? []).map(
    (item) => {
      const confirmation = allConfirmations.get(item.ruleId);
      if (!confirmation) return item;
      return {
        ...item,
        confirmed: true,
        confirmedAt: confirmation.confirmedAt,
        confirmedBy: confirmation.confirmedBy,
      };
    }
  );
  const hasNeedsReview = currentChecked?.status === "needs_review";
  const hasCantBuild = displayedHeadsUps.some((item) => item.level === "cant_build");
  const hasUnconfirmedCheck = displayedHeadsUps.some(
    (item) => item.level === "check" && !item.confirmed
  );
  const blockedByHeadsUp = hasNeedsReview || hasCantBuild || hasUnconfirmedCheck;

  const runCheck = (text: string): Promise<CheckedDraft | null> => {
    if (checkedDraft?.text === text) return Promise.resolve(checkedDraft);
    if (inFlightCheckRef.current?.text === text) return inFlightCheckRef.current.promise;
    const promise = checkHeadsUp
      .mutateAsync({ id: project.id, text, source: "change" })
      .then((result): CheckedDraft => {
        const next: CheckedDraft = {
          text,
          status: result.status,
          headsUps: result.headsUps,
        };
        setCheckedDraft(next);
        return next;
      })
      .catch(() => null)
      .finally(() => {
        if (inFlightCheckRef.current?.text === text) {
          inFlightCheckRef.current = null;
        }
      });
    inFlightCheckRef.current = { text, promise };
    return promise;
  };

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
        setCheckedDraft(null);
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
    if (blockedByHeadsUp) return;
    void (async () => {
      const checked = await runCheck(text);
      if (!checked) return;
      if (checked.status === "needs_review") return;
      const hasBlockingCantBuild = checked.headsUps.some((item) => item.level === "cant_build");
      if (hasBlockingCantBuild) return;
      const unconfirmedCheckItems = checked.headsUps.filter(
        (item) => item.level === "check" && !item.confirmed && !allConfirmations.has(item.ruleId)
      );
      if (unconfirmedCheckItems.length > 0) {
        const latest = await queryClient
          .fetchQuery(trpc.projects.headsUps.queryOptions({ id: project.id }))
          .catch(() => null);
        const serverConfirmed = new Set((latest?.confirmations ?? []).map((entry) => entry.ruleId));
        if (unconfirmedCheckItems.some((item) => !serverConfirmed.has(item.ruleId))) {
          return;
        }
      }
      change.mutate({
        id: project.id,
        request,
        ...(fileIds.length > 0 ? { fileIds: [...fileIds] } : {}),
      });
    })();
  };
  const onPickAlternative = (alternative: string) => {
    onRequestChange(alternative);
    setCheckedDraft(null);
    setMissing(false);
    checkHeadsUp.reset();
    field.current?.focus();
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
          if (event.target.value.trim() === "") {
            setCheckedDraft(null);
          }
        }}
        onBlur={() => {
          if (trimmed.length > 0) {
            void runCheck(trimmed);
          }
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
      {hasNeedsReview && (
        <p role="alert" className={stepStyles.warning}>
          {copy.project.headsUps.needsReview}
        </p>
      )}
      {displayedHeadsUps.length > 0 && (
        <HeadsUpList
          items={displayedHeadsUps}
          projectId={project.id}
          title={copy.project.headsUps.changeTitle}
          compact
          disabled={change.isPending}
          onPickAlternative={onPickAlternative}
          onConfirmed={(updated) => {
            setConfirmedRules((current) => {
              const next = new Map(current);
              for (const entry of updated.confirmations) {
                next.set(entry.ruleId, entry);
              }
              return next;
            });
          }}
        />
      )}
      {hasCantBuild && (
        <p className={stepStyles.muted}>{copy.project.headsUps.cantBuildChangeHint}</p>
      )}
      {!hasCantBuild && hasUnconfirmedCheck && (
        <p className={stepStyles.muted}>{copy.project.headsUps.unconfirmedChangeHint}</p>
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
        <button
          type="submit"
          data-variant="primary"
          disabled={change.isPending || uploading || blockedByHeadsUp}
        >
          {change.isPending ? copy.project.requesting : copy.project.requestChange}
        </button>
      </div>
      <ErrorNote error={change.error ?? checkHeadsUp.error} />
    </form>
  );
}
