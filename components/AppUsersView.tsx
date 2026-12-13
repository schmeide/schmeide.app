import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";

import { copy } from "../data/copy";
import { useTRPC, useTRPCClient, type Project } from "../trpc";
import { appName } from "../utils/appName";
import {
  APP_USERS_PERIODS,
  DEFAULT_APP_USERS_PERIOD,
  dateRangeForDays,
  formatDeltaText,
  peoplePageUrl,
  summarizeAppUsers,
  type AppUsersPeriod,
  type DailyVisitsPoint,
  type MetricDelta,
  type PeopleSeriesPoint,
} from "../utils/appUsers";
import { ErrorNote } from "./ErrorNote";

import styles from "./AppUsersView.module.css";
import stepStyles from "./Step.module.css";

const UPDATED_FORMAT = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
});

const NUMBER_FORMAT = new Intl.NumberFormat("en-US");

const CHART_WIDTH = 640;
const CHART_HEIGHT = 220;
const PAD_LEFT = 44;
const PAD_RIGHT = 16;
const PAD_TOP = 16;
const PAD_BOTTOM = 34;
const PLOT_WIDTH = CHART_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_HEIGHT = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;

const shouldShowAxisLabel = (index: number, total: number, maxLabels: number): boolean => {
  if (total <= maxLabels) return true;
  if (index === 0 || index === total - 1) return true;
  const step = Math.ceil((total - 1) / (maxLabels - 1));
  return index % step === 0 && total - 1 - index >= Math.floor(step / 2);
};

