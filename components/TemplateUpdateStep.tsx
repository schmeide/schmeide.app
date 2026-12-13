import { useMutation } from "@tanstack/react-query";
import { useId } from "react";

import { copy } from "../data/copy";
import { useRefreshProjects, useTRPC, type Build, type Project } from "../trpc";
import { ErrorNote } from "./ErrorNote";
import { useSession } from "./SessionProvider";
import { Working } from "./Working";

import styles from "./Step.module.css";

type Props = {
  readonly project: Project;
  readonly available: boolean;
  readonly latestBuild: Build | null;
  readonly queued: readonly Build[];
};

// Offers to update an app whose template commit is behind or unknown (#213). Shown only for
// owners and admins when an update is available, so up-to-date apps stay uncluttered.
export function TemplateUpdateStep({ project, available, latestBuild, queued }: Props) {
  const { session } = useSession();
  const trpc = useTRPC();
  const refresh = useRefreshProjects();
  const headingId = useId();
  const update = useMutation(
    trpc.projects.updateTemplate.mutationOptions({ onSettled: () => refresh() })
  );

  if (!available || session.canBuild === false) return null;

  const isRunning = latestBuild?.kind === "template" && latestBuild.status === "running";
  const isQueued = queued.some((build) => build.kind === "template");
  const busy = update.isPending || isRunning || isQueued;

  return (
    <section aria-labelledby={headingId} className={styles.step}>
      <h2 id={headingId}>{copy.project.templateUpdate.title}</h2>
      <p className={styles.muted}>{copy.project.templateUpdate.intro}</p>
      <div className={styles.actions}>
        <button type="button" onClick={() => update.mutate({ id: project.id })} disabled={busy}>
          {copy.project.templateUpdate.button}
        </button>
        <span aria-live="polite" className={styles.muted}>
          {update.isPending ? (
            <Working>{copy.project.templateUpdate.updating}</Working>
          ) : isRunning ? (
            <Working>{copy.project.templateUpdate.running}</Working>
          ) : isQueued ? (
            copy.project.templateUpdate.queued
          ) : (
            update.isSuccess && copy.project.templateUpdate.started
          )}
        </span>
      </div>
      <ErrorNote error={update.error} />
    </section>
  );
}
