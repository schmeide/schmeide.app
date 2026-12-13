import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId } from "react";

import { copy } from "../data/copy";
import {
  useRefreshProjects,
  useTRPC,
  type Build,
  type BuiltChange,
  type LeftOutVersion,
  type Project,
  type ProjectLifecycle,
  type TimeTotals,
  type Usage,
} from "../trpc";
import { appName } from "../utils/appName";
import { pathTo } from "../utils/routes";
import { AccessStep } from "./AccessStep";
import { AddressStep } from "./AddressStep";
import { AppInformationView } from "./AppInformationView";
import { AppUsersView } from "./AppUsersView";
import { ConfirmationsStep } from "./ConfirmationsStep";
import { CopiesStep } from "./CopiesStep";
import { canDelete, DeleteProject } from "./DeleteProject";
import { Designer } from "./Designer";
import { ErrorNote } from "./ErrorNote";
import { Link } from "./Link";
import { LookStep } from "./LookStep";
import { MovingOverChecklist, MovingOverRestore } from "./MovingOverChecklist";
import { NameStep } from "./NameStep";
import { OfflineStep } from "./OfflineStep";
import { SiteStep } from "./SiteStep";
import { TakedownNotice } from "./TakedownNotice";
import { TemplateUpdateStep } from "./TemplateUpdateStep";
import { Versions } from "./Versions";
import { Working } from "./Working";

import stepStyles from "./Step.module.css";
import styles from "./ProjectWorkspace.module.css";

export type ProjectView =
  "overview" | "changes" | "versions" | "users" | "information" | "settings";

const lifecycleDate = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});

type Props = {
  readonly view: ProjectView;
  readonly project: Project;
  readonly latestBuild: Build | null;
  readonly latestBuildBy: string | null;
  readonly latestBuildCostUsd: number | null;
  readonly queued: readonly Build[];
  readonly unreleased: number;
  readonly changes: readonly BuiltChange[];
  readonly hasIcon: boolean;
  readonly usage: Usage;
  readonly time: TimeTotals;
  // The version numbers of what is live and what is being worked on.
  readonly liveVersion: number | null;
  readonly workingVersion: number | null;
  readonly leftOut: readonly LeftOutVersion[];
  readonly templateUpdateAvailable?: boolean;
  readonly lifecycle?: ProjectLifecycle | null;
  readonly request: string;
  readonly onRequestChange: (request: string) => void;
  readonly onStop: () => void;
};

