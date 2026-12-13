import { useMutation, useQuery } from "@tanstack/react-query";

import { copy } from "../data/copy";
import { useRefreshProjects, useTRPC, type Project } from "../trpc";
import { ErrorNote } from "./ErrorNote";
import { LookStep } from "./LookStep";
import { useSession } from "./SessionProvider";
import { Spec } from "./Spec";
import { Working } from "./Working";

import styles from "./Step.module.css";

type Props = { readonly project: Project; readonly onChangeFeatures: () => void };

// Setup step 2: the spec being written, then ready to read and approve.
export function SpecStep({ project, onChangeFeatures }: Props) {
  const trpc = useTRPC();
  const refresh = useRefreshProjects();
  const { session } = useSession();
  // How each feature will be checked, written with the spec (#357); none while it is written.
  const checks = useQuery(
    trpc.projects.checks.queryOptions(
      { id: project.id },
      { enabled: project.status === "spec_ready" && project.spec !== null }
    )
  );
  const features = checks.data ?? [];
  const approve = useMutation(
    trpc.projects.approveSpec.mutationOptions({ onSettled: () => refresh() })
  );

  return (
    <section aria-labelledby="spec" className={styles.step}>
      <h2 id="spec">{copy.project.specTitle}</h2>
      {project.status === "spec_generating" && (
        <p>
          <Working size="page">{copy.project.specWriting}</Working>
        </p>
      )}
      {project.status === "spec_ready" && project.spec && (
        <>
          <p className={styles.muted}>{copy.project.specIntro}</p>
          {features.length > 0 && <p className={styles.muted}>{copy.project.specChecks.intro}</p>}
          <Spec source={project.spec} checks={features} />
          {project.need && (
            <details>
              <summary>{copy.project.showNeed}</summary>
              <p className={styles.need}>{project.need}</p>
            </details>
          )}
          <LookStep project={project} mode="setup" />
          {!session.canBuild && <p>{copy.project.buildsOff}</p>}
          <div className={styles.actions}>
            {session.canBuild && (
              <button
                type="button"
                data-variant="primary"
                onClick={() => approve.mutate({ id: project.id })}
                disabled={approve.isPending}
              >
                {approve.isPending ? (
                  <Working>{copy.project.approving}</Working>
                ) : (
                  copy.project.approve
                )}
              </button>
            )}
            <button type="button" onClick={onChangeFeatures} disabled={approve.isPending}>
              {copy.project.changeFeatures}
            </button>
          </div>
          <ErrorNote error={approve.error} />
        </>
      )}
    </section>
  );
}
