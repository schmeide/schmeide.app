import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { copy } from "../data/copy";
import { useTRPC, type WebsiteReadResult } from "../trpc";
import {
  formatPlanItemWithSource,
  formatWebsiteProposals,
  hostFromAddress,
  mapWebsiteError,
  type SelectableProposal,
  type UploadOwner,
} from "../utils/uploads";
import { ErrorNote } from "./ErrorNote";
import type { HeadsUpDisplayItem } from "./HeadsUpList";
import { ReadResults } from "./ReadResults";
import { WhosePrompt } from "./WhosePrompt";
import { Working } from "./Working";

import styles from "./WebsiteInput.module.css";

type WebsiteState =
  | { readonly status: "idle" }
  | { readonly status: "reading"; readonly address: string }
  | { readonly status: "ask_whose"; readonly address: string }
  | {
      readonly status: "read";
      readonly address: string;
      readonly sourceLabel: string;
      readonly ownershipNote: string;
      readonly extraNote: string | null;
      readonly proposals: readonly SelectableProposal[];
      readonly headsUps: readonly HeadsUpDisplayItem[];
    }
  | { readonly status: "nothing_found"; readonly message: string }
  | { readonly status: "failed"; readonly message: string };

const stateFromResult = (trimmed: string, result: WebsiteReadResult): WebsiteState => {
  if (result.status === "ask_whose") {
    return { status: "ask_whose", address: trimmed };
  }
  if (result.status === "failed") {
    const message = mapWebsiteError(result.reason);
    return result.reason === "nothing_found"
      ? { status: "nothing_found", message }
      : { status: "failed", message };
  }
  const proposals = formatWebsiteProposals(result);
  if (proposals.length === 0) {
    return { status: "nothing_found", message: copy.attachments.errors.websiteNothingFound };
  }
  const ownershipNote =
    result.proposals.whose === "someone_else"
      ? copy.attachments.whose.someoneElseNote
      : result.ownedBy === "domain"
        ? copy.attachments.whose.mineDomainNote
        : copy.attachments.whose.mineCheckNote;
  const extraNote =
    result.proposals.whose === "mine" && result.proposals.colors.length > 0
      ? copy.attachments.website.colorsSavedNote
      : null;
  return {
    status: "read",
    address: result.address,
    sourceLabel: hostFromAddress(result.address),
    ownershipNote,
    extraNote,
    proposals,
    headsUps: [],
  };
};

type Props = {
  readonly projectId?: number;
  readonly value?: string;
  readonly onValueChange?: (value: string) => void;
  readonly initialAddress?: string;
  readonly disabled?: boolean;
  readonly onAddToPlan?: (items: readonly SelectableProposal[]) => Promise<void>;
};

