import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type FormEvent } from "react";

import { copy } from "../data/copy";
import { useTRPC, type Project, type ProjectDomainInfo } from "../trpc";
import { formatDate } from "../utils/formatDate";
import { pathTo } from "../utils/routes";
import { DnsRecordsTable } from "./DnsRecordsTable";
import { ErrorNote } from "./ErrorNote";

import styles from "./AddressStep.module.css";
import stepStyles from "./Step.module.css";

type AddressEntry = {
  readonly key: "live" | "staging" | "custom";
  readonly label: string;
  readonly url: string;
};

type CopyState = "idle" | "copied" | "failed";

// One address row with an external "Open" link and a "Copy address" button confirming beside it.
function AddressRow({ entry }: { readonly entry: AddressEntry }) {
  const labelId = useId();
  const [status, setStatus] = useState<CopyState>("idle");
  const copyOf = copy.project.address;

  const onCopy = async () => {
    const ok = await Promise.resolve()
      .then(() => navigator.clipboard.writeText(entry.url))
      .then(
        () => true,
        () => false
      );
    setStatus(ok ? "copied" : "failed");
  };

  return (
    <li className={styles.item}>
      <div role="group" aria-labelledby={labelId}>
        <p id={labelId} className={styles.label}>
          {entry.label}
        </p>
        <p className={styles.url}>{entry.url}</p>
        <div className={stepStyles.actions}>
          <a href={entry.url} target="_blank" rel="noreferrer" className={styles.open}>
            {copyOf.open} <span className={styles.hint}>{copy.project.opensInNewTab}</span>
          </a>
          <button type="button" onClick={() => void onCopy()}>
            {copyOf.copy}
          </button>
          <span role="status" className={stepStyles.muted}>
            {status === "copied" ? copyOf.copied : status === "failed" ? copyOf.copyFailed : ""}
          </span>
        </div>
      </div>
    </li>
  );
}

function ShareStepsBox({ shareToken }: { readonly shareToken: string }) {
  const [status, setStatus] = useState<CopyState>("idle");
  const domainCopy = copy.project.address.customDomain;
  const shareUrl = `${window.location.origin}${pathTo("domainSetup", { token: shareToken })}`;

  const onCopy = async () => {
    const ok = await Promise.resolve()
      .then(() => navigator.clipboard.writeText(shareUrl))
      .then(
        () => true,
        () => false
      );
    setStatus(ok ? "copied" : "failed");
  };

  return (
    <div className={styles.shareBox}>
      <h4 className={styles.shareHeading}>{domainCopy.shareTitle}</h4>
      <p className={stepStyles.muted}>{domainCopy.shareIntro}</p>
      <p className={styles.shareUrl} aria-label={domainCopy.shareLinkLabel}>
        {shareUrl}
      </p>
      <div className={stepStyles.actions}>
        <button type="button" onClick={() => void onCopy()}>
          {domainCopy.copyShareLink}
        </button>
        <span role="status" className={stepStyles.muted}>
          {status === "copied"
            ? domainCopy.shareLinkCopied
            : status === "failed"
              ? domainCopy.shareLinkCopyFailed
              : ""}
        </span>
      </div>
    </div>
  );
}

