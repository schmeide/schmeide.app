import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useRefreshProjects, useTRPC, type Project } from "../trpc";
import { UiStyler } from "./UiStyler";

type Props = {
  readonly project: Project;
  readonly mode?: "setup" | "live";
};

// The look of the app, shaped in the UI Styler (#346). Nothing shows while the design team is
// off. Picking before the first build stores the point; picking on a live app restyles it as a
// change, which the server starts or queues.
export function LookStep({ project, mode = "live" }: Props) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const refresh = useRefreshProjects();
  const design = useQuery(trpc.design.get.queryOptions({ id: project.id }));
  const pick = useMutation(
    trpc.design.pick.mutationOptions({
      onSettled: async () => {
        await queryClient.invalidateQueries({ queryKey: trpc.design.pathKey() });
        await queryClient.invalidateQueries({ queryKey: trpc.mockups.pathKey() });
        await refresh();
      },
    })
  );
  if (!design.data?.enabled) return null;

  return (
    <UiStyler
      project={project}
      mode={mode}
      current={design.data.current}
      onChoose={(point) => pick.mutate({ id: project.id, point })}
      isSaving={pick.isPending}
      saveError={pick.error}
    />
  );
}
