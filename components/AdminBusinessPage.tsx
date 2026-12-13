import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";

import { copy } from "../data/copy";
import { useTRPC, useTRPCClient, type AdminModerationItem } from "../trpc";
import {
  describeFigure,
  formatBytes,
  formatCount,
  formatPercent,
  sumResources,
} from "../utils/resources";
import { NO_USAGE } from "../utils/usage";
import { AdminActionForm } from "./AdminActionForm";
import { AdminTable } from "./AdminTable";
import { ErrorNote } from "./ErrorNote";
import { useSession } from "./SessionProvider";
import { UsageSummary } from "./UsageSummary";
import { ViewAsDisclosure } from "./ViewAsDisclosure";

import errorStyles from "./ErrorNote.module.css";
import modStyles from "./AdminBusinessPage.module.css";
import styles from "./AdminTable.module.css";

const day = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

type ReportReason = keyof typeof copy.moderation.reasons;

function TakeOfflineForm({
  projectId,
  reportId,
  defaultExplanation,
}: {
  readonly projectId: number;
  readonly reportId?: number;
  readonly defaultExplanation?: string;
}) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const fieldId = useId();
  const [reason, setReason] = useState<ReportReason>("harmful");
  const [explanation, setExplanation] = useState(defaultExplanation ?? "");
  const [missing, setMissing] = useState(false);

  const mutation = useMutation({
    mutationFn: (input: { readonly reason: ReportReason; readonly explanation: string }) =>
      client.admin.moderation.takeOffline.mutate({
        projectId,
        reportId,
        reason: input.reason,
        explanation: input.explanation,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.admin.pathKey() }),
  });

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = explanation.trim();
    if (!trimmed) {
      setMissing(true);
      return;
    }
    setMissing(false);
    mutation.mutate({ reason, explanation: trimmed });
  };

  const text = copy.moderation.admin;
  return (
    <form onSubmit={onSubmit} noValidate className={modStyles.moderationForm}>
      <p className={modStyles.moderationHint}>{text.takeOfflineHint}</p>
      <label htmlFor={`${fieldId}-reason`}>{text.reasonLabel}</label>
      <select
        id={`${fieldId}-reason`}
        className={modStyles.moderationSelect}
        value={reason}
        disabled={mutation.isPending}
        onChange={(event) => setReason(event.target.value as ReportReason)}
      >
        {(Object.entries(copy.moderation.reasons) as readonly [ReportReason, string][]).map(
          ([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          )
        )}
      </select>
      <label htmlFor={`${fieldId}-explanation`}>{text.explanationLabel}</label>
      <textarea
        id={`${fieldId}-explanation`}
        rows={3}
        maxLength={4000}
        value={explanation}
        disabled={mutation.isPending}
        aria-invalid={missing || undefined}
        aria-describedby={missing ? `${fieldId}-error` : undefined}
        onChange={(event) => {
          setExplanation(event.target.value);
          setMissing(false);
        }}
      />
      {missing && (
        <p id={`${fieldId}-error`} role="alert" className={errorStyles.error}>
          {text.explanationMissing}
        </p>
      )}
      <button type="submit" data-variant="danger" disabled={mutation.isPending}>
        {mutation.isPending ? text.working : text.takeOfflineAction}
      </button>
      <ErrorNote error={mutation.error} />
      {mutation.isSuccess && <output className={modStyles.done}>{text.done}</output>}
    </form>
  );
}

function ModerationOutcomeForm({
  hint,
  action,
  run,
}: {
  readonly hint: string;
  readonly action: string;
  readonly run: (outcome: string) => Promise<unknown>;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const fieldId = useId();
  const [outcome, setOutcome] = useState("");
  const [missing, setMissing] = useState(false);

  const mutation = useMutation({
    mutationFn: run,
    onSuccess: () => {
      setOutcome("");
      return queryClient.invalidateQueries({ queryKey: trpc.admin.pathKey() });
    },
  });

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = outcome.trim();
    if (!trimmed) {
      setMissing(true);
      return;
    }
    setMissing(false);
    mutation.mutate(trimmed);
  };

  const text = copy.moderation.admin;
  return (
    <form onSubmit={onSubmit} noValidate className={modStyles.moderationForm}>
      <p className={modStyles.moderationHint}>{hint}</p>
      <label htmlFor={`${fieldId}-outcome`}>{text.outcomeLabel}</label>
      <textarea
        id={`${fieldId}-outcome`}
        rows={3}
        maxLength={4000}
        value={outcome}
        disabled={mutation.isPending}
        aria-invalid={missing || undefined}
        aria-describedby={missing ? `${fieldId}-error` : undefined}
        onChange={(event) => {
          setOutcome(event.target.value);
          setMissing(false);
        }}
      />
      {missing && (
        <p id={`${fieldId}-error`} role="alert" className={errorStyles.error}>
          {text.outcomeMissing}
        </p>
      )}
      <button type="submit" data-variant="primary" disabled={mutation.isPending}>
        {mutation.isPending ? text.working : action}
      </button>
      <ErrorNote error={mutation.error} />
      {mutation.isSuccess && <output className={modStyles.done}>{text.done}</output>}
    </form>
  );
}

