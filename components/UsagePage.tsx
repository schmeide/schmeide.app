import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";

import { copy } from "../data/copy";
import {
  useTRPC,
  type BuildUsageSummary,
  type ProjectUsageSummary,
  type TenantUsageSummary,
} from "../trpc";
import { pathTo } from "../utils/routes";
import {
  allowancePercent,
  formatCost,
  formatDollarInput,
  formatMonthLabel,
  isNearMonthlyLimit,
  parseDollarInput,
} from "../utils/usage";
import { ActionError } from "./ActionError";
import { requestText } from "./BuildStep";
import { ErrorNote } from "./ErrorNote";
import { Link } from "./Link";

import styles from "./UsagePage.module.css";

const WHEN = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

function buildCostLabel(build: BuildUsageSummary): {
  readonly label: string;
  readonly notCharged: boolean;
} {
  if (build.status === "running") {
    return {
      label: copy.usagePage.runningCost(formatCost(build.runningCostUsd)),
      notCharged: false,
    };
  }
  if (build.charged === false) {
    return { label: copy.usagePage.notCharged, notCharged: true };
  }
  return { label: formatCost(build.chargedUsd ?? 0), notCharged: false };
}

function ProjectUsageCard({ project }: { readonly project: ProjectUsageSummary }) {
  const headingId = `usage-app-${project.projectId}`;
  const hostingDisplay = project.live
    ? formatCost(project.hostingUsd)
    : copy.usagePage.appNotLive(formatCost(project.hostingUsd));

  return (
    <article className={styles.appCard} aria-labelledby={headingId}>
      <div className={styles.appHeader}>
        <h3 id={headingId}>
          <Link to={pathTo("project", { id: project.projectId })}>{project.name}</Link>
        </h3>
        <dl className={styles.appTotals}>
          <div>
            <dt>{copy.usagePage.appHosting}</dt>
            <dd>{hostingDisplay}</dd>
          </div>
          <div>
            <dt>{copy.usagePage.appBuilding}</dt>
            <dd>{formatCost(project.buildingUsd)}</dd>
          </div>
        </dl>
      </div>
      {project.builds.length === 0 ? (
        <p className={styles.smallNote}>{copy.usagePage.noBuildsThisPeriod}</p>
      ) : (
        <ol className={styles.buildList} aria-label={copy.usagePage.changesForApp(project.name)}>
          {project.builds.map((build) => {
            const whenDate = build.finishedAt ?? build.startedAt;
            const cost = buildCostLabel(build);
            return (
              <li key={build.buildId} className={styles.buildItem}>
                <div className={styles.buildMain}>
                  <p className={styles.buildRequest}>
                    {build.kind === "initial"
                      ? copy.project.history.firstBuild
                      : requestText(build)}
                  </p>
                  <p className={styles.buildMeta}>
                    <strong className={styles.buildStatus} data-status={build.status}>
                      {copy.project.buildStatus[build.status]}
                    </strong>
                    <time dateTime={whenDate.toISOString()}>{WHEN.format(whenDate)}</time>
                  </p>
                </div>
                <p className={styles.buildCost} data-not-charged={cost.notCharged || undefined}>
                  {cost.label}
                </p>
              </li>
            );
          })}
        </ol>
      )}
    </article>
  );
}

