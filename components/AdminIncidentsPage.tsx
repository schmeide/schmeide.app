import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";

import { copy } from "../data/copy";
import { useTRPC, useTRPCClient, type AffectedProjectMatch } from "../trpc";
import { pathTo } from "../utils/routes";
import { AdminTable } from "./AdminTable";
import { ErrorNote } from "./ErrorNote";
import { Link } from "./Link";

import errorStyles from "./ErrorNote.module.css";
import styles from "./AdminIncidentsPage.module.css";

const WHEN = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

type SelectionInput = {
  readonly tenantIds?: number[];
  readonly projectIds?: number[];
  readonly templateSha?: string;
  readonly packageName?: string;
  readonly packageVersion?: string;
};

type ParsedIds = { readonly ok: true; readonly ids?: number[] } | { readonly ok: false };

const parseIdList = (raw: string): ParsedIds => {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true };
  const parts = trimmed.split(",").map((part) => part.trim());
  const ids: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return { ok: false };
    const parsed = Number(part);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) return { ok: false };
    ids.push(parsed);
  }
  return { ok: true, ids };
};

type ParseSelectionResult =
  | { readonly ok: true; readonly selection: SelectionInput }
  | { readonly ok: false; readonly error: string };

const parseSelection = (fields: {
  readonly packageName: string;
  readonly packageVersion: string;
  readonly templateSha: string;
  readonly tenantIds: string;
  readonly projectIds: string;
}): ParseSelectionResult => {
  const packageName = fields.packageName.trim();
  const packageVersion = fields.packageVersion.trim();
  const templateSha = fields.templateSha.trim();

  if (packageVersion && !packageName) {
    return { ok: false, error: copy.incidents.packageNameNeeded };
  }

  const parsedTenants = parseIdList(fields.tenantIds);
  if (!parsedTenants.ok) {
    return { ok: false, error: copy.incidents.invalidIds(copy.incidents.tenantIdsLabel) };
  }

  const parsedProjects = parseIdList(fields.projectIds);
  if (!parsedProjects.ok) {
    return { ok: false, error: copy.incidents.invalidIds(copy.incidents.projectIdsLabel) };
  }

  const selection: SelectionInput = {
    ...(parsedTenants.ids ? { tenantIds: parsedTenants.ids } : {}),
    ...(parsedProjects.ids ? { projectIds: parsedProjects.ids } : {}),
    ...(templateSha ? { templateSha } : {}),
    ...(packageName ? { packageName } : {}),
    ...(packageVersion ? { packageVersion } : {}),
  };

  if (
    !selection.tenantIds &&
    !selection.projectIds &&
    !selection.templateSha &&
    !selection.packageName
  ) {
    return { ok: false, error: copy.incidents.selectionNeeded };
  }

  return { ok: true, selection };
};

