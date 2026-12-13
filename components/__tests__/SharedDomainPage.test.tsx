import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { copy } from "../../data/copy";
import { signedOut } from "../../utils/session";
import { SharedDomainPage } from "../SharedDomainPage";
import { ApiFailure, aSharedDomainSteps, renderWithApi } from "./fakeApi";

const stubClipboard = (writeText = vi.fn().mockResolvedValue(undefined)) => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return writeText;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SharedDomainPage (/domain-setup/:token, #59)", () => {
  it("renders DNS setup records and provider instructions without sign-in and exposes no business details", async () => {
    const writeText = stubClipboard();
    const domainCopy = copy.project.address.customDomain;
    const shared = aSharedDomainSteps({
      domain: "invoices.mybakery.com",
      provider: "cloudflare",
      state: "waiting_records",
      expectedRecords: [
        { type: "TXT", host: "_schmeide.invoices.mybakery.com", value: "schmeide-verify=abc999" },
        {
          type: "CNAME",
          host: "invoices.mybakery.com",
          value: "invoices-a1b2c3.apps.schmeide.app",
        },
      ],
    });

    const calls = renderWithApi(
      <SharedDomainPage token="public-share-token" />,
      {
        "domains.sharedSteps": () => shared,
      },
      signedOut
    );

    expect(await screen.findByText(copy.sharedDomain.intro("invoices.mybakery.com"))).toBeVisible();
    expect(screen.getByRole("heading", { level: 1, name: copy.sharedDomain.title })).toBeVisible();
    expect(calls).toContainEqual({
      path: "domains.sharedSteps",
      input: { token: "public-share-token" },
    });

    expect(screen.getByText(domainCopy.providerHeading("Cloudflare"))).toBeVisible();
    for (const step of domainCopy.providers.cloudflare.steps) {
      expect(screen.getByText(step)).toBeVisible();
    }
    expect(screen.getByText(domainCopy.recordsEmailSafe)).toBeVisible();
    expect(screen.getByText(copy.sharedDomain.privacyNote)).toBeVisible();

    const copyTxtValue = screen.getByRole("button", {
      name: domainCopy.copyValueAria("TXT", "schmeide-verify=abc999"),
    });
    await userEvent.click(copyTxtValue);
    expect(writeText).toHaveBeenCalledWith("schmeide-verify=abc999");
    expect(within(copyTxtValue.parentElement!).getByRole("status")).toHaveTextContent(
      domainCopy.fieldCopied
    );

    // Reveals nothing about any business, owner, or project.
    expect(screen.queryByText(/Demo business/i)).toBeNull();
    expect(screen.queryByText(/Demo owner/i)).toBeNull();
  });

  it("shows Expected vs What was found comparison when records_wrong", async () => {
    const domainCopy = copy.project.address.customDomain;
    renderWithApi(
      <SharedDomainPage token="wrong-token" />,
      {
        "domains.sharedSteps": () =>
          aSharedDomainSteps({
            domain: "invoices.mybakery.com",
            provider: "porkbun",
            state: "records_wrong",
            expectedRecords: [
              {
                type: "TXT",
                host: "_schmeide.invoices.mybakery.com",
                value: "schmeide-verify=good",
              },
              { type: "CNAME", host: "invoices.mybakery.com", value: "invoices.apps.schmeide.app" },
            ],
            foundRecords: {
              txtValues: ["schmeide-verify=typo"],
              cnameValues: ["other.example.com"],
              aValues: [],
            },
          }),
      },
      signedOut
    );

    expect(await screen.findByText(copy.sharedDomain.wrongBody)).toBeVisible();
    const table = screen.getByRole("table", { name: domainCopy.comparisonHeading });
    expect(within(table).getByText("schmeide-verify=good")).toBeVisible();
    expect(within(table).getByText("schmeide-verify=typo")).toBeVisible();
    expect(within(table).getByText("invoices.apps.schmeide.app")).toBeVisible();
    expect(within(table).getByText("other.example.com")).toBeVisible();
  });

  it("shows a calm connected confirmation when the domain is already connected", async () => {
    renderWithApi(
      <SharedDomainPage token="connected-token" />,
      {
        "domains.sharedSteps": () =>
          aSharedDomainSteps({
            domain: "invoices.mybakery.com",
            state: "connected",
          }),
      },
      signedOut
    );

    expect(
      await screen.findByText(copy.sharedDomain.connectedTitle("invoices.mybakery.com"))
    ).toBeVisible();
    expect(screen.getByText(copy.sharedDomain.connectedBody)).toBeVisible();
  });

  it("shows an inactive notice when the token is invalid or removed", async () => {
    renderWithApi(
      <SharedDomainPage token="expired-token" />,
      {
        "domains.sharedSteps": () => {
          throw new ApiFailure("NOT_FOUND", "That setup link is no longer valid.");
        },
      },
      signedOut
    );

    expect(
      await screen.findByRole("heading", { level: 1, name: copy.sharedDomain.inactiveTitle })
    ).toBeVisible();
    expect(screen.getByText(copy.sharedDomain.inactiveBody)).toBeVisible();
  });

  it("shows Expected vs What was found comparison when stopped_working", async () => {
    const domainCopy = copy.project.address.customDomain;
    renderWithApi(
      <SharedDomainPage token="stopped-token" />,
      {
        "domains.sharedSteps": () =>
          aSharedDomainSteps({
            domain: "invoices.mybakery.com",
            provider: "digitalocean",
            state: "stopped_working",
            foundRecords: {
              txtValues: [],
              cnameValues: [],
              aValues: ["198.51.100.7"],
            },
          }),
      },
      signedOut
    );

    expect(await screen.findByText(copy.sharedDomain.stoppedBody)).toBeVisible();
    const table = screen.getByRole("table", { name: domainCopy.comparisonHeading });
    expect(within(table).getByText(domainCopy.foundARecords("198.51.100.7"))).toBeVisible();
    expect(within(table).getByText(domainCopy.nothingFound)).toBeVisible();
  });
});