// One business: its state, who is in it, and what it has made. It is suspended or restored from the
// header. A member's row offers viewing the app as them (a customer only) and removing them, each
// with a reason.
export function AdminBusinessPage({ id }: { readonly id: number }) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const { session } = useSession();
  const query = useQuery(trpc.admin.businesses.get.queryOptions({ id }));
  const ids = query.data?.projects.map((project) => project.id).slice(0, 100) ?? [];
  const resources = useQuery(
    trpc.admin.projects.resources.queryOptions({ ids }, { enabled: ids.length > 0 })
  );
  // Over all time; the usage page narrows to a period.
  const usage = useQuery(trpc.admin.usage.summary.queryOptions({ tenantId: id }));
  const moderationList = useQuery(trpc.admin.moderation.list.queryOptions({ tenantId: id }));

  if (!query.data)
    return (
      <>
        <h1>{copy.routes.adminBusiness}</h1>
        <ErrorNote error={query.error} />
        {query.isPending && <p>{copy.loading}</p>}
      </>
    );

  const { business, members, projects } = query.data;
  const lifecycleExemption = query.data.lifecycleExemption ?? null;
  const suspended = business.state === "suspended";
  const carried = new URLSearchParams(window.location.search);
  const carriedReason = carried.get("reason") ?? undefined;
  const carriedAction = carried.get("action");
  const carriedEmail = carried.get("email");
  const carriedProject = Number(carried.get("project")) || null;
  const carriedReportId = Number(carried.get("reportId")) || undefined;
  const takedownByProject = new Map<number, AdminModerationItem>();
  for (const item of moderationList.data ?? []) {
    if (!takedownByProject.has(item.projectId)) {
      takedownByProject.set(item.projectId, item);
    }
  }
  // Over more than the hundred apps read at once, the sums are unknown rather than short.
  const totals =
    projects.length === 0 || resources.data
      ? sumResources(resources.data ?? [], projects.length)
      : resources.isError
        ? sumResources([], projects.length)
        : undefined;
  const tiles = [
    [copy.resources.containers, describeFigure(totals?.containers, formatCount)],
    [copy.resources.memory, describeFigure(totals?.memoryBytes, formatBytes)],
    [copy.resources.cpu, describeFigure(totals?.cpuPercent, formatPercent)],
    [copy.resources.workspace, describeFigure(totals?.workspaceBytes, formatBytes)],
  ] as const;
  return (
    <>
      <header>
        <h1>{business.name || business.slug}</h1>
        <dl className={styles.facts}>
          <div>
            <dt>{copy.business.slug}</dt>
            <dd>{business.slug}</dd>
          </div>
          <div>
            <dt>{copy.business.created}</dt>
            <dd>
              <time dateTime={business.createdAt.toISOString()}>
                {day.format(business.createdAt)}
              </time>
            </dd>
          </div>
          <div>
            <dt>{copy.business.state}</dt>
            <dd>
              {copy.business.states[business.state]}
              {business.stateReason && business.stateChangedAt && (
                <span className={styles.stacked}>
                  {copy.business.stateWhy(
                    business.stateReason,
                    day.format(business.stateChangedAt)
                  )}
                </span>
              )}
            </dd>
          </div>
          <div>
            <dt>{copy.business.lifecycle}</dt>
            <dd>
              {lifecycleExemption ? copy.business.lifecycleExempt : copy.business.lifecycleStandard}
              {lifecycleExemption && (
                <span className={styles.stacked}>
                  {copy.business.stateWhy(
                    lifecycleExemption.reason,
                    day.format(lifecycleExemption.createdAt)
                  )}
                </span>
              )}
            </dd>
          </div>
        </dl>
        {suspended ? (
          <details key="restore" className={styles.action}>
            <summary>{copy.business.restore}</summary>
            <AdminActionForm
              hint={copy.business.restoreHint}
              action={copy.business.restoreAction}
              defaultReason={carriedReason}
              run={({ reason }) =>
                client.admin.businesses.restore.mutate({ id, reason }).then(() => null)
              }
            />
          </details>
        ) : (
          <details
            key="suspend"
            className={styles.action}
            open={carriedAction === "suspend" || undefined}
          >
            <summary>{copy.business.suspend}</summary>
            <AdminActionForm
              hint={copy.business.suspendHint}
              action={copy.business.suspendAction}
              defaultReason={carriedReason}
              run={({ reason }) =>
                client.admin.businesses.suspend.mutate({ id, reason }).then(() => null)
              }
            />
          </details>
        )}
        {lifecycleExemption ? (
          <details key="unexempt" className={styles.action}>
            <summary>{copy.business.removeExemption}</summary>
            <AdminActionForm
              hint={copy.business.removeExemptionHint}
              action={copy.business.removeExemptionAction}
              run={({ reason }) =>
                client.admin.lifecycle.setExempt
                  .mutate({ tenantId: id, exempt: false, reason })
                  .then(() => null)
              }
            />
          </details>
        ) : (
          <details key="exempt" className={styles.action}>
            <summary>{copy.business.exemptBusiness}</summary>
            <AdminActionForm
              hint={copy.business.exemptBusinessHint}
              action={copy.business.exemptBusinessAction}
              run={({ reason }) =>
                client.admin.lifecycle.setExempt
                  .mutate({ tenantId: id, exempt: true, reason })
                  .then(() => null)
              }
            />
          </details>
        )}
      </header>

      <section aria-labelledby="business-members" className={styles.section}>
        <h2 id="business-members">{copy.business.membersTitle}</h2>
        {members.length === 0 ? (
          <p>{copy.business.noMembers}</p>
        ) : (
          <AdminTable caption={copy.business.membersTitle} columns={copy.business.memberColumns}>
            {members.map((member) => (
              <tr key={member.email}>
                <td>{member.name}</td>
                <td>{member.email}</td>
                <td>{copy.business.roles[member.role]}</td>
                <td>
                  <ViewAsDisclosure
                    name={member.name}
                    email={member.email}
                    admin={member.admin}
                    defaultReason={carriedReason}
                    open={carriedAction === "view" && carriedEmail === member.email}
                  />
                  <details>
                    <summary>{copy.business.removeMember(member.name)}</summary>
                    <AdminActionForm
                      hint={copy.business.removeMemberHint}
                      action={copy.business.removeMemberAction}
                      run={({ reason }) =>
                        client.admin.businesses.removeMember
                          .mutate({ id, email: member.email, reason })
                          .then(() => null)
                      }
                    />
                  </details>
                </td>
              </tr>
            ))}
          </AdminTable>
        )}
      </section>

      <section aria-labelledby="business-projects" className={styles.section}>
        <h2 id="business-projects">{copy.business.projectsTitle}</h2>
        {projects.length === 0 ? (
          <p>{copy.business.noProjects}</p>
        ) : (
          <AdminTable caption={copy.business.projectsTitle} columns={copy.business.projectColumns}>
            {projects.map((project) => {
              const takedown = takedownByProject.get(project.id);
              const takenOffline = project.status === "taken_offline";
              const isCarriedOffline = carriedAction === "offline" && carriedProject === project.id;
              const isCarriedAppeal = carriedAction === "appeal" && carriedProject === project.id;
              return (
                <tr key={project.id}>
                  <td>{project.name}</td>
                  <td>
                    <span>{copy.status[project.status].label}</span>
                    {takenOffline && takedown?.status === "appealed" && (
                      <span className={`${styles.stacked} ${modStyles.appealBadge}`}>
                        {copy.moderation.admin.appealBadge}
                      </span>
                    )}
                  </td>
                  <td>
                    <div className={modStyles.actionGroup}>
                      {!takenOffline ? (
                        <details open={isCarriedOffline || undefined}>
                          <summary>{copy.moderation.admin.takeOffline}</summary>
                          <TakeOfflineForm
                            projectId={project.id}
                            reportId={isCarriedOffline ? carriedReportId : undefined}
                            defaultExplanation={isCarriedOffline ? carriedReason : undefined}
                          />
                        </details>
                      ) : (
                        <>
                          {takedown?.appealText && (
                            <p className={modStyles.appealNote}>
                              <strong>{copy.moderation.admin.appealLabel}:</strong>{" "}
                              {takedown.appealText}
                            </p>
                          )}
                          <details open={isCarriedAppeal || undefined}>
                            <summary>{copy.moderation.admin.restore}</summary>
                            <ModerationOutcomeForm
                              hint={copy.moderation.admin.restoreHint}
                              action={copy.moderation.admin.restoreAction}
                              run={(outcome) =>
                                client.admin.moderation.restore.mutate({
                                  projectId: project.id,
                                  outcome,
                                })
                              }
                            />
                          </details>
                          {takedown?.status === "appealed" && (
                            <details>
                              <summary>{copy.moderation.admin.upholdAppeal}</summary>
                              <ModerationOutcomeForm
                                hint={copy.moderation.admin.upholdHint}
                                action={copy.moderation.admin.upholdAction}
                                run={(outcome) =>
                                  client.admin.moderation.upholdAppeal.mutate({
                                    projectId: project.id,
                                    outcome,
                                  })
                                }
                              />
                            </details>
                          )}
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </AdminTable>
        )}
      </section>

      <section aria-labelledby="business-resources" className={styles.section}>
        <h2 id="business-resources">{copy.resources.title}</h2>
        <p className={styles.note}>
          {session.buildsOff ? copy.resources.buildsOff : copy.resources.intro}
        </p>
        <dl className={styles.tiles}>
          {tiles.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <ErrorNote error={usage.error} />
      {usage.data && <UsageSummary usage={usage.data.businesses[0] ?? NO_USAGE} showTokens />}
    </>
  );
}
