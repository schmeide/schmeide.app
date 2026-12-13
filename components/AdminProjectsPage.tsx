import { useInfiniteQuery, useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";

import { copy } from "../data/copy";
import { useTRPC, useTRPCClient, type ProjectTier } from "../trpc";
import {
  describeFigure,
  formatBytes,
  formatCount,
  formatPercent,
  UNKNOWN_FIGURES,
  type Figures,
} from "../utils/resources";
import { pathTo } from "../utils/routes";
import { AdminSearch } from "./AdminSearch";
import { AdminTable } from "./AdminTable";
import { AdminTemplateSweepPanel } from "./AdminTemplateSweepPanel";
import { ErrorNote } from "./ErrorNote";
import { Link } from "./Link";
import { useSession } from "./SessionProvider";

import pageStyles from "./AdminProjectsPage.module.css";
import styles from "./AdminTable.module.css";
import errorStyles from "./ErrorNote.module.css";

const day = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

const TIER_OPTIONS: readonly ProjectTier[] = ["build", "guardrails", "cant_build", "needs_review"];

function ChangeTierForm({
  projectId,
  currentTier,
  defaultReason,
}: {
  readonly projectId: number;
  readonly currentTier: ProjectTier;
  readonly defaultReason?: string;
}) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const fieldId = useId();
  const [tier, setTier] = useState<ProjectTier>(currentTier);
  const [reason, setReason] = useState(defaultReason ?? "");
  const [missing, setMissing] = useState(false);

  const mutation = useMutation({
    mutationFn: (input: { readonly tier: ProjectTier; readonly reason: string }) =>
      client.admin.projects.setTier.mutate({
        projectId,
        tier: input.tier,
        reason: input.reason,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.admin.pathKey() }),
  });

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = reason.trim();
    if (!trimmed) {
      setMissing(true);
      return;
    }
    setMissing(false);
    mutation.mutate({ tier, reason: trimmed });
  };

  const text = copy.hosting.tier;
  return (
    <form onSubmit={onSubmit} noValidate className={pageStyles.tierForm}>
      <label htmlFor={`${fieldId}-tier`}>{text.selectLabel}</label>
      <select
        id={`${fieldId}-tier`}
        className={pageStyles.tierSelect}
        value={tier}
        disabled={mutation.isPending}
        onChange={(event) => setTier(event.target.value as ProjectTier)}
      >
        {TIER_OPTIONS.map((option) => (
          <option key={option} value={option}>
            {text.labels[option]}
          </option>
        ))}
      </select>
      <label htmlFor={`${fieldId}-reason`}>{text.reasonLabel}</label>
      <input
        id={`${fieldId}-reason`}
        value={reason}
        maxLength={500}
        disabled={mutation.isPending}
        aria-invalid={missing || undefined}
        aria-describedby={missing ? `${fieldId}-error` : undefined}
        onChange={(event) => {
          setReason(event.target.value);
          setMissing(false);
        }}
      />
      {missing && (
        <p id={`${fieldId}-error`} role="alert" className={errorStyles.error}>
          {text.reasonMissing}
        </p>
      )}
      <button type="submit" data-variant="primary" disabled={mutation.isPending}>
        {mutation.isPending ? text.working : text.action}
      </button>
      <ErrorNote error={mutation.error} />
      {mutation.isSuccess && <output className={pageStyles.done}>{text.done}</output>}
    </form>
  );
}

