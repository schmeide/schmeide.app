import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import { MOCKUP_CSP } from "../../utils/mockupCsp";
import { MockupsStep } from "../MockupsStep";
import { aMockupScreen, aMockupsState, aProject, projectServer, renderWithApi } from "./fakeApi";

const ENABLED_DESIGN = { enabled: true, current: null, styles: [] } as const;

const TWO_SCREENS = [
  aMockupScreen({
    id: "home",
    name: "Home",
    html: "<!doctype html><html><head><style>body{color:black;}</style></head><body><main><h1>Home preview</h1></main></body></html>",
  }),
  aMockupScreen({
    id: "invoices",
    name: "Invoices",
    html: "<!doctype html><html><head><style>body{color:black;}</style></head><body><main><h1>Invoices preview</h1></main></body></html>",
  }),
] as const;

describe("MockupsStep", () => {
  it("renders nothing when the design team is disabled", () => {
    const project = aProject({ status: "spec_ready", spec: "## Screens\n- Home" });
    renderWithApi(
      <MockupsStep project={project} />,
      projectServer({ project, design: { enabled: false, current: null, styles: [] } })
    );

    expect(screen.queryByRole("heading", { name: copy.project.mockups.title })).toBeNull();
  });

  it("handles not-drawn-yet state, drawing state, and transitions to ready frames", async () => {
    let release: (value: unknown) => void = () => {};
    const project = aProject({ status: "spec_ready", spec: "## Screens\n- Home\n- Invoices" });
    const calls = renderWithApi(<MockupsStep project={project} />, {
      ...projectServer({ project, design: ENABLED_DESIGN, mockups: aMockupsState() }),
      "mockups.generate": () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });

    expect(await screen.findByRole("heading", { name: copy.project.mockups.title })).toBeVisible();
    expect(screen.getByText(copy.project.mockups.skipNote)).toBeVisible();

    const previewBtn = screen.getByRole("button", { name: copy.project.mockups.previewButton });
    expect(previewBtn).not.toHaveAttribute("data-variant", "primary");
    await userEvent.click(previewBtn);

    expect(await screen.findByText(copy.project.mockups.drawing)).toBeVisible();
    expect(calls).toContainEqual({ path: "mockups.generate", input: { id: project.id } });

    release(aMockupsState({ state: "ready", screens: [...TWO_SCREENS] }));

    const iframe = (await screen.findByTitle(
      copy.project.mockups.frameTitle("Home")
    )) as HTMLIFrameElement;
    expect(iframe).toHaveAttribute("sandbox", "");
    expect(iframe.getAttribute("srcdoc")).toContain(MOCKUP_CSP);
    expect(iframe.getAttribute("srcdoc")).toContain("Home preview");
    expect(screen.getByText(copy.project.mockups.sampleBadge)).toBeVisible();
  });

  it("switches between screen frames and toggles phone and computer preview widths", async () => {
    const project = aProject({ status: "spec_ready", spec: "## Screens\n- Home\n- Invoices" });
    renderWithApi(
      <MockupsStep project={project} />,
      projectServer({
        project,
        design: ENABLED_DESIGN,
        mockups: aMockupsState({ state: "ready", screens: [...TWO_SCREENS] }),
      })
    );

    const homeTab = await screen.findByRole("button", { name: "Home" });
    const invoicesTab = screen.getByRole("button", { name: "Invoices" });
    expect(homeTab).toHaveAttribute("aria-pressed", "true");
    expect(invoicesTab).toHaveAttribute("aria-pressed", "false");

    const phoneToggle = screen.getByRole("button", { name: copy.project.mockups.viewport.phone });
    const computerToggle = screen.getByRole("button", {
      name: copy.project.mockups.viewport.computer,
    });
    expect(phoneToggle).toHaveAttribute("aria-pressed", "true");
    expect(computerToggle).toHaveAttribute("aria-pressed", "false");

    await userEvent.click(computerToggle);
    expect(computerToggle).toHaveAttribute("aria-pressed", "true");
    expect(phoneToggle).toHaveAttribute("aria-pressed", "false");

    await userEvent.click(invoicesTab);
    expect(invoicesTab).toHaveAttribute("aria-pressed", "true");
    const iframe = screen.getByTitle(copy.project.mockups.frameTitle("Invoices"));
    expect(iframe.getAttribute("srcdoc")).toContain("Invoices preview");
  });

  it("lets the owner correct one screen with That's not right and shows Redrawing state", async () => {
    let release: (value: unknown) => void = () => {};
    const project = aProject({ status: "spec_ready", spec: "## Screens\n- Home\n- Invoices" });
    const calls = renderWithApi(<MockupsStep project={project} />, {
      ...projectServer({
        project,
        design: ENABLED_DESIGN,
        mockups: aMockupsState({ state: "ready", screens: [...TWO_SCREENS] }),
      }),
      "mockups.correct": () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });

    await screen.findByTitle(copy.project.mockups.frameTitle("Home"));
    await userEvent.click(screen.getByRole("button", { name: copy.project.mockups.notRight }));

    const input = screen.getByLabelText(copy.project.mockups.correctionLabel("Home"));
    await userEvent.type(input, "Put the total unpaid amount at the very top");
    await userEvent.click(screen.getByRole("button", { name: copy.project.mockups.redrawScreen }));

    expect(await screen.findByText(copy.project.mockups.redrawingScreen)).toBeVisible();
    expect(calls).toContainEqual({
      path: "mockups.correct",
      input: {
        id: project.id,
        screenId: "home",
        correction: "Put the total unpaid amount at the very top",
      },
    });

    release(
      aMockupsState({
        state: "ready",
        screens: [
          aMockupScreen({
            id: "home",
            name: "Home",
            html: "<!doctype html><html><head></head><body><h1>Updated total at top</h1></body></html>",
          }),
          TWO_SCREENS[1],
        ],
      })
    );

    await waitFor(() =>
      expect(
        screen.getByTitle(copy.project.mockups.frameTitle("Home")).getAttribute("srcdoc")
      ).toContain("Updated total at top")
    );
  });

  it("shows a clear message on a failed individual screen while keeping other screens visible", async () => {
    const project = aProject({ status: "spec_ready", spec: "## Screens\n- Home\n- Invoices" });
    renderWithApi(
      <MockupsStep project={project} />,
      projectServer({
        project,
        design: ENABLED_DESIGN,
        mockups: aMockupsState({
          state: "ready",
          screens: [
            aMockupScreen({
              id: "home",
              name: "Home",
              status: "failed",
              html: null,
              error: "This screen couldn't be drawn.",
            }),
            TWO_SCREENS[1],
          ],
        }),
      })
    );

    expect(await screen.findByText(copy.project.mockups.screenFailed)).toBeVisible();
    expect(screen.queryByTitle(copy.project.mockups.frameTitle("Home"))).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Invoices" }));
    expect(screen.getByTitle(copy.project.mockups.frameTitle("Invoices"))).toBeVisible();
  });

  it("shows out-of-date notice with Redraw screens and approves when Looks right is clicked", async () => {
    const project = aProject({ status: "spec_ready", spec: "## Screens\n- Home\n- Invoices" });
    const calls = renderWithApi(<MockupsStep project={project} />, {
      ...projectServer({
        project,
        design: ENABLED_DESIGN,
        mockups: aMockupsState({
          state: "out_of_date",
          outOfDate: true,
          screens: [...TWO_SCREENS],
        }),
      }),
      "mockups.generate": () =>
        aMockupsState({
          state: "ready",
          outOfDate: false,
          screens: [...TWO_SCREENS],
        }),
      "mockups.approve": () =>
        aMockupsState({
          state: "approved",
          outOfDate: false,
          approvedAt: new Date("2026-12-13T12:00:00Z"),
          screens: [...TWO_SCREENS],
        }),
    });

    expect(await screen.findByText(copy.project.mockups.outOfDateNotice)).toBeVisible();
    expect(screen.getByRole("button", { name: copy.project.mockups.looksRight })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: copy.project.mockups.redrawButton }));
    await waitFor(() =>
      expect(calls).toContainEqual({ path: "mockups.generate", input: { id: project.id } })
    );

    const looksRight = await screen.findByRole("button", { name: copy.project.mockups.looksRight });
    await waitFor(() => expect(looksRight).toBeEnabled());
    await userEvent.click(looksRight);

    expect(await screen.findByText(copy.project.mockups.approvedNote)).toBeVisible();
    expect(calls).toContainEqual({ path: "mockups.approve", input: { id: project.id } });
  });
});
