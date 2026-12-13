import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import type { TenantUsageSummary } from "../../trpc";
import { UsagePage } from "../UsagePage";
import { aBusiness, aUsageSummary, ApiFailure, renderWithApi } from "./fakeApi";

const dec5 = new Date("2026-12-05T15:30:00Z");
const dec4 = new Date("2026-12-04T11:15:00Z");
const nov18 = new Date("2026-11-18T09:00:00Z");

const underAllowanceSummary = (): TenantUsageSummary =>
  aUsageSummary({
    month: "2026-12",
    allowanceUsd: 25,
    monthlyLimitUsd: 40,
    confirmAboveUsd: 3,
    hostingUsdPerApp: 5,
    buildingUsedUsd: 12.4,
    allowanceRemainingUsd: 12.6,
    overAllowanceUsd: 0,
    limitRemainingUsd: 27.6,
    atLimit: false,
    hostingTotalUsd: 5,
    totalUsd: 5,
    availableMonths: ["2026-12", "2026-11"],
    byProject: [
      {
        projectId: 7,
        name: "Invoices",
        live: true,
        hostingUsd: 5,
        buildingUsd: 12.4,
        builds: [
          {
            buildId: 12,
            kind: "change",
            request: "Add a due date to each invoice",
            status: "passed",
            startedAt: dec5,
            finishedAt: dec5,
            charged: true,
            chargedUsd: 8.4,
            runningCostUsd: 0,
          },
          {
            buildId: 11,
            kind: "change",
            request: "Export to CSV",
            status: "failed",
            startedAt: dec4,
            finishedAt: dec4,
            charged: false,
            chargedUsd: 0,
            runningCostUsd: 0,
          },
          {
            buildId: 10,
            kind: "initial",
            request: "",
            status: "passed",
            startedAt: dec4,
            finishedAt: dec4,
            charged: true,
            chargedUsd: 4,
            runningCostUsd: 0,
          },
        ],
      },
    ],
  });