// Every hosted project across businesses. The rows come first; what each takes up is a second,
// slower read that fills in its columns when it answers.
export function AdminProjectsPage() {
  const trpc = useTRPC();
  const [search, setSearch] = useState("");
  const { session } = useSession();
  const carried = new URLSearchParams(window.location.search);
  const carriedProject = Number(carried.get("project")) || null;
  const carriedReason = carried.get("reason") ?? undefined;
  const list = useInfiniteQuery(
    trpc.admin.projects.list.infiniteQueryOptions(
      { search: search || undefined },
      { getNextPageParam: (page) => page.nextCursor }
    )
  );
  const pages = list.data?.pages ?? [];
  const entries = pages.flatMap((page) => page.entries);
  const lastBuilds = entries.flatMap(({ lastBuild }) => (lastBuild ? [lastBuild] : []));
  const warned = lastBuilds.filter((build) => build.warned).length;
  // One read per page, so showing more never reads the earlier pages again.
  const resources = useQueries({
    queries: pages.map((page) =>
      trpc.admin.projects.resources.queryOptions(
        { ids: page.entries.map(({ id }) => id) },
        { enabled: page.entries.length > 0 }
      )
    ),
  });
  // Empty while being read; a read that failed is unknown, as a figure the server could not read.
  const figuresById = new Map<number, Partial<Figures>>(
    pages.flatMap((page, index) =>
      page.entries.map(({ id }) => [
        id,
        resources[index]?.isError
          ? UNKNOWN_FIGURES
          : (resources[index]?.data?.find((figures) => figures.id === id) ?? {}),
      ])
    )
  );

  return (
    <>
      <header>
        <h1>{copy.routes.adminProjects}</h1>
        <p className={styles.intro}>{copy.hosting.intro}</p>
        {session.buildsOff && <p className={styles.intro}>{copy.resources.buildsOff}</p>}
      </header>
      <AdminTemplateSweepPanel />
      <AdminSearch hint={copy.hosting.searchHint} onSearch={setSearch} />
      <ErrorNote error={list.error} />
      {list.isPending && <p>{copy.loading}</p>}
      {list.isSuccess && entries.length === 0 && <p>{copy.hosting.empty}</p>}
      {lastBuilds.length > 0 && (
        <p className={styles.intro}>
          {copy.hosting.withoutDesignSkills(warned, lastBuilds.length)}
        </p>
      )}
      {entries.length > 0 && (
        <AdminTable caption={copy.hosting.caption} columns={copy.hosting.columns}>
          {entries.map((project) => {
            const figures = figuresById.get(project.id) ?? {};
            const isCarried = carriedProject === project.id;
            return (
              <tr key={project.id}>
                <td>{project.name}</td>
                <td>
                  <Link to={pathTo("adminBusiness", { id: project.business.id })}>
                    {project.business.name || project.business.id}
                  </Link>
                </td>
                <td>{copy.status[project.status].label}</td>
                <td>
                  <div className={pageStyles.tierCell}>
                    <span>{copy.hosting.tier.labels[project.tier]}</span>
                    <details className={pageStyles.tierDetails} open={isCarried || undefined}>
                      <summary>{copy.hosting.tier.change}</summary>
                      <ChangeTierForm
                        projectId={project.id}
                        currentTier={project.tier}
                        defaultReason={isCarried ? carriedReason : undefined}
                      />
                    </details>
                  </div>
                </td>
                <td>{copy.hosting.ports(project.webPort, project.stagingWebPort)}</td>
                <td>
                  {project.lastBuild ? (
                    <>
                      <span className={styles.stacked}>
                        {copy.project.buildStatus[project.lastBuild.status]}
                      </span>
                      <time dateTime={project.lastBuild.startedAt.toISOString()}>
                        {day.format(project.lastBuild.startedAt)}
                      </time>
                      {project.lastBuild.warned ? (
                        <span className={styles.stacked}>{copy.hosting.noDesignSkills}</span>
                      ) : (
                        project.lastBuild.skills.length > 0 && (
                          <span className={styles.stacked}>
                            {copy.hosting.skills(project.lastBuild.skills)}
                          </span>
                        )
                      )}
                    </>
                  ) : (
                    copy.hosting.neverBuilt
                  )}
                </td>
                <td className={styles.number}>{describeFigure(figures.containers, formatCount)}</td>
                <td className={styles.number}>
                  {describeFigure(figures.memoryBytes, formatBytes)}
                </td>
                <td className={styles.number}>
                  {describeFigure(figures.cpuPercent, formatPercent)}
                </td>
                <td className={styles.number}>
                  {describeFigure(figures.workspaceBytes, formatBytes)}
                </td>
              </tr>
            );
          })}
        </AdminTable>
      )}
      {list.hasNextPage && (
        <button
          type="button"
          className={styles.more}
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          {list.isFetchingNextPage ? copy.loading : copy.adminSearch.more}
        </button>
      )}
    </>
  );
}
