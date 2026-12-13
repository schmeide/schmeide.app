import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import { copy } from "../data/copy";
import { useRefreshProjects, useTRPC, type Build, type ListedBuild, type Project } from "../trpc";
import { appName } from "../utils/appName";
import { formatDate } from "../utils/formatDate";
import { buildVersionTree, isVersion } from "../utils/versions";
import { BuildLog } from "./BuildLog";
import { BuildStep } from "./BuildStep";
import { ErrorNote } from "./ErrorNote";
import { RollBack, versionText } from "./RollBack";
import { Working } from "./Working";

import stepStyles from "./Step.module.css";
import styles from "./Versions.module.css";

// ponytail: a page of 100 builds covers the versions most apps have; "Show older versions" pages on.
const PAGE = 100;

// The project's builds, newest first, shared by the versions view and the overview's shortcut.
export const useVersionHistory = (projectId: number, enabled = true) => {
  const trpc = useTRPC();
  return useInfiniteQuery(
    trpc.builds.list.infiniteQueryOptions(
      { id: projectId, limit: PAGE },
      { getNextPageParam: (page) => page.nextCursor, enabled }
    )
  );
};

// Keep in sync with --breakpoint-sm. Read once: a picture does not swap when the window resizes.
const NARROW = "(max-width: 639.98px)";
const pictureWidth = (): "phone" | "desktop" =>
  typeof window.matchMedia === "function" && window.matchMedia(NARROW).matches
    ? "phone"
    : "desktop";
// What services/pictures.ts saves: 1280×800 and 390×844, no wider than 640 px.
const SIZE = { desktop: { width: 640, height: 400 }, phone: { width: 390, height: 844 } } as const;

// The version's home page at the screen's width, or a neutral placeholder.
function Picture({ build }: { readonly build: ListedBuild }) {
  const trpc = useTRPC();
  const [width] = useState(pictureWidth);
  const picture = useQuery(
    trpc.builds.picture.queryOptions(
      { buildId: build.id, width },
      { enabled: build.version !== null }
    )
  );
  if (!picture.data || build.version === null)
    return <div className={styles.placeholder} data-width={width} aria-hidden="true" />;
  return (
    <img
      src={picture.data}
      alt={copy.project.versions.pictureAlt(build.version)}
      {...SIZE[width]}
      className={styles.picture}
      data-width={width}
    />
  );
}

// A promote, throw-away, roll back, or branch, as a line between the versions.
const releaseText = (build: ListedBuild): string =>
  copy.project.versions.event(
    build.kind === "discard"
      ? copy.project.versions.discardEvent
      : build.kind === "branch"
        ? build.movedTo === null
          ? copy.project.versions.branchUnnumbered
          : copy.project.versions.branchEvent(build.movedTo)
        : build.movedTo === null
          ? copy.project.versions.putLiveUnnumbered
          : copy.project.versions.putLiveEvent(build.movedTo),
    build.by,
    formatDate(build.startedAt)
  );

function WorkFromConfirm({
  projectId,
  version,
  onClose,
}: {
  readonly projectId: number;
  readonly version: number;
  readonly onClose: () => void;
}) {
  const trpc = useTRPC();
  const refresh = useRefreshProjects();
  const id = useId();
  const workFrom = useMutation(
    trpc.projects.workFrom.mutationOptions({
      onSuccess: onClose,
      onSettled: refresh,
    })
  );
  const pending = workFrom.isPending;

  return (
    <section aria-labelledby={`${id}-title`} className={stepStyles.warning}>
      <h4 id={`${id}-title`}>{copy.project.versions.workFromConfirmTitle(version)}</h4>
      <p>{copy.project.versions.workFromConfirmBody(version)}</p>
      <div className={stepStyles.actions}>
        <button
          type="button"
          data-variant="primary"
          disabled={pending}
          onClick={() => workFrom.mutate({ id: projectId, version })}
        >
          {pending ? (
            <Working>{copy.project.versions.starting}</Working>
          ) : (
            copy.project.versions.workFromConfirm(version)
          )}
        </button>
        <button type="button" onClick={onClose} disabled={pending} autoFocus>
          {copy.project.versions.workFromCancel}
        </button>
      </div>
      <ErrorNote error={workFrom.error} />
    </section>
  );
}

