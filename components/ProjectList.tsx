import { useQuery } from "@tanstack/react-query";
import { useId } from "react";

import { copy } from "../data/copy";
import { useTRPC, type ListedProject, type TenantSecurityNotice } from "../trpc";
import { appName } from "../utils/appName";
import {
  canOpenApp,
  displayAddress,
  formatAttentionItems,
  isCanceledBuild,
  monthlySpendTotalUsd,
  partitionProjects,
} from "../utils/dashboard";
import { pathTo } from "../utils/routes";
import { formatCost } from "../utils/usage";
import { ErrorNote } from "./ErrorNote";
import { Link } from "./Link";
import { StartPage } from "./StartPage";

import styles from "./ProjectList.module.css";

const WHEN = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

function SecurityNoticesBanner({
  notices,
  headingId,
}: {
  readonly notices: readonly TenantSecurityNotice[];
  readonly headingId: string;
}) {
  if (notices.length === 0) return null;
  return (
    <section aria-labelledby={headingId} className={styles.securityNotices}>
      <h2 id={headingId} className={styles.securityNoticesTitle}>
        {copy.list.securityNotices.title}
      </h2>
      <div className={styles.securityNoticeList}>
        {notices.map((notice) => (
          <article key={notice.id} className={styles.securityNoticeCard}>
            <div className={styles.securityNoticeHeader}>
              <h3 className={styles.securityNoticeHeading}>{notice.title}</h3>
              <time className={styles.when} dateTime={notice.notifiedAt.toISOString()}>
                {copy.list.securityNotices.notifiedOn(WHEN.format(notice.notifiedAt))}
              </time>
            </div>
            <dl className={styles.details}>
              <div className={styles.detailRow}>
                <dt>{copy.list.securityNotices.affectedAppsLabel}</dt>
                <dd>
                  <ul className={styles.affectedAppList}>
                    {notice.affectedApps.map((app, index) => (
                      <li key={`${notice.id}-${app.projectId ?? app.projectName}-${index}`}>
                        {app.projectId !== null ? (
                          <Link to={pathTo("project", { id: app.projectId })}>
                            {app.projectName}
                          </Link>
                        ) : (
                          <strong>{app.projectName}</strong>
                        )}
                        {app.keptData.length > 0 && (
                          <span className={styles.keptData}>
                            {` — ${copy.list.securityNotices.keptDataPrefix} ${app.keptData.join(", ")}`}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </dd>
              </div>
              <div className={styles.detailRow}>
                <dt>{copy.list.securityNotices.whatHappenedLabel}</dt>
                <dd>{notice.summary}</dd>
              </div>
              <div className={styles.detailRow}>
                <dt>{copy.list.securityNotices.dataAffectedLabel}</dt>
                <dd>{notice.dataAffected}</dd>
              </div>
              <div className={styles.detailRow}>
                <dt>{copy.list.securityNotices.actionsTakenLabel}</dt>
                <dd>{notice.actionsTaken}</dd>
              </div>
              <div className={styles.detailRow}>
                <dt>{copy.list.securityNotices.ownerGuidanceLabel}</dt>
                <dd>{notice.ownerGuidance}</dd>
              </div>
            </dl>
            <div className={styles.securityNoticeFooter}>
              <Link to={pathTo("help")} className={styles.secondaryAction}>
                {copy.list.securityNotices.getHelp}
              </Link>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function AppCard({ project }: { readonly project: ListedProject }) {
  const canceled = isCanceledBuild(project);
  const statusKey = canceled ? "canceled" : project.status;
  const statusLabel = canceled
    ? copy.project.buildStatus.canceled
    : copy.status[project.status].label;
  const lastChangeAt = project.lastChangeAt ?? null;
  const lastChangeText =
    project.lastChangeRequest ??
    (lastChangeAt ? copy.project.history.firstBuild : copy.list.noChangesYet);
  const monthCost = project.monthCostUsd ?? 0;
  const activeMovingOver =
    project.movingOver && !project.movingOver.dismissed && project.movingOver.status !== "all_done"
      ? project.movingOver
      : null;

  return (
    <article className={styles.card}>
      <div className={styles.cardHeader}>
        <h3 className={styles.cardTitle}>
          <Link to={pathTo("project", { id: project.id })} className={styles.name}>
            {appName(project)}
          </Link>
        </h3>
        <span className={styles.status} data-status={statusKey}>
          {statusLabel}
        </span>
      </div>

      <dl className={styles.details}>
        {project.previewUrl && (
          <div className={styles.detailRow}>
            <dt>{copy.list.addressLabel}</dt>
            <dd className={styles.address}>{displayAddress(project.previewUrl)}</dd>
          </div>
        )}
        {activeMovingOver && (
          <div className={styles.detailRow}>
            <dt>{copy.list.movingOverLabel}</dt>
            <dd className={styles.movingOver}>
              {copy.list.movingOverProgress(
                activeMovingOver.completedCount,
                activeMovingOver.totalCount
              )}
            </dd>
          </div>
        )}
        <div className={styles.detailRow}>
          <dt>{copy.list.lastChangeLabel}</dt>
          <dd className={styles.lastChange}>
            <span>{lastChangeText}</span>
            {lastChangeAt && (
              <time className={styles.when} dateTime={lastChangeAt.toISOString()}>
                {WHEN.format(lastChangeAt)}
              </time>
            )}
          </dd>
        </div>
        <div className={styles.detailRow}>
          <dt>{copy.list.monthCostLabel}</dt>
          <dd className={styles.cost}>{formatCost(monthCost)}</dd>
        </div>
      </dl>

      {canOpenApp(project) && (
        <div className={styles.cardActions}>
          <a
            href={project.previewUrl}
            target="_blank"
            rel="noreferrer"
            className={styles.secondaryAction}
          >
            {copy.list.openApp}
          </a>
        </div>
      )}
    </article>
  );
}

export function ProjectList() {
  const trpc = useTRPC();
  const securityNoticeHeadingId = useId();
  const attentionHeadingId = useId();
  const unbuiltHeadingId = useId();

  const list = useQuery(trpc.projects.list.queryOptions());
  const securityNotices = useQuery(trpc.projects.securityNotices.queryOptions());
  const hasProjects = (list.data?.length ?? 0) > 0;
  const usage = useQuery({
    ...trpc.usage.summary.queryOptions({}),
    enabled: hasProjects,
  });
  const needsAttention = useQuery({
    ...trpc.projects.needsAttention.queryOptions(),
    enabled: hasProjects,
  });

  const notices = securityNotices.data ?? [];
  if (list.data?.length === 0) {
    if (notices.length === 0) return <StartPage />;
    return (
      <div className={styles.dashboard}>
        <SecurityNoticesBanner notices={notices} headingId={securityNoticeHeadingId} />
        <StartPage />
      </div>
    );
  }

  const projects = list.data ?? [];
  const { built, unbuilt } = partitionProjects(projects);
  const attention = needsAttention.data ? formatAttentionItems(needsAttention.data) : [];
  const usageSummary = usage.data ?? null;

  return (
    <div className={styles.dashboard}>
      <header className={styles.header}>
        <h1>{copy.list.title}</h1>
        <Link to={pathTo("start")} data-variant="primary" className={styles.newApp}>
          {copy.list.newApp}
        </Link>
      </header>

      <SecurityNoticesBanner notices={notices} headingId={securityNoticeHeadingId} />

      <ErrorNote error={list.error} />
      {list.isPending && <p>{copy.loading}</p>}

      {list.data && (
        <>
          {usageSummary && (
            <div className={styles.monthSummary}>
              <div className={styles.monthSummaryMain}>
                <span className={styles.monthLabel}>{copy.list.monthTotal.label}</span>
                <strong className={styles.monthAmount}>
                  {formatCost(monthlySpendTotalUsd(usageSummary))}
                </strong>
                <span className={styles.monthBreakdown}>
                  {copy.list.monthTotal.breakdown(
                    formatCost(usageSummary.buildingUsedUsd),
                    formatCost(usageSummary.hostingTotalUsd)
                  )}
                </span>
              </div>
              <Link to={pathTo("usage")} className={styles.usageLink}>
                {copy.list.monthTotal.link}
              </Link>
            </div>
          )}

          {attention.length > 0 && (
            <section aria-labelledby={attentionHeadingId} className={styles.section}>
              <h2 id={attentionHeadingId}>{copy.list.attention.title}</h2>
              <ul className={styles.attentionList}>
                {attention.map((item) => (
                  <li key={item.id} className={styles.attentionItem} data-tone={item.tone}>
                    <div className={styles.attentionCopy}>
                      <p className={styles.attentionSummary}>{item.summary}</p>
                      <p className={styles.attentionInstruction}>{item.instruction}</p>
                    </div>
                    <Link to={item.to} className={styles.attentionAction}>
                      {item.actionLabel}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {built.length > 0 && (
            <section aria-label={copy.list.builtAppsLabel} className={styles.section}>
              <div className={styles.cards}>
                {built.map((project) => (
                  <AppCard key={project.id} project={project} />
                ))}
              </div>
            </section>
          )}

          {unbuilt.length > 0 && (
            <section aria-labelledby={unbuiltHeadingId} className={styles.section}>
              <h2 id={unbuiltHeadingId}>{copy.list.notBuiltTitle}</h2>
              <ul className={styles.unbuiltList}>
                {unbuilt.map((project) => (
                  <li key={project.id} className={styles.unbuiltItem}>
                    <div className={styles.unbuiltMeta}>
                      <Link to={pathTo("project", { id: project.id })} className={styles.name}>
                        {appName(project)}
                      </Link>
                      <span className={styles.status} data-status={project.status}>
                        {copy.status[project.status].label}
                      </span>
                    </div>
                    <Link
                      to={pathTo("project", { id: project.id })}
                      className={styles.secondaryAction}
                    >
                      {copy.list.continueApp}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
