import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import { EMAIL_GROUPS, emailTemplates } from "../../data/emails.ts";
import { emailIds, renderSampleEmail } from "../../utils/emails.ts";
import { EmailPreviewPage } from "../EmailPreviewPage";
import { renderWithApi } from "./fakeApi";

describe("EmailPreviewPage", () => {
  it("renders all five groups and every email with subject and delivery metadata", () => {
    renderWithApi(<EmailPreviewPage dev />, {});

    expect(
      screen.getByRole("heading", { level: 1, name: copy.routes.devEmails })
    ).toBeInTheDocument();

    for (const group of EMAIL_GROUPS) {
      expect(screen.getByRole("heading", { level: 2, name: group.label })).toBeInTheDocument();
    }

    const articles = screen.getAllByRole("article");
    expect(articles).toHaveLength(emailIds.length);

    // Spot-check sample subjects and delivery labels.
    expect(screen.getByText(renderSampleEmail("signInCode").subject)).toBeInTheDocument();
    expect(screen.getByText(renderSampleEmail("changeFinished").subject)).toBeInTheDocument();
    expect(screen.getByText(copy.emailPreview.optionalOff)).toBeInTheDocument();
  });

  it("filters emails by group", async () => {
    const user = userEvent.setup();
    renderWithApi(<EmailPreviewPage dev />, {});

    const filterNav = screen.getByRole("group", { name: copy.emailPreview.groupFilter });
    await user.click(within(filterNav).getByRole("button", { name: /^Domains\b/ }));

    const domainCount = emailIds.filter((id) => emailTemplates[id].group === "domains").length;
    expect(screen.getAllByRole("article")).toHaveLength(domainCount);
    expect(screen.getByRole("heading", { level: 2, name: "Domains" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2, name: "Money" })).toBeNull();

    await user.click(within(filterNav).getByRole("button", { name: /^All\b/ }));
    expect(screen.getAllByRole("article")).toHaveLength(emailIds.length);
  });

  it("toggles between HTML and plain text per email and globally", async () => {
    const user = userEvent.setup();
    renderWithApi(<EmailPreviewPage dev />, {});

    const firstCard = screen.getAllByRole("article")[0];
    const sample = renderSampleEmail(emailIds[0]);

    // Defaults to HTML iframe preview.
    const iframe = within(firstCard).getByTitle(
      copy.emailPreview.frameTitle(emailTemplates[emailIds[0]].name)
    );
    expect(iframe).toHaveAttribute("srcdoc", sample.html);

    // Toggle the first card to plain text.
    await user.click(
      within(firstCard).getByRole("button", { name: copy.emailPreview.formatPlain })
    );
    expect(
      within(firstCard).queryByTitle(copy.emailPreview.frameTitle(emailTemplates[emailIds[0]].name))
    ).toBeNull();
    expect(
      within(firstCard).getByText(
        (content) =>
          content.includes("Enter this code to sign in to Schmeide:") &&
          content.includes(sample.actionUrl)
      )
    ).toBeInTheDocument();

    // Global switch back to HTML restores HTML preview.
    const formatGroup = screen.getByRole("group", { name: copy.emailPreview.formatAll });
    await user.click(
      within(formatGroup).getByRole("button", { name: copy.emailPreview.formatHtml })
    );
    expect(
      within(firstCard).getByTitle(copy.emailPreview.frameTitle(emailTemplates[emailIds[0]].name))
    ).toBeInTheDocument();
  });

  it("shows sample values for an email", () => {
    renderWithApi(<EmailPreviewPage dev />, {});

    const firstCard = screen.getAllByRole("article")[0];
    expect(within(firstCard).getByText(copy.emailPreview.sampleValues)).toBeInTheDocument();
    expect(within(firstCard).getByText("482 917")).toBeInTheDocument();
  });

  it("renders the not-found page outside dev mode", () => {
    renderWithApi(<EmailPreviewPage dev={false} />, {});

    expect(
      screen.getByRole("heading", { level: 1, name: copy.problems.title })
    ).toBeInTheDocument();
    expect(screen.queryAllByRole("article")).toHaveLength(0);
  });
});