export function WebsiteInput({
  projectId,
  value,
  onValueChange,
  initialAddress = "",
  disabled = false,
  onAddToPlan,
}: Props) {
  const trpc = useTRPC();
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const trimmedInitial = initialAddress.trim();
  const [localAddress, setLocalAddress] = useState(initialAddress);
  const [missing, setMissing] = useState(false);
  const [state, setState] = useState<WebsiteState>(() =>
    projectId !== undefined && trimmedInitial
      ? { status: "reading", address: trimmedInitial }
      : { status: "idle" }
  );
  const readWebsite = useMutation(trpc.website.read.mutationOptions());
  const checkHeadsUp = useMutation(trpc.projects.checkHeadsUp.mutationOptions());
  const addPlanItem = useMutation(trpc.interview.addItem.mutationOptions());
  const startedInitial = useRef(false);
  const mutateWebsite = readWebsite.mutate;
  const checkHeadsUpAsync = checkHeadsUp.mutateAsync;

  const address = value ?? localAddress;
  const setAddress = (next: string) => {
    if (onValueChange) onValueChange(next);
    else setLocalAddress(next);
    setMissing(false);
  };

  useEffect(() => {
    if (startedInitial.current || projectId === undefined || !trimmedInitial) return;
    startedInitial.current = true;
    mutateWebsite(
      { id: projectId, address: trimmedInitial },
      {
        onSuccess: (result) => {
          const next = stateFromResult(trimmedInitial, result);
          if (next.status !== "read" || result.status !== "read") {
            setState(next);
            return;
          }
          void checkHeadsUpAsync({
            id: projectId,
            text: next.proposals.map((item) => item.text).join("\n"),
            source: "website",
            owner: result.proposals.whose,
          })
            .then((checked) => setState({ ...next, headsUps: checked.headsUps }))
            .catch(() => setState(next));
        },
        onError: () => setState({ status: "idle" }),
      }
    );
  }, [checkHeadsUpAsync, projectId, trimmedInitial, mutateWebsite]);

  const runRead = (targetAddress: string, whose?: UploadOwner) => {
    if (projectId === undefined) return;
    const trimmed = targetAddress.trim();
    if (!trimmed) {
      setMissing(true);
      return;
    }
    setMissing(false);
    readWebsite.reset();
    setState({ status: "reading", address: trimmed });
    mutateWebsite(
      { id: projectId, address: trimmed, ...(whose ? { whose } : {}) },
      {
        onSuccess: (result) => {
          const next = stateFromResult(trimmed, result);
          if (next.status !== "read" || result.status !== "read") {
            setState(next);
            return;
          }
          void checkHeadsUpAsync({
            id: projectId,
            text: next.proposals.map((item) => item.text).join("\n"),
            source: "website",
            owner: result.proposals.whose,
          })
            .then((checked) => setState({ ...next, headsUps: checked.headsUps }))
            .catch(() => setState(next));
        },
        onError: () => setState({ status: "idle" }),
      }
    );
  };

  const handleAdd = async (selected: readonly SelectableProposal[]) => {
    if (onAddToPlan) {
      await onAddToPlan(selected);
      return;
    }
    if (projectId === undefined) return;
    for (const item of selected) {
      await addPlanItem.mutateAsync({
        id: projectId,
        section: item.section,
        text: formatPlanItemWithSource(item.text, item.sourceLabel),
      });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && projectId !== undefined) {
      event.preventDefault();
      runRead(address);
    }
  };

  const busy = disabled || state.status === "reading";
  const describedBy = [hintId, missing ? errorId : ""].filter(Boolean).join(" ");

  return (
    <div className={styles.wrapper}>
      <label htmlFor={inputId} className={styles.label}>
        {copy.attachments.website.label}
      </label>
      <p id={hintId} className={styles.hint}>
        {copy.attachments.website.hint}
      </p>
      <div className={styles.row}>
        <input
          id={inputId}
          type="text"
          inputMode="url"
          className={styles.input}
          value={address}
          disabled={busy}
          placeholder={copy.attachments.website.placeholder}
          aria-invalid={missing || undefined}
          aria-describedby={describedBy}
          onChange={(event) => setAddress(event.target.value)}
          onKeyDown={onKeyDown}
        />
        {projectId !== undefined && (
          <button type="button" disabled={busy} onClick={() => runRead(address)}>
            {copy.attachments.website.read}
          </button>
        )}
      </div>
      {missing && (
        <p id={errorId} role="alert" className={styles.error}>
          {copy.attachments.website.missing}
        </p>
      )}
      {state.status === "reading" && (
        <div role="status" className={styles.status}>
          <Working>{copy.attachments.readingWebsite}</Working>
        </div>
      )}
      {state.status === "ask_whose" && (
        <WhosePrompt
          itemLabel={hostFromAddress(state.address)}
          busy={disabled}
          onChoose={(owner) => runRead(state.address, owner)}
          onCancel={() => setState({ status: "idle" })}
        />
      )}
      {state.status === "failed" && (
        <p role="alert" className={styles.error}>
          {state.message}
        </p>
      )}
      {state.status === "nothing_found" && (
        <p role="status" className={styles.note}>
          {state.message}
        </p>
      )}
      {state.status === "read" && (
        <ReadResults
          key={`${state.address}-${state.proposals.length}`}
          sourceLabel={state.sourceLabel}
          ownershipNote={state.ownershipNote}
          extraNote={state.extraNote}
          proposals={state.proposals}
          headsUps={state.headsUps}
          projectId={projectId}
          onAddToPlan={handleAdd}
          onDismiss={() => setState({ status: "idle" })}
        />
      )}
      <ErrorNote error={readWebsite.error} />
    </div>
  );
}
