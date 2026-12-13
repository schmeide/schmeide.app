import { useMutation } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";

import { copy } from "../data/copy";
import {
  useTRPC,
  type PersonSearchKind,
  type PersonSearchResult,
  type PersonTableAction,
  type PersonTableMatch,
  type Project,
} from "../trpc";
import { ErrorNote } from "./ErrorNote";
import { Working } from "./Working";

import styles from "./PersonDataPanel.module.css";
import stepStyles from "./Step.module.css";

const SEARCH_KINDS: readonly PersonSearchKind[] = ["any", "email", "name", "phone"];

const defaultActionFor = (match: PersonTableMatch): PersonTableAction => {
  if (match.mustKeepDefault && match.blankableColumns.length > 0) return "blank";
  return "delete";
};

const formatCell = (value: unknown): string => {
  const personCopy = copy.project.information.personData;
  if (value === null || value === undefined || value === "") return personCopy.emptyCell;
  if (typeof value === "boolean") {
    return value ? personCopy.booleanTrue : personCopy.booleanFalse;
  }
  return String(value);
};

const triggerJsonDownload = (filename: string, contentJson: string): void => {
  const blob = new Blob([contentJson], { type: "application/json; charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
  } finally {
    URL.revokeObjectURL(url);
  }
};

// Audited per-person lookup, JSON export, and transactional delete/blank panel (#268).
export function PersonDataPanel({
  project,
  onDataChanged,
}: {
  readonly project: Project;
  readonly onDataChanged?: () => Promise<void> | void;
}) {
  const trpc = useTRPC();
  const idPrefix = useId();
  const personCopy = copy.project.information.personData;

  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<PersonSearchKind>("any");
  const [activeSearch, setActiveSearch] = useState<{
    readonly query: string;
    readonly kind: PersonSearchKind;
  } | null>(null);
  const [result, setResult] = useState<PersonSearchResult | null>(null);
  const [actionsByTable, setActionsByTable] = useState<Readonly<Record<string, PersonTableAction>>>(
    {}
  );
  const [validationError, setValidationError] = useState<string | null>(null);
  const [downloadReady, setDownloadReady] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [removeSummary, setRemoveSummary] = useState<string | null>(null);

  const searchMutation = useMutation(trpc.projects.searchPersonData.mutationOptions());
  const exportMutation = useMutation(trpc.projects.exportPersonData.mutationOptions());
  const deleteMutation = useMutation(trpc.projects.deletePersonData.mutationOptions());

  const handleSearch = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      setValidationError(personCopy.emptyQueryError);
      return;
    }
    setValidationError(null);
    setDownloadReady(false);
    setConfirmingRemove(false);
    setRemoveSummary(null);
    try {
      const found = await searchMutation.mutateAsync({
        id: project.id,
        query: trimmed,
        kind,
      });
      const initialActions: Record<string, PersonTableAction> = {};
      for (const match of found.matches) {
        initialActions[match.tableName] = defaultActionFor(match);
      }
      setActiveSearch({ query: trimmed, kind });
      setResult(found);
      setActionsByTable(initialActions);
    } catch {
      // Handled via searchMutation.error.
    }
  };

  const handleDownload = async () => {
    if (!activeSearch) return;
    setDownloadReady(false);
    try {
      const exported = await exportMutation.mutateAsync({
        id: project.id,
        query: activeSearch.query,
        kind: activeSearch.kind,
      });
      triggerJsonDownload(exported.filename, exported.contentJson);
      setDownloadReady(true);
    } catch {
      // Handled via exportMutation.error.
    }
  };

  const actionableMatches = (result?.matches ?? []).filter(
    (match) => match.primaryKeyColumn !== null && match.rows.length > 0
  );

  const selectionPlan = actionableMatches.map((match) => ({
    tableName: match.tableName,
    keys: match.rows.map((row) => row.key),
    action: actionsByTable[match.tableName] ?? defaultActionFor(match),
  }));

  const plannedDeleteCount = selectionPlan
    .filter((item) => item.action === "delete")
    .reduce((sum, item) => sum + item.keys.length, 0);
  const plannedBlankCount = selectionPlan
    .filter((item) => item.action === "blank")
    .reduce((sum, item) => sum + item.keys.length, 0);

  const handleConfirmRemove = async () => {
    if (selectionPlan.length === 0) return;
    try {
      const deleted = await deleteMutation.mutateAsync({
        id: project.id,
        selections: selectionPlan,
      });
      setConfirmingRemove(false);
      setRemoveSummary(personCopy.removeSuccess(deleted.deletedCount, deleted.blankedCount));
      setResult(null);
      setActiveSearch(null);
      setActionsByTable({});
      if (onDataChanged) {
        await onDataChanged();
      }
    } catch {
      // Handled via deleteMutation.error.
    }
  };

  const headingId = `${idPrefix}-person-heading`;
  const queryId = `${idPrefix}-person-query`;
  const kindId = `${idPrefix}-person-kind`;
  const confirmHeadingId = `${idPrefix}-confirm-heading`;

  const mutationError = searchMutation.error ?? exportMutation.error ?? deleteMutation.error;
  const busy = searchMutation.isPending || exportMutation.isPending || deleteMutation.isPending;

  return (
    <section aria-labelledby={headingId} className={stepStyles.step}>
      <h2 id={headingId}>{personCopy.title}</h2>
      <p className={stepStyles.muted}>{personCopy.intro}</p>

      <form className={styles.searchForm} onSubmit={(event) => void handleSearch(event)} noValidate>
        <div className={styles.searchFields}>
          <div className={styles.field}>
            <label htmlFor={queryId}>{personCopy.queryLabel}</label>
            <input
              id={queryId}
              type="search"
              value={query}
              placeholder={personCopy.queryPlaceholder}
              disabled={busy}
              onChange={(event) => {
                setQuery(event.target.value);
                if (validationError) setValidationError(null);
              }}
            />
          </div>

          <div className={styles.field}>
            <label htmlFor={kindId}>{personCopy.kindLabel}</label>
            <select
              id={kindId}
              className={styles.select}
              value={kind}
              disabled={busy}
              onChange={(event) => setKind(event.target.value as PersonSearchKind)}
            >
              {SEARCH_KINDS.map((option) => (
                <option key={option} value={option}>
                  {personCopy.kinds[option]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className={stepStyles.actions}>
          <button type="submit" data-variant="primary" disabled={busy}>
            {personCopy.searchButton}
          </button>
          {searchMutation.isPending && (
            <span role="status" className={styles.status}>
              <Working>{personCopy.searching}</Working>
            </span>
          )}
        </div>
      </form>

      {validationError && (
        <p role="alert" className={stepStyles.fieldError}>
          {validationError}
        </p>
      )}
      <ErrorNote error={mutationError} />

      {removeSummary && (
        <p role="status" className={styles.successBanner}>
          {removeSummary}
        </p>
      )}

      {result && (
        <div className={styles.results}>
          {result.unsearchableTables.length > 0 && (
            <p role="status" className={styles.warningBanner}>
              {personCopy.unsearchableWarning(
                result.unsearchableTables.map((table) => table.tableLabel)
              )}
            </p>
          )}

          {result.totalMatches === 0 ? (
            <p className={stepStyles.muted}>{personCopy.noMatches}</p>
          ) : (
            <>
              <p className={styles.summary}>
                {personCopy.matchesSummary(result.totalMatches, result.matches.length)}
              </p>

              <ul className={styles.matchList}>
                {result.matches.map((match) => {
                  const actionSelectId = `${idPrefix}-action-${match.tableName}`;
                  const selectedAction = actionsByTable[match.tableName] ?? defaultActionFor(match);
                  const canBlank = match.blankableColumns.length > 0;
                  return (
                    <li key={match.tableName} className={styles.matchCard}>
                      <div className={styles.matchHeader}>
                        <div className={styles.matchTitleRow}>
                          <h3 className={styles.tableTitle}>{match.tableLabel}</h3>
                          {match.mustKeepDefault && (
                            <span className={styles.badge}>{personCopy.mustKeepBadge}</span>
                          )}
                        </div>
                        <span className={styles.rowCount}>
                          {personCopy.tableRowCount(match.rows.length)}
                        </span>
                      </div>

                      {match.mustKeepReason && (
                        <p className={styles.reason}>{match.mustKeepReason}</p>
                      )}

                      {match.primaryKeyColumn === null ? (
                        <p className={styles.reason}>{personCopy.actionCannotDelete}</p>
                      ) : (
                        <div className={styles.actionControl}>
                          <label htmlFor={actionSelectId}>
                            {personCopy.actionLabel(match.tableLabel)}
                          </label>
                          <select
                            id={actionSelectId}
                            className={styles.select}
                            value={selectedAction}
                            disabled={busy}
                            onChange={(event) =>
                              setActionsByTable((prev) => ({
                                ...prev,
                                [match.tableName]: event.target.value as PersonTableAction,
                              }))
                            }
                          >
                            <option value="blank" disabled={!canBlank}>
                              {canBlank ? personCopy.actionBlank : personCopy.actionCannotBlank}
                            </option>
                            <option value="delete">{personCopy.actionDelete}</option>
                          </select>
                        </div>
                      )}

                      <div className={styles.tableScroll}>
                        <table className={styles.table}>
                          <caption className={styles.srOnly}>
                            {personCopy.tableCaption(match.tableLabel)}
                          </caption>
                          <thead>
                            <tr>
                              {match.columns.map((column) => (
                                <th key={column.name} scope="col">
                                  {column.label}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {match.rows.map((row) => (
                              <tr key={row.key}>
                                {match.columns.map((column) => (
                                  <td key={column.name}>{formatCell(row.values[column.name])}</td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </li>
                  );
                })}
              </ul>

              <div className={stepStyles.actions}>
                <button
                  type="button"
                  disabled={busy || !activeSearch}
                  onClick={() => void handleDownload()}
                >
                  {personCopy.downloadButton}
                </button>
                {actionableMatches.length > 0 && (
                  <button
                    type="button"
                    data-variant="danger"
                    disabled={busy}
                    aria-expanded={confirmingRemove}
                    onClick={() => setConfirmingRemove((open) => !open)}
                  >
                    {personCopy.removeButton}
                  </button>
                )}
                <span role="status" className={styles.status}>
                  {exportMutation.isPending ? (
                    <Working>{personCopy.downloading}</Working>
                  ) : downloadReady ? (
                    personCopy.downloadReady
                  ) : (
                    ""
                  )}
                </span>
              </div>

              {confirmingRemove && selectionPlan.length > 0 && (
                <div role="region" aria-labelledby={confirmHeadingId} className={styles.confirmBox}>
                  <h3 id={confirmHeadingId} className={styles.confirmTitle}>
                    {personCopy.confirmTitle}
                  </h3>
                  <p>{personCopy.confirmSummary(plannedDeleteCount, plannedBlankCount)}</p>
                  <p>{personCopy.confirmBackupNote}</p>
                  <div className={stepStyles.actions}>
                    <button
                      type="button"
                      data-variant="danger"
                      disabled={deleteMutation.isPending}
                      onClick={() => void handleConfirmRemove()}
                    >
                      {deleteMutation.isPending ? personCopy.removing : personCopy.confirmProceed}
                    </button>
                    <button
                      type="button"
                      className={stepStyles.mark}
                      disabled={deleteMutation.isPending}
                      onClick={() => setConfirmingRemove(false)}
                    >
                      {personCopy.cancelRemove}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
