import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { copy } from "../../data/copy";
import { AXES, HARMONIES, pointForStyle, type DesignPoint } from "../../utils/designSpace";
import { LookStep } from "../LookStep";
import { SpecStep } from "../SpecStep";
import { UiStyler } from "../UiStyler";
import { aProject, projectServer, renderWithApi } from "./fakeApi";

const SPEC = `## Summary
Order tracker for a neighborhood bakery.

## Screens
- **Orders**: daily bread and cake orders
- **Customers**: regular buyers
- **Bake list**: oven schedule

## Features
- Track sourdough loaves and custom cakes
- Mark orders ready for pickup
- Send pickup reminders
`;

const bakeryProject = aProject({
  id: 7,
  name: "Sunrise Bakery",
  status: "spec_ready",
  spec: SPEC,
  brandColors: ["#2d6a4f"],
});

const ledgerPoint = pointForStyle("ledger")!;

describe("UiStyler", () => {
  it("shows the choosing spinner while the lead is still choosing", () => {
    renderWithApi(
      <UiStyler
        project={bakeryProject}
        mode="setup"
        current={null}
        choosing
        onChoose={vi.fn()}
        isSaving={false}
        saveError={null}
      />,
      {}
    );

    expect(screen.getByText(copy.project.styler.choosing)).toBeVisible();
    expect(screen.getByTestId("working")).toBeInTheDocument();
  });

  it("draws a live sample of the owner's own app at phone width with computer and light/dark toggles", async () => {
    renderWithApi(
      <UiStyler
        project={bakeryProject}
        mode="setup"
        current={{
          style: "ledger",
          point: ledgerPoint,
          name: "Ledger",
          summary: "Dense and orderly.",
          chosenBy: "lead",
          reason: "Orderly for daily bakery orders.",
        }}
        onChoose={vi.fn()}
        isSaving={false}
        saveError={null}
      />,
      {}
    );

    const sample = screen.getByRole("region", {
      name: copy.project.styler.sampleLabel("Sunrise Bakery"),
    });
    expect(within(sample).getByText("Sunrise Bakery")).toBeVisible();
    const nav = within(sample).getByRole("navigation", {
      name: copy.project.styler.sampleNavLabel,
    });
    expect(within(nav).getByText("Orders")).toBeVisible();
    expect(within(nav).getByText("Customers")).toBeVisible();
    expect(within(nav).getByText("Bake list")).toBeVisible();

    expect(within(sample).getByText(/Track sourdough loaves/)).toBeVisible();
    expect(within(sample).getByRole("textbox")).toBeVisible();
    expect(within(sample).getByRole("combobox")).toBeVisible();
    expect(
      within(sample).getByRole("button", { name: copy.project.styler.sampleButtons.primary })
    ).toBeVisible();
    expect(
      within(sample).getByRole("button", { name: copy.project.styler.sampleButtons.secondary })
    ).toBeVisible();
    expect(
      within(sample).getByRole("button", { name: copy.project.styler.sampleButtons.danger })
    ).toBeVisible();

    const phone = screen.getByRole("button", { name: copy.project.styler.viewport.phone });
    const computer = screen.getByRole("button", { name: copy.project.styler.viewport.computer });
    expect(phone).toHaveAttribute("aria-pressed", "true");
    expect(computer).toHaveAttribute("aria-pressed", "false");

    await userEvent.click(computer);
    expect(computer).toHaveAttribute("aria-pressed", "true");
    expect(phone).toHaveAttribute("aria-pressed", "false");

    const dark = screen.getByRole("button", { name: copy.project.styler.theme.dark });
    const light = screen.getByRole("button", { name: copy.project.styler.theme.light });
    expect(light).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(dark);
    expect(dark).toHaveAttribute("aria-pressed", "true");
  });

  it("offers three starting points with 'Our pick', Surprise me, Undo, Redo, and recent looks", async () => {
    const onChoose = vi.fn();
    renderWithApi(
      <UiStyler
        project={bakeryProject}
        mode="setup"
        current={{
          style: "ledger",
          point: ledgerPoint,
          name: "Ledger",
          summary: "Dense and orderly.",
          chosenBy: "lead",
          reason: "Orderly for daily bakery orders.",
        }}
        onChoose={onChoose}
        isSaving={false}
        saveError={null}
      />,
      {}
    );

    const picksGroup = screen.getByRole("group", { name: copy.project.styler.picksLegend });
    const pickButtons = within(picksGroup).getAllByRole("button");
    expect(pickButtons).toHaveLength(3);
    expect(within(pickButtons[0]).getByText(copy.project.styler.ourPick)).toBeVisible();
    expect(within(pickButtons[0]).getByText("Orderly for daily bakery orders.")).toBeVisible();
    expect(pickButtons[0]).toHaveAttribute("aria-pressed", "true");

    const undo = screen.getByRole("button", { name: copy.project.styler.undo });
    const redo = screen.getByRole("button", { name: copy.project.styler.redo });
    expect(undo).toBeDisabled();
    expect(redo).toBeDisabled();

    await userEvent.click(pickButtons[1]);
    expect(pickButtons[1]).toHaveAttribute("aria-pressed", "true");
    expect(undo).toBeEnabled();

    const live = screen.getByRole("status");
    expect(live).toHaveAttribute("aria-live", "polite");
    expect(live.textContent).toMatch(/Selected/i);

    await userEvent.click(screen.getByRole("button", { name: copy.project.styler.surprise }));
    expect(live.textContent).toMatch(/Surprise look drawn/i);

    await userEvent.click(undo);
    expect(pickButtons[1]).toHaveAttribute("aria-pressed", "true");
    expect(redo).toBeEnabled();

    await userEvent.click(redo);
    expect(pickButtons[1]).toHaveAttribute("aria-pressed", "false");

    const recent = screen.getByRole("group", { name: copy.project.styler.recentLabel });
    const recentButtons = within(recent).getAllByRole("button");
    expect(recentButtons.length).toBeGreaterThanOrEqual(3);
    await userEvent.click(recentButtons[0]);
    expect(pickButtons[0]).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(screen.getByRole("button", { name: copy.project.styler.useLook }));
    expect(onChoose).toHaveBeenCalledTimes(1);
    const chosen: DesignPoint = onChoose.mock.calls[0][0];
    expect(chosen.axes).toEqual(ledgerPoint.axes);
  });

  it("exposes all 10 plain-language sliders, hue, harmony, brand color, and the accessibility note behind Fine-tune", async () => {
    const onChoose = vi.fn();
    renderWithApi(
      <UiStyler
        project={bakeryProject}
        mode="setup"
        current={null}
        onChoose={onChoose}
        isSaving={false}
        saveError={null}
      />,
      {}
    );

    await userEvent.click(screen.getByText(copy.project.styler.fineTune));

    expect(screen.getByText(copy.project.styler.accessibleNote)).toBeVisible();

    for (const axis of AXES) {
      const slider = screen.getByRole("slider", {
        name: new RegExp(copy.project.styler.axes[axis].label),
      });
      expect(slider).toHaveAttribute("aria-valuetext");
    }

    const cornersSlider = screen.getByRole("slider", {
      name: new RegExp(copy.project.styler.axes.shape.label),
    });
    fireEvent.change(cornersSlider, { target: { value: "70" } });
    expect(cornersSlider).toHaveAttribute("aria-valuetext", "Rounded, 70%");

    const hueSlider = screen.getByRole("slider", {
      name: new RegExp(copy.project.styler.hueLabel),
    });
    fireEvent.change(hueSlider, { target: { value: "210" } });
    expect(hueSlider).toHaveAttribute("aria-valuetext", "210 degrees, blue");

    const harmonyGroup = screen.getByRole("group", { name: copy.project.styler.harmonyLabel });
    for (const harmony of HARMONIES) {
      expect(
        within(harmonyGroup).getByRole("button", {
          name: copy.project.styler.harmonies[harmony],
        })
      ).toBeVisible();
    }
    await userEvent.click(
      within(harmonyGroup).getByRole("button", { name: copy.project.styler.harmonies.triadic })
    );

    const brandInput = screen.getByLabelText(copy.project.styler.brandHexLabel);
    await userEvent.clear(brandInput);
    await userEvent.type(brandInput, "nope");
    await userEvent.click(screen.getByRole("button", { name: copy.project.styler.brandApply }));
    expect(screen.getByText(copy.project.styler.brandInvalid)).toBeVisible();

    await userEvent.clear(brandInput);
    await userEvent.type(brandInput, "#cc3311");
    await userEvent.click(screen.getByRole("button", { name: copy.project.styler.brandApply }));
    expect(screen.getByText(copy.project.styler.brandApplied)).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: copy.project.styler.useLook }));
    expect(onChoose).toHaveBeenCalledTimes(1);
    const chosen: DesignPoint = onChoose.mock.calls[0][0];
    expect(chosen.axes.shape).toBe(0.7);
    expect(chosen.harmony).toBe("triadic");
    expect(chosen.axes.chroma).toBeGreaterThan(0.6);
  });

  it("lets the owner skip with 'You decide' without calling onChoose", async () => {
    const onChoose = vi.fn();
    renderWithApi(
      <UiStyler
        project={bakeryProject}
        mode="setup"
        current={null}
        onChoose={onChoose}
        isSaving={false}
        saveError={null}
      />,
      {}
    );

    await userEvent.click(screen.getByRole("button", { name: copy.project.styler.youDecide }));
    expect(onChoose).not.toHaveBeenCalled();
    expect(screen.getByText(copy.project.styler.skipped)).toBeVisible();
  });
});