function PeopleBarChart({
  series,
  period,
}: {
  readonly series: readonly PeopleSeriesPoint[];
  readonly period: AppUsersPeriod;
}) {
  const copyOf = copy.project.users.people;
  const maxValue = Math.max(1, ...series.flatMap((point) => [point.active, point.signUps]));
  const gridTicks = [0, Math.round(maxValue / 2), maxValue];
  const slotWidth = PLOT_WIDTH / series.length;
  const groupWidth = Math.min(40, slotWidth * 0.68);
  const barGap = Math.min(4, groupWidth * 0.14);
  const barWidth = Math.max(4, (groupWidth - barGap) / 2);

  return (
    <figure className={styles.figure}>
      <figcaption className={styles.chartCaption}>
        <span>{copyOf.chartTitle(period)}</span>
        <span className={styles.legend} aria-hidden="true">
          <span className={styles.legendItem}>
            <span className={styles.swatchActive} />
            {copyOf.legendActive}
          </span>
          <span className={styles.legendItem}>
            <span className={styles.swatchSignedUp} />
            {copyOf.legendSignedUp}
          </span>
        </span>
      </figcaption>

      <svg
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        className={styles.chartSvg}
        aria-hidden="true"
        focusable="false"
      >
        {gridTicks.map((tick) => {
          const y = PAD_TOP + PLOT_HEIGHT - (tick / maxValue) * PLOT_HEIGHT;
          return (
            <g key={tick}>
              <line
                x1={PAD_LEFT}
                y1={y}
                x2={CHART_WIDTH - PAD_RIGHT}
                y2={y}
                className={styles.gridLine}
              />
              <text x={PAD_LEFT - 8} y={y + 4} textAnchor="end" className={styles.axisText}>
                {NUMBER_FORMAT.format(tick)}
              </text>
            </g>
          );
        })}

        {series.map((point, index) => {
          const centerX = PAD_LEFT + slotWidth * index + slotWidth / 2;
          const groupStart = centerX - groupWidth / 2;
          const activeHeight = (point.active / maxValue) * PLOT_HEIGHT;
          const signUpHeight = (point.signUps / maxValue) * PLOT_HEIGHT;
          return (
            <g key={point.key}>
              <rect
                x={groupStart}
                y={PAD_TOP + PLOT_HEIGHT - activeHeight}
                width={barWidth}
                height={Math.max(0, activeHeight)}
                rx={3}
                className={styles.barActive}
              />
              <rect
                x={groupStart + barWidth + barGap}
                y={PAD_TOP + PLOT_HEIGHT - signUpHeight}
                width={barWidth}
                height={Math.max(0, signUpHeight)}
                rx={3}
                className={styles.barSignedUp}
              />
              {shouldShowAxisLabel(index, series.length, 6) && (
                <text
                  x={centerX}
                  y={CHART_HEIGHT - 10}
                  textAnchor="middle"
                  className={styles.axisText}
                >
                  {point.shortLabel}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      <div className={styles.tableScroll}>
        <table className={styles.table}>
          <caption className={styles.srOnly}>{copyOf.chartCaption}</caption>
          <thead>
            <tr>
              <th scope="col">{copyOf.tablePeriodColumn(period)}</th>
              <th scope="col">{copyOf.tableColumns[0]}</th>
              <th scope="col">{copyOf.tableColumns[1]}</th>
            </tr>
          </thead>
          <tbody>
            {series.map((point) => (
              <tr key={point.key}>
                <th scope="row">{point.label}</th>
                <td className={styles.number}>{NUMBER_FORMAT.format(point.signUps)}</td>
                <td className={styles.number}>{NUMBER_FORMAT.format(point.active)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

function VisitsBarChart({
  daily,
  period,
}: {
  readonly daily: readonly DailyVisitsPoint[];
  readonly period: AppUsersPeriod;
}) {
  const copyOf = copy.project.users.visits;
  const maxValue = Math.max(1, ...daily.map((point) => point.total));
  const gridTicks = [0, Math.round(maxValue / 2), maxValue];
  const slotWidth = PLOT_WIDTH / daily.length;
  const barWidth = Math.max(3, Math.min(30, slotWidth * 0.65));

  return (
    <figure className={styles.figure}>
      <figcaption className={styles.chartCaption}>
        <span>{copyOf.chartTitle(period)}</span>
      </figcaption>

      <svg
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        className={styles.chartSvg}
        aria-hidden="true"
        focusable="false"
      >
        {gridTicks.map((tick) => {
          const y = PAD_TOP + PLOT_HEIGHT - (tick / maxValue) * PLOT_HEIGHT;
          return (
            <g key={tick}>
              <line
                x1={PAD_LEFT}
                y1={y}
                x2={CHART_WIDTH - PAD_RIGHT}
                y2={y}
                className={styles.gridLine}
              />
              <text x={PAD_LEFT - 8} y={y + 4} textAnchor="end" className={styles.axisText}>
                {NUMBER_FORMAT.format(tick)}
              </text>
            </g>
          );
        })}

        {daily.map((point, index) => {
          const centerX = PAD_LEFT + slotWidth * index + slotWidth / 2;
          const height = (point.total / maxValue) * PLOT_HEIGHT;
          return (
            <g key={point.day}>
              <rect
                x={centerX - barWidth / 2}
                y={PAD_TOP + PLOT_HEIGHT - height}
                width={barWidth}
                height={Math.max(0, height)}
                rx={3}
                className={styles.barActive}
              />
              {shouldShowAxisLabel(index, daily.length, 6) && (
                <text
                  x={centerX}
                  y={CHART_HEIGHT - 10}
                  textAnchor="middle"
                  className={styles.axisText}
                >
                  {point.shortLabel}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      <div className={styles.tableScroll}>
        <table className={styles.table}>
          <caption className={styles.srOnly}>{copyOf.chartCaption}</caption>
          <thead>
            <tr>
              {copyOf.tableColumns.map((column) => (
                <th key={column} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {daily.map((point) => (
              <tr key={point.day}>
                <th scope="row">{point.label}</th>
                <td className={styles.number}>{NUMBER_FORMAT.format(point.total)}</td>
                <td className={styles.number}>{NUMBER_FORMAT.format(point.mobile)}</td>
                <td className={styles.number}>{NUMBER_FORMAT.format(point.desktop)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

function MetricTile({
  label,
  periodLabel,
  delta,
  period,
  hint,
}: {
  readonly label: string;
  readonly periodLabel: string;
  readonly delta: MetricDelta;
  readonly period: AppUsersPeriod;
  readonly hint?: string;
}) {
  return (
    <div className={styles.tile}>
      <dt>{label}</dt>
      <dd className={styles.tileValue}>{NUMBER_FORMAT.format(delta.current)}</dd>
      <dd className={styles.tileMeta}>{periodLabel}</dd>
      <dd className={styles.tileDelta} data-direction={delta.direction}>
        {formatDeltaText(delta, period)}
      </dd>
      {hint && <dd className={styles.tileHint}>{hint}</dd>}
    </div>
  );
}

type Props = {
  readonly project: Project;
  // Optional clock override for deterministic unit/component tests.
  readonly today?: Date;
};

export function AppUsersView({ project, today }: Props) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const idPrefix = useId();
  const [period, setPeriod] = useState<AppUsersPeriod>(DEFAULT_APP_USERS_PERIOD);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<Error | null>(null);

  const windowRange = useMemo(() => dateRangeForDays(period, today), [period, today]);
  const queryInput = useMemo(
    () => ({ id: project.id, from: windowRange.from, to: windowRange.to }),
    [project.id, windowRange.from, windowRange.to]
  );

  const statsQuery = useQuery(trpc.projects.stats.queryOptions(queryInput));
  const copyOf = copy.project.users;
  const name = appName(project);
  const peopleHref = peoplePageUrl(project.previewUrl);

  const handleRefresh = async () => {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const fresh = await client.projects.stats.query({
        ...queryInput,
        refresh: true,
      });
      queryClient.setQueryData(trpc.projects.stats.queryKey(queryInput), fresh);
    } catch (error) {
      setRefreshError(error instanceof Error ? error : new Error(String(error)));
    } finally {
      setRefreshing(false);
    }
  };

  if (statsQuery.isPending) {
    return <p>{copy.loading}</p>;
  }

  if (statsQuery.isError) {
    const titleId = `${idPrefix}-unavailable`;
    return (
      <section aria-labelledby={titleId} className={stepStyles.step}>
        <h2 id={titleId}>{copyOf.states.unavailableTitle}</h2>
        <ErrorNote error={statsQuery.error} />
        <div className={stepStyles.actions}>
          <button type="button" onClick={() => void statsQuery.refetch()}>
            {copyOf.retry}
          </button>
        </div>
      </section>
    );
  }

  const data = statsQuery.data;

  if (data.status === "unsupported") {
    const titleId = `${idPrefix}-unsupported`;
    return (
      <section aria-labelledby={titleId} className={stepStyles.step}>
        <h2 id={titleId}>{copyOf.states.unsupportedTitle}</h2>
        <p className={stepStyles.muted}>{data.message ?? copyOf.states.unsupportedFallback}</p>
      </section>
    );
  }

  if (data.status === "unavailable") {
    const titleId = `${idPrefix}-unavailable`;
    return (
      <section aria-labelledby={titleId} className={stepStyles.step}>
        <h2 id={titleId}>{copyOf.states.unavailableTitle}</h2>
        <p className={stepStyles.muted}>{data.message ?? copyOf.states.unavailableFallback}</p>
        <ErrorNote error={refreshError} />
        <div className={stepStyles.actions}>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => (data.canRefresh ? void handleRefresh() : void statsQuery.refetch())}
          >
            {refreshing ? copyOf.refreshing : copyOf.retry}
          </button>
        </div>
      </section>
    );
  }

  const summary = summarizeAppUsers(name, data.days, windowRange);
  const updatedLabel = data.lastRefreshedAt
    ? copyOf.lastUpdated(UPDATED_FORMAT.format(data.lastRefreshedAt))
    : copyOf.notUpdatedYet;

  const controlsBar = (
    <div className={styles.controls}>
      <div role="group" aria-label={copyOf.periodLabel} className={styles.periods}>
        {APP_USERS_PERIODS.map((daysOption) => (
          <button
            key={daysOption}
            type="button"
            className={styles.periodButton}
            data-variant={period === daysOption ? "primary" : undefined}
            aria-pressed={period === daysOption}
            onClick={() => setPeriod(daysOption)}
          >
            {copyOf.periods[daysOption]}
          </button>
        ))}
      </div>

      <div className={styles.refreshArea}>
        <button
          type="button"
          disabled={!data.canRefresh || refreshing}
          onClick={() => void handleRefresh()}
        >
          {refreshing ? copyOf.refreshing : copyOf.refresh}
        </button>
        <div className={styles.refreshMeta} role="status">
          <span>{updatedLabel}</span>
          {!data.canRefresh && <span>{copyOf.refreshLimit}</span>}
        </div>
      </div>
    </div>
  );

  if (data.status === "no_data" || summary.viewState === "no_data") {
    const titleId = `${idPrefix}-nodata`;
    return (
      <div className={styles.root}>
        {controlsBar}
        <ErrorNote error={refreshError} />
        <section aria-labelledby={titleId} className={stepStyles.step}>
          <h2 id={titleId}>{copyOf.states.noDataTitle}</h2>
          <p className={stepStyles.muted}>{copyOf.states.noDataBody}</p>
        </section>
      </div>
    );
  }

  const headlineId = `${idPrefix}-headline`;
  const peopleId = `${idPrefix}-people`;
  const eventsId = `${idPrefix}-events`;
  const funnelId = `${idPrefix}-funnel`;
  const cohortsId = `${idPrefix}-cohorts`;
  const visitsId = `${idPrefix}-visits`;
  const seePeopleId = `${idPrefix}-see-people`;
  const periodShort = copyOf.periodShort(period);

  return (
    <div className={styles.root}>
      {controlsBar}
      <ErrorNote error={refreshError} />

      {summary.viewState === "visits_only" && (
        <p role="status" className={styles.notice}>
          {copyOf.states.visitsOnlyBanner}
        </p>
      )}

      <section aria-labelledby={headlineId} className={styles.headlineCard}>
        <h2 id={headlineId} className={styles.srOnly}>
          {copyOf.headline.heading}
        </h2>
        <p className={styles.headline}>{summary.headline}</p>
        <p className={styles.periodCaption}>
          {periodShort} · {copyOf.comparedWith(period)}
        </p>
      </section>

      {summary.people && (
        <section aria-labelledby={peopleId} className={stepStyles.step}>
          <h2 id={peopleId}>{copyOf.people.title}</h2>
          <dl className={styles.tiles}>
            <MetricTile
              label={copyOf.people.total}
              periodLabel={copyOf.people.totalPeriod}
              delta={summary.people.total}
              period={period}
            />
            <MetricTile
              label={copyOf.people.signedUp}
              periodLabel={periodShort}
              delta={summary.people.signedUp}
              period={period}
            />
            <MetricTile
              label={copyOf.people.active}
              periodLabel={periodShort}
              delta={summary.people.active}
              period={period}
            />
            <MetricTile
              label={copyOf.people.returning}
              periodLabel={periodShort}
              delta={summary.people.returning}
              period={period}
              hint={copyOf.people.returningHint}
            />
          </dl>

          {summary.people.series.length > 0 && (
            <PeopleBarChart series={summary.people.series} period={period} />
          )}
        </section>
      )}

      {(summary.hasAccounts || summary.events.length > 0) && (
        <section aria-labelledby={eventsId} className={stepStyles.step}>
          <h2 id={eventsId}>{copyOf.events.title}</h2>
          <p className={styles.sectionPeriod}>
            {periodShort} · {copyOf.comparedWith(period)}
          </p>
          {summary.events.length === 0 ? (
            <p className={stepStyles.muted}>{copyOf.events.empty}</p>
          ) : (
            <div className={styles.tableScroll}>
              <table className={styles.table}>
                <caption className={styles.srOnly}>{copyOf.events.caption}</caption>
                <thead>
                  <tr>
                    {copyOf.events.columns.map((column) => (
                      <th key={column} scope="col">
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {summary.events.map((event) => (
                    <tr key={event.key}>
                      <th scope="row">{event.label}</th>
                      <td className={styles.number}>{NUMBER_FORMAT.format(event.current)}</td>
                      <td className={styles.deltaCell} data-direction={event.direction}>
                        {formatDeltaText(event, period)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {(summary.hasAccounts || summary.funnel.length > 0) && (
        <section aria-labelledby={funnelId} className={stepStyles.step}>
          <h2 id={funnelId}>{copyOf.funnel.title}</h2>
          <p className={styles.sectionPeriod}>{periodShort}</p>
          {summary.funnel.length === 0 ? (
            <p className={stepStyles.muted}>{copyOf.funnel.empty}</p>
          ) : (
            <ol className={styles.funnelList}>
              {summary.funnel.map((step) => (
                <li key={step.label} className={styles.funnelItem}>
                  <div className={styles.funnelRow}>
                    <span className={styles.funnelLabel}>{step.label}</span>
                    <span className={styles.funnelCount}>{NUMBER_FORMAT.format(step.count)}</span>
                  </div>
                  <div className={styles.barTrack} aria-hidden="true">
                    <div
                      className={styles.barFill}
                      style={{ width: `${Math.round(step.shareOfFirst * 100)}%` }}
                    />
                  </div>
                  {step.dropOffNote && <p className={styles.funnelNote}>{step.dropOffNote}</p>}
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      {summary.hasAccounts && (
        <section aria-labelledby={cohortsId} className={stepStyles.step}>
          <h2 id={cohortsId}>{copyOf.cohorts.title}</h2>
          {summary.cohorts.length === 0 ? (
            <p className={stepStyles.muted}>{copyOf.cohorts.empty}</p>
          ) : (
            <>
              <ul className={styles.cohortSentences}>
                {summary.cohorts.map((cohort) => (
                  <li key={cohort.week}>{cohort.sentence}</li>
                ))}
              </ul>
              <div className={styles.tableScroll}>
                <table className={styles.table}>
                  <caption className={styles.srOnly}>{copyOf.cohorts.caption}</caption>
                  <thead>
                    <tr>
                      {copyOf.cohorts.columns.map((column) => (
                        <th key={column} scope="col">
                          {column}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {summary.cohorts.map((cohort) => (
                      <tr key={cohort.week}>
                        <th scope="row">{cohort.weekLabel}</th>
                        <td className={styles.number}>{NUMBER_FORMAT.format(cohort.joined)}</td>
                        <td className={styles.number}>{cohort.shareText}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}

      <section aria-labelledby={visitsId} className={stepStyles.step}>
        <h2 id={visitsId}>{copyOf.visits.title}</h2>
        <dl className={styles.tiles}>
          <MetricTile
            label={copyOf.visits.totalLabel}
            periodLabel={periodShort}
            delta={summary.visits.total}
            period={period}
          />
          <div className={styles.tile}>
            <dt>{copyOf.visits.devicesTitle}</dt>
            {summary.visits.deviceTotal === 0 ? (
              <dd className={styles.tileMeta}>{copyOf.visits.noDevices}</dd>
            ) : (
              <dd className={styles.deviceSplit}>
                <div className={styles.splitBar} aria-hidden="true">
                  <div
                    className={styles.splitPhones}
                    style={{ width: `${Math.round(summary.visits.mobileRatio * 100)}%` }}
                  />
                  <div
                    className={styles.splitComputers}
                    style={{ width: `${Math.round(summary.visits.desktopRatio * 100)}%` }}
                  />
                </div>
                <dl className={styles.deviceRows}>
                  <div>
                    <dt>
                      <span className={styles.swatchActive} aria-hidden="true" />
                      {copyOf.visits.phones}
                    </dt>
                    <dd className={styles.number}>{summary.visits.mobileLabel}</dd>
                  </div>
                  <div>
                    <dt>
                      <span className={styles.swatchComputers} aria-hidden="true" />
                      {copyOf.visits.computers}
                    </dt>
                    <dd className={styles.number}>{summary.visits.desktopLabel}</dd>
                  </div>
                </dl>
              </dd>
            )}
          </div>
        </dl>

        {summary.visits.daily.length === 0 ? (
          <p className={stepStyles.muted}>{copyOf.visits.empty}</p>
        ) : (
          <VisitsBarChart daily={summary.visits.daily} period={period} />
        )}
      </section>

      {summary.hasAccounts && (
        <section aria-labelledby={seePeopleId} className={stepStyles.step}>
          <h2 id={seePeopleId}>{copyOf.seePeople.title}</h2>
          <p className={stepStyles.muted}>{copyOf.seePeople.note}</p>
          {peopleHref ? (
            <p className={styles.peopleLinkWrap}>
              <a
                href={peopleHref}
                target="_blank"
                rel="noopener noreferrer"
                className={styles.peopleLink}
              >
                {copyOf.seePeople.link}{" "}
                <span className={styles.linkHint}>{copy.project.opensInNewTab}</span>
              </a>
            </p>
          ) : (
            <p className={stepStyles.muted}>{copyOf.seePeople.noLinkNote}</p>
          )}
        </section>
      )}
    </div>
  );
}
