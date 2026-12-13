import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { copy } from "../../data/copy";
import { formatDate } from "../../utils/formatDate";
import { pathTo } from "../../utils/routes";
import { AccessStep } from "../AccessStep";
import { ProjectWorkspace } from "../ProjectWorkspace";
import {
  anAppInvite,
  ApiFailure,
  aProject,
  aProjectAccess,
  noTime,
  noUsage,
  projectServer,
  renderWithApi,
} from "./fakeApi";

const liveProject = aProject({
  id: 7,
  slug: "invoices",
  name: "Invoices",
  status: "live",
  previewUrl: "https://invoices.apps.schmeide.com",
});

const invitedAt = new Date("2026-11-10T10:00:00Z");
const resentAt = new Date("2026-11-12T10:00:00Z");
const acceptedAt = new Date("2026-11-11T10:00:00Z");
const lastSignInAt = new Date("2026-11-15T10:00:00Z");

describe("AccessStep (#57)", () => {
  it("shows just the owner state with invited mode selected, public-parts note, and zero primary buttons", async () => {
    renderWithApi(
      <AccessStep project={liveProject} />,
      projectServer({
        project: liveProject,
        access: aProjectAccess({ mode: "invited", userKinds: [], invites: [] }),
      })
    );

    const section = screen.getByRole("region", { name: copy.project.access.title });
    expect(section).toHaveAttribute("id", "access");
    expect(within(section).getByText(copy.project.access.publicPartsNote)).toBeVisible();

    const invitedRadio = await within(section).findByRole("radio", {
      name: new RegExp(copy.project.access.modes.invited.label),
    });
    const anyoneRadio = within(section).getByRole("radio", {
      name: new RegExp(copy.project.access.modes.anyone.label),
    });
    expect(invitedRadio).toBeChecked();
    expect(anyoneRadio).not.toBeChecked();

    expect(within(section).getByText(copy.project.access.listEmpty)).toBeVisible();
    expect(within(section).queryByLabelText(copy.project.access.kindLabel)).toBeNull();
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });

  it("invites someone by email without a kind dropdown when userKinds is empty", async () => {
    const calls = renderWithApi(
      <AccessStep project={liveProject} />,
      projectServer({
        project: liveProject,
        access: aProjectAccess({ mode: "invited", userKinds: [], invites: [] }),
      })
    );

    const section = screen.getByRole("region", { name: copy.project.access.title });
    const emailInput = await within(section).findByLabelText(copy.project.access.emailLabel);
    expect(emailInput).toHaveAttribute("type", "email");
    expect(emailInput).toBeRequired();

    await userEvent.type(emailInput, "alex@example.com");
    await userEvent.click(
      within(section).getByRole("button", { name: copy.project.access.sendInvite })
    );

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.inviteAppUser",
        input: { id: 7, email: "alex@example.com" },
      })
    );
    expect(await within(section).findByText("alex@example.com")).toBeVisible();
    expect(
      within(section).getByText(copy.project.access.inviteSent("alex@example.com"))
    ).toBeVisible();
    expect(emailInput).toHaveValue("");
    expect(within(section).queryByText("member")).toBeNull();
  });

  it("omits the kind dropdown and passes the sole kind when userKinds has one entry", async () => {
    const calls = renderWithApi(
      <AccessStep project={liveProject} />,
      projectServer({
        project: liveProject,
        access: aProjectAccess({
          mode: "invited",
          userKinds: ["Staff member"],
          invites: [],
        }),
      })
    );

    const section = screen.getByRole("region", { name: copy.project.access.title });
    const emailInput = await within(section).findByLabelText(copy.project.access.emailLabel);
    expect(within(section).queryByLabelText(copy.project.access.kindLabel)).toBeNull();

    await userEvent.type(emailInput, "sam@example.com");
    await userEvent.click(
      within(section).getByRole("button", { name: copy.project.access.sendInvite })
    );

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.inviteAppUser",
        input: { id: 7, email: "sam@example.com", kind: "Staff member" },
      })
    );
    expect(await within(section).findByText("sam@example.com")).toBeVisible();
    expect(within(section).getByText("Staff member")).toBeVisible();
  });

  it("shows a kind of person selector when userKinds has multiple entries and sends the chosen kind", async () => {
    const calls = renderWithApi(
      <AccessStep project={liveProject} />,
      projectServer({
        project: liveProject,
        access: aProjectAccess({
          mode: "invited",
          userKinds: ["Staff member", "Accountant"],
          invites: [],
        }),
      })
    );

    const section = screen.getByRole("region", { name: copy.project.access.title });
    const kindSelect = await within(section).findByLabelText(copy.project.access.kindLabel);
    expect(kindSelect).toHaveValue("Staff member");

    await userEvent.selectOptions(kindSelect, "Accountant");
    await userEvent.type(
      within(section).getByLabelText(copy.project.access.emailLabel),
      "pat@example.com"
    );
    await userEvent.click(
      within(section).getByRole("button", { name: copy.project.access.sendInvite })
    );

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.inviteAppUser",
        input: { id: 7, email: "pat@example.com", kind: "Accountant" },
      })
    );
    const list = await within(section).findByRole("list", {
      name: copy.project.access.listTitle,
    });
    expect(within(list).getByText("pat@example.com")).toBeVisible();
    expect(within(list).getByText("Accountant")).toBeVisible();
  });

  it("validates email inline and surfaces duplicate email errors from the server", async () => {
    const calls = renderWithApi(<AccessStep project={liveProject} />, {
      ...projectServer({
        project: liveProject,
        access: aProjectAccess({ mode: "invited", invites: [] }),
      }),
      "projects.inviteAppUser": () => {
        throw new ApiFailure("BAD_REQUEST", "That person has already been invited to this app.");
      },
    });

    const section = screen.getByRole("region", { name: copy.project.access.title });
    const emailInput = await within(section).findByLabelText(copy.project.access.emailLabel);

    // Invalid email blocked client-side before hitting the API.
    await userEvent.type(emailInput, "not-an-email");
    await userEvent.click(
      within(section).getByRole("button", { name: copy.project.access.sendInvite })
    );
    expect(within(section).getByText(copy.project.access.emailMissing)).toBeVisible();
    expect(calls.some((call) => call.path === "projects.inviteAppUser")).toBe(false);

    // Valid email triggers server duplicate error.
    await userEvent.clear(emailInput);
    await userEvent.type(emailInput, "dup@example.com");
    await userEvent.click(
      within(section).getByRole("button", { name: copy.project.access.sendInvite })
    );

    const alert = await within(section).findByRole("alert");
    expect(alert).toHaveTextContent("That person has already been invited to this app.");
  });

  it("shows waiting vs accepted status, resent date, last sign-in, and kind badges appropriately", async () => {
    renderWithApi(
      <AccessStep project={liveProject} />,
      projectServer({
        project: liveProject,
        access: aProjectAccess({
          mode: "invited",
          userKinds: ["Staff member", "Accountant"],
          invites: [
            anAppInvite({
              id: 10,
              email: "waiting@example.com",
              kind: "Staff member",
              invitedAt,
              resentAt,
              acceptedAt: null,
              lastSignInAt: null,
            }),
            anAppInvite({
              id: 11,
              email: "active@example.com",
              kind: "Accountant",
              invitedAt,
              resentAt: null,
              acceptedAt,
              lastSignInAt,
            }),
          ],
        }),
      })
    );

    const section = screen.getByRole("region", { name: copy.project.access.title });
    const list = await within(section).findByRole("list", {
      name: copy.project.access.listTitle,
    });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);

    const waitingRow = items[0];
    expect(within(waitingRow).getByText("waiting@example.com")).toBeVisible();
    expect(within(waitingRow).getByText("Staff member")).toBeVisible();
    expect(
      within(waitingRow).getByText(copy.project.access.statusWaiting(formatDate(invitedAt)))
    ).toBeVisible();
    expect(
      within(waitingRow).getByText(copy.project.access.statusResent(formatDate(resentAt)))
    ).toBeVisible();
    expect(within(waitingRow).getByText(copy.project.access.neverSignedIn)).toBeVisible();

    const acceptedRow = items[1];
    expect(within(acceptedRow).getByText("active@example.com")).toBeVisible();
    expect(within(acceptedRow).getByText("Accountant")).toBeVisible();
    expect(
      within(acceptedRow).getByText(copy.project.access.statusAccepted(formatDate(acceptedAt)))
    ).toBeVisible();
    expect(
      within(acceptedRow).getByText(copy.project.access.lastSignIn(formatDate(lastSignInAt)))
    ).toBeVisible();
  });

  it("resends an invitation and removes an invited person with clear confirmations", async () => {
    const calls = renderWithApi(
      <AccessStep project={liveProject} />,
      projectServer({
        project: liveProject,
        access: aProjectAccess({
          mode: "invited",
          invites: [
            anAppInvite({
              id: 21,
              email: "taylor@example.com",
              kind: "member",
              invitedAt,
              resentAt: null,
              acceptedAt: null,
              lastSignInAt: null,
            }),
          ],
        }),
      })
    );

    const section = screen.getByRole("region", { name: copy.project.access.title });
    const list = await within(section).findByRole("list", {
      name: copy.project.access.listTitle,
    });
    const row = within(list).getByRole("listitem");

    await userEvent.click(within(row).getByRole("button", { name: copy.project.access.resend }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.resendAppInvite",
        input: { id: 7, inviteId: 21 },
      })
    );
    expect(await within(row).findByText(copy.project.access.resentConfirm)).toBeVisible();

    await userEvent.click(within(row).getByRole("button", { name: copy.project.access.remove }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.removeAppInvite",
        input: { id: 7, inviteId: 21 },
      })
    );
    expect(within(section).queryByText("taylor@example.com")).toBeNull();
    expect(
      within(section).getByText(copy.project.access.removedConfirm("taylor@example.com"))
    ).toBeVisible();
    expect(within(section).getByText(copy.project.access.listEmpty)).toBeVisible();
  });

  it("requires confirmation before switching to Anyone with the link, allows cancel, saves on confirm, and switches back immediately", async () => {
    const calls = renderWithApi(
      <AccessStep project={liveProject} />,
      projectServer({
        project: liveProject,
        access: aProjectAccess({ mode: "invited", invites: [] }),
      })
    );

    const section = screen.getByRole("region", { name: copy.project.access.title });
    const invitedRadio = await within(section).findByRole("radio", {
      name: new RegExp(copy.project.access.modes.invited.label),
    });
    const anyoneRadio = within(section).getByRole("radio", {
      name: new RegExp(copy.project.access.modes.anyone.label),
    });

    // Clicking "Anyone with the link" asks for confirmation without calling the API yet.
    await userEvent.click(anyoneRadio);
    expect(calls.some((call) => call.path === "projects.setAccessMode")).toBe(false);
    expect(within(section).getByText(copy.project.access.confirmAnyoneTitle)).toBeVisible();
    expect(within(section).getByText(copy.project.access.confirmAnyoneBody)).toBeVisible();

    // Canceling returns to "Only people I invite" without calling the API.
    await userEvent.click(
      within(section).getByRole("button", { name: copy.project.access.confirmAnyoneCancel })
    );
    expect(within(section).queryByText(copy.project.access.confirmAnyoneTitle)).toBeNull();
    expect(invitedRadio).toBeChecked();
    expect(calls.some((call) => call.path === "projects.setAccessMode")).toBe(false);

    // Confirming saves mode: "anyone".
    await userEvent.click(anyoneRadio);
    await userEvent.click(
      within(section).getByRole("button", { name: copy.project.access.confirmAnyoneYes })
    );
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.setAccessMode",
        input: { id: 7, mode: "anyone" },
      })
    );
    expect(anyoneRadio).toBeChecked();
    expect(within(section).queryByText(copy.project.access.confirmAnyoneTitle)).toBeNull();
    expect(within(section).getByText(copy.project.access.modeSavedAnyone)).toBeVisible();
    expect(within(section).getByText(copy.project.access.inviteOpenNote)).toBeVisible();

    // Switching back to "Only people I invite" saves immediately without confirmation.
    await userEvent.click(invitedRadio);
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.setAccessMode",
        input: { id: 7, mode: "invited" },
      })
    );
    expect(invitedRadio).toBeChecked();
    expect(within(section).getByText(copy.project.access.modeSavedInvited)).toBeVisible();
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });

  it("keeps existing invited people visible with a note when Anyone with the link is active", async () => {
    renderWithApi(
      <AccessStep project={liveProject} />,
      projectServer({
        project: liveProject,
        access: aProjectAccess({
          mode: "anyone",
          invites: [
            anAppInvite({
              id: 30,
              email: "saved@example.com",
              kind: "member",
              invitedAt,
            }),
          ],
        }),
      })
    );

    const section = screen.getByRole("region", { name: copy.project.access.title });
    expect(await within(section).findByText(copy.project.access.inviteOpenNote)).toBeVisible();
    expect(within(section).getByText(copy.project.access.inviteOpenListNote)).toBeVisible();
    expect(within(section).getByText("saved@example.com")).toBeVisible();
  });

  it("disables Anyone with the link and explains why when requiresSignIn is true (#266)", async () => {
    const calls = renderWithApi(
      <AccessStep project={liveProject} />,
      projectServer({
        project: liveProject,
        access: aProjectAccess({
          mode: "invited",
          requiresSignIn: true,
          openNeedsLockOnPromote: false,
        }),
      })
    );

    const section = screen.getByRole("region", { name: copy.project.access.title });
    const invitedRadio = await within(section).findByRole("radio", {
      name: new RegExp(copy.project.access.modes.invited.label),
    });
    const anyoneRadio = within(section).getByRole("radio", {
      name: new RegExp(copy.project.access.modes.anyone.label),
    });

    expect(invitedRadio).toBeChecked();
    expect(invitedRadio).toBeEnabled();
    expect(anyoneRadio).toBeDisabled();
    expect(within(section).getByText(copy.project.access.guardrailsTitle)).toBeVisible();
    expect(within(section).getByText(copy.project.access.guardrailsNote)).toBeVisible();
    expect(within(section).queryByText(copy.project.access.openNeedsLockTitle)).toBeNull();

    await userEvent.click(anyoneRadio);
    expect(within(section).queryByText(copy.project.access.confirmAnyoneTitle)).toBeNull();
    expect(calls.some((call) => call.path === "projects.setAccessMode")).toBe(false);
  });

  it("shows the lock-on-promote notice when openNeedsLockOnPromote is true and lets the owner switch to invited (#266)", async () => {
    const calls = renderWithApi(
      <AccessStep project={liveProject} />,
      projectServer({
        project: liveProject,
        access: aProjectAccess({
          mode: "anyone",
          requiresSignIn: true,
          openNeedsLockOnPromote: true,
        }),
      })
    );

    const section = screen.getByRole("region", { name: copy.project.access.title });
    const invitedRadio = await within(section).findByRole("radio", {
      name: new RegExp(copy.project.access.modes.invited.label),
    });
    const anyoneRadio = within(section).getByRole("radio", {
      name: new RegExp(copy.project.access.modes.anyone.label),
    });

    expect(anyoneRadio).toBeChecked();
    expect(anyoneRadio).toBeDisabled();
    expect(invitedRadio).toBeEnabled();
    expect(within(section).getByText(copy.project.access.openNeedsLockTitle)).toBeVisible();
    expect(within(section).getByText(copy.project.access.openNeedsLockNote)).toBeVisible();

    await userEvent.click(invitedRadio);
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.setAccessMode",
        input: { id: 7, mode: "invited" },
      })
    );
    expect(invitedRadio).toBeChecked();
    expect(within(section).queryByText(copy.project.access.openNeedsLockTitle)).toBeNull();
  });

  it("shows the open-will-lock notice on the app home and beside Promote when openNeedsLockOnPromote is true (#266)", async () => {
    const appWithStaging = aProject({
      ...liveProject,
      stagingUrl: "https://invoices-staging.apps.schmeide.com",
      productionCommit: "1".repeat(40),
      stagingCommit: "2".repeat(40),
    });

    renderWithApi(
      <ProjectWorkspace
        view="overview"
        project={appWithStaging}
        latestBuild={null}
        latestBuildBy={null}
        latestBuildCostUsd={0}
        queued={[]}
        unreleased={1}
        changes={[]}
        hasIcon={false}
        usage={noUsage}
        time={noTime}
        liveVersion={1}
        workingVersion={2}
        leftOut={[]}
        request=""
        onRequestChange={() => undefined}
        onStop={() => undefined}
      />,
      projectServer({
        project: appWithStaging,
        unreleased: 1,
        access: aProjectAccess({
          mode: "anyone",
          requiresSignIn: true,
          openNeedsLockOnPromote: true,
        }),
      })
    );

    const homeNotice = await screen.findByRole("region", {
      name: copy.project.access.homeOpenLockTitle,
    });
    expect(within(homeNotice).getByText(copy.project.access.homeOpenLockBody)).toBeVisible();
    expect(
      within(homeNotice).getByRole("link", { name: copy.project.access.homeOpenLockLink })
    ).toHaveAttribute("href", `${pathTo("projectSettings", { id: appWithStaging.id })}#access`);

    // Also shown right beside the Promote action.
    expect(screen.getByText(copy.project.release.openLockOnPromote)).toBeVisible();
    expect(screen.getByRole("button", { name: copy.project.release.promote })).toBeVisible();
  });
});
