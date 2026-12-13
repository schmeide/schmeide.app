import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { copy } from "../data/copy";
import {
  useRefreshProjects,
  useTRPC,
  type Build,
  type BuildEstimate,
  type Project,
  type ProjectTierInfo,
  type SpecSections,
} from "../trpc";
import { appName } from "../utils/appName";
import { BuildStep } from "./BuildStep";
import { ChangeForm } from "./ChangeForm";
import { DeleteProject } from "./DeleteProject";
import { DescribeStep } from "./DescribeStep";
import { SetupStepper } from "./SetupStepper";
import { SpecStep } from "./SpecStep";
import { StopButton } from "./StopButton";

import stepStyles from "./Step.module.css";
import styles from "./ProjectSetup.module.css";

type Props = {
  readonly project: Project;
  readonly latestBuild: Build | null;
  readonly latestBuildCostUsd: number | null;
  readonly specSections: SpecSections | null;
  readonly specFailed: Project["specError"];
  readonly estimate: BuildEstimate | null;
  readonly tier?: ProjectTierInfo | null;
  readonly request: string;
  readonly onRequestChange: (request: string) => void;
  readonly onStop: () => void;
};

// Setting an app up, until its first build passes: one step on screen at a time, in order.
export function ProjectSetup({
  project,
  latestBuild,
  latestBuildCostUsd,
  specSections,
  specFailed,
  estimate,
  tier,
  request,
  onRequestChange,
  onStop,
}: Props) {
  const trpc = useTRPC();
  const refresh = useRefreshProjects();
  // Changing the requests of a ready spec goes back to the first step.
  const [editing, setEditing] = useState(false);
  const [focusPlanItemId, setFocusPlanItemId] = useState<number | null>(null);
  const describing = project.status === "draft" || (project.status === "spec_ready" && editing);
  const building = project.status === "building" || project.status === "failed";
  const retry = useMutation(
    trpc.projects.requestChange.mutationOptions({ onSettled: () => refresh() })
  );
  const handleRetry = () => {
    if (!latestBuild) return;
    const retryText =
      latestBuild.kind === "change" && latestBuild.request.trim()
        ? latestBuild.request
        : copy.project.retryRequest;
    retry.mutate({ id: project.id, request: retryText });
  };
  const handleEditingChange = (next: boolean) => {
    setEditing(next);
    if (!next) setFocusPlanItemId(null);
  };
  const handleFixItem = (planItemId: number) => {
    setFocusPlanItemId(planItemId);
    setEditing(true);
  };

  return (
    <>
      <SetupStepper current={describing ? 0 : building ? 2 : 1} />
      {describing ? (
        <DescribeStep
          project={project}
          editing={editing}
          onEditingChange={handleEditingChange}
          specFailed={specFailed}
          focusPlanItemId={focusPlanItemId}
          onFocusPlanItemConsumed={() => setFocusPlanItemId(null)}
        />
      ) : building ? (
        latestBuild && (
          <BuildStep
            key={latestBuild.id}
            build={latestBuild}
            costUsd={latestBuildCostUsd}
            appName={appName(project)}
            onRetry={
              project.status === "failed" && latestBuild.status === "failed"
                ? handleRetry
                : undefined
            }
            retrying={retry.isPending}
            retryError={retry.error}
            title={
              latestBuild.kind === "initial"
                ? copy.project.buildTitle
                : copy.project.retryBuildTitle
            }
          />
        )
      ) : (
        <SpecStep
          project={project}
          specSections={specSections}
          specError={specFailed}
          estimate={estimate}
          tier={tier}
          onChangeFeatures={() => {
            setFocusPlanItemId(null);
            setEditing(true);
          }}
          onFixItem={handleFixItem}
        />
      )}
      {project.status === "failed" && (
        <section aria-labelledby="retry" className={stepStyles.step}>
          <h2 id="retry">{copy.project.retryTitle}</h2>
          <ChangeForm project={project} request={request} onRequestChange={onRequestChange} />
        </section>
      )}
      <div className={styles.controls}>
        <StopButton project={project} onStop={onStop} />
        <DeleteProject project={project} />
      </div>
    </>
  );
}
