import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import type { BuildEstimate, PlannedFeature, SpecSections } from "../../trpc";
import { SpecStep } from "../SpecStep";
import {
  aHeadsUpItem,
  aProject,
  aProjectHeadsUps,
  aProjectTier,
  projectServer,
  renderWithApi,
} from "./fakeApi";

const SECTIONS: SpecSections = {
  whatItDoes: [
    { text: "Create an invoice for a client", planItemId: 21 },
    { text: "Mark invoices as paid", planItemId: null },
  ],
  screens: [{ text: "Invoice list", planItemId: 22 }],
  whatItKeeps: [{ text: "Client names and invoice totals", planItemId: 23 }],
  whoUsesIt: [{ text: "Plumber on a phone", planItemId: 24 }],
  later: [{ text: "Export monthly totals to CSV", planItemId: 25 }],
};

const ESTIMATE: BuildEstimate = {
  minutesLow: 3,
  minutesHigh: 5,
  costLowUsd: 0.6,
  costHighUsd: 1.0,
  sampleSize: 0,
  basis: "baseline",
};

const CHECKS: readonly PlannedFeature[] = [
  {
    number: 1,
    name: "Create an invoice",
    checks: [
      {
        id: "F1.1",
        given: "A client exists.",
        steps: ["Open New invoice.", "Enter $120 and press Save."],
        expect: "The invoice appears in the list.",
      },
    ],
  },
  {
    number: 2,
    name: "Mark invoices as paid",
    checks: [
      {
        id: "F2.1",
        given: "An unpaid invoice exists.",
        steps: ["Press Mark paid."],
        expect: "The invoice shows Paid.",
      },
    ],
  },
];

const MARKDOWN_SPEC = "## Features\n- Keep a list of clients\n\n## Screens\n- Client list";