describe("SpecStep and LookStep integration", () => {
  it("renders the UI Styler on SpecStep when enabled, saves a point, and never blocks approving the spec", async () => {
    const server = projectServer({
      project: bakeryProject,
      design: {
        enabled: true,
        current: null,
        styles: [],
      },
    });
    const calls = renderWithApi(<SpecStep project={bakeryProject} onChangeFeatures={vi.fn()} />, {
      ...server,
      "design.pick": () => null,
      "projects.approveSpec": () => ({ project: bakeryProject }),
    });

    const styler = await screen.findByRole("region", { name: copy.project.styler.title });
    expect(styler).toBeVisible();
    // Only Approve and build is data-variant="primary".
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(1);

    const approve = screen.getByRole("button", { name: copy.project.approve });
    expect(approve).toBeEnabled();

    await userEvent.click(
      within(styler).getByRole("button", { name: copy.project.styler.surprise })
    );
    await userEvent.click(
      within(styler).getByRole("button", { name: copy.project.styler.useLook })
    );

    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          path: "design.pick",
          input: expect.objectContaining({
            id: 7,
            point: expect.objectContaining({ axes: expect.any(Object), hue: expect.any(Number) }),
          }),
        })
      )
    );
    expect(approve).toBeEnabled();
  });

  it("reuses the UI Styler in LookStep for live apps and disables save until the look changes", async () => {
    const liveProject = aProject({
      id: 7,
      name: "Sunrise Bakery",
      status: "live",
      spec: SPEC,
    });
    const server = projectServer({
      project: liveProject,
      design: {
        enabled: true,
        current: {
          style: "ledger",
          point: ledgerPoint,
          name: "Ledger",
          summary: "Dense and orderly.",
          chosenBy: "lead",
          reason: "Orderly for daily bakery orders.",
        },
        styles: [],
      },
    });
    const calls = renderWithApi(<LookStep project={liveProject} />, {
      ...server,
      "design.pick": () => null,
    });

    const section = await screen.findByRole("region", { name: copy.project.look.title });
    const useButton = within(section).getByRole("button", { name: copy.project.styler.useLook });
    expect(useButton).toBeDisabled();

    await userEvent.click(
      within(section).getByRole("button", { name: copy.project.styler.surprise })
    );
    expect(useButton).toBeEnabled();

    await userEvent.click(useButton);
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          path: "design.pick",
          input: expect.objectContaining({
            id: 7,
            point: expect.objectContaining({ axes: expect.any(Object) }),
          }),
        })
      )
    );
  });
});