// Where people open the app: free live/staging addresses plus connecting a custom domain (#59).
export function AddressStep({ project }: { readonly project: Project }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const idPrefix = useId();
  const domainField = useRef<HTMLInputElement>(null);

  const [domainInput, setDomainInput] = useState("");
  const [emptyError, setEmptyError] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  const copyOf = copy.project.address;
  const domainCopy = copyOf.customDomain;

  const domainQueryOptions = trpc.projects.domain.queryOptions({ id: project.id });
  const domainQuery = useQuery(domainQueryOptions);

  const syncDomain = (next: ProjectDomainInfo | null) => {
    queryClient.setQueryData(domainQueryOptions.queryKey, next);
  };

  const connectMutation = useMutation(
    trpc.projects.connectDomain.mutationOptions({
      onSuccess: (next) => {
        syncDomain(next);
        setEmptyError(false);
        setConfirmingRemove(false);
      },
    })
  );

  const verifyMutation = useMutation(
    trpc.projects.verifyDomain.mutationOptions({
      onSuccess: (next) => {
        syncDomain(next);
      },
    })
  );

  const removeMutation = useMutation(
    trpc.projects.removeDomain.mutationOptions({
      onSuccess: () => {
        syncDomain(null);
        setConfirmingRemove(false);
        setDomainInput("");
        connectMutation.reset();
        verifyMutation.reset();
      },
    })
  );

  const entries: readonly AddressEntry[] = [
    ...(project.previewUrl
      ? [{ key: "live" as const, label: copyOf.liveLabel, url: project.previewUrl }]
      : []),
    ...(project.stagingUrl
      ? [{ key: "staging" as const, label: copyOf.stagingLabel, url: project.stagingUrl }]
      : []),
  ];

  const onConnectSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    connectMutation.reset();
    const trimmed = domainInput.trim();
    if (!trimmed) {
      setEmptyError(true);
      domainField.current?.focus();
      return;
    }
    setEmptyError(false);
    connectMutation.mutate({ id: project.id, domain: trimmed });
  };

  const onCheck = () => {
    verifyMutation.reset();
    verifyMutation.mutate({ id: project.id });
  };

  const onStartRemove = () => {
    removeMutation.reset();
    setConfirmingRemove(true);
  };

  const onCancelRemove = () => {
    removeMutation.reset();
    setConfirmingRemove(false);
  };

  const onConfirmRemove = () => {
    removeMutation.reset();
    removeMutation.mutate({ id: project.id });
  };

  const domainInputId = `${idPrefix}-domain`;
  const domainHintId = `${idPrefix}-domain-hint`;
  const domainErrorId = `${idPrefix}-domain-error`;
  const removeHeadingId = `${idPrefix}-remove`;

  const domain = domainQuery.data ?? null;
  const checkButtonLabel =
    domain?.state === "securing"
      ? domainCopy.checkStatus
      : domain?.state === "connected"
        ? domainCopy.checkConnection
        : domain?.state === "stopped_working"
          ? domainCopy.checkAgain
          : domainCopy.checkNow;

  return (
    <section aria-labelledby="address" className={stepStyles.step}>
      <h2 id="address">{copyOf.title}</h2>
      <p className={stepStyles.muted}>{copyOf.intro}</p>
      {entries.length > 0 ? (
        <ul className={styles.list}>
          {entries.map((entry) => (
            <AddressRow key={entry.key} entry={entry} />
          ))}
        </ul>
      ) : (
        <p className={stepStyles.muted}>
          {project.status === "stopped" || project.status === "taken_offline"
            ? copyOf.offline
            : copyOf.notLiveYet}
        </p>
      )}

      <div className={styles.customDomain}>
        <h3 className={styles.subHeading}>{domainCopy.title}</h3>

        {domainQuery.isPending && <p className={stepStyles.muted}>{copy.loading}</p>}
        <ErrorNote error={domainQuery.error} />

        {domainQuery.isSuccess && domain === null && (
          <>
            <p className={stepStyles.muted}>{domainCopy.subdomainNote}</p>
            <p className={styles.reassurance}>{domainCopy.emailSafe}</p>
            <form onSubmit={onConnectSubmit} className={stepStyles.form} noValidate>
              <label htmlFor={domainInputId}>{domainCopy.inputLabel}</label>
              <input
                id={domainInputId}
                ref={domainField}
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={domainCopy.inputPlaceholder}
                value={domainInput}
                aria-invalid={emptyError || Boolean(connectMutation.error) || undefined}
                aria-describedby={emptyError ? `${domainHintId} ${domainErrorId}` : domainHintId}
                onChange={(event) => {
                  setDomainInput(event.target.value);
                  if (emptyError) setEmptyError(false);
                }}
              />
              <span id={domainHintId} className={stepStyles.muted}>
                {domainCopy.intro}
              </span>
              {emptyError && (
                <p id={domainErrorId} role="alert" className={stepStyles.fieldError}>
                  {domainCopy.emptyError}
                </p>
              )}
              <div className={stepStyles.actions}>
                <button type="submit" disabled={connectMutation.isPending}>
                  {connectMutation.isPending ? domainCopy.connecting : domainCopy.connectButton}
                </button>
              </div>
              <ErrorNote error={connectMutation.error} />
            </form>
          </>
        )}

        {domainQuery.isSuccess && domain !== null && (
          <>
            <div className={styles.domainHeader}>
              <p className={styles.domainName}>{domain.domain}</p>
              <span className={styles.statusBadge} data-state={domain.state}>
                {domainCopy.states[domain.state]}
              </span>
            </div>

            {domain.state === "waiting_records" && (
              <>
                <p className={stepStyles.muted}>{domainCopy.waitingIntro(domain.domain)}</p>
                {domain.lastError && <p className={styles.reassurance}>{domain.lastError}</p>}
                <DnsRecordsTable
                  provider={domain.provider}
                  expectedRecords={domain.expectedRecords}
                  foundRecords={domain.foundRecords}
                  showComparison={false}
                  headingTag="h4"
                />
                <p className={stepStyles.muted}>{domainCopy.waitingTiming}</p>
              </>
            )}

            {domain.state === "records_wrong" && (
              <>
                <div role="alert" className={styles.notice}>
                  <p className={styles.noticeTitle}>{domainCopy.wrongHeading}</p>
                  {domain.lastError && <p className={styles.noticeBody}>{domain.lastError}</p>}
                  <p className={styles.noticeBody}>{domainCopy.wrongIntro}</p>
                </div>
                <DnsRecordsTable
                  provider={domain.provider}
                  expectedRecords={domain.expectedRecords}
                  foundRecords={domain.foundRecords}
                  showComparison={true}
                  headingTag="h4"
                />
              </>
            )}

            {domain.state === "securing" && (
              <div className={styles.infoBox}>
                <p className={styles.noticeTitle}>{domainCopy.securingHeading}</p>
                <p className={styles.noticeBody}>{domainCopy.securingBody(domain.domain)}</p>
              </div>
            )}

            {domain.state === "connected" && (
              <>
                <ul className={styles.list}>
                  <AddressRow
                    entry={{
                      key: "custom",
                      label: domainCopy.mainAddressLabel,
                      url: `https://${domain.domain}`,
                    }}
                  />
                </ul>
                <p className={styles.reassurance}>{domainCopy.connectedNote(domain.domain)}</p>
                <p className={stepStyles.muted}>
                  {project.previewUrl
                    ? domainCopy.forwardingNote(project.previewUrl)
                    : domainCopy.forwardingNoteGeneric}
                </p>
                {domain.connectedAt && (
                  <p className={stepStyles.muted}>
                    {domainCopy.connectedSince(formatDate(domain.connectedAt))}
                  </p>
                )}
              </>
            )}

            {domain.state === "stopped_working" && (
              <>
                <div role="alert" className={styles.urgentNotice}>
                  <p className={styles.noticeTitle}>{domainCopy.stoppedHeading}</p>
                  {domain.lastError && <p className={styles.noticeBody}>{domain.lastError}</p>}
                  <p className={styles.noticeBody}>{domainCopy.stoppedBody(domain.domain)}</p>
                </div>
                <DnsRecordsTable
                  provider={domain.provider}
                  expectedRecords={domain.expectedRecords}
                  foundRecords={domain.foundRecords}
                  showComparison={true}
                  headingTag="h4"
                />
              </>
            )}

            {!confirmingRemove && (
              <div className={stepStyles.actions}>
                <button
                  type="button"
                  disabled={verifyMutation.isPending || removeMutation.isPending}
                  onClick={onCheck}
                >
                  {verifyMutation.isPending ? domainCopy.checking : checkButtonLabel}
                </button>
                <button
                  type="button"
                  data-variant="danger"
                  disabled={verifyMutation.isPending || removeMutation.isPending}
                  onClick={onStartRemove}
                >
                  {domainCopy.removeButton}
                </button>
                <span role="status" className={stepStyles.muted}>
                  {verifyMutation.isPending
                    ? domainCopy.checking
                    : domain.lastCheckedAt
                      ? domainCopy.lastChecked(formatDate(domain.lastCheckedAt))
                      : ""}
                </span>
              </div>
            )}

            <ErrorNote error={verifyMutation.error} />

            {confirmingRemove && (
              <div
                role="region"
                aria-labelledby={removeHeadingId}
                className={`${stepStyles.warning} ${styles.removeConfirm}`}
              >
                <p id={removeHeadingId} className={styles.noticeTitle}>
                  {domainCopy.removeConfirmTitle(domain.domain)}
                </p>
                <p className={styles.noticeBody}>{domainCopy.removeConfirmBody}</p>
                <div className={stepStyles.actions}>
                  <button
                    type="button"
                    data-variant="danger"
                    disabled={removeMutation.isPending}
                    onClick={onConfirmRemove}
                  >
                    {removeMutation.isPending ? domainCopy.removing : domainCopy.removeConfirmYes}
                  </button>
                  <button
                    type="button"
                    disabled={removeMutation.isPending}
                    onClick={onCancelRemove}
                  >
                    {domainCopy.removeConfirmCancel}
                  </button>
                  <span role="status" className={stepStyles.muted}>
                    {removeMutation.isPending ? domainCopy.removing : ""}
                  </span>
                </div>
                <ErrorNote error={removeMutation.error} />
              </div>
            )}

            {(domain.state === "waiting_records" ||
              domain.state === "records_wrong" ||
              domain.state === "stopped_working") && (
              <ShareStepsBox shareToken={domain.shareToken} />
            )}
          </>
        )}
      </div>
    </section>
  );
}