describe("SpecStep", () => {
  it("renders structured spec sections, separate later list, and attached acceptance checks", async () => {
    const project = aProject({
      status: "spec_ready",
      spec: MARKDOWN_SPEC,
      specSections: SECTIONS,
    });
    renderWithApi(
      <SpecStep
        project={project}
        specSections={SECTIONS}
        estimate={ESTIMATE}
        onChangeFeatures={vi.fn()}
        onFixItem={vi.fn()}
      />,
      projectServer({ project, checks: CHECKS, specSections: SECTIONS, estimate: ESTIMATE })
    );

    expect(
      screen.getByRole("heading", { name: copy.project.specSections.whatItDoes })
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: copy.project.specSections.screens })).toBeVisible();
    expect(
      screen.getByRole("heading", { name: copy.project.specSections.whatItKeeps })
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { name: copy.project.specSections.whoUsesIt })
    ).toBeVisible();

    const laterRegion = screen.getByRole("region", {
      name: copy.project.specSections.laterTitle,
    });
    expect(within(laterRegion).getByText("Export monthly totals to CSV")).toBeVisible();
    expect(within(laterRegion).getByText(copy.project.specSections.laterIntro)).toBeVisible();

    // Acceptance checks attach under each feature in "What it does" when counts match.
    const checkSummaries = await screen.findAllByText(copy.project.specChecks.title);
    expect(checkSummaries).toHaveLength(2);
    expect(screen.queryByRole("heading", { name: copy.project.specChecks.listTitle })).toBeNull();
  });

  it("falls back cleanly to raw Markdown when specSections is null", () => {
    const project = aProject({
      status: "spec_ready",
      spec: MARKDOWN_SPEC,
      specSections: null,
    });
    renderWithApi(
      <SpecStep project={project} specSections={null} onChangeFeatures={vi.fn()} />,
      projectServer({ project })
    );

    expect(screen.getByRole("heading", { name: "Features" })).toBeVisible();
    expect(screen.getByText("Keep a list of clients")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Screens" })).toBeVisible();
    expect(screen.getByText("Client list")).toBeVisible();
    expect(screen.queryByRole("region", { name: copy.project.specSections.laterTitle })).toBeNull();
  });

  it("shows the cost and time estimate with overrun note before Approve and build", () => {
    const project = aProject({ status: "spec_ready", spec: MARKDOWN_SPEC });
    renderWithApi(
      <SpecStep project={project} estimate={ESTIMATE} onChangeFeatures={vi.fn()} />,
      projectServer({ project, estimate: ESTIMATE })
    );

    const estimateRegion = screen.getByRole("region", { name: copy.project.estimate.title });
    expect(
      within(estimateRegion).getByText("About 3 to 5 minutes and about $0.60 to $1.00.")
    ).toBeVisible();
    expect(within(estimateRegion).getByText(copy.project.estimate.overrunNote)).toBeVisible();

    const approve = screen.getByRole("button", { name: copy.project.approve });
    expect(
      estimateRegion.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    // Preserve single primary action invariant.
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(1);
    expect(approve).toHaveAttribute("data-variant", "primary");
  });

  it("formats equal estimate bounds without repeating the number", () => {
    const project = aProject({ status: "spec_ready", spec: MARKDOWN_SPEC });
    const equalEstimate: BuildEstimate = {
      minutesLow: 3,
      minutesHigh: 3,
      costLowUsd: 0.75,
      costHighUsd: 0.75,
      sampleSize: 6,
      basis: "history",
    };
    renderWithApi(
      <SpecStep project={project} estimate={equalEstimate} onChangeFeatures={vi.fn()} />,
      projectServer({ project, estimate: equalEstimate })
    );

    expect(screen.getByText("About 3 minutes and about $0.75.")).toBeVisible();
  });

  it("offers Fix this only on lines with a planItemId and invokes onFixItem with that id", async () => {
    const onFixItem = vi.fn();
    const project = aProject({
      status: "spec_ready",
      spec: MARKDOWN_SPEC,
      specSections: SECTIONS,
    });
    renderWithApi(
      <SpecStep
        project={project}
        specSections={SECTIONS}
        onChangeFeatures={vi.fn()}
        onFixItem={onFixItem}
      />,
      projectServer({ project, specSections: SECTIONS })
    );

    // Line with planItemId: 21 gets a "Fix this" button.
    const fixInvoice = screen.getByRole("button", {
      name: copy.project.specFixItemName("Create an invoice for a client"),
    });
    await userEvent.click(fixInvoice);
    expect(onFixItem).toHaveBeenCalledWith(21);

    // Later line with planItemId: 25 also gets a "Fix this" button.
    const fixLater = screen.getByRole("button", {
      name: copy.project.specFixItemName("Export monthly totals to CSV"),
    });
    await userEvent.click(fixLater);
    expect(onFixItem).toHaveBeenCalledWith(25);

    // Line with planItemId: null does NOT get a "Fix this" button.
    expect(
      screen.queryByRole("button", {
        name: copy.project.specFixItemName("Mark invoices as paid"),
      })
    ).toBeNull();
  });

  it("prints the spec when Print this spec is pressed", async () => {
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});
    const project = aProject({ status: "spec_ready", spec: MARKDOWN_SPEC });
    renderWithApi(
      <SpecStep project={project} onChangeFeatures={vi.fn()} />,
      projectServer({ project })
    );

    const printButton = screen.getByRole("button", { name: copy.project.printSpec });
    expect(printButton).not.toHaveAttribute("data-variant", "primary");
    await userEvent.click(printButton);
    expect(printSpy).toHaveBeenCalledTimes(1);
    printSpy.mockRestore();
  });

  it("shows specError clearly and lets the user retry writing the spec", async () => {
    const project = aProject({
      status: "draft",
      features: "Keep a list of clients",
      spec: null,
      specError: "timed_out",
    });
    const calls = renderWithApi(
      <SpecStep project={project} specError="timed_out" onChangeFeatures={vi.fn()} />,
      {
        ...projectServer({ project }),
        "projects.generateSpec": () => aProject({ status: "spec_generating" }),
      }
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(copy.project.specFailed.timed_out);
    await userEvent.click(screen.getByRole("button", { name: copy.project.specRetry }));
    await waitFor(() =>
      expect(calls).toContainEqual({ path: "projects.generateSpec", input: { id: 7 } })
    );
  });

  it("shows the working indicator while writing the spec", () => {
    const project = aProject({ status: "spec_generating" });
    renderWithApi(
      <SpecStep project={project} onChangeFeatures={vi.fn()} />,
      projectServer({ project })
    );

    const writing = screen.getByText(copy.project.specWriting);
    expect(within(writing).getByTestId("working")).toHaveAttribute("aria-hidden", "true");
  });

  it("falls back to listing checks at the bottom when feature counts do not match", async () => {
    const project = aProject({
      status: "spec_ready",
      spec: MARKDOWN_SPEC,
      specSections: SECTIONS,
    });
    renderWithApi(
      <SpecStep project={project} specSections={SECTIONS} onChangeFeatures={vi.fn()} />,
      projectServer({ project, checks: [CHECKS[0]], specSections: SECTIONS })
    );

    expect(
      await screen.findByRole("heading", { name: copy.project.specChecks.listTitle })
    ).toBeVisible();
    expect(screen.getByText(CHECKS[0].name)).toBeVisible();
  });

  it("disables Approve, Fix this, and Change the requests while approving", async () => {
    let release: (value: unknown) => void = () => {};
    const project = aProject({
      status: "spec_ready",
      spec: MARKDOWN_SPEC,
      specSections: SECTIONS,
    });
    renderWithApi(
      <SpecStep
        project={project}
        specSections={SECTIONS}
        onChangeFeatures={vi.fn()}
        onFixItem={vi.fn()}
      />,
      {
        ...projectServer({ project, specSections: SECTIONS }),
        "projects.approveSpec": () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      }
    );

    await userEvent.click(screen.getByRole("button", { name: copy.project.approve }));

    expect(await screen.findByRole("button", { name: copy.project.approving })).toBeDisabled();
    expect(screen.getByRole("button", { name: copy.project.changeFeatures })).toBeDisabled();
    expect(
      screen.getByRole("button", {
        name: copy.project.specFixItemName("Create an invoice for a client"),
      })
    ).toBeDisabled();

    release({ project: aProject({ status: "building" }) });
  });

  it("renders MockupsStep after LookStep and before Approve and build when design team is enabled", async () => {
    const project = aProject({
      status: "spec_ready",
      spec: MARKDOWN_SPEC,
      specSections: SECTIONS,
    });
    renderWithApi(
      <SpecStep project={project} specSections={SECTIONS} onChangeFeatures={vi.fn()} />,
      projectServer({
        project,
        specSections: SECTIONS,
        design: { enabled: true, current: null, styles: [] },
      })
    );

    const lookHeading = await screen.findByRole("heading", { name: copy.project.styler.title });
    const mockupsHeading = await screen.findByRole("heading", {
      name: copy.project.mockups.title,
    });
    const approve = screen.getByRole("button", { name: copy.project.approve });

    expect(
      lookHeading.compareDocumentPosition(mockupsHeading) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      mockupsHeading.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    // Single primary action invariant still holds with LookStep and MockupsStep visible.
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(1);
    expect(approve).toHaveAttribute("data-variant", "primary");
  });

  it("shows the tier summary under Before you approve and blocks approval for cant_build", async () => {
    const onChangeFeatures = vi.fn();
    const project = aProject({ status: "spec_ready", spec: MARKDOWN_SPEC });
    const cantBuildTier = aProjectTier({
      projectId: project.id,
      tier: "cant_build",
      causes: [
        {
          ruleId: "data.clinical_records",
          tier: "cant_build",
          category: "data",
          label: "Clinical records, diagnoses, prescriptions, or dosing",
          explanation: "Schmeide cannot build apps that keep clinical medical records.",
          matchedText: "Patient diagnoses and prescriptions",
          source: "plan_item",
          planItemId: 31,
          alternative:
            "Build an appointment scheduler that leaves clinical records in a medical system.",
        },
      ],
    });
    renderWithApi(
      <SpecStep
        project={project}
        tier={cantBuildTier}
        onChangeFeatures={onChangeFeatures}
        onFixItem={vi.fn()}
      />,
      projectServer({ project, tier: cantBuildTier })
    );

    const tierRegion = screen.getByRole("region", { name: copy.project.tier.title });
    expect(within(tierRegion).getByText(copy.project.tier.labels.cant_build)).toBeVisible();
    expect(screen.getByRole("button", { name: copy.project.approve })).toBeDisabled();

    const changeButton = screen.getByRole("button", { name: copy.project.changeFeatures });
    expect(changeButton).toHaveAttribute("data-variant", "primary");
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(1);
    await userEvent.click(changeButton);
    expect(onChangeFeatures).toHaveBeenCalledTimes(1);
  });

  it("allows approval for guardrails tier while explaining the included guardrails", () => {
    const project = aProject({ status: "spec_ready", spec: MARKDOWN_SPEC });
    const guardrailsTier = aProjectTier({
      projectId: project.id,
      tier: "guardrails",
      causes: [
        {
          ruleId: "data.customer_contacts",
          tier: "guardrails",
          category: "data",
          label: "Customer or client contact details",
          explanation: "This app keeps customer contact details.",
          matchedText: "Client email addresses",
          source: "plan_item",
          planItemId: 23,
        },
      ],
    });
    renderWithApi(
      <SpecStep project={project} tier={guardrailsTier} onChangeFeatures={vi.fn()} />,
      projectServer({ project, tier: guardrailsTier })
    );

    const tierRegion = screen.getByRole("region", { name: copy.project.tier.title });
    expect(within(tierRegion).getByText(copy.project.tier.summary.guardrails)).toBeVisible();
    const approve = screen.getByRole("button", { name: copy.project.approve });
    expect(approve).toBeEnabled();
    expect(approve).toHaveAttribute("data-variant", "primary");
  });

  it("collects heads-ups under Before you approve, disables Approve until Checks are ticked, then re-enables Approve (#50)", async () => {
    const project = aProject({ status: "spec_ready", spec: MARKDOWN_SPEC });
    const noteItem = aHeadsUpItem({
      ruleId: "note.personal_details_privacy",
      level: "note",
      message:
        "A privacy notice page is added to your app saying what it keeps and where information is stored.",
    });
    const checkItem = aHeadsUpItem({
      ruleId: "check.own_site_or_system",
      level: "check",
      message:
        "Schmeide then uses its name, logo, colors, and wording once you confirm it is yours or you have the right to rebuild it.",
      checkWording: "This is mine, or I have the right to rebuild it.",
      confirmed: false,
    });
    const headsUps = aProjectHeadsUps({ headsUps: [noteItem, checkItem] });
    const tier = aProjectTier({ projectId: project.id, tier: "build" });

    const calls = renderWithApi(
      <SpecStep project={project} tier={tier} onChangeFeatures={vi.fn()} />,
      projectServer({ project, tier, headsUps })
    );

    const beforeApprove = screen.getByRole("region", { name: copy.project.tier.title });
    expect(await within(beforeApprove).findByText(noteItem.message)).toBeVisible();
    const checkbox = within(beforeApprove).getByRole("checkbox", {
      name: checkItem.checkWording,
    });
    expect(checkbox).not.toBeChecked();

    const approve = screen.getByRole("button", { name: copy.project.approve });
    expect(approve).toBeDisabled();
    expect(screen.getByText(copy.project.headsUps.unconfirmedApproveHint)).toBeVisible();

    await userEvent.click(checkbox);

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.confirmCheck",
        input: { id: project.id, ruleId: checkItem.ruleId },
      })
    );
    await waitFor(() => expect(approve).toBeEnabled());
    expect(screen.queryByText(copy.project.headsUps.unconfirmedApproveHint)).toBeNull();
  });
});
