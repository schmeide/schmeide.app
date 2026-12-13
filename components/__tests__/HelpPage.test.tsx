import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import { signedOut } from "../../utils/session";
import { HelpPage } from "../HelpPage";
import { Routes } from "../Routes";
import {
  aBuild,
  ApiFailure,
  aProject,
  projectServer,
  renderWithApi,
  type Handlers,
} from "./fakeApi";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const PROJECTS = [aProject({ id: 7, name: "Invoices" }), aProject({ id: 12, name: "Bookings" })];

const server = (overrides: Handlers = {}): Handlers => ({
  "support.notice": () => null,
  "projects.list": () => PROJECTS,
  "support.sendHelp": () => ({ id: 1, createdAt: new Date("2026-12-13T10:00:00Z") }),
  "support.recordUnbuildable": () => ({ id: 2, createdAt: new Date("2026-12-13T10:00:00Z") }),
  ...overrides,
});

describe("HelpPage", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/help");
  });

  it("renders the heading and every common question and answer from copy", () => {
    renderWithApi(<HelpPage />, server());

    expect(screen.getByRole("heading", { level: 1, name: copy.routes.help })).toBeVisible();
    const faqRegion = screen.getByRole("region", { name: copy.help.faqTitle });
    for (const item of copy.help.faqs) {
      expect(within(faqRegion).getByText(item.question)).toBeInTheDocument();
      expect(within(faqRegion).getByText(item.answer)).toBeInTheDocument();
    }
  });

  it("shows the known-problem notice banner when the server returns one", async () => {
    renderWithApi(
      <HelpPage />,
      server({
        "support.notice": () => ({
          message: "Builds are taking longer than usual right now.",
          updatedAt: new Date("2026-12-13T09:00:00Z"),
        }),
      })
    );

    const notice = await screen.findByRole("region", { name: copy.help.noticeLabel });
    expect(notice).toHaveTextContent("Builds are taking longer than usual right now.");
  });

  it("omits the notice banner when there is no active notice", async () => {
    renderWithApi(<HelpPage />, server({ "support.notice": () => null }));

    expect(screen.getByRole("heading", { level: 1, name: copy.routes.help })).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: copy.help.noticeLabel })).toBeNull()
    );
  });

  it("asks a signed-out visitor to sign in instead of showing the contact forms", () => {
    window.history.replaceState(null, "", "/help?project=7&subject=Help+with+Invoices+build");
    const calls = renderWithApi(<HelpPage />, server(), signedOut);

    const contact = screen.getByRole("region", { name: copy.help.contact.title });
    expect(within(contact).getByText(copy.help.contact.signedOut)).toBeVisible();
    expect(within(contact).getByRole("link", { name: copy.help.contact.signIn })).toHaveAttribute(
      "href",
      "/sign-in?next=%2Fhelp%3Fproject%3D7%26subject%3DHelp%2Bwith%2BInvoices%2Bbuild"
    );
    expect(screen.queryByLabelText(copy.help.contact.subjectLabel)).toBeNull();
    expect(calls.map((call) => call.path)).not.toContain("projects.list");
  });

  it("validates required subject and message fields and ties errors to inputs", async () => {
    const calls = renderWithApi(<HelpPage />, server());

    await userEvent.click(screen.getByRole("button", { name: copy.help.contact.send }));

    const subject = screen.getByLabelText(copy.help.contact.subjectLabel);
    expect(subject).toBeInvalid();
    expect(subject).toHaveAccessibleDescription(copy.help.contact.subjectMissing);
    expect(subject).toHaveFocus();
    expect(calls.map((call) => call.path)).not.toContain("support.sendHelp");

    await userEvent.type(subject, "Question about billing");
    await userEvent.click(screen.getByRole("button", { name: copy.help.contact.send }));

    const message = screen.getByLabelText(copy.help.contact.messageLabel);
    expect(subject).not.toBeInvalid();
    expect(message).toBeInvalid();
    expect(message).toHaveAccessibleDescription(copy.help.contact.messageMissing);
    expect(message).toHaveFocus();
    expect(calls.map((call) => call.path)).not.toContain("support.sendHelp");
  });

  it("tells the user context is attached automatically, shows sending state, and confirms once sent", async () => {
    const pending = deferred<{ readonly id: number; readonly createdAt: Date }>();
    const calls = renderWithApi(
      <HelpPage />,
      server({
        "support.sendHelp": () => pending.promise,
      })
    );

    expect(screen.getByText(copy.help.contact.autoContext)).toBeVisible();
    expect(screen.getByText(copy.help.contact.intro)).toBeVisible();

    const appSelect = await screen.findByLabelText(copy.help.contact.appLabel);
    await waitFor(() =>
      expect(within(appSelect).getByRole("option", { name: "Bookings" })).toBeInTheDocument()
    );
    await userEvent.selectOptions(appSelect, "12");
    await userEvent.type(screen.getByLabelText(copy.help.contact.subjectLabel), "Calendar bug");
    await userEvent.type(
      screen.getByLabelText(copy.help.contact.messageLabel),
      "Bookings will not save."
    );
    await userEvent.click(screen.getByRole("button", { name: copy.help.contact.send }));

    expect(screen.getByText(copy.help.contact.sending)).toBeVisible();
    expect(screen.getByTestId("working")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByRole("button", { name: copy.help.contact.send })).toBeDisabled();

    pending.resolve({ id: 9, createdAt: new Date("2026-12-13T10:00:00Z") });

    expect(await screen.findByText(copy.help.contact.sentTitle)).toBeVisible();
    expect(screen.getByText(copy.help.contact.sentBody)).toBeVisible();
    expect(calls).toContainEqual({
      path: "support.sendHelp",
      input: {
        projectId: 12,
        subject: "Calendar bug",
        message: "Bookings will not save.",
      },
    });

    await userEvent.click(screen.getByRole("button", { name: copy.help.contact.sendAnother }));
    expect(screen.getByLabelText(copy.help.contact.subjectLabel)).toHaveValue("");
    expect(screen.getByLabelText(copy.help.contact.messageLabel)).toHaveValue("");
  });

  it("omits projectId when General is selected", async () => {
    const calls = renderWithApi(<HelpPage />, server());

    await userEvent.type(screen.getByLabelText(copy.help.contact.subjectLabel), "General question");
    await userEvent.type(
      screen.getByLabelText(copy.help.contact.messageLabel),
      "How do plans work?"
    );
    await userEvent.click(screen.getByRole("button", { name: copy.help.contact.send }));

    expect(await screen.findByText(copy.help.contact.sentTitle)).toBeVisible();
    expect(calls).toContainEqual({
      path: "support.sendHelp",
      input: {
        subject: "General question",
        message: "How do plans work?",
      },
    });
  });

  it("keeps the user's subject and message intact if sending fails", async () => {
    renderWithApi(
      <HelpPage />,
      server({
        "support.sendHelp": () => {
          throw new ApiFailure(undefined);
        },
      })
    );

    const subject = screen.getByLabelText(copy.help.contact.subjectLabel);
    const message = screen.getByLabelText(copy.help.contact.messageLabel);
    await userEvent.type(subject, "Need help");
    await userEvent.type(message, "My detailed note that must not vanish.");
    await userEvent.click(screen.getByRole("button", { name: copy.help.contact.send }));

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.getByText(copy.help.contact.keptOnError)).toBeVisible();
    expect(subject).toHaveValue("Need help");
    expect(message).toHaveValue("My detailed note that must not vanish.");
  });

  it("pre-fills app and subject from query parameters when arriving from a failed build", async () => {
    window.history.replaceState(null, "", "/help?project=7&subject=Help+with+Invoices+build");
    const calls = renderWithApi(<HelpPage />, server());

    const appSelect = screen.getByLabelText(copy.help.contact.appLabel);
    const subject = screen.getByLabelText(copy.help.contact.subjectLabel);
    await waitFor(() => expect(appSelect).toHaveValue("7"));
    expect(subject).toHaveValue("Help with Invoices build");

    await userEvent.type(
      screen.getByLabelText(copy.help.contact.messageLabel),
      "The build failed after I added taxes."
    );
    await userEvent.click(screen.getByRole("button", { name: copy.help.contact.send }));

    expect(await screen.findByText(copy.help.contact.sentTitle)).toBeVisible();
    expect(calls).toContainEqual({
      path: "support.sendHelp",
      input: {
        projectId: 7,
        subject: "Help with Invoices build",
        message: "The build failed after I added taxes.",
      },
    });
  });

  it("falls back to General when the query parameter names an unknown project", async () => {
    window.history.replaceState(null, "", "/help?project=999&subject=Help+with+my+build");
    renderWithApi(<HelpPage />, server());

    const appSelect = screen.getByLabelText(copy.help.contact.appLabel);
    await waitFor(() =>
      expect(within(appSelect).getByRole("option", { name: "Invoices" })).toBeInTheDocument()
    );
    expect(appSelect).toHaveValue("");
  });

  it("records what Schmeide cannot build with validation, confirmation, and error preservation", async () => {
    const calls = renderWithApi(<HelpPage />, server());
    const section = screen.getByRole("region", { name: copy.help.unbuildable.title });

    await userEvent.click(
      within(section).getByRole("button", { name: copy.help.unbuildable.submit })
    );
    const field = within(section).getByLabelText(copy.help.unbuildable.label);
    expect(field).toBeInvalid();
    expect(field).toHaveAccessibleDescription(copy.help.unbuildable.missing);
    expect(field).toHaveFocus();

    await userEvent.type(field, "An iOS app that scans barcodes offline");
    await userEvent.click(
      within(section).getByRole("button", { name: copy.help.unbuildable.submit })
    );

    expect(await within(section).findByText(copy.help.unbuildable.recordedTitle)).toBeVisible();
    expect(within(section).getByText(copy.help.unbuildable.recordedBody)).toBeVisible();
    expect(calls).toContainEqual({
      path: "support.recordUnbuildable",
      input: {
        description: "An iOS app that scans barcodes offline",
        source: "other",
      },
    });
  });

  it("keeps the unbuildable description intact if recording fails", async () => {
    renderWithApi(
      <HelpPage />,
      server({
        "support.recordUnbuildable": () => {
          throw new ApiFailure(undefined);
        },
      })
    );
    const section = screen.getByRole("region", { name: copy.help.unbuildable.title });
    const field = within(section).getByLabelText(copy.help.unbuildable.label);
    await userEvent.type(field, "Sync with QuickBooks");
    await userEvent.click(
      within(section).getByRole("button", { name: copy.help.unbuildable.submit })
    );

    expect(await within(section).findByRole("alert")).toBeVisible();
    expect(field).toHaveValue("Sync with QuickBooks");
  });

  it("navigates from a failed build's help link to /help with the app and subject pre-filled", async () => {
    const project = aProject({ id: 7, name: "Invoices", status: "failed" });
    const latestBuild = aBuild({
      id: 4,
      projectId: 7,
      status: "failed",
      error: "make test failed",
      finishedAt: new Date("2026-12-13T10:00:00Z"),
    });
    window.history.replaceState(null, "", "/projects/7");
    renderWithApi(<Routes />, projectServer({ project, latestBuild }));

    const helpLink = await screen.findByRole("link", { name: copy.project.getHelpWithBuild });
    expect(helpLink).toHaveAttribute("href", "/help?project=7&subject=Help+with+Invoices+build");

    await userEvent.click(helpLink);

    expect(await screen.findByRole("heading", { level: 1, name: copy.routes.help })).toBeVisible();
    await waitFor(() => expect(screen.getByLabelText(copy.help.contact.appLabel)).toHaveValue("7"));
    expect(screen.getByLabelText(copy.help.contact.subjectLabel)).toHaveValue(
      "Help with Invoices build"
    );
  });
});