function SpendingLimitsForm({
  monthlyLimitUsd,
  confirmAboveUsd,
  isOwner,
}: {
  readonly monthlyLimitUsd: number | null;
  readonly confirmAboveUsd: number | null;
  readonly isOwner: boolean;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const id = useId();
  const [monthlyInput, setMonthlyInput] = useState(() => formatDollarInput(monthlyLimitUsd));
  const [confirmInput, setConfirmInput] = useState(() => formatDollarInput(confirmAboveUsd));
  const [monthlyError, setMonthlyError] = useState(false);
  const [confirmError, setConfirmError] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const save = useMutation(
    trpc.usage.setLimits.mutationOptions({
      onSuccess: () => {
        setSavedNotice(true);
        return queryClient.invalidateQueries({ queryKey: trpc.usage.pathKey() });
      },
    })
  );

  const copyOf = copy.usagePage.limits;

  if (!isOwner) {
    return (
      <section aria-labelledby="usage-limits" className={styles.card}>
        <h2 id="usage-limits">{copyOf.title}</h2>
        <p className={styles.muted}>{copyOf.ownerOnly}</p>
        <dl className={styles.facts}>
          <dt>{copyOf.monthlyLabel}</dt>
          <dd>{monthlyLimitUsd !== null ? formatCost(monthlyLimitUsd) : copyOf.none}</dd>
          <dt>{copyOf.confirmLabel}</dt>
          <dd>{confirmAboveUsd !== null ? formatCost(confirmAboveUsd) : copyOf.none}</dd>
        </dl>
      </section>
    );
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsedMonthly = parseDollarInput(monthlyInput);
    const parsedConfirm = parseDollarInput(confirmInput);
    setMonthlyError(!parsedMonthly.ok);
    setConfirmError(!parsedConfirm.ok);
    if (!parsedMonthly.ok || !parsedConfirm.ok) {
      setSavedNotice(false);
      return;
    }
    setSavedNotice(false);
    save.mutate({
      monthlyLimitUsd: parsedMonthly.value,
      confirmAboveUsd: parsedConfirm.value,
    });
  };

  const monthlyId = `${id}-monthly`;
  const monthlyHintId = `${id}-monthly-hint`;
  const monthlyErrorId = `${id}-monthly-error`;
  const confirmId = `${id}-confirm`;
  const confirmHintId = `${id}-confirm-hint`;
  const confirmErrorId = `${id}-confirm-error`;

  return (
    <section aria-labelledby="usage-limits" className={styles.card}>
      <h2 id="usage-limits">{copyOf.title}</h2>
      <form onSubmit={onSubmit} noValidate className={styles.form}>
        <div className={styles.field}>
          <label htmlFor={monthlyId}>{copyOf.monthlyLabel}</label>
          <input
            id={monthlyId}
            name="monthlyLimitUsd"
            type="text"
            inputMode="decimal"
            value={monthlyInput}
            placeholder={copyOf.noLimitPlaceholder}
            aria-invalid={monthlyError || undefined}
            aria-describedby={monthlyError ? `${monthlyHintId} ${monthlyErrorId}` : monthlyHintId}
            onChange={(event) => {
              setMonthlyInput(event.target.value);
              setMonthlyError(false);
              setSavedNotice(false);
            }}
          />
          <p id={monthlyHintId} className={styles.hint}>
            {copyOf.monthlyHint}
          </p>
          {monthlyError && (
            <p id={monthlyErrorId} className={styles.fieldError}>
              {copyOf.invalidAmount}
            </p>
          )}
        </div>

        <div className={styles.field}>
          <label htmlFor={confirmId}>{copyOf.confirmLabel}</label>
          <input
            id={confirmId}
            name="confirmAboveUsd"
            type="text"
            inputMode="decimal"
            value={confirmInput}
            placeholder={copyOf.noLimitPlaceholder}
            aria-invalid={confirmError || undefined}
            aria-describedby={confirmError ? `${confirmHintId} ${confirmErrorId}` : confirmHintId}
            onChange={(event) => {
              setConfirmInput(event.target.value);
              setConfirmError(false);
              setSavedNotice(false);
            }}
          />
          <p id={confirmHintId} className={styles.hint}>
            {copyOf.confirmHint}
          </p>
          {confirmError && (
            <p id={confirmErrorId} className={styles.fieldError}>
              {copyOf.invalidAmount}
            </p>
          )}
        </div>

        <div className={styles.actions}>
          <button type="submit" data-variant="primary" disabled={save.isPending}>
            {save.isPending ? copyOf.saving : copyOf.save}
          </button>
          <span role="status">{savedNotice ? copyOf.saved : ""}</span>
        </div>
      </form>
      <ActionError error={save.error} />
    </section>
  );
}

function statusBannerFor(
  data: TenantUsageSummary,
  isCurrentMonth: boolean
): { readonly tone: "danger" | "warning" | "info"; readonly text: string } | null {
  if (isCurrentMonth && data.atLimit && data.monthlyLimitUsd !== null) {
    return {
      tone: "danger",
      text: copy.usagePage.banners.atLimit(formatCost(data.monthlyLimitUsd)),
    };
  }
  if (
    isCurrentMonth &&
    data.monthlyLimitUsd !== null &&
    isNearMonthlyLimit(data.buildingUsedUsd, data.monthlyLimitUsd, data.atLimit)
  ) {
    return {
      tone: "warning",
      text: copy.usagePage.banners.nearLimit(
        formatCost(data.buildingUsedUsd),
        formatCost(data.monthlyLimitUsd),
        formatCost(data.limitRemainingUsd ?? 0)
      ),
    };
  }
  if (data.overAllowanceUsd > 0) {
    return {
      tone: "info",
      text: copy.usagePage.banners.overAllowance(
        formatCost(data.overAllowanceUsd),
        formatCost(data.allowanceUsd)
      ),
    };
  }
  return null;
}

export function UsagePage() {
  const trpc = useTRPC();
  const monthFieldId = useId();
  const [selectedMonth, setSelectedMonth] = useState<string | undefined>(undefined);
  const summary = useQuery(trpc.usage.summary.queryOptions({ month: selectedMonth }));
  const business = useQuery(trpc.business.get.queryOptions());
  const data = summary.data;

  const isCurrentMonth = data ? data.month === data.availableMonths[0] : true;
  const banner = data ? statusBannerFor(data, isCurrentMonth) : null;
  const allowanceText = data
    ? data.overAllowanceUsd > 0
      ? copy.usagePage.allowanceOver(
          formatCost(data.buildingUsedUsd),
          formatCost(data.allowanceUsd),
          formatCost(data.overAllowanceUsd)
        )
      : copy.usagePage.allowanceUsed(
          formatCost(data.buildingUsedUsd),
          formatCost(data.allowanceUsd),
          formatCost(data.allowanceRemainingUsd)
        )
    : "";
  const pct = data ? allowancePercent(data.buildingUsedUsd, data.allowanceUsd) : 0;
  const barState = data
    ? isCurrentMonth && data.atLimit
      ? "danger"
      : data.overAllowanceUsd > 0 ||
          (isCurrentMonth &&
            isNearMonthlyLimit(data.buildingUsedUsd, data.monthlyLimitUsd, data.atLimit))
        ? "warning"
        : "normal"
    : "normal";

  return (
    <>
      <header className={styles.header}>
        <div>
          <h1>{copy.routes.usage}</h1>
          <p className={styles.intro}>{copy.usagePage.intro}</p>
        </div>
        {data && (
          <div className={styles.periodControl}>
            <label htmlFor={monthFieldId}>{copy.usagePage.monthLabel}</label>
            <select
              id={monthFieldId}
              className={styles.select}
              value={selectedMonth ?? data.month}
              onChange={(event) => setSelectedMonth(event.target.value)}
            >
              {data.availableMonths.map((month) => (
                <option key={month} value={month}>
                  {formatMonthLabel(month)}
                </option>
              ))}
            </select>
          </div>
        )}
      </header>

      <ErrorNote error={summary.error ?? business.error} />
      {summary.isPending && <p>{copy.loading}</p>}

      {data && (
        <>
          <section aria-labelledby="usage-period" className={styles.card}>
            <h2 id="usage-period">{copy.usagePage.periodTitle(formatMonthLabel(data.month))}</h2>
            {banner && (
              <p role="status" className={styles.banner} data-tone={banner.tone}>
                {banner.text}
              </p>
            )}
            <div className={styles.allowance}>
              <p className={styles.allowanceHeading}>{copy.usagePage.allowanceLabel}</p>
              <div
                role="progressbar"
                aria-label={copy.usagePage.allowanceLabel}
                aria-valuenow={
                  Math.round(Math.min(data.buildingUsedUsd, data.allowanceUsd) * 100) / 100
                }
                aria-valuemin={0}
                aria-valuemax={data.allowanceUsd}
                aria-valuetext={allowanceText}
                className={styles.bar}
                data-state={barState}
              >
                <div className={styles.barFill} style={{ width: `${pct}%` }} />
              </div>
              <p className={styles.allowanceFigures}>{allowanceText}</p>
              {data.monthlyLimitUsd !== null && (
                <p className={styles.limitLine}>
                  {data.atLimit
                    ? copy.usagePage.limitReachedSummary(formatCost(data.monthlyLimitUsd))
                    : copy.usagePage.limitSummary(
                        formatCost(data.monthlyLimitUsd),
                        formatCost(data.limitRemainingUsd ?? 0)
                      )}
                </p>
              )}
            </div>

            <dl className={styles.tiles}>
              <div>
                <dt>{copy.usagePage.totals.building}</dt>
                <dd>{formatCost(data.buildingUsedUsd)}</dd>
              </div>
              <div>
                <dt>{copy.usagePage.totals.hosting}</dt>
                <dd>{formatCost(data.hostingTotalUsd)}</dd>
              </div>
              <div>
                <dt>{copy.usagePage.totals.extra}</dt>
                <dd>{formatCost(data.totalUsd)}</dd>
                <dd className={styles.tileNote}>{copy.usagePage.totals.extraNote}</dd>
              </div>
            </dl>
            <p className={styles.smallNote}>{copy.usagePage.timezoneNote}</p>
          </section>

          <section aria-labelledby="usage-apps" className={styles.card}>
            <h2 id="usage-apps">{copy.usagePage.byAppTitle}</h2>
            {data.byProject.length === 0 ? (
              <p className={styles.muted}>{copy.usagePage.empty}</p>
            ) : (
              <div className={styles.apps}>
                {data.byProject.map((project) => (
                  <ProjectUsageCard key={project.projectId} project={project} />
                ))}
              </div>
            )}
          </section>

          {business.data && (
            <SpendingLimitsForm
              key={business.data.id}
              monthlyLimitUsd={data.monthlyLimitUsd}
              confirmAboveUsd={data.confirmAboveUsd}
              isOwner={business.data.role === "owner"}
            />
          )}
        </>
      )}
    </>
  );
}
