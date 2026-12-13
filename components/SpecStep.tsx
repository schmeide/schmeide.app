import { useMutation, useQuery } from "@tanstack/react-query";

import { copy } from "../data/copy";
import {
  useRefreshProjects,
  useTRPC,
  type BuildEstimate,
  type Project,
  type SpecSections,
} from "../trpc";
import { formatEstimate } from "../utils/estimate";
import { ErrorNote } from "./ErrorNote";
import { LookStep } from "./LookStep";
import { MockupsStep } from "./MockupsStep";
import { useSession } from "./SessionProvider";
import { hasSpecSections, Spec } from "./Spec";
import { Working } from "./Working";

import specStyles from "./Spec.module.css";
import styles from "./Step.module.css";

type Props = {
  readonly project: Project;
  readonly specSections?: SpecSections | null;
  readonly specError?: Project["specError"];
  readonly estimate?: BuildEstimate | null;
  readonly onChangeFeatures: () => void;
  readonly onFixItem?: (planItemId: number) => void;
};

// Setup step 2: the spec being written, then ready to read and approve.
export function SpecStep({
  project,
  specSections,
  specError,
  estimate = null,
  onChangeFeatures,
  onFixItem,
}: Props) {
  const trpc = useTRPC();
  const refresh = useRefreshProjects();
  const { session } = useSession();
  const resolvedSections = specSections !== undefined ? specSections : project.specSections;
  const resolvedError = specError !== undefined ? specError : project.specError;
  const ready =
    project.status === "spec_ready" && (project.spec !== null || hasSpecSections(resolvedSections));

  // How each feature will be checked, written with the spec (#357); none while it is written.
  const checks = useQuery(
    trpc.projects.checks.queryOptions({ id: project.id }, { enabled: ready })
  );
  const features = checks.data ?? [];
  const approve = useMutation(
    trpc.projects.approveSpec.mutationOptions({ onSettled: () => refresh() })
  );
  const retry = useMutation(
    trpc.projects.generateSpec.mutationOptions({ onSettled: () => refresh() })
  );
  const busy = approve.isPending || retry.isPending;

  return (
    <section aria-labelledby="spec" className={styles.step}>
      <h2 id="spec">{copy.project.specTitle}</h2>
      {project.status === "spec_generating" && (
        <p>
          <Working size="page">{copy.project.specWriting}</Working>
        </p>
      )}
      {project.status !== "spec_generating" && resolvedError && (
        <div role="alert" className={styles.fieldError}>
          <p>{copy.project.specFailed[resolvedError]}</p>
          <div className={styles.actions}>
            <button
              type="button"
              data-variant={ready ? undefined : "primary"}
              disabled={busy}
              onClick={() => retry.mutate({ id: project.id })}
            >
              {retry.isPending ? (
                <Working>{copy.project.startingSpec}</Working>
              ) : (
                copy.project.specRetry
              )}
            </button>
            {!ready && (
              <button type="button" onClick={onChangeFeatures} disabled={busy}>
                {copy.project.changeFeatures}
              </button>
            )}
          </div>
          <ErrorNote error={retry.error} />
        </div>
      )}
      {ready && (
        <>
          <p className={styles.muted}>{copy.project.specIntro}</p>
          {features.length > 0 && <p className={styles.muted}>{copy.project.specChecks.intro}</p>}
          <Spec
            source={project.spec ?? ""}
            sections={resolvedSections}
            checks={features}
            onFixItem={onFixItem}
            fixDisabled={busy}
          />
          {project.need && (
            <details className={specStyles.noPrint}>
              <summary>{copy.project.showNeed}</summary>
              <p className={styles.need}>{project.need}</p>
            </details>
          )}
          <div className={specStyles.noPrint}>
            <LookStep project={project} mode="setup" />
            <MockupsStep project={project} />
          </div>
          {estimate && (
            <section aria-labelledby="spec-estimate" className={specStyles.estimate}>
              <h3 id="spec-estimate">{copy.project.estimate.title}</h3>
              <p className={specStyles.estimateSummary}>{formatEstimate(estimate)}</p>
              <p className={specStyles.estimateNote}>{copy.project.estimate.overrunNote}</p>
            </section>
          )}
          {!session.canBuild && <p>{copy.project.buildsOff}</p>}
          <div className={styles.actions}>
            {session.canBuild && (
              <button
                type="button"
                data-variant="primary"
                onClick={() => approve.mutate({ id: project.id })}
                disabled={busy}
              >
                {approve.isPending ? (
                  <Working>{copy.project.approving}</Working>
                ) : (
                  copy.project.approve
                )}
              </button>
            )}
            <button type="button" onClick={() => window.print()}>
              {copy.project.printSpec}
            </button>
            <button type="button" onClick={onChangeFeatures} disabled={busy}>
              {copy.project.changeFeatures}
            </button>
          </div>
          <ErrorNote error={approve.error} />
        </>
      )}
    </section>
  );
}
