import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import { pathTo } from "../../utils/routes";
import { HeadsUpList } from "../HeadsUpList";
import { ReadResults } from "../ReadResults";
import { aHeadsUpItem, aProjectHeadsUps, renderWithApi } from "./fakeApi";

const NOTE_ITEM = aHeadsUpItem({
  ruleId: "note.personal_details_privacy",
  level: "note",
  message:
    "A privacy notice page is added to your app saying what it keeps and where information is stored.",
});

const CHECK_ITEM = aHeadsUpItem({
  ruleId: "check.own_site_or_system",
  level: "check",
  message:
    "Schmeide then uses its name, logo, colors, and wording once you confirm it is yours or you have the right to rebuild it.",
  checkWording: "This is mine, or I have the right to rebuild it.",
  confirmed: false,
  confirmedAt: null,
  confirmedBy: null,
});

const CANT_BUILD_ITEM = aHeadsUpItem({
  ruleId: "cant_build.scrape_without_permission",
  level: "cant_build",
  message:
    "Schmeide cannot build apps that collect or scrape information from someone else's site or service without permission.",
  alternatives: [
    "Upload a file of your own records",
    "Connect only where the service allows an export",
  ],
});

describe("HeadsUpList (#50)", () => {
  it("renders Note, Check, and Can't build with both an aria-hidden icon and a visible level word", () => {
    renderWithApi(
      <HeadsUpList items={[NOTE_ITEM, CHECK_ITEM, CANT_BUILD_ITEM]} projectId={7} />,
      {}
    );

    const cards = screen.getAllByRole("listitem");
    expect(cards.length).toBeGreaterThanOrEqual(3);

    for (const [level, message] of [
      [copy.project.headsUps.levels.note, NOTE_ITEM.message],
      [copy.project.headsUps.levels.check, CHECK_ITEM.message],
      [copy.project.headsUps.levels.cant_build, CANT_BUILD_ITEM.message],
    ] as const) {
      const label = screen.getByText(level);
      expect(label).toBeVisible();
      const icon = label.parentElement?.querySelector("svg");
      expect(icon).not.toBeNull();
      expect(icon).toHaveAttribute("aria-hidden", "true");
      expect(screen.getByText(message)).toBeVisible();
    }
  });

  it("shows the standing general-information disclaimer with a link to Acceptable use", () => {
    renderWithApi(<HeadsUpList items={[NOTE_ITEM]} projectId={7} />, {});

    expect(screen.getByText(copy.project.headsUps.disclaimer)).toBeVisible();
    const link = screen.getByRole("link", { name: copy.project.headsUps.acceptableUseLink });
    expect(link).toHaveAttribute("href", pathTo("acceptableUse"));
  });

  it("ticks a Check to call projects.confirmCheck and displays the confirmed state", async () => {
    const confirmedDate = new Date("2026-11-16T10:00:00Z");
    const calls = renderWithApi(<HeadsUpList items={[CHECK_ITEM]} projectId={7} />, {
      "projects.confirmCheck": () =>
        aProjectHeadsUps({
          headsUps: [
            {
              ...CHECK_ITEM,
              confirmed: true,
              confirmedAt: confirmedDate,
              confirmedBy: "user-olive",
            },
          ],
          confirmations: [
            {
              id: 1,
              ruleId: CHECK_ITEM.ruleId,
              ruleVersion: CHECK_ITEM.ruleVersion,
              wording: CHECK_ITEM.checkWording!,
              confirmedBy: "user-olive",
              confirmedAt: confirmedDate,
            },
          ],
        }),
    });

    const checkbox = screen.getByRole("checkbox", { name: CHECK_ITEM.checkWording });
    expect(checkbox).not.toBeChecked();
    await userEvent.click(checkbox);

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.confirmCheck",
        input: { id: 7, ruleId: CHECK_ITEM.ruleId },
      })
    );
    expect(
      await screen.findByText(copy.project.headsUps.confirmedOn("Nov 16, 2026"))
    ).toBeVisible();
    expect(screen.queryByRole("checkbox", { name: CHECK_ITEM.checkWording })).toBeNull();
  });

  it("renders alternatives for Can't build and invokes onPickAlternative when clicked", async () => {
    const onPickAlternative = vi.fn();
    renderWithApi(
      <HeadsUpList items={[CANT_BUILD_ITEM]} projectId={7} onPickAlternative={onPickAlternative} />,
      {}
    );

    expect(screen.getByText(copy.project.headsUps.alternativesHeading)).toBeVisible();
    const firstAlt = screen.getByRole("button", { name: "Upload a file of your own records" });
    const secondAlt = screen.getByRole("button", {
      name: "Connect only where the service allows an export",
    });
    expect(firstAlt).toBeVisible();
    expect(secondAlt).toBeVisible();
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);

    await userEvent.click(firstAlt);
    expect(onPickAlternative).toHaveBeenCalledWith("Upload a file of your own records");
  });

  it("renders heads-ups inside ReadResults before Add to my plan", () => {
    renderWithApi(
      <ReadResults
        sourceLabel="invoice.png"
        ownershipNote={copy.attachments.whose.mineCheckNote}
        proposals={[
          {
            id: "keeps-0",
            group: "keeps",
            section: "keeps",
            text: "Client email addresses",
            sourceLabel: "invoice.png",
            checked: true,
          },
        ]}
        headsUps={[NOTE_ITEM]}
        projectId={7}
        onAddToPlan={async () => {}}
        onDismiss={() => {}}
      />,
      {}
    );

    const region = screen.getByRole("region", { name: copy.attachments.results.title });
    const noteText = within(region).getByText(NOTE_ITEM.message);
    const addButton = within(region).getByRole("button", {
      name: copy.attachments.results.addToPlan,
    });
    expect(noteText).toBeVisible();
    expect(
      noteText.compareDocumentPosition(addButton) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
});