export function AdminIncidentsPage() {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const idPrefix = useId();

  const [packageName, setPackageName] = useState("");
  const [packageVersion, setPackageVersion] = useState("");
  const [templateSha, setTemplateSha] = useState("");
  const [tenantIds, setTenantIds] = useState("");
  const [projectIds, setProjectIds] = useState("");

  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [startedAt, setStartedAt] = useState("");
  const [discoveredAt, setDiscoveredAt] = useState("");
  const [dataAffected, setDataAffected] = useState("");
  const [actionsTaken, setActionsTaken] = useState("");
  const [ownerGuidance, setOwnerGuidance] = useState("");

  const [validationError, setValidationError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [previewMatches, setPreviewMatches] = useState<readonly AffectedProjectMatch[] | null>(
    null
  );
  const [notifyingId, setNotifyingId] = useState<number | null>(null);

  const list = useQuery(trpc.admin.incidents.list.queryOptions());

  const preview = useMutation({
    mutationFn: (selection: SelectionInput) =>
      client.admin.incidents.previewAffected.query(selection),
    onSuccess: (matches) => {
      setPreviewMatches(matches);
    },
  });

  const record = useMutation({
    mutationFn: (input: {
      readonly title: string;
      readonly summary: string;
      readonly startedAt: Date;
      readonly discoveredAt: Date;
      readonly dataAffected: string;
      readonly actionsTaken: string;
      readonly ownerGuidance: string;
      readonly selection: SelectionInput;
    }) => client.admin.incidents.record.mutate(input),
    onSuccess: (created) => {
      setStatusMessage(copy.incidents.recordedStatus(created.title, created.targetCount));
      setTitle("");
      setSummary("");
      setStartedAt("");
      setDiscoveredAt("");
      setDataAffected("");
      setActionsTaken("");
      setOwnerGuidance("");
      setPackageName("");
      setPackageVersion("");
      setTemplateSha("");
      setTenantIds("");
      setProjectIds("");
      setPreviewMatches(null);
      return queryClient.invalidateQueries({ queryKey: trpc.admin.incidents.pathKey() });
    },
  });

  const notify = useMutation({
    mutationFn: (id: number) => {
      setNotifyingId(id);
      return client.admin.incidents.notify.mutate({ id });
    },
    onSuccess: (result) => {
      setStatusMessage(
        copy.incidents.notifiedStatus(
          result.tenantsNotified,
          result.emailsSent,
          result.emailsDuplicate
        )
      );
      return queryClient.invalidateQueries({ queryKey: trpc.admin.incidents.pathKey() });
    },
    onSettled: () => {
      setNotifyingId(null);
    },
  });

  const onPreview = () => {
    setValidationError(null);
    const parsed = parseSelection({
      packageName,
      packageVersion,
      templateSha,
      tenantIds,
      projectIds,
    });
    if (!parsed.ok) {
      setValidationError(parsed.error);
      return;
    }
    preview.mutate(parsed.selection);
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setValidationError(null);
    setStatusMessage(null);

    const parsed = parseSelection({
      packageName,
      packageVersion,
      templateSha,
      tenantIds,
      projectIds,
    });
    if (!parsed.ok) {
      setValidationError(parsed.error);
      return;
    }

    const cleanTitle = title.trim();
    const cleanSummary = summary.trim();
    const cleanData = dataAffected.trim();
    const cleanActions = actionsTaken.trim();
    const cleanGuidance = ownerGuidance.trim();

    if (
      !cleanTitle ||
      !cleanSummary ||
      !startedAt ||
      !discoveredAt ||
      !cleanData ||
      !cleanActions ||
      !cleanGuidance
    ) {
      setValidationError(copy.incidents.fieldsNeeded);
      return;
    }

    const startedDate = new Date(startedAt);
    const discoveredDate = new Date(discoveredAt);
    if (Number.isNaN(startedDate.getTime()) || Number.isNaN(discoveredDate.getTime())) {
      setValidationError(copy.incidents.fieldsNeeded);
      return;
    }
    if (discoveredDate.getTime() < startedDate.getTime()) {
      setValidationError(copy.incidents.datesOrderError);
      return;
    }

    record.mutate({
      title: cleanTitle,
      summary: cleanSummary,
      startedAt: startedDate,
      discoveredAt: discoveredDate,
      dataAffected: cleanData,
      actionsTaken: cleanActions,
      ownerGuidance: cleanGuidance,
      selection: parsed.selection,
    });
  };

  const previewBusinesses = previewMatches
    ? new Set(previewMatches.map((match) => match.tenantId)).size
    : 0;

  return (
    <div className={styles.page}>
      <header>
        <h1>{copy.routes.adminIncidents}</h1>
        <p className={styles.intro}>{copy.incidents.intro}</p>
      </header>

      <ErrorNote error={list.error ?? preview.error ?? record.error ?? notify.error} />
      {validationError && (
        <p role="alert" className={errorStyles.error}>
          {validationError}
        </p>
      )}
      {statusMessage && (
        <p role="status" className={styles.statusNote}>
          {statusMessage}
        </p>
      )}

      <section aria-labelledby={`${idPrefix}-record-heading`} className={styles.panel}>
        <h2 id={`${idPrefix}-record-heading`}>{copy.incidents.recordTitle}</h2>
        <form onSubmit={onSubmit} noValidate className={styles.form}>
          <fieldset className={styles.fieldset}>
            <legend className={styles.legend}>{copy.incidents.selectionTitle}</legend>
            <p className={styles.hint}>{copy.incidents.selectionHint}</p>
            <div className={styles.fieldGrid}>
              <div className={styles.field}>
                <label htmlFor={`${idPrefix}-pkg-name`}>{copy.incidents.packageNameLabel}</label>
                <input
                  id={`${idPrefix}-pkg-name`}
                  type="text"
                  value={packageName}
                  placeholder={copy.incidents.packageNamePlaceholder}
                  onChange={(event) => setPackageName(event.target.value)}
                />
              </div>
              <div className={styles.field}>
                <label htmlFor={`${idPrefix}-pkg-ver`}>{copy.incidents.packageVersionLabel}</label>
                <input
                  id={`${idPrefix}-pkg-ver`}
                  type="text"
                  value={packageVersion}
                  placeholder={copy.incidents.packageVersionPlaceholder}
                  onChange={(event) => setPackageVersion(event.target.value)}
                />
              </div>
              <div className={styles.field}>
                <label htmlFor={`${idPrefix}-template-sha`}>
                  {copy.incidents.templateShaLabel}
                </label>
                <input
                  id={`${idPrefix}-template-sha`}
                  type="text"
                  value={templateSha}
                  placeholder={copy.incidents.templateShaPlaceholder}
                  onChange={(event) => setTemplateSha(event.target.value)}
                />
              </div>
              <div className={styles.field}>
                <label htmlFor={`${idPrefix}-tenant-ids`}>{copy.incidents.tenantIdsLabel}</label>
                <input
                  id={`${idPrefix}-tenant-ids`}
                  type="text"
                  value={tenantIds}
                  placeholder={copy.incidents.tenantIdsPlaceholder}
                  onChange={(event) => setTenantIds(event.target.value)}
                />
              </div>
              <div className={styles.field}>
                <label htmlFor={`${idPrefix}-project-ids`}>{copy.incidents.projectIdsLabel}</label>
                <input
                  id={`${idPrefix}-project-ids`}
                  type="text"
                  value={projectIds}
                  placeholder={copy.incidents.projectIdsPlaceholder}
                  onChange={(event) => setProjectIds(event.target.value)}
                />
              </div>
            </div>
            <div className={styles.previewActions}>
              <button type="button" disabled={preview.isPending} onClick={onPreview}>
                {preview.isPending ? copy.incidents.previewing : copy.incidents.previewAction}
              </button>
              {previewMatches !== null && (
                <p className={styles.previewSummary}>
                  {previewMatches.length === 0
                    ? copy.incidents.previewEmpty
                    : copy.incidents.previewCount(previewMatches.length, previewBusinesses)}
                </p>
              )}
            </div>
            {previewMatches && previewMatches.length > 0 && (
              <AdminTable
                caption={copy.incidents.previewCaption}
                columns={copy.incidents.previewColumns}
              >
                {previewMatches.map((match) => (
                  <tr key={match.projectId}>
                    <td>{match.projectName}</td>
                    <td>
                      <Link to={pathTo("adminBusiness", { id: match.tenantId })}>
                        {match.tenantName}
                      </Link>
                    </td>
                    <td>
                      {match.templateSha ? (
                        <code className={styles.code}>{match.templateSha.slice(0, 7)}</code>
                      ) : (
                        copy.incidents.unknownTemplate
                      )}
                    </td>
                    <td>
                      {match.keptData.length > 0
                        ? match.keptData.join(", ")
                        : copy.incidents.noKeptData}
                    </td>
                  </tr>
                ))}
              </AdminTable>
            )}
          </fieldset>

          <fieldset className={styles.fieldset}>
            <legend className={styles.legend}>{copy.incidents.detailsTitle}</legend>
            <div className={styles.field}>
              <label htmlFor={`${idPrefix}-title`}>{copy.incidents.titleLabel}</label>
              <input
                id={`${idPrefix}-title`}
                type="text"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
            <div className={styles.field}>
              <label htmlFor={`${idPrefix}-summary`}>{copy.incidents.summaryLabel}</label>
              <textarea
                id={`${idPrefix}-summary`}
                rows={3}
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
              />
            </div>
            <div className={styles.fieldGrid}>
              <div className={styles.field}>
                <label htmlFor={`${idPrefix}-started`}>{copy.incidents.startedAtLabel}</label>
                <input
                  id={`${idPrefix}-started`}
                  type="datetime-local"
                  value={startedAt}
                  onChange={(event) => setStartedAt(event.target.value)}
                />
              </div>
              <div className={styles.field}>
                <label htmlFor={`${idPrefix}-discovered`}>{copy.incidents.discoveredAtLabel}</label>
                <input
                  id={`${idPrefix}-discovered`}
                  type="datetime-local"
                  value={discoveredAt}
                  onChange={(event) => setDiscoveredAt(event.target.value)}
                />
              </div>
            </div>
            <div className={styles.field}>
              <label htmlFor={`${idPrefix}-data`}>{copy.incidents.dataAffectedLabel}</label>
              <textarea
                id={`${idPrefix}-data`}
                rows={2}
                value={dataAffected}
                onChange={(event) => setDataAffected(event.target.value)}
              />
            </div>
            <div className={styles.field}>
              <label htmlFor={`${idPrefix}-actions`}>{copy.incidents.actionsTakenLabel}</label>
              <textarea
                id={`${idPrefix}-actions`}
                rows={2}
                value={actionsTaken}
                onChange={(event) => setActionsTaken(event.target.value)}
              />
            </div>
            <div className={styles.field}>
              <label htmlFor={`${idPrefix}-guidance`}>{copy.incidents.ownerGuidanceLabel}</label>
              <p className={styles.hint}>{copy.incidents.ownerGuidanceHint}</p>
              <textarea
                id={`${idPrefix}-guidance`}
                rows={3}
                value={ownerGuidance}
                onChange={(event) => setOwnerGuidance(event.target.value)}
              />
            </div>
          </fieldset>

          <div className={styles.submitRow}>
            <button type="submit" data-variant="primary" disabled={record.isPending}>
              {record.isPending ? copy.incidents.recording : copy.incidents.recordAction}
            </button>
          </div>
        </form>
      </section>

      <section aria-labelledby={`${idPrefix}-list-heading`} className={styles.listSection}>
        <h2 id={`${idPrefix}-list-heading`}>{copy.incidents.listTitle}</h2>
        {list.isPending && <p>{copy.loading}</p>}
        {list.isSuccess && list.data.length === 0 && <p>{copy.incidents.listEmpty}</p>}
        {list.data && list.data.length > 0 && (
          <AdminTable caption={copy.incidents.listCaption} columns={copy.incidents.listColumns}>
            {list.data.map((incident) => (
              <tr key={incident.id}>
                <td>
                  <div className={styles.incidentCell}>
                    <strong>{incident.title}</strong>
                    <p className={styles.summaryText}>{incident.summary}</p>
                    <details className={styles.details}>
                      <summary>{copy.incidents.inspectDetails}</summary>
                      <dl className={styles.detailList}>
                        <div>
                          <dt>{copy.incidents.detailStarted}</dt>
                          <dd>
                            <time dateTime={incident.startedAt.toISOString()}>
                              {WHEN.format(incident.startedAt)}
                            </time>
                          </dd>
                        </div>
                        <div>
                          <dt>{copy.incidents.detailDiscovered}</dt>
                          <dd>
                            <time dateTime={incident.discoveredAt.toISOString()}>
                              {WHEN.format(incident.discoveredAt)}
                            </time>
                          </dd>
                        </div>
                        <div>
                          <dt>{copy.incidents.detailData}</dt>
                          <dd>{incident.dataAffected}</dd>
                        </div>
                        <div>
                          <dt>{copy.incidents.detailActions}</dt>
                          <dd>{incident.actionsTaken}</dd>
                        </div>
                        <div>
                          <dt>{copy.incidents.detailGuidance}</dt>
                          <dd>{incident.ownerGuidance}</dd>
                        </div>
                        <div>
                          <dt>{copy.incidents.detailApps}</dt>
                          <dd>
                            <ul className={styles.targetList}>
                              {incident.targets.map((target) => (
                                <li key={target.id}>
                                  {target.projectName}
                                  {target.keptData.length > 0
                                    ? ` (${target.keptData.join(", ")})`
                                    : ""}
                                </li>
                              ))}
                            </ul>
                          </dd>
                        </div>
                      </dl>
                    </details>
                  </div>
                </td>
                <td>
                  {copy.incidents.affectedSummary(incident.targetCount, incident.tenantCount)}
                </td>
                <td>
                  <div className={styles.recordedCell}>
                    <time dateTime={incident.createdAt.toISOString()}>
                      {WHEN.format(incident.createdAt)}
                    </time>
                    <span className={styles.mutedText}>
                      {copy.incidents.recordedBy(incident.recordedBy)}
                    </span>
                  </div>
                </td>
                <td>
                  {incident.notifiedAt ? (
                    <span className={`${styles.badge} ${styles.badgeSent}`}>
                      {copy.incidents.statusNotified(WHEN.format(incident.notifiedAt))}
                    </span>
                  ) : (
                    <span className={styles.badge}>{copy.incidents.statusDraft}</span>
                  )}
                </td>
                <td>
                  {incident.notifiedAt ? (
                    <span className={styles.mutedText}>{copy.incidents.notifiedLabel}</span>
                  ) : (
                    <button
                      type="button"
                      disabled={notify.isPending && notifyingId === incident.id}
                      onClick={() => notify.mutate(incident.id)}
                    >
                      {notify.isPending && notifyingId === incident.id
                        ? copy.incidents.notifying
                        : copy.incidents.notifyAction}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </AdminTable>
        )}
      </section>
    </div>
  );
}
