import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import type { MovingOverState, MovingOverStepId, MovingOverStepStatus } from "../../trpc";
import { MovingOverChecklist, MovingOverRestore } from "../MovingOverChecklist";
import { ProjectPage } from "../ProjectPage";
import { aBuild, aMovingOverState, aProject, projectServer, renderWithApi } from "./fakeApi";

const statefulHandlers = (initial: MovingOverState) => {
  let state = initial;
  return {
    "projects.movingOver": () => state,
    "projects.setMovingOverStep": (input: Readonly<Record<string, unknown>>) => {
      const stepId = input.step as MovingOverStepId;
      const nextStatus = input.status as MovingOverStepStatus;
      state = aMovingOverState({
        replaces: state.replaces,
        applicableSteps: state.applicableSteps,
        steps: state.steps.map((step) =>
          step.id === stepId ? { ...step, status: nextStatus } : step
        ),
        dismissed: state.dismissed,
      });
      return state;
    },
    "projects.setMovingOverDismissed": (input: Readonly<Record<string, unknown>>) => {
      state = aMovingOverState({
        replaces: state.replaces,
        applicableSteps: state.applicableSteps,
        steps: state.steps,
        dismissed: Boolean(input.dismissed),
      });
      return state;
    },
  };
};

describe("MovingOverChecklist", () => {
  it("shows all six steps in order for a project replacing a paid product, with export guidance and help link", async () => {
    const movingOver = aMovingOverState({ replaces: ["A product I pay for"] });
    renderWithApi(
      <MovingOverChecklist
        projectId={7}
        appUrl="https://invoices.apps.example"
        appName="Invoices"
      />,
      statefulHandlers(movingOver)
    );

    const section = await screen.findByRole("region", { name: copy.project.movingOver.title });
    expect(within(section).getByText(copy.project.movingOver.progress(0, 6))).toBeVisible();

    const list = within(section).getByRole("list", { name: copy.project.movingOver.title });
    const items = within(list).getAllByRole("listitem");
    const stepHeadings = [
      copy.project.movingOver.steps.try_app.title,
      copy.project.movingOver.steps.import_data.title,
      copy.project.movingOver.steps.choose_users.title,
      copy.project.movingOver.steps.run_alongside.title,
      copy.project.movingOver.steps.switch_over.title,
      copy.project.movingOver.steps.connect_domain.title,
    ];
    expect(
      items.filter((item) => stepHeadings.some((title) => item.textContent?.includes(title)))
    ).toHaveLength(6);
    for (const title of stepHeadings) {
      expect(within(list).getByText(title)).toBeVisible();
    }

    // Export guidance and /help link on "Bring your information in".
    expect(
      within(section).getByText(copy.project.movingOver.steps.import_data.exportTitle)
    ).toBeVisible();
    for (const line of copy.project.movingOver.steps.import_data.exportSteps) {
      expect(within(section).getByText(line)).toBeVisible();
    }
    expect(
      within(section).getByRole("link", { name: copy.project.movingOver.actions.askForImportHelp })
    ).toHaveAttribute("href", "/help?project=7&subject=Help+moving+information+into+Invoices");
    expect(
      within(section).getByRole("link", {
        name: copy.project.movingOver.actions.openSettingsCopies,
      })
    ).toHaveAttribute("href", "/projects/7/settings#copies");

    // Notes for running alongside and switching over.
    expect(
      within(section).getByText(copy.project.movingOver.steps.run_alongside.note)
    ).toBeVisible();
    expect(within(section).getByText(copy.project.movingOver.steps.switch_over.note)).toBeVisible();

    // Link to Settings #access for choosing who can use the app.
    expect(
      within(section).getByRole("link", {
        name: copy.project.movingOver.actions.openSettingsAccess,
      })
    ).toHaveAttribute("href", "/projects/7/settings#access");

    // Link to Settings #address for connecting a domain.
    expect(
      within(section).getByRole("link", {
        name: copy.project.movingOver.actions.openSettingsAddress,
      })
    ).toHaveAttribute("href", "/projects/7/settings#address");
  });

  it("shows only the three applicable steps when starting from a new idea", async () => {
    const movingOver = aMovingOverState({ replaces: [] });
    renderWithApi(
      <MovingOverChecklist projectId={7} appUrl="https://bookings.apps.example" />,
      statefulHandlers(movingOver)
    );

    const section = await screen.findByRole("region", { name: copy.project.movingOver.title });
    expect(within(section).getByText(copy.project.movingOver.progress(0, 3))).toBeVisible();
    expect(within(section).getByText(copy.project.movingOver.steps.try_app.title)).toBeVisible();
    expect(
      within(section).getByText(copy.project.movingOver.steps.choose_users.title)
    ).toBeVisible();
    expect(
      within(section).getByText(copy.project.movingOver.steps.connect_domain.title)
    ).toBeVisible();

    expect(within(section).queryByText(copy.project.movingOver.steps.import_data.title)).toBeNull();
    expect(
      within(section).queryByText(copy.project.movingOver.steps.run_alongside.title)
    ).toBeNull();
    expect(within(section).queryByText(copy.project.movingOver.steps.switch_over.title)).toBeNull();
  });

  it("records try_app done when Open your app is clicked and supports Just me, Skip, Undo, and all_done", async () => {
    const movingOver = aMovingOverState({ replaces: [] });
    const calls = renderWithApi(
      <MovingOverChecklist projectId={7} appUrl="https://bookings.apps.example" />,
      statefulHandlers(movingOver)
    );

    const section = await screen.findByRole("region", { name: copy.project.movingOver.title });
    const openLink = within(section).getByRole("link", {
      name: `${copy.project.openApp} ${copy.project.opensInNewTab}`,
    });
    expect(openLink).toHaveAttribute("href", "https://bookings.apps.example");
    await userEvent.click(openLink);

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.setMovingOverStep",
        input: { id: 7, step: "try_app", status: "done" },
      })
    );
    expect(await within(section).findByText(copy.project.movingOver.progress(1, 3))).toBeVisible();

    // Confirm "Just me" on choose_users.
    await userEvent.click(
      within(section).getByRole("button", { name: copy.project.movingOver.actions.justMe })
    );
    expect(await within(section).findByText(copy.project.movingOver.progress(2, 3))).toBeVisible();

    // Undo try_app back to pending.
    const undoButtons = within(section).getAllByRole("button", {
      name: copy.project.movingOver.actions.undo,
    });
    await userEvent.click(undoButtons[0]);
    expect(await within(section).findByText(copy.project.movingOver.progress(1, 3))).toBeVisible();

    // Mark try_app done again and skip connect_domain to reach all_done.
    await userEvent.click(
      within(section).getAllByRole("button", { name: copy.project.movingOver.actions.markDone })[0]
    );
    expect(await within(section).findByText(copy.project.movingOver.progress(2, 3))).toBeVisible();

    await userEvent.click(
      within(section).getByRole("button", { name: copy.project.movingOver.actions.skip })
    );
    expect(await within(section).findByText(copy.project.movingOver.progress(3, 3))).toBeVisible();
    expect(within(section).getByText(copy.project.movingOver.allDoneNote)).toBeVisible();
  });

  it("hides when dismissed and can be restored from Settings via MovingOverRestore", async () => {
    const movingOver = aMovingOverState({ replaces: [] });
    const handlers = statefulHandlers(movingOver);
    const calls = renderWithApi(
      <>
        <MovingOverChecklist projectId={7} appUrl="https://bookings.apps.example" />
        <MovingOverRestore projectId={7} />
      </>,
      handlers
    );

    const section = await screen.findByRole("region", { name: copy.project.movingOver.title });
    expect(
      screen.queryByRole("button", { name: copy.project.movingOver.restoreButton })
    ).toBeNull();

    await userEvent.click(
      within(section).getByRole("button", { name: copy.project.movingOver.dismiss })
    );

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.setMovingOverDismissed",
        input: { id: 7, dismissed: true },
      })
    );
    expect(screen.queryByRole("region", { name: copy.project.movingOver.title })).toBeNull();

    const restoreButton = await screen.findByRole("button", {
      name: copy.project.movingOver.restoreButton,
    });
    expect(restoreButton).not.toHaveAttribute("data-variant", "primary");

    await userEvent.click(restoreButton);
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.setMovingOverDismissed",
        input: { id: 7, dismissed: false },
      })
    );
    expect(
      await screen.findByRole("region", { name: copy.project.movingOver.title })
    ).toBeVisible();
  });

  it("renders once on a live project's home without duplicating inside First build", async () => {
    renderWithApi(
      <ProjectPage id={7} view="overview" />,
      projectServer({
        project: aProject({
          id: 7,
          name: "Invoices",
          status: "live",
          previewUrl: "https://invoices.apps.example",
        }),
        latestBuild: aBuild({ kind: "initial", status: "passed", finishedAt: new Date() }),
        hasBeenLive: true,
        movingOver: aMovingOverState({ replaces: ["A product I pay for"] }),
      })
    );

    const regions = await screen.findAllByRole("region", {
      name: copy.project.movingOver.title,
    });
    expect(regions).toHaveLength(1);
    expect(within(regions[0]).getByText(copy.project.movingOver.progress(0, 6))).toBeVisible();
  });
});