// The home of an app that has been live: the designer and its settings, each with at most one
// primary button.
export function ProjectWorkspace({
  view,
  project,
  latestBuild,
  latestBuildBy,
  latestBuildCostUsd,
  queued,
  unreleased,
  changes,
  hasIcon,
  usage,
  time,
  liveVersion,
  workingVersion,
  leftOut,
  templateUpdateAvailable = false,
  lifecycle = null,
  request,
  onRequestChange,
  onStop,
}: Props) {
  const trpc = useTRPC();
  const refresh = useRefreshProjects();
  const openLockHeadingId = useId();
  const lifecycleHeadingId = useId();
  const accessQuery = useQuery(trpc.projects.access.queryOptions({ id: project.id }));
  const bringBack = useMutation(
    trpc.projects.start.mutationOptions({ onSettled: () => refresh() })
  );
  const openNeedsLockOnPromote = Boolean(accessQuery.data?.openNeedsLockOnPromote);
  const designerView = view === "overview" || view === "changes" ? view : null;
  const takenOffline = project.status === "taken_offline";
  const offlineReason =
    !takenOffline && project.status === "stopped" ? (lifecycle?.offlineReason ?? null) : null;
  const offlineSinceLabel = lifecycle?.offlineSince
    ? lifecycleDate.format(lifecycle.offlineSince)
    : null;
  // A finished build changes the versions, so the views that list them start again.
  const latestKey = latestBuild && `${latestBuild.id} ${latestBuild.status}`;

  // Scroll to a settings anchor (#access, #address, #copies) when navigated from the moving-over checklist.
  useEffect(() => {
    if (view !== "settings") return;
    const hash = window.location.hash.slice(1);
    if (!hash) return;
    document.getElementById(hash)?.scrollIntoView?.();
  }, [view]);

  return (
    <>
      <nav aria-label={copy.project.views.label} className={styles.views}>
        <ul>
          <li>
            <Link
              to={pathTo("project", { id: project.id })}
              aria-current={view === "overview" ? "page" : view === "changes" ? "true" : undefined}
            >
              {copy.project.views.designer}
            </Link>
          </li>
          <li>
            <Link
              to={pathTo("projectVersions", { id: project.id })}
              aria-current={view === "versions" ? "page" : undefined}
            >
              {copy.project.views.versions}
            </Link>
          </li>
          <li>
            <Link
              to={pathTo("projectUsers", { id: project.id })}
              aria-current={view === "users" ? "page" : undefined}
            >
              {copy.project.views.users}
            </Link>
          </li>
          <li>
            <Link
              to={pathTo("projectInformation", { id: project.id })}
              aria-current={view === "information" ? "page" : undefined}
            >
              {copy.project.views.information}
            </Link>
          </li>
          <li>
            <Link
              to={pathTo("projectSettings", { id: project.id })}
              aria-current={view === "settings" ? "page" : undefined}
            >
              {copy.project.views.settings}
            </Link>
          </li>
        </ul>
      </nav>

      <TakedownNotice project={project} />

      {offlineReason && (
        <section aria-labelledby={lifecycleHeadingId} className={styles.lifecycleNotice}>
          <h2 id={lifecycleHeadingId}>
            {offlineReason === "inactive"
              ? copy.project.lifecycle.inactiveTitle
              : copy.project.lifecycle.canceledTitle}
          </h2>
          <p>
            {offlineReason === "inactive"
              ? offlineSinceLabel
                ? copy.project.lifecycle.inactiveSince(offlineSinceLabel)
                : copy.project.lifecycle.inactiveGeneric
              : offlineSinceLabel
                ? copy.project.lifecycle.canceledSince(offlineSinceLabel)
                : copy.project.lifecycle.canceledGeneric}
          </p>
          {offlineReason === "inactive" ? (
            <>
              <div className={styles.lifecycleActions}>
                <button
                  type="button"
                  data-variant="primary"
                  onClick={() => bringBack.mutate({ id: project.id })}
                  disabled={bringBack.isPending}
                >
                  {copy.project.lifecycle.bringBack}
                </button>
                <span aria-live="polite">
                  {bringBack.isPending && <Working>{copy.project.lifecycle.bringingBack}</Working>}
                </span>
              </div>
              <ErrorNote error={bringBack.error} />
            </>
          ) : (
            <p>
              <Link to={pathTo("business")}>{copy.project.lifecycle.businessLink}</Link>
            </p>
          )}
        </section>
      )}

      {designerView && (
        <>
          {!takenOffline && openNeedsLockOnPromote && (
            <section aria-labelledby={openLockHeadingId} className={styles.accessNotice}>
              <h2 id={openLockHeadingId}>{copy.project.access.homeOpenLockTitle}</h2>
              <p>{copy.project.access.homeOpenLockBody}</p>
              <p>
                <Link to={`${pathTo("projectSettings", { id: project.id })}#access`}>
                  {copy.project.access.homeOpenLockLink}
                </Link>
              </p>
            </section>
          )}
          {!takenOffline && (
            <MovingOverChecklist
              projectId={project.id}
              appUrl={project.previewUrl ?? project.stagingUrl}
              appName={appName(project)}
            />
          )}
          <Designer
            view={designerView}
            project={project}
            latestBuild={latestBuild}
            latestBuildBy={latestBuildBy}
            latestBuildCostUsd={latestBuildCostUsd}
            queued={queued}
            unreleased={unreleased}
            changes={changes}
            usage={usage}
            time={time}
            liveVersion={liveVersion}
            workingVersion={workingVersion}
            leftOut={leftOut}
            openNeedsLockOnPromote={openNeedsLockOnPromote}
            templateUpdateAvailable={templateUpdateAvailable}
            latestKey={latestKey}
            request={request}
            onRequestChange={onRequestChange}
            onStop={onStop}
          />
        </>
      )}

      {view === "versions" && (
        <Versions
          key={latestKey}
          project={project}
          latestBuild={latestBuild}
          latestBuildBy={latestBuildBy}
          liveVersion={liveVersion}
          workingVersion={workingVersion}
        />
      )}

      {view === "users" && <AppUsersView project={project} />}

      {view === "information" && <AppInformationView project={project} />}

      {view === "settings" && (
        // Each section saves by itself, in the order of #56. A rename starts the page title over,
        // since an unset title follows the name.
        <div className={styles.settings}>
          <NameStep project={project} />
          {!takenOffline && <SiteStep key={project.name} project={project} hasIcon={hasIcon} />}
          {!takenOffline && <LookStep project={project} mode="live" />}
          <AddressStep project={project} />
          <AccessStep project={project} />
          <CopiesStep project={project} />
          <ConfirmationsStep project={project} />
          {!takenOffline && <MovingOverRestore projectId={project.id} />}
          {!takenOffline && (
            <TemplateUpdateStep
              project={project}
              available={templateUpdateAvailable}
              latestBuild={latestBuild}
              queued={queued}
            />
          )}
          <OfflineStep project={project} onStop={onStop} />
          <section aria-labelledby="delete" className={stepStyles.step}>
            <h2 id="delete">{copy.project.deleteTitle}</h2>
            {!canDelete(project) && <p className={stepStyles.muted}>{copy.project.manageBusy}</p>}
            <div className={styles.manage}>
              <DeleteProject project={project} />
            </div>
          </section>
        </div>
      )}
    </>
  );
}
