import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import { TakedownNotice } from "../TakedownNotice";
import { aProject, aProjectModeration, renderWithApi } from "./fakeApi";

describe("TakedownNotice", () => {
  it("shows reason, explanation, copying counter-notice guidance, and lets the owner appeal", async () => {
    let current = aProjectModeration({
      reason: "copies_my_work",
      explanation: "The storefront uses photos copied from another catalog.",
      isCopyingDispute: true,
      canAppeal: true,
      status: "offline",
    });

    const calls = renderWithApi(
      <TakedownNotice project={aProject({ id: 7, status: "taken_offline" })} />,
      {
        "projects.moderation": () => current,
        "projects.appealTakedown": (input) => {
          current = aProjectModeration({
            ...current,
            status: "appealed",
            appealText: String(input.message),
            appealedAt: new Date("2026-11-17T10:00:00Z"),
            canAppeal: false,
          });
          return current;
        },
      }
    );

    expect(
      await screen.findByRole("heading", { name: copy.moderation.owner.title })
    ).toBeInTheDocument();
    expect(screen.getByText(copy.moderation.reasons.copies_my_work)).toBeInTheDocument();
    expect(
      screen.getByText("The storefront uses photos copied from another catalog.")
    ).toBeInTheDocument();
    expect(screen.getByText(copy.moderation.owner.copyingNotice)).toBeInTheDocument();
    expect(screen.getByText(copy.moderation.owner.dataKept)).toBeInTheDocument();

    // Empty appeal is rejected client-side.
    await userEvent.click(screen.getByRole("button", { name: copy.moderation.owner.appealAction }));
    expect(await screen.findByRole("alert")).toHaveTextContent(copy.moderation.owner.appealMissing);
    expect(calls.filter((call) => call.path === "projects.appealTakedown")).toEqual([]);

    // Submitting a real appeal sends the mutation and shows the pending state.
    await userEvent.type(
      screen.getByLabelText(copy.moderation.owner.appealLabel),
      "We took those photos ourselves and own the rights."
    );
    await userEvent.click(screen.getByRole("button", { name: copy.moderation.owner.appealAction }));

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.appealTakedown",
        input: { id: 7, message: "We took those photos ourselves and own the rights." },
      })
    );
    expect(
      await screen.findByRole("heading", { name: copy.moderation.owner.appealPendingTitle })
    ).toBeInTheDocument();
    expect(
      screen.getByText("We took those photos ourselves and own the rights.")
    ).toBeInTheDocument();
  });

  it("shows a recorded appeal outcome when upheld or restored", async () => {
    renderWithApi(<TakedownNotice project={aProject({ id: 7, status: "taken_offline" })} />, {
      "projects.moderation": () =>
        aProjectModeration({
          reason: "impersonation",
          explanation: "Uses another company's name.",
          status: "upheld",
          appealText: "We have the same initials.",
          appealOutcome: "The site still copies the other company's branding.",
          canAppeal: false,
          isCopyingDispute: false,
        }),
    });

    expect(
      await screen.findByText("The site still copies the other company's branding.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: copy.moderation.owner.appealAction })).toBeNull();
    expect(screen.queryByText(copy.moderation.owner.copyingNotice)).toBeNull();
  });

  it("renders nothing for a normal live app with no moderation history", async () => {
    const { container } = {
      container: document.body,
    };
    renderWithApi(<TakedownNotice project={aProject({ id: 7, status: "live" })} />, {
      "projects.moderation": () => null,
    });
    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: copy.moderation.owner.title })).toBeNull();
      expect(
        screen.queryByRole("heading", { name: copy.moderation.owner.resolvedTitle })
      ).toBeNull();
    });
    expect(container.querySelector("section")).toBeNull();
  });
});