type Action =
  | { readonly kind: "rollBack"; readonly version: number }
  | { readonly kind: "workFrom"; readonly version: number };

type RowProps = {
  readonly idPrefix: string;
  readonly project: Project;
  readonly builds: readonly ListedBuild[];
  readonly build: ListedBuild;
  readonly versionCount: number;
  readonly liveVersion: number | null;
  readonly workingVersion: number | null;
  readonly onCurrentLine: boolean;
  readonly building: boolean;
  readonly action: Action | null;
  readonly onAction: (next: Action | null) => void;
  readonly offBranch: readonly ListedBuild[];
  readonly muted?: boolean;
};

function VersionRow({
  idPrefix,
  project,
  builds,
  build,
  versionCount,
  liveVersion,
  workingVersion,
  onCurrentLine,
  building,
  action,
  onAction,
  offBranch,
  muted = false,
}: RowProps) {
  const trpc = useTRPC();
  const refresh = useRefreshProjects();
  const [broughtBack, setBroughtBack] = useState(false);
  const bringBack = useMutation(
    trpc.projects.bringBack.mutationOptions({
      onSuccess: () => setBroughtBack(true),
      onSettled: refresh,
    })
  );

  const { version } = build;
  const heading = `${idPrefix}-${build.id}`;
  const choosable =
    version !== null && liveVersion !== null && version !== liveVersion && versionCount > 1;
  const canWorkFrom = version !== null && version !== workingVersion && versionCount > 1;
  const canBringBack =
    version !== null && workingVersion !== null && !onCurrentLine && build.kind !== "initial";
  const choosingRollBack = action?.kind === "rollBack" && action.version === version;
  const choosingWorkFrom = action?.kind === "workFrom" && action.version === version;

  return (
    <li className={muted ? `${styles.version} ${styles.branchVersion}` : styles.version}>
      <Picture build={build} />
      <div className={styles.about}>
        <h3 id={heading}>
          {version === null
            ? copy.project.versions.unnumbered
            : copy.project.versions.version(version)}
        </h3>
        {version !== null && (version === liveVersion || version === workingVersion) && (
          <p className={styles.badges}>
            {version === liveVersion && (
              <span className={styles.badge} data-badge="live">
                {copy.project.versions.live}
              </span>
            )}
            {version === workingVersion && (
              <span className={styles.badge}>{copy.project.versions.working}</span>
            )}
          </p>
        )}
        <p className={styles.request}>{versionText(build)}</p>
        <p className={styles.facts}>
          <time dateTime={build.startedAt.toISOString()}>{formatDate(build.startedAt)}</time>
          {build.by && <span>{copy.project.release.askedBy(build.by)}</span>}
        </p>
        {version === null && (
          <p className={stepStyles.muted}>{copy.project.versions.unnumberedWhy}</p>
        )}
        <div className={stepStyles.actions}>
          {choosable && !choosingRollBack && (
            <button
              type="button"
              disabled={building}
              aria-describedby={heading}
              onClick={() => onAction({ kind: "rollBack", version })}
            >
              {copy.project.versions.putLive}
            </button>
          )}
          {canWorkFrom && !choosingWorkFrom && (
            <button
              type="button"
              disabled={building}
              aria-describedby={heading}
              onClick={() => onAction({ kind: "workFrom", version })}
            >
              {copy.project.versions.workFrom}
            </button>
          )}
          {canBringBack && (
            <button
              type="button"
              disabled={bringBack.isPending}
              aria-describedby={heading}
              onClick={() => {
                setBroughtBack(false);
                bringBack.mutate({ id: project.id, version });
              }}
            >
              {bringBack.isPending ? (
                <Working>{copy.project.versions.bringingBack}</Working>
              ) : (
                copy.project.versions.bringBack
              )}
            </button>
          )}
          <BuildLog build={build} describedBy={heading} />
        </div>
        {broughtBack && version !== null && (
          <p role="status" className={stepStyles.muted}>
            {copy.project.versions.broughtBack(version)}
          </p>
        )}
        <ErrorNote error={bringBack.error} />
        {choosable && choosingRollBack && (
          <RollBack
            project={project}
            builds={builds}
            version={version}
            live={liveVersion}
            onClose={() => onAction(null)}
          />
        )}
        {canWorkFrom && choosingWorkFrom && (
          <WorkFromConfirm
            projectId={project.id}
            version={version}
            onClose={() => onAction(null)}
          />
        )}
      </div>
      {offBranch.length > 0 && (
        <details className={styles.branchGroup}>
          <summary className={styles.branchSummary}>
            {copy.project.versions.offBranchGroup(offBranch.length)}
          </summary>
          <ol className={styles.branchList}>
            {offBranch.map((branchBuild) => (
              <VersionRow
                key={branchBuild.id}
                idPrefix={idPrefix}
                project={project}
                builds={builds}
                build={branchBuild}
                versionCount={versionCount}
                liveVersion={liveVersion}
                workingVersion={workingVersion}
                onCurrentLine={false}
                building={building}
                action={action}
                onAction={onAction}
                offBranch={[]}
                muted
              />
            ))}
          </ol>
        </details>
      )}
    </li>
  );
}

