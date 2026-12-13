import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type FormEvent } from "react";

import { copy } from "../data/copy";
import {
  useTRPC,
  type AppAccessMode,
  type AppInvite,
  type Project,
  type ProjectAccess,
} from "../trpc";
import { formatDate } from "../utils/formatDate";
import { ErrorNote } from "./ErrorNote";

import styles from "./AccessStep.module.css";
import stepStyles from "./Step.module.css";

const LOOKS_LIKE_EMAIL = /^\S+@\S+\.\S+$/;
const DEFAULT_INVITE_KIND = "member";

const ACCESS_MODES: readonly AppAccessMode[] = ["invited", "anyone"];

// Lets the owner choose who can use their app and manage email invitations (#57 / #84).
export function AccessStep({ project }: { readonly project: Project }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const idPrefix = useId();
  const emailField = useRef<HTMLInputElement>(null);

  const [confirmingAnyone, setConfirmingAnyone] = useState(false);
  const [modeStatus, setModeStatus] = useState("");
  const [email, setEmail] = useState("");
  const [emailInvalid, setEmailInvalid] = useState(false);
  const [selectedKind, setSelectedKind] = useState("");
  const [inviteStatus, setInviteStatus] = useState("");
  const [resentInviteId, setResentInviteId] = useState<number | null>(null);
  const [listStatus, setListStatus] = useState("");

  const copyOf = copy.project.access;
  const queryOptions = trpc.projects.access.queryOptions({ id: project.id });
  const accessQuery = useQuery(queryOptions);

  const syncAccess = (next: ProjectAccess) => {
    queryClient.setQueryData(queryOptions.queryKey, next);
  };

  const setModeMutation = useMutation(
    trpc.projects.setAccessMode.mutationOptions({
      onSuccess: (next, variables) => {
        syncAccess(next);
        setConfirmingAnyone(false);
        setModeStatus(
          variables.mode === "anyone" ? copyOf.modeSavedAnyone : copyOf.modeSavedInvited
        );
      },
    })
  );

  const inviteMutation = useMutation(
    trpc.projects.inviteAppUser.mutationOptions({
      onSuccess: (next, variables) => {
        syncAccess(next);
        setEmail("");
        setEmailInvalid(false);
        setInviteStatus(copyOf.inviteSent(variables.email.trim().toLowerCase()));
        setListStatus("");
      },
    })
  );

  const resendMutation = useMutation(
    trpc.projects.resendAppInvite.mutationOptions({
      onSuccess: (next, variables) => {
        syncAccess(next);
        setResentInviteId(variables.inviteId);
        setListStatus("");
      },
    })
  );

  const removeMutation = useMutation(
    trpc.projects.removeAppInvite.mutationOptions({
      onSuccess: (next) => {
        syncAccess(next);
      },
    })
  );

  const headingId = `${idPrefix}-title`;
  const emailId = `${idPrefix}-email`;
  const emailErrorId = `${idPrefix}-email-error`;
  const kindId = `${idPrefix}-kind`;
  const listHeadingId = `${idPrefix}-list`;
  const radioName = `${idPrefix}-mode`;

  const access = accessQuery.data;
  const userKinds = access?.userKinds ?? [];
  const showKindSelect = userKinds.length > 1;
  const effectiveKind =
    showKindSelect && userKinds.includes(selectedKind) ? selectedKind : (userKinds[0] ?? "");
  const selectedMode: AppAccessMode = confirmingAnyone ? "anyone" : (access?.mode ?? "invited");

  const onSelectMode = (nextMode: AppAccessMode) => {
    setModeStatus("");
    setModeMutation.reset();
    if (nextMode === "anyone") {
      if (access?.requiresSignIn || access?.mode === "anyone") return;
      setConfirmingAnyone(true);
      return;
    }
    if (confirmingAnyone) {
      setConfirmingAnyone(false);
      return;
    }
    if (access?.mode === "invited") return;
    setModeMutation.mutate({ id: project.id, mode: "invited" });
  };

  const onConfirmAnyone = () => {
    setModeStatus("");
    setModeMutation.reset();
    setModeMutation.mutate({ id: project.id, mode: "anyone" });
  };

  const onCancelAnyone = () => {
    setConfirmingAnyone(false);
    setModeMutation.reset();
  };

  const onInviteSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setInviteStatus("");
    inviteMutation.reset();

    const trimmed = email.trim();
    if (!LOOKS_LIKE_EMAIL.test(trimmed)) {
      setEmailInvalid(true);
      emailField.current?.focus();
      return;
    }

    setEmailInvalid(false);
    const kindToSend = showKindSelect ? effectiveKind : userKinds[0];
    inviteMutation.mutate({
      id: project.id,
      email: trimmed,
      ...(kindToSend ? { kind: kindToSend } : {}),
    });
  };

  const onResend = (invite: AppInvite) => {
    setResentInviteId(null);
    setListStatus("");
    resendMutation.reset();
    removeMutation.reset();
    resendMutation.mutate({ id: project.id, inviteId: invite.id });
  };

  const onRemove = (invite: AppInvite) => {
    setResentInviteId((current) => (current === invite.id ? null : current));
    setListStatus("");
    resendMutation.reset();
    removeMutation.reset();
    removeMutation.mutate(
      { id: project.id, inviteId: invite.id },
      {
        onSuccess: () => {
          setListStatus(copyOf.removedConfirm(invite.email));
        },
      }
    );
  };

  return (
    <section id="access" aria-labelledby={headingId} className={stepStyles.step}>
      <h2 id={headingId}>{copyOf.title}</h2>
      <p className={stepStyles.muted}>{copyOf.intro}</p>
      <p className={styles.publicNote}>{copyOf.publicPartsNote}</p>

      {accessQuery.isPending && <p className={stepStyles.muted}>{copy.loading}</p>}
      <ErrorNote error={accessQuery.error} />

      {access && (
        <>
          <fieldset className={styles.modeGroup} disabled={setModeMutation.isPending}>
            <legend className={styles.legend}>{copyOf.modeLegend}</legend>
            {ACCESS_MODES.map((mode) => {
              const modeDisabled = mode === "anyone" && access.requiresSignIn;
              return (
                <label key={mode} className={styles.choice}>
                  <input
                    type="radio"
                    name={radioName}
                    value={mode}
                    checked={selectedMode === mode}
                    disabled={modeDisabled}
                    onChange={() => onSelectMode(mode)}
                  />
                  <span className={styles.choiceText}>
                    <span className={styles.choiceLabel}>{copyOf.modes[mode].label}</span>
                    <span className={styles.choiceHint}>{copyOf.modes[mode].hint}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>

          {access.openNeedsLockOnPromote && (
            <div role="note" className={styles.openLockNotice}>
              <p className={styles.noticeTitle}>{copyOf.openNeedsLockTitle}</p>
              <p>{copyOf.openNeedsLockNote}</p>
            </div>
          )}

          {access.requiresSignIn && (
            <div role="note" className={styles.guardrailsNotice}>
              <p className={styles.noticeTitle}>{copyOf.guardrailsTitle}</p>
              <p>{copyOf.guardrailsNote}</p>
            </div>
          )}

          {confirmingAnyone && (
            <div className={styles.confirm}>
              <p className={styles.confirmTitle}>{copyOf.confirmAnyoneTitle}</p>
              <p>{copyOf.confirmAnyoneBody}</p>
              <div className={stepStyles.actions}>
                <button
                  type="button"
                  disabled={setModeMutation.isPending}
                  onClick={onConfirmAnyone}
                >
                  {setModeMutation.isPending ? copyOf.savingMode : copyOf.confirmAnyoneYes}
                </button>
                <button type="button" disabled={setModeMutation.isPending} onClick={onCancelAnyone}>
                  {copyOf.confirmAnyoneCancel}
                </button>
              </div>
            </div>
          )}

          <p role="status" className={styles.status}>
            {setModeMutation.isPending && !confirmingAnyone ? copyOf.savingMode : modeStatus}
          </p>
          <ErrorNote error={setModeMutation.error} />

          <hr className={styles.divider} />

          {access.mode === "invited" ? (
            <form onSubmit={onInviteSubmit} noValidate className={styles.inviteForm}>
              <h3 className={styles.subheading}>{copyOf.inviteTitle}</h3>
              <label htmlFor={emailId}>{copyOf.emailLabel}</label>
              <input
                ref={emailField}
                id={emailId}
                type="email"
                required
                maxLength={254}
                autoComplete="off"
                placeholder={copyOf.emailPlaceholder}
                value={email}
                aria-invalid={emailInvalid || undefined}
                aria-describedby={emailInvalid ? emailErrorId : undefined}
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (emailInvalid) setEmailInvalid(false);
                }}
              />
              {emailInvalid && (
                <p id={emailErrorId} role="alert" className={stepStyles.fieldError}>
                  {copyOf.emailMissing}
                </p>
              )}

              {showKindSelect && (
                <>
                  <label htmlFor={kindId}>{copyOf.kindLabel}</label>
                  <select
                    id={kindId}
                    className={styles.select}
                    value={effectiveKind}
                    onChange={(event) => setSelectedKind(event.target.value)}
                  >
                    {userKinds.map((kind) => (
                      <option key={kind} value={kind}>
                        {kind}
                      </option>
                    ))}
                  </select>
                </>
              )}

              <div className={stepStyles.actions}>
                <button type="submit" disabled={inviteMutation.isPending}>
                  {inviteMutation.isPending ? copyOf.sendingInvite : copyOf.sendInvite}
                </button>
                <span role="status" className={stepStyles.muted}>
                  {inviteStatus}
                </span>
              </div>
              <ErrorNote error={inviteMutation.error} />
            </form>
          ) : (
            <p className={stepStyles.muted}>{copyOf.inviteOpenNote}</p>
          )}

          {(access.mode === "invited" || access.invites.length > 0) && (
            <div className={styles.listBlock}>
              <h3 id={listHeadingId} className={styles.subheading}>
                {copyOf.listTitle}
              </h3>
              {access.mode === "anyone" && access.invites.length > 0 && (
                <p className={stepStyles.muted}>{copyOf.inviteOpenListNote}</p>
              )}
              <p role="status" className={styles.status}>
                {listStatus}
              </p>
              <ErrorNote error={resendMutation.error ?? removeMutation.error} />

              {access.invites.length === 0 ? (
                <p className={stepStyles.muted}>{copyOf.listEmpty}</p>
              ) : (
                <ul aria-labelledby={listHeadingId} className={styles.list}>
                  {access.invites.map((invite) => {
                    const showKind =
                      access.userKinds.length > 1 || invite.kind !== DEFAULT_INVITE_KIND;
                    const isResending =
                      resendMutation.isPending && resendMutation.variables?.inviteId === invite.id;
                    const isRemoving =
                      removeMutation.isPending && removeMutation.variables?.inviteId === invite.id;
                    const rowBusy = isResending || isRemoving;

                    return (
                      <li key={invite.id} className={styles.inviteRow}>
                        <div className={styles.inviteHeader}>
                          <span className={styles.inviteEmail}>{invite.email}</span>
                          {showKind && <span className={styles.kindBadge}>{invite.kind}</span>}
                        </div>

                        <div className={styles.inviteMeta}>
                          <span>
                            {invite.acceptedAt
                              ? copyOf.statusAccepted(formatDate(invite.acceptedAt))
                              : copyOf.statusWaiting(formatDate(invite.invitedAt))}
                          </span>
                          {!invite.acceptedAt && invite.resentAt && (
                            <span>{copyOf.statusResent(formatDate(invite.resentAt))}</span>
                          )}
                          <span>
                            {invite.lastSignInAt
                              ? copyOf.lastSignIn(formatDate(invite.lastSignInAt))
                              : copyOf.neverSignedIn}
                          </span>
                        </div>

                        <div className={stepStyles.actions}>
                          <button type="button" disabled={rowBusy} onClick={() => onResend(invite)}>
                            {isResending ? copyOf.resending : copyOf.resend}
                          </button>
                          <button
                            type="button"
                            data-variant="danger"
                            disabled={rowBusy}
                            onClick={() => onRemove(invite)}
                          >
                            {isRemoving ? copyOf.removing : copyOf.remove}
                          </button>
                          <span role="status" className={stepStyles.muted}>
                            {resentInviteId === invite.id ? copyOf.resentConfirm : ""}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
