import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { copy } from "../data/copy";
import { useTRPC, useTRPCClient, type OrphanKindConfig } from "../trpc";
import { AdminTable } from "./AdminTable";
import { ErrorNote } from "./ErrorNote";

import styles from "./AdminOrphansPage.module.css";

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function AdminOrphansPage() {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const [scanSummary, setScanSummary] = useState<string | null>(null);

  const list = useQuery(trpc.admin.orphans.list.queryOptions());

  const toggle = useMutation({
    mutationFn: (input: { readonly kind: OrphanKindConfig["kind"]; readonly enabled: boolean }) =>
      client.admin.orphans.setDeleteEnabled.mutate(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.admin.orphans.pathKey() }),
  });

  const scan = useMutation({
    mutationFn: () => client.admin.orphans.scan.mutate(),
    onSuccess: (result) => {
      setScanSummary(copy.orphans.scanDone(result.activeCount, result.deletedCount));
      return queryClient.invalidateQueries({ queryKey: trpc.admin.orphans.pathKey() });
    },
  });

  const data = list.data;
  const enabledByKind = new Map(
    (data?.config ?? []).map((entry) => [entry.kind, entry.deleteEnabled])
  );

  return (
    <>
      <header>
        <h1>{copy.routes.adminOrphans}</h1>
        <p className={styles.intro}>{copy.orphans.intro}</p>
        {data && (
          <p className={styles.policy}>{copy.orphans.policy(data.graceDays, data.minRuns)}</p>
        )}
      </header>

      <div className={styles.actions}>
        <button
          type="button"
          data-variant="primary"
          disabled={scan.isPending}
          onClick={() => scan.mutate()}
        >
          {scan.isPending ? copy.orphans.scanning : copy.orphans.scan}
        </button>
        {data && data.orphans.length > 0 && (
          <p className={styles.summary}>
            {copy.orphans.summary(data.orphans.length, usd.format(data.totalEstimatedMonthlyUsd))}
          </p>
        )}
        {scanSummary && (
          <p role="status" className={styles.scanResult}>
            {scanSummary}
          </p>
        )}
      </div>

      <ErrorNote error={list.error ?? toggle.error ?? scan.error} />
      {list.isPending && <p>{copy.loading}</p>}

      {data && (
        <>
          <section className={styles.controls} aria-labelledby="orphan-controls-heading">
            <h2 id="orphan-controls-heading">{copy.orphans.controlsTitle}</h2>
            <p className={styles.controlsHint}>{copy.orphans.controlsHint}</p>
            <ul className={styles.toggles}>
              {data.config.map((entry) => {
                const label = copy.orphans.kinds[entry.kind];
                return (
                  <li key={entry.kind} className={styles.toggleCard}>
                    <label className={styles.toggleLabel}>
                      <input
                        type="checkbox"
                        className={styles.checkbox}
                        checked={entry.deleteEnabled}
                        disabled={toggle.isPending}
                        onChange={(event) =>
                          toggle.mutate({ kind: entry.kind, enabled: event.target.checked })
                        }
                      />
                      <span>{label}</span>
                    </label>
                    <span
                      className={
                        entry.deleteEnabled ? `${styles.badge} ${styles.badgeOn}` : styles.badge
                      }
                    >
                      {entry.deleteEnabled ? copy.orphans.toggleOn : copy.orphans.toggleOff}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>

          {data.orphans.length === 0 ? (
            <p>{copy.orphans.empty}</p>
          ) : (
            <AdminTable caption={copy.orphans.caption} columns={copy.orphans.columns}>
              {data.orphans.map((orphan) => {
                const enabled = enabledByKind.get(orphan.kind) ?? false;
                const status = orphan.eligibleForDeletion
                  ? copy.orphans.statusEligible
                  : enabled
                    ? copy.orphans.statusGrace
                    : copy.orphans.statusReportOnly;
                return (
                  <tr key={orphan.id}>
                    <td>{copy.orphans.kinds[orphan.kind]}</td>
                    <td>
                      <code className={styles.code}>{orphan.identifier}</code>
                    </td>
                    <td>{copy.orphans.age(orphan.ageDays)}</td>
                    <td className={styles.number}>{orphan.seenCount}</td>
                    <td className={styles.number}>{usd.format(orphan.estimatedMonthlyUsd)}</td>
                    <td>{status}</td>
                  </tr>
                );
              })}
            </AdminTable>
          )}
        </>
      )}
    </>
  );
}
