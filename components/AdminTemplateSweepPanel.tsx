import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";

import { copy } from "../data/copy";
import { useTRPC } from "../trpc";
import { pathTo } from "../utils/routes";
import { AdminTable } from "./AdminTable";
import { ErrorNote } from "./ErrorNote";
import { Link } from "./Link";
import { useSession } from "./SessionProvider";

import styles from "./AdminTemplateSweepPanel.module.css";

const shortSha = (sha: string): string => sha.slice(0, 7);

// Admin overview of built apps behind schmeide/template, with a single "Upgrade all" sweep action
// (#206). Hidden when the latest template SHA is unknown or every built app is up to date.
export function AdminTemplateSweepPanel() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { session } = useSession();
  const headingId = useId();
  const query = useQuery(trpc.admin.templates.behind.queryOptions());
  const upgradeAll = useMutation(
    trpc.admin.templates.upgradeAll.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.admin.pathKey() });
      },
    })
  );

  if (query.isError) return <ErrorNote error={query.error} />;
  if (!query.data?.latestTemplateSha || query.data.behind.length === 0) return null;

  const { latestTemplateSha, behind } = query.data;
  const eligibleCount = behind.filter(
    (project) => project.pendingTemplateBuildId === null && project.tenantState === "active"
  ).length;
  const disabled = eligibleCount === 0 || upgradeAll.isPending || Boolean(session.buildsOff);

  return (
    <section aria-labelledby={headingId} className={styles.panel}>
      <div className={styles.header}>
        <div>
          <h2 id={headingId}>{copy.hosting.templates.title}</h2>
          <p className={styles.summary}>
            {copy.hosting.templates.summary(behind.length, shortSha(latestTemplateSha))}
          </p>
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            data-variant="primary"
            disabled={disabled}
            onClick={() => upgradeAll.mutate()}
          >
            {upgradeAll.isPending
              ? copy.hosting.templates.upgrading
              : copy.hosting.templates.upgradeAll}
          </button>
        </div>
      </div>
      {upgradeAll.data && (
        <p aria-live="polite" className={styles.feedback}>
          {copy.hosting.templates.queuedResult(upgradeAll.data.queued, upgradeAll.data.skipped)}
        </p>
      )}
      <ErrorNote error={upgradeAll.error} />
      <AdminTable caption={copy.hosting.templates.caption} columns={copy.hosting.templates.columns}>
        {behind.map((project) => (
          <tr key={project.id}>
            <td>{project.name}</td>
            <td>
              <Link to={pathTo("adminBusiness", { id: project.tenantId })}>
                {project.tenantName || project.tenantId}
              </Link>
            </td>
            <td>{copy.status[project.status].label}</td>
            <td>
              {project.templateSha ? (
                <code className={styles.sha}>{shortSha(project.templateSha)}</code>
              ) : (
                <span className={styles.muted}>{copy.hosting.templates.unknownSha}</span>
              )}
            </td>
            <td>
              {project.pendingTemplateBuildId !== null ? (
                <span className={styles.badge}>{copy.hosting.templates.pending}</span>
              ) : project.tenantState === "suspended" ? (
                <span className={styles.muted}>{copy.hosting.templates.suspended}</span>
              ) : (
                !project.lastFailedTemplateError && (
                  <span className={styles.muted}>{copy.hosting.templates.ready}</span>
                )
              )}
              {project.lastFailedTemplateError && (
                <span className={styles.failed}>
                  {copy.hosting.templates.lastFailed(project.lastFailedTemplateError)}
                </span>
              )}
            </td>
          </tr>
        ))}
      </AdminTable>
    </section>
  );
}