describe("UsagePage", () => {
  it("shows a clean empty state when nothing has been used yet", async () => {
    renderWithApi(<UsagePage />, {
      "usage.summary": () => aUsageSummary(),
    });

    expect(screen.getByRole("heading", { level: 1, name: copy.routes.usage })).toBeInTheDocument();
    expect(await screen.findByText(copy.usagePage.empty)).toBeInTheDocument();
    const bar = screen.getByRole("progressbar", { name: copy.usagePage.allowanceLabel });
    expect(bar).toHaveAttribute("aria-valuenow", "0");
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "25");
    expect(
      screen.getByText(copy.usagePage.allowanceUsed("$0.00", "$25.00", "$25.00"))
    ).toBeInTheDocument();
  });

  it("shows allowance bar, per-app hosting line, per-change dollars, and Not charged for failed builds", async () => {
    renderWithApi(<UsagePage />, {
      "usage.summary": underAllowanceSummary,
    });

    const bar = await screen.findByRole("progressbar", { name: copy.usagePage.allowanceLabel });
    expect(bar).toHaveAttribute("aria-valuenow", "12.4");
    expect(bar).toHaveAttribute("aria-valuemax", "25");
    expect(
      screen.getByText(copy.usagePage.allowanceUsed("$12.40", "$25.00", "$12.60"))
    ).toBeInTheDocument();
    expect(screen.getByText(copy.usagePage.limitSummary("$40.00", "$27.60"))).toBeInTheDocument();

    const appHeading = screen.getByRole("heading", { level: 3, name: "Invoices" });
    expect(within(appHeading).getByRole("link", { name: "Invoices" })).toHaveAttribute(
      "href",
      "/projects/7"
    );
    const appCard = appHeading.closest("article");
    expect(appCard).not.toBeNull();
    const card = within(appCard as HTMLElement);
    expect(card.getByText(copy.usagePage.appHosting)).toBeInTheDocument();
    expect(card.getByText("$5.00")).toBeInTheDocument();
    expect(card.getByText(copy.usagePage.appBuilding)).toBeInTheDocument();
    expect(card.getByText("$12.40")).toBeInTheDocument();

    const list = card.getByRole("list", { name: copy.usagePage.changesForApp("Invoices") });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("Add a due date to each invoice");
    expect(items[0]).toHaveTextContent(copy.project.buildStatus.passed);
    expect(items[0]).toHaveTextContent("$8.40");

    expect(items[1]).toHaveTextContent("Export to CSV");
    expect(items[1]).toHaveTextContent(copy.project.buildStatus.failed);
    expect(items[1]).toHaveTextContent(copy.usagePage.notCharged);

    expect(items[2]).toHaveTextContent(copy.project.history.firstBuild);
    expect(items[2]).toHaveTextContent("$4.00");

    // No raw token jargon anywhere on the customer usage page.
    expect(screen.queryByText(/tokens/i)).not.toBeInTheDocument();
  });

  it("shows over-allowance figures and note when building exceeds the monthly allowance", async () => {
    renderWithApi(<UsagePage />, {
      "usage.summary": () =>
        aUsageSummary({
          allowanceUsd: 25,
          buildingUsedUsd: 32,
          allowanceRemainingUsd: 0,
          overAllowanceUsd: 7,
          hostingTotalUsd: 5,
          totalUsd: 12,
        }),
    });

    expect(
      await screen.findByText(copy.usagePage.allowanceOver("$32.00", "$25.00", "$7.00"))
    ).toBeInTheDocument();
    expect(
      screen.getByText(copy.usagePage.banners.overAllowance("$7.00", "$25.00"))
    ).toBeInTheDocument();
    const bar = screen.getByRole("progressbar", { name: copy.usagePage.allowanceLabel });
    expect(bar).toHaveAttribute("aria-valuenow", "25");
  });

  it("shows a near-limit banner at 80% of the monthly spending limit", async () => {
    renderWithApi(<UsagePage />, {
      "usage.summary": () =>
        aUsageSummary({
          allowanceUsd: 25,
          monthlyLimitUsd: 20,
          buildingUsedUsd: 16.5,
          allowanceRemainingUsd: 8.5,
          limitRemainingUsd: 3.5,
          atLimit: false,
        }),
    });

    expect(
      await screen.findByText(copy.usagePage.banners.nearLimit("$16.50", "$20.00", "$3.50"))
    ).toBeInTheDocument();
  });

  it("shows an at-limit banner stating new changes wait while live apps stay online", async () => {
    renderWithApi(<UsagePage />, {
      "usage.summary": () =>
        aUsageSummary({
          allowanceUsd: 25,
          monthlyLimitUsd: 20,
          buildingUsedUsd: 20,
          allowanceRemainingUsd: 5,
          limitRemainingUsd: 0,
          atLimit: true,
        }),
    });

    expect(await screen.findByText(copy.usagePage.banners.atLimit("$20.00"))).toBeInTheDocument();
    expect(screen.getByText(copy.usagePage.limitReachedSummary("$20.00"))).toBeInTheDocument();
  });

  it("switches to an earlier month and queries that month from the server", async () => {
    const calls = renderWithApi(<UsagePage />, {
      "usage.summary": (input) =>
        input.month === "2026-11"
          ? aUsageSummary({
              month: "2026-11",
              buildingUsedUsd: 6,
              allowanceRemainingUsd: 19,
              hostingTotalUsd: 5,
              totalUsd: 5,
              availableMonths: ["2026-12", "2026-11"],
              byProject: [
                {
                  projectId: 9,
                  name: "Bookings",
                  live: true,
                  hostingUsd: 5,
                  buildingUsd: 6,
                  builds: [
                    {
                      buildId: 2,
                      kind: "change",
                      request: "Send booking confirmations",
                      status: "passed",
                      startedAt: nov18,
                      finishedAt: nov18,
                      charged: true,
                      chargedUsd: 6,
                      runningCostUsd: 0,
                    },
                  ],
                },
              ],
            })
          : underAllowanceSummary(),
    });

    const select = await screen.findByLabelText(copy.usagePage.monthLabel);
    expect(select).toHaveValue("2026-12");
    expect(screen.getByRole("option", { name: "December 2026" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "November 2026" })).toBeInTheDocument();

    await userEvent.selectOptions(select, "2026-11");

    expect(await screen.findByText("Send booking confirmations")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Bookings" })).toBeInTheDocument();
    expect(calls).toContainEqual({ path: "usage.summary", input: { month: "2026-11" } });
  });

  it("lets a business owner set, update, and clear spending limits with plain helper text", async () => {
    let monthlyLimitUsd: number | null = 40;
    let confirmAboveUsd: number | null = 3;
    const calls = renderWithApi(<UsagePage />, {
      "business.get": () => aBusiness({ role: "owner" }),
      "usage.summary": () =>
        aUsageSummary({
          monthlyLimitUsd,
          confirmAboveUsd,
          limitRemainingUsd: monthlyLimitUsd,
        }),
      "usage.setLimits": (input) => {
        monthlyLimitUsd = input.monthlyLimitUsd as number | null;
        confirmAboveUsd = input.confirmAboveUsd as number | null;
        return {
          allowanceUsd: 25,
          monthlyLimitUsd,
          confirmAboveUsd,
          hostingUsdPerApp: 5,
        };
      },
    });

    const monthlyField = await screen.findByLabelText(copy.usagePage.limits.monthlyLabel);
    const confirmField = screen.getByLabelText(copy.usagePage.limits.confirmLabel);
    expect(monthlyField).toHaveValue("40");
    expect(confirmField).toHaveValue("3");
    expect(screen.getByText(copy.usagePage.limits.monthlyHint)).toBeInTheDocument();

    // Update both amounts.
    await userEvent.clear(monthlyField);
    await userEvent.type(monthlyField, "55.50");
    await userEvent.clear(confirmField);
    await userEvent.type(confirmField, "4.25");
    await userEvent.click(screen.getByRole("button", { name: copy.usagePage.limits.save }));

    expect(await screen.findByText(copy.usagePage.limits.saved)).toBeInTheDocument();
    expect(calls).toContainEqual({
      path: "usage.setLimits",
      input: { monthlyLimitUsd: 55.5, confirmAboveUsd: 4.25 },
    });

    // Clear both amounts back to no limit.
    await userEvent.clear(monthlyField);
    await userEvent.clear(confirmField);
    await userEvent.click(screen.getByRole("button", { name: copy.usagePage.limits.save }));

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "usage.setLimits",
        input: { monthlyLimitUsd: null, confirmAboveUsd: null },
      })
    );
  });

  it("validates invalid dollar input and reports server errors when saving limits", async () => {
    const calls = renderWithApi(<UsagePage />, {
      "business.get": () => aBusiness({ role: "owner" }),
      "usage.summary": () => aUsageSummary(),
      "usage.setLimits": () => {
        throw new ApiFailure("BAD_REQUEST", "Could not save limits.");
      },
    });

    const monthlyField = await screen.findByLabelText(copy.usagePage.limits.monthlyLabel);
    await userEvent.type(monthlyField, "-10");
    await userEvent.click(screen.getByRole("button", { name: copy.usagePage.limits.save }));

    expect(screen.getByText(copy.usagePage.limits.invalidAmount)).toBeInTheDocument();
    expect(calls.filter((call) => call.path === "usage.setLimits")).toHaveLength(0);

    await userEvent.clear(monthlyField);
    await userEvent.type(monthlyField, "30");
    await userEvent.click(screen.getByRole("button", { name: copy.usagePage.limits.save }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save limits.");
  });

  it("shows a read-only spending limits summary for non-owner business members", async () => {
    renderWithApi(<UsagePage />, {
      "business.get": () => aBusiness({ role: "editor" }),
      "usage.summary": () =>
        aUsageSummary({
          monthlyLimitUsd: 50,
          confirmAboveUsd: 5,
          limitRemainingUsd: 50,
        }),
    });

    expect(await screen.findByText(copy.usagePage.limits.ownerOnly)).toBeInTheDocument();
    expect(screen.getByText("$50.00")).toBeInTheDocument();
    expect(screen.getByText("$5.00")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: copy.usagePage.limits.save })).toBeNull();
    expect(screen.queryByLabelText(copy.usagePage.limits.monthlyLabel)).toBeNull();
  });
});