type Props = {
  readonly project: Project;
  readonly latestBuild: Build | null;
  readonly latestBuildBy: string | null;
  // The version numbers of what is live and what is being worked on; null for a commit from
  // before versions were kept.
  readonly liveVersion: number | null;
  readonly workingVersion: number | null;
};

// Every version of the app, newest first, with the releases between them, and putting one live,
// working from an earlier version, or bringing an off-branch change back.
// Mount it with a key on the latest build, so a finished build refreshes the list.
export function Versions({
  project,
  latestBuild,
  latestBuildBy,
  liveVersion,
  workingVersion,
}: Props) {
  const history = useVersionHistory(project.id);
  const [action, setAction] = useState<Action | null>(null);
  const id = useId();
  const builds = history.data?.pages.flatMap((page) => page.builds) ?? [];
  const { currentLine, items } = buildVersionTree(builds, workingVersion ?? liveVersion);
  const versionCount = builds.filter(isVersion).length;
  const building = project.status === "building";
  const activeVersionOp =
    (latestBuild?.kind === "rollback" || latestBuild?.kind === "branch") &&
    latestBuild.status !== "passed"
      ? latestBuild
      : null;

  return (
    <>
      {activeVersionOp && (
        <BuildStep
          build={activeVersionOp}
          by={latestBuildBy}
          appName={appName(project)}
          title={
            activeVersionOp.kind === "branch"
              ? copy.project.versions.workFromTitle
              : copy.project.versions.rollBackTitle
          }
        />
      )}
      <section aria-labelledby={`${id}-title`} className={stepStyles.step}>
        <h2 id={`${id}-title`}>{copy.project.versions.title}</h2>
        <ErrorNote error={history.error} />
        {history.isPending && <p className={stepStyles.muted}>{copy.loading}</p>}
        {history.isSuccess && (
          <p className={stepStyles.muted}>
            {versionCount <= 1
              ? copy.project.versions.only
              : liveVersion === null
                ? copy.project.versions.noLiveVersion
                : copy.project.versions.intro}
          </p>
        )}
        {building && versionCount > 1 && <p>{copy.project.versions.building}</p>}
        {items.length > 0 && (
          <ol aria-labelledby={`${id}-title`} className={styles.list}>
            {items.map((item) =>
              item.kind === "release" ? (
                <li key={item.build.id} className={styles.release}>
                  {releaseText(item.build)}
                </li>
              ) : (
                <VersionRow
                  key={item.build.id}
                  idPrefix={id}
                  project={project}
                  builds={builds}
                  build={item.build}
                  versionCount={versionCount}
                  liveVersion={liveVersion}
                  workingVersion={workingVersion}
                  onCurrentLine={item.build.version === null || currentLine.has(item.build.version)}
                  building={building}
                  action={action}
                  onAction={setAction}
                  offBranch={item.offBranch}
                />
              )
            )}
          </ol>
        )}
        {history.hasNextPage && (
          <div className={stepStyles.actions}>
            <button
              type="button"
              disabled={history.isFetchingNextPage}
              onClick={() => void history.fetchNextPage()}
            >
              {history.isFetchingNextPage ? copy.loading : copy.project.versions.more}
            </button>
          </div>
        )}
      </section>
    </>
  );
}
