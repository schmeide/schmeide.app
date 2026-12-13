import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { copy } from "../../data/copy";
import type { Project } from "../../trpc";
import { ChangeForm } from "../ChangeForm";
import { aBuild, aFile, aHeadsUpItem, aProject, aProjectHeadsUps, renderWithApi } from "./fakeApi";

function Harness({
  project = aProject({ status: "live" }),
  note,
}: {
  readonly project?: Project;
  readonly note?: string;
}) {
  const [request, setRequest] = useState("");
  return (
    <ChangeForm project={project} request={request} onRequestChange={setRequest} note={note} />
  );
}

const field = () => screen.getByLabelText(copy.project.changeLabel);
const submit = () => screen.getByRole("button", { name: copy.project.requestChange });

describe("ChangeForm", () => {
  it("stays enabled when the change is empty, then points at the field and sends nothing", async () => {
    const calls = renderWithApi(<Harness />, {
      "projects.requestChange": () => ({ project: aProject(), build: aBuild() }),
    });

    expect(submit()).toBeEnabled();
    await userEvent.click(submit());

    expect(field()).toBeInvalid();
    expect(field()).toHaveAccessibleDescription(copy.project.changeMissing);
    expect(field()).toHaveFocus();
    expect(
      field().compareDocumentPosition(screen.getByText(copy.project.changeMissing)) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it("treats a blank change as empty", async () => {
    const calls = renderWithApi(<Harness />, {
      "projects.requestChange": () => ({ project: aProject(), build: aBuild() }),
    });

    await userEvent.type(field(), "   ");
    await userEvent.click(submit());

    expect(field()).toHaveAccessibleDescription(copy.project.changeMissing);
    expect(calls).toEqual([]);
  });

  it("drops the error once the change is written, and keeps a note on the field", async () => {
    renderWithApi(<Harness note={copy.project.designer.buildsToStaging} />, {
      "projects.requestChange": () => ({ project: aProject(), build: aBuild() }),
    });

    await userEvent.click(submit());
    expect(field()).toHaveAccessibleDescription(
      `${copy.project.changeMissing} ${copy.project.designer.buildsToStaging}`
    );

    await userEvent.type(field(), "Add a logo");
    expect(field()).not.toBeInvalid();
    expect(field()).toHaveAccessibleDescription(copy.project.designer.buildsToStaging);
    expect(screen.queryByText(copy.project.changeMissing)).toBeNull();
  });

  it("sends the change and disables the button while that request is in flight", async () => {
    let release: (value: unknown) => void = () => {};
    const calls = renderWithApi(<Harness />, {
      "projects.requestChange": () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });

    await userEvent.type(field(), "Add a logo");
    await userEvent.click(submit());

    expect(await screen.findByRole("button", { name: copy.project.requesting })).toBeDisabled();
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.requestChange",
        input: { id: 7, request: "Add a logo" },
      })
    );
    release({ project: aProject(), build: aBuild() });
  });

  it("shows a live time and cost estimate as the user writes a change request", async () => {
    const calls = renderWithApi(<Harness />, {
      "projects.requestChange": () => ({ project: aProject(), build: aBuild() }),
      "projects.estimateChange": () => ({
        minutesLow: 2,
        minutesHigh: 4,
        costLowUsd: 0.25,
        costHighUsd: 0.65,
        sampleSize: 0,
        basis: "baseline" as const,
      }),
    });

    await userEvent.type(field(), "Add a due date to each invoice");

    expect(
      await screen.findByText(
        copy.project.estimate.changeLabel("About 2 to 4 minutes and about $0.25 to $0.65.")
      )
    ).toBeVisible();
    expect(calls).toContainEqual({
      path: "projects.estimateChange",
      input: { id: 7, request: "Add a due date to each invoice" },
    });
  });

  it("attaches pictures only (no website input) and passes fileIds in projects.requestChange", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          file: {
            ...aFile({ id: 501, purpose: "in_app", owner: "mine", displayName: "logo.png" }),
          },
        }),
        { status: 201, headers: { "content-type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    const calls = renderWithApi(<Harness />, {
      "projects.requestChange": () => ({ project: aProject(), build: aBuild() }),
    });

    expect(screen.queryByLabelText(copy.attachments.website.label)).toBeNull();

    const logo = new File([new Uint8Array(64)], "logo.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText(copy.attachments.choosePictures), {
      target: { files: [logo] },
    });
    await userEvent.click(screen.getByRole("checkbox", { name: copy.attachments.inAppCheckbox }));
    await userEvent.click(screen.getByRole("button", { name: copy.attachments.whose.mine }));
    expect(await screen.findByText(copy.attachments.purposeInApp)).toBeVisible();

    await userEvent.type(field(), "Put my logo in the header");
    await userEvent.click(submit());

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.requestChange",
        input: { id: 7, request: "Put my logo in the header", fileIds: [501] },
      })
    );
    vi.unstubAllGlobals();
  });

  it("checks draft change text on blur, shows Can't build alternatives, and lets the user adopt one (#50)", async () => {
    const calls = renderWithApi(<Harness />, {
      "projects.requestChange": () => ({ project: aProject(), build: aBuild() }),
      "projects.checkHeadsUp": (input) => {
        if (String(input.text ?? "").includes("Scrape")) {
          return {
            status: "ok" as const,
            ruleVersion: "2026-04-v1",
            headsUps: [
              aHeadsUpItem({
                ruleId: "cant_build.scrape_without_permission",
                level: "cant_build",
                message:
                  "Schmeide cannot build apps that collect or scrape information from someone else's site or service without permission.",
                alternatives: ["Upload a file of your own records"],
                source: "change",
              }),
            ],
          };
        }
        return { status: "ok" as const, ruleVersion: "2026-04-v1", headsUps: [] };
      },
    });

    await userEvent.type(field(), "Scrape competitor prices every morning");
    fireEvent.blur(field());

    expect(
      await screen.findByText(
        "Schmeide cannot build apps that collect or scrape information from someone else's site or service without permission."
      )
    ).toBeVisible();
    expect(calls).toContainEqual({
      path: "projects.checkHeadsUp",
      input: { id: 7, text: "Scrape competitor prices every morning", source: "change" },
    });
    expect(submit()).toBeDisabled();

    await userEvent.click(
      screen.getByRole("button", { name: "Upload a file of your own records" })
    );
    expect(field()).toHaveValue("Upload a file of your own records");
    expect(submit()).toBeEnabled();
  });

  it("lets the owner tick a Check inline on ChangeForm before sending the change (#50)", async () => {
    const checkItem = aHeadsUpItem({
      ruleId: "check.own_media_assets",
      level: "check",
      message:
        "Confirm you own these logos, pictures, or text—or have permission to use them—before putting them into your app.",
      checkWording: "I own these or have permission to use them.",
      source: "change",
    });
    const calls = renderWithApi(<Harness />, {
      "projects.requestChange": () => ({ project: aProject(), build: aBuild() }),
      "projects.checkHeadsUp": () => ({
        status: "ok" as const,
        ruleVersion: "2026-04-v1",
        headsUps: [checkItem],
      }),
      "projects.confirmCheck": () =>
        aProjectHeadsUps({
          headsUps: [
            { ...checkItem, confirmed: true, confirmedAt: new Date("2026-11-16T10:00:00Z") },
          ],
          confirmations: [
            {
              id: 1,
              ruleId: checkItem.ruleId,
              ruleVersion: checkItem.ruleVersion,
              wording: checkItem.checkWording!,
              confirmedBy: "user-olive",
              confirmedAt: new Date("2026-11-16T10:00:00Z"),
            },
          ],
        }),
    });

    await userEvent.type(field(), "Put my logos into the app");
    fireEvent.blur(field());

    const checkbox = await screen.findByRole("checkbox", { name: checkItem.checkWording });
    expect(submit()).toBeDisabled();

    await userEvent.click(checkbox);
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.confirmCheck",
        input: { id: 7, ruleId: checkItem.ruleId },
      })
    );
    await waitFor(() => expect(submit()).toBeEnabled());

    await userEvent.click(submit());
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.requestChange",
        input: { id: 7, request: "Put my logos into the app" },
      })
    );
  });
});
