import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { copy } from "../../data/copy";
import { AddressStep } from "../AddressStep";
import { ApiFailure, aProject, aProjectDomain, renderWithApi } from "./fakeApi";

const LIVE_URL = "https://invoices.apps.schmeide.com";
const STAGING_URL = "https://staging-invoices.apps.schmeide.com";

const liveProject = aProject({
  id: 7,
  slug: "invoices",
  name: "Invoices",
  status: "live",
  previewUrl: LIVE_URL,
  stagingUrl: STAGING_URL,
});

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

describe("AddressStep custom domain flow (#59)", () => {
  it("State 1 — not started: explains sub-address and email safety, submits domain, and displays errors inline", async () => {
    const domainCopy = copy.project.address.customDomain;
    let shouldFail = true;
    const calls = renderWithApi(<AddressStep project={liveProject} />, {
      "projects.domain": () => null,
      "projects.connectDomain": (input) => {
        if (shouldFail) {
          throw new ApiFailure(
            "BAD_REQUEST",
            "Use a sub-address such as app.mybakery.com instead of the root domain mybakery.com."
          );
        }
        return aProjectDomain({
          projectId: Number(input.id),
          domain: String(input.domain).toLowerCase(),
          provider: "cloudflare",
        });
      },
    });

    const section = screen.getByRole("region", { name: copy.project.address.title });
    expect(within(section).getByText(LIVE_URL)).toBeVisible();
    expect(await within(section).findByText(domainCopy.subdomainNote)).toBeVisible();
    expect(within(section).getByText(domainCopy.emailSafe)).toBeVisible();

    const input = within(section).getByLabelText(domainCopy.inputLabel);
    const submit = within(section).getByRole("button", { name: domainCopy.connectButton });

    // Empty submit shows inline validation error without calling server.
    await userEvent.click(submit);
    expect(within(section).getByRole("alert")).toHaveTextContent(domainCopy.emptyError);
    expect(calls.filter((call) => call.path === "projects.connectDomain")).toHaveLength(0);

    // Server error (e.g. apex domain) displays inline.
    await userEvent.type(input, "mybakery.com");
    await userEvent.click(submit);
    expect(await within(section).findByRole("alert")).toHaveTextContent(
      /Use a sub-address such as app\.mybakery\.com/
    );

    // Valid subdomain succeeds and advances to waiting_records.
    shouldFail = false;
    await userEvent.clear(input);
    await userEvent.type(input, "invoices.mybakery.com");
    await userEvent.click(submit);

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.connectDomain",
        input: { id: 7, domain: "invoices.mybakery.com" },
      })
    );
    expect(
      await within(section).findByText(domainCopy.providerHeading("Cloudflare"))
    ).toBeVisible();
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });

  it("State 2 — waiting for records: shows provider steps, host & value copy buttons, share link, timing note, and Check now", async () => {
    const writeText = stubClipboard();
    const domainCopy = copy.project.address.customDomain;
    const shareToken = "b".repeat(64);
    const waitingDomain = aProjectDomain({
      projectId: 7,
      domain: "orders.mybakery.com",
      provider: "godaddy",
      state: "waiting_records",
      shareToken,
      expectedRecords: [
        { type: "TXT", host: "_schmeide.orders.mybakery.com", value: "schmeide-verify=tok123" },
        { type: "CNAME", host: "orders.mybakery.com", value: "orders-a1b2c3.apps.schmeide.app" },
      ],
    });

    const calls = renderWithApi(<AddressStep project={liveProject} />, {
      "projects.domain": () => waitingDomain,
      "projects.verifyDomain": () =>
        aProjectDomain({
          ...waitingDomain,
          state: "securing",
          lastCheckedAt: new Date("2026-11-16T10:05:00Z"),
        }),
    });

    const section = screen.getByRole("region", { name: copy.project.address.title });
    expect(await within(section).findByText(domainCopy.providerHeading("GoDaddy"))).toBeVisible();
    for (const step of domainCopy.providers.godaddy.steps) {
      expect(within(section).getByText(step)).toBeVisible();
    }
    expect(within(section).getByText(domainCopy.recordsEmailSafe)).toBeVisible();
    expect(within(section).getByText(domainCopy.waitingTiming)).toBeVisible();

    // Copy buttons beside each host and each value.
    const copyTxtHost = within(section).getByRole("button", {
      name: domainCopy.copyHostAria("TXT", "_schmeide.orders.mybakery.com"),
    });
    const copyTxtValue = within(section).getByRole("button", {
      name: domainCopy.copyValueAria("TXT", "schmeide-verify=tok123"),
    });
    const copyCnameHost = within(section).getByRole("button", {
      name: domainCopy.copyHostAria("CNAME", "orders.mybakery.com"),
    });
    const copyCnameValue = within(section).getByRole("button", {
      name: domainCopy.copyValueAria("CNAME", "orders-a1b2c3.apps.schmeide.app"),
    });

    await userEvent.click(copyTxtHost);
    expect(writeText).toHaveBeenCalledWith("_schmeide.orders.mybakery.com");
    expect(within(copyTxtHost.parentElement!).getByRole("status")).toHaveTextContent(
      domainCopy.fieldCopied
    );

    await userEvent.click(copyTxtValue);
    expect(writeText).toHaveBeenCalledWith("schmeide-verify=tok123");

    await userEvent.click(copyCnameHost);
    expect(writeText).toHaveBeenCalledWith("orders.mybakery.com");

    await userEvent.click(copyCnameValue);
    expect(writeText).toHaveBeenCalledWith("orders-a1b2c3.apps.schmeide.app");

    // "Send these steps to someone else" block with unsigned share link.
    const expectedShareUrl = `${window.location.origin}/domain-setup/${shareToken}`;
    expect(within(section).getByText(domainCopy.shareTitle)).toBeVisible();
    expect(within(section).getByText(domainCopy.shareIntro)).toBeVisible();
    expect(within(section).getByText(expectedShareUrl)).toBeVisible();

    const copyShareButton = within(section).getByRole("button", {
      name: domainCopy.copyShareLink,
    });
    await userEvent.click(copyShareButton);
    expect(writeText).toHaveBeenCalledWith(expectedShareUrl);
    expect(within(copyShareButton.parentElement!).getByRole("status")).toHaveTextContent(
      domainCopy.shareLinkCopied
    );

    // "Check now" triggers projects.verifyDomain and updates state.
    await userEvent.click(within(section).getByRole("button", { name: domainCopy.checkNow }));
    await waitFor(() =>
      expect(calls).toContainEqual({ path: "projects.verifyDomain", input: { id: 7 } })
    );
    expect(await within(section).findByText(domainCopy.securingHeading)).toBeVisible();
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });

  it("State 3 — records wrong: shows warning, lastError, and side-by-side Expected vs What was found comparison", async () => {
    const domainCopy = copy.project.address.customDomain;
    const wrongDomain = aProjectDomain({
      projectId: 7,
      domain: "orders.mybakery.com",
      provider: "namecheap",
      state: "records_wrong",
      lastError:
        "The CNAME record for orders.mybakery.com points to wrong.host.example instead of orders-a1b2c3.apps.schmeide.app.",
      expectedRecords: [
        {
          type: "TXT",
          host: "_schmeide.orders.mybakery.com",
          value: "schmeide-verify=expected-tok",
        },
        { type: "CNAME", host: "orders.mybakery.com", value: "orders-a1b2c3.apps.schmeide.app" },
      ],
      foundRecords: {
        txtValues: ["schmeide-verify=wrong-tok"],
        cnameValues: ["wrong.host.example"],
        aValues: ["203.0.113.42"],
      },
    });

    renderWithApi(<AddressStep project={liveProject} />, {
      "projects.domain": () => wrongDomain,
    });

    const section = screen.getByRole("region", { name: copy.project.address.title });
    expect(await within(section).findByText(domainCopy.wrongHeading)).toBeVisible();
    expect(within(section).getByText(wrongDomain.lastError!)).toBeVisible();

    const table = within(section).getByRole("table", { name: domainCopy.comparisonHeading });
    expect(
      within(table).getByRole("columnheader", { name: domainCopy.columns.expected })
    ).toBeVisible();
    expect(
      within(table).getByRole("columnheader", { name: domainCopy.columns.found })
    ).toBeVisible();
    expect(within(table).getByText("schmeide-verify=expected-tok")).toBeVisible();
    expect(within(table).getByText("schmeide-verify=wrong-tok")).toBeVisible();
    expect(within(table).getByText("orders-a1b2c3.apps.schmeide.app")).toBeVisible();
    expect(within(table).getByText("wrong.host.example")).toBeVisible();
    expect(within(table).getByText(domainCopy.foundARecords("203.0.113.42"))).toBeVisible();

    expect(within(section).getByRole("button", { name: domainCopy.checkNow })).toBeVisible();
    expect(within(section).getByText(domainCopy.shareTitle)).toBeVisible();
    expect(within(section).getByRole("button", { name: domainCopy.removeButton })).toBeVisible();
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });

  it("State 4 — securing: shows verified DNS + automatic certificate status with Check status and Remove domain", async () => {
    const domainCopy = copy.project.address.customDomain;
    const securingDomain = aProjectDomain({
      projectId: 7,
      domain: "orders.mybakery.com",
      state: "securing",
    });

    const calls = renderWithApi(<AddressStep project={liveProject} />, {
      "projects.domain": () => securingDomain,
      "projects.verifyDomain": () =>
        aProjectDomain({
          ...securingDomain,
          state: "connected",
          connectedAt: new Date("2026-11-16T10:10:00Z"),
        }),
    });

    const section = screen.getByRole("region", { name: copy.project.address.title });
    expect(await within(section).findByText(domainCopy.securingHeading)).toBeVisible();
    expect(within(section).getByText(domainCopy.securingBody("orders.mybakery.com"))).toBeVisible();
    expect(within(section).getByRole("button", { name: domainCopy.removeButton })).toBeVisible();

    await userEvent.click(within(section).getByRole("button", { name: domainCopy.checkStatus }));
    await waitFor(() =>
      expect(calls).toContainEqual({ path: "projects.verifyDomain", input: { id: 7 } })
    );
    expect(
      await within(section).findByText(domainCopy.connectedNote("orders.mybakery.com"))
    ).toBeVisible();
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });

  it("State 5 — connected: shows custom domain as main address with forwarding note and Check connection", async () => {
    const writeText = stubClipboard();
    const domainCopy = copy.project.address.customDomain;
    const connectedDomain = aProjectDomain({
      projectId: 7,
      domain: "orders.mybakery.com",
      state: "connected",
      connectedAt: new Date("2026-11-16T10:10:00Z"),
    });

    const calls = renderWithApi(<AddressStep project={liveProject} />, {
      "projects.domain": () => connectedDomain,
      "projects.verifyDomain": () => connectedDomain,
    });

    const section = screen.getByRole("region", { name: copy.project.address.title });
    expect(
      await within(section).findByText(domainCopy.connectedNote("orders.mybakery.com"))
    ).toBeVisible();
    expect(within(section).getByText(domainCopy.forwardingNote(LIVE_URL))).toBeVisible();

    const mainGroup = within(section).getByRole("group", { name: domainCopy.mainAddressLabel });
    const openLink = within(mainGroup).getByRole("link", {
      name: `${copy.project.address.open} ${copy.project.opensInNewTab}`,
    });
    expect(openLink).toHaveAttribute("href", "https://orders.mybakery.com");
    expect(openLink).toHaveAttribute("target", "_blank");

    await userEvent.click(
      within(mainGroup).getByRole("button", { name: copy.project.address.copy })
    );
    expect(writeText).toHaveBeenCalledWith("https://orders.mybakery.com");

    await userEvent.click(
      within(section).getByRole("button", { name: domainCopy.checkConnection })
    );
    await waitFor(() =>
      expect(calls).toContainEqual({ path: "projects.verifyDomain", input: { id: 7 } })
    );
    expect(within(section).getByRole("button", { name: domainCopy.removeButton })).toBeVisible();
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });

  it("State 6 — stopped working: shows urgent notice, Expected vs What was found, Check again, and share link", async () => {
    const domainCopy = copy.project.address.customDomain;
    const stoppedDomain = aProjectDomain({
      projectId: 7,
      domain: "orders.mybakery.com",
      provider: "route53",
      state: "stopped_working",
      lastError:
        "The CNAME record for orders.mybakery.com is missing, so visitors cannot reach your app.",
      foundRecords: {
        txtValues: ["schmeide-verify=sample-token"],
        cnameValues: [],
        aValues: [],
      },
    });

    const calls = renderWithApi(<AddressStep project={liveProject} />, {
      "projects.domain": () => stoppedDomain,
      "projects.verifyDomain": () => stoppedDomain,
    });

    const section = screen.getByRole("region", { name: copy.project.address.title });
    expect(await within(section).findByText(domainCopy.stoppedHeading)).toBeVisible();
    expect(within(section).getByText(stoppedDomain.lastError!)).toBeVisible();

    const table = within(section).getByRole("table", { name: domainCopy.comparisonHeading });
    expect(within(table).getByText(domainCopy.nothingFound)).toBeVisible();
    expect(within(table).getByText("orders-a1b2c3.apps.schmeide.app")).toBeVisible();

    await userEvent.click(within(section).getByRole("button", { name: domainCopy.checkAgain }));
    await waitFor(() =>
      expect(calls).toContainEqual({ path: "projects.verifyDomain", input: { id: 7 } })
    );
    expect(within(section).getByText(domainCopy.shareTitle)).toBeVisible();
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });

  it("State 7 — removing: confirms inline and calls projects.removeDomain, returning to not-started form", async () => {
    const domainCopy = copy.project.address.customDomain;
    const connectedDomain = aProjectDomain({
      projectId: 7,
      domain: "orders.mybakery.com",
      state: "connected",
    });

    const calls = renderWithApi(<AddressStep project={liveProject} />, {
      "projects.domain": () => connectedDomain,
      "projects.removeDomain": () => ({ removed: true }),
    });

    const section = screen.getByRole("region", { name: copy.project.address.title });
    await userEvent.click(
      await within(section).findByRole("button", { name: domainCopy.removeButton })
    );

    expect(
      within(section).getByText(domainCopy.removeConfirmTitle("orders.mybakery.com"))
    ).toBeVisible();
    expect(within(section).getByText(domainCopy.removeConfirmBody)).toBeVisible();

    // Cancel dismisses without calling removeDomain.
    await userEvent.click(
      within(section).getByRole("button", { name: domainCopy.removeConfirmCancel })
    );
    expect(calls.filter((call) => call.path === "projects.removeDomain")).toHaveLength(0);

    // Reopen and confirm.
    await userEvent.click(within(section).getByRole("button", { name: domainCopy.removeButton }));
    await userEvent.click(
      within(section).getByRole("button", { name: domainCopy.removeConfirmYes })
    );

    await waitFor(() =>
      expect(calls).toContainEqual({ path: "projects.removeDomain", input: { id: 7 } })
    );
    expect(await within(section).findByLabelText(domainCopy.inputLabel)).toBeVisible();
    expect(document.querySelectorAll('[data-variant="primary"]')).toHaveLength(0);
  });
});
