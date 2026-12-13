import { screen, within } from "@testing-library/react";

import { copy } from "../../data/copy";
import { ProjectList } from "../ProjectList";
import {
  aListedProject,
  aSecurityNotice,
  aUsageSummary,
  ApiFailure,
  renderWithApi,
} from "./fakeApi";

const CHANGE_TIME = new Date("2026-12-10T14:30:00Z");

describe("ProjectList", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("shows a loading message while apps are loading", () => {
    renderWithApi(<ProjectList />, {
      "projects.list": () => new Promise(() => undefined),
    });

    expect(screen.getByText(copy.loading)).toBeVisible();
    expect(screen.getByRole("link", { name: copy.list.newApp })).toHaveAttribute("href", "/new");
  });

  it("is the start page for someone with no apps yet", async () => {
    renderWithApi(<ProjectList />, { "projects.list": () => [] });

    expect(await screen.findByRole("heading", { level: 1, name: copy.start.title })).toBeVisible();
  });

  it("shows a single live app card with address, last change, monthly cost, and Open your app", async () => {
    renderWithApi(<ProjectList />, {
      "projects.list": () => [
        aListedProject({
          id: 2,
          name: "Recipes",
          status: "live",
          previewUrl: "https://recipes.schmeide.app/",
          lastChangeRequest: "Add weekly shopping list",
          lastChangeAt: CHANGE_TIME,
          monthCostUsd: 7.25,
        }),
      ],
      "usage.summary": () =>
        aUsageSummary({
          buildingUsedUsd: 2.25,
          hostingTotalUsd: 5,
          totalUsd: 5,
        }),
    });

    const appLink = await screen.findByRole("link", { name: "Recipes" });
    expect(appLink).toHaveAttribute("href", "/projects/2");

    const newApp = screen.getByRole("link", { name: copy.list.newApp });
    expect(newApp).toHaveAttribute("href", "/new");
    expect(newApp).toHaveAttribute("data-variant", "primary");

    const card = appLink.closest("article");
    expect(card).not.toBeNull();
    const withinCard = within(card as HTMLElement);
    expect(withinCard.getByText(copy.status.live.label)).toBeInTheDocument();
    expect(withinCard.getByText("recipes.schmeide.app")).toBeInTheDocument();
    expect(withinCard.getByText("Add weekly shopping list")).toBeInTheDocument();
    expect(card?.querySelector("time")).toHaveAttribute("dateTime", CHANGE_TIME.toISOString());
    expect(withinCard.getByText("$7.25")).toBeInTheDocument();

    const openLink = withinCard.getByRole("link", { name: copy.list.openApp });
    expect(openLink).toHaveAttribute("href", "https://recipes.schmeide.app/");
    expect(openLink).toHaveAttribute("target", "_blank");
    expect(openLink).toHaveAttribute("rel", "noreferrer");

    expect(screen.queryByRole("region", { name: copy.list.attention.title })).toBeNull();
    expect(screen.queryByRole("region", { name: copy.list.notBuiltTitle })).toBeNull();
  });

  it("names an app by the name its owner gave it, once there is one", async () => {
    renderWithApi(<ProjectList />, {
      "projects.list": () => [
        aListedProject({ id: 2, name: "Recipes", pageTitle: "Grandma's Kitchen", status: "live" }),
      ],
    });

    expect(await screen.findByRole("link", { name: "Grandma's Kitchen" })).toHaveAttribute(
      "href",
      "/projects/2"
    );
    expect(screen.queryByRole("link", { name: "Recipes" })).toBeNull();
  });

  it("separates built apps from apps not built yet, with Continue links on unfinished apps", async () => {
    renderWithApi(<ProjectList />, {
      "projects.list": () => [
        aListedProject({
          id: 5,
          name: "Invoices",
          status: "live",
          previewUrl: "https://invoices.schmeide.app",
          monthCostUsd: 5,
        }),
        aListedProject({
          id: 4,
          name: "Bookings",
          status: "building",
          lastChangeRequest: null,
          lastChangeAt: CHANGE_TIME,
          monthCostUsd: 0.4,
        }),
        aListedProject({
          id: 3,
          name: "Old Tracker",
          status: "stopped",
          previewUrl: "https://old-tracker.schmeide.app",
          monthCostUsd: 0,
        }),
        aListedProject({ id: 2, name: "Stock list", status: "spec_ready" }),
        aListedProject({ id: 1, name: "Staff rota", status: "draft" }),
      ],
    });

    const builtSection = await screen.findByRole("region", { name: copy.list.builtAppsLabel });
    const unbuiltSection = screen.getByRole("region", { name: copy.list.notBuiltTitle });

    expect(within(builtSection).getByRole("link", { name: "Invoices" })).toHaveAttribute(
      "href",
      "/projects/5"
    );
    expect(within(builtSection).getByRole("link", { name: "Bookings" })).toHaveAttribute(
      "href",
      "/projects/4"
    );
    expect(within(builtSection).getByRole("link", { name: "Old Tracker" })).toHaveAttribute(
      "href",
      "/projects/3"
    );

    // Building app shows first-build text and no "Open your app" link.
    const buildingCard = within(builtSection)
      .getByRole("link", { name: "Bookings" })
      .closest("article") as HTMLElement;
    expect(within(buildingCard).getByText(copy.status.building.label)).toBeInTheDocument();
    expect(within(buildingCard).getByText(copy.project.history.firstBuild)).toBeInTheDocument();
    expect(within(buildingCard).queryByRole("link", { name: copy.list.openApp })).toBeNull();

    // Offline app shows Offline status and never "Open your app".
    const offlineCard = within(builtSection)
      .getByRole("link", { name: "Old Tracker" })
      .closest("article") as HTMLElement;
    expect(within(offlineCard).getByText(copy.status.stopped.label)).toBeInTheDocument();
    expect(within(offlineCard).queryByRole("link", { name: copy.list.openApp })).toBeNull();

    // Unfinished apps appear only in "Not built yet" with Continue links.
    expect(within(builtSection).queryByRole("link", { name: "Stock list" })).toBeNull();
    expect(within(unbuiltSection).getByRole("link", { name: "Stock list" })).toHaveAttribute(
      "href",
      "/projects/2"
    );
    expect(within(unbuiltSection).getByRole("link", { name: "Staff rota" })).toHaveAttribute(
      "href",
      "/projects/1"
    );
    expect(within(unbuiltSection).getByText(copy.status.spec_ready.label)).toBeInTheDocument();
    expect(within(unbuiltSection).getByText(copy.status.draft.label)).toBeInTheDocument();
    const continueLinks = within(unbuiltSection).getAllByRole("link", {
      name: copy.list.continueApp,
    });
    expect(continueLinks.map((link) => link.getAttribute("href"))).toEqual([
      "/projects/2",
      "/projects/1",
    ]);
  });

  it("shows a canceled build apart from a failed build and only flags the failed build for attention", async () => {
    renderWithApi(<ProjectList />, {
      "projects.list": () => [
        aListedProject({
          id: 2,
          name: "Recipes",
          status: "failed",
          latestBuildStatus: "canceled",
        }),
        aListedProject({
          id: 1,
          name: "Invoices",
          status: "failed",
          latestBuildStatus: "failed",
        }),
      ],
      "projects.needsAttention": () => [
        {
          kind: "failed_build",
          projectId: 1,
          projectName: "Invoices",
          projectPageTitle: null,
          projectSlug: "invoices",
          failedAt: CHANGE_TIME,
        },
      ],
    });

    const attention = await screen.findByRole("region", { name: copy.list.attention.title });
    expect(
      within(attention).getByText(copy.list.attention.failedBuildSummary("Invoices"))
    ).toBeInTheDocument();
    expect(within(attention).getByText(copy.list.attention.failedBuildAction)).toBeInTheDocument();
    expect(
      within(attention).getByRole("link", { name: copy.list.attention.openFailedApp("Invoices") })
    ).toHaveAttribute("href", "/projects/1");
    expect(within(attention).queryByText(/Recipes/)).toBeNull();

    expect(screen.getByText(copy.project.buildStatus.canceled)).toBeInTheDocument();
    expect(screen.getByText(copy.status.failed.label)).toBeInTheDocument();
    expect(
      screen.getByText(copy.project.buildStatus.canceled).closest("[data-status]")
    ).toHaveAttribute("data-status", "canceled");
  });

  it("shows a Needs attention item linking to /usage when close to the monthly spending limit", async () => {
    renderWithApi(<ProjectList />, {
      "projects.list": () => [aListedProject({ id: 2, name: "Recipes", status: "live" })],
      "projects.needsAttention": () => [
        {
          kind: "spending_warning",
          monthCostUsd: 21,
          effectiveLimitUsd: 25,
          remainingUsd: 4,
          hasHardLimit: true,
        },
      ],
      "usage.summary": () =>
        aUsageSummary({
          buildingUsedUsd: 21,
          hostingTotalUsd: 5,
          monthlyLimitUsd: 25,
          limitRemainingUsd: 4,
          atLimit: false,
        }),
    });

    const attention = await screen.findByRole("region", { name: copy.list.attention.title });
    expect(
      within(attention).getByText(copy.list.attention.nearLimitSummary("$21.00", "$25.00"))
    ).toBeInTheDocument();
    expect(
      within(attention).getByText(copy.list.attention.nearLimitAction("$4.00"))
    ).toBeInTheDocument();
    expect(
      within(attention).getByRole("link", { name: copy.list.attention.reviewUsage })
    ).toHaveAttribute("href", "/usage");
  });

  it("shows a Needs attention item linking to /usage when the monthly spending limit is reached", async () => {
    renderWithApi(<ProjectList />, {
      "projects.list": () => [aListedProject({ id: 2, name: "Recipes", status: "live" })],
      "projects.needsAttention": () => [
        {
          kind: "spending_limit",
          monthCostUsd: 25,
          effectiveLimitUsd: 25,
          remainingUsd: 0,
          hasHardLimit: true,
        },
      ],
      "usage.summary": () =>
        aUsageSummary({
          buildingUsedUsd: 25,
          hostingTotalUsd: 5,
          monthlyLimitUsd: 25,
          limitRemainingUsd: 0,
          atLimit: true,
        }),
    });

    const attention = await screen.findByRole("region", { name: copy.list.attention.title });
    expect(
      within(attention).getByText(copy.list.attention.atLimitSummary("$25.00"))
    ).toBeInTheDocument();
    expect(within(attention).getByText(copy.list.attention.atLimitAction)).toBeInTheDocument();
    expect(
      within(attention).getByRole("link", { name: copy.list.attention.reviewUsage })
    ).toHaveAttribute("href", "/usage");
  });

  it("shows this month's total spend linking directly to /usage", async () => {
    renderWithApi(<ProjectList />, {
      "projects.list": () => [aListedProject({ id: 2, name: "Recipes", status: "live" })],
      "usage.summary": () =>
        aUsageSummary({
          buildingUsedUsd: 8.5,
          hostingTotalUsd: 10,
        }),
    });

    const usageLink = await screen.findByRole("link", { name: copy.list.monthTotal.link });
    expect(usageLink).toHaveAttribute("href", "/usage");
    expect(screen.getByText("$18.50")).toBeInTheDocument();
    expect(screen.getByText(copy.list.monthTotal.breakdown("$8.50", "$10.00"))).toBeInTheDocument();
  });

  it("still renders apps cleanly when usage.summary or projects.needsAttention fails", async () => {
    renderWithApi(<ProjectList />, {
      "projects.list": () => [
        aListedProject({ id: 2, name: "Recipes", status: "live", monthCostUsd: 5 }),
      ],
      "projects.needsAttention": () => {
        throw new ApiFailure("INTERNAL_SERVER_ERROR", "Attention temporarily unavailable");
      },
      "usage.summary": () => {
        throw new ApiFailure("INTERNAL_SERVER_ERROR", "Usage temporarily unavailable");
      },
    });

    expect(await screen.findByRole("link", { name: "Recipes" })).toHaveAttribute(
      "href",
      "/projects/2"
    );
    expect(screen.queryByRole("link", { name: copy.list.monthTotal.link })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows moving-over progress on built app cards until all done or dismissed", async () => {
    renderWithApi(<ProjectList />, {
      "projects.list": () => [
        aListedProject({
          id: 11,
          name: "In Progress App",
          status: "live",
          previewUrl: "https://progress.schmeide.app",
          movingOver: { completedCount: 3, totalCount: 6, status: "part_done", dismissed: false },
        }),
        aListedProject({
          id: 12,
          name: "Finished App",
          status: "live",
          previewUrl: "https://finished.schmeide.app",
          movingOver: { completedCount: 3, totalCount: 3, status: "all_done", dismissed: false },
        }),
        aListedProject({
          id: 13,
          name: "Dismissed App",
          status: "live",
          previewUrl: "https://dismissed.schmeide.app",
          movingOver: { completedCount: 1, totalCount: 6, status: "dismissed", dismissed: true },
        }),
      ],
    });

    const inProgressCard = (await screen.findByRole("link", { name: "In Progress App" })).closest(
      "article"
    ) as HTMLElement;
    expect(within(inProgressCard).getByText(copy.list.movingOverLabel)).toBeVisible();
    expect(within(inProgressCard).getByText(copy.list.movingOverProgress(3, 6))).toBeVisible();

    const finishedCard = screen
      .getByRole("link", { name: "Finished App" })
      .closest("article") as HTMLElement;
    expect(within(finishedCard).queryByText(copy.list.movingOverLabel)).toBeNull();

    const dismissedCard = screen
      .getByRole("link", { name: "Dismissed App" })
      .closest("article") as HTMLElement;
    expect(within(dismissedCard).queryByText(copy.list.movingOverLabel)).toBeNull();
  });

  it("shows a security notice banner listing only the business's affected apps and guidance", async () => {
    renderWithApi(<ProjectList />, {
      "projects.list": () => [aListedProject({ id: 2, name: "Recipes", status: "live" })],
      "projects.securityNotices": () => [
        aSecurityNotice({
          title: "Uploaded receipt download window",
          summary: "A file helper allowed unauthenticated downloads for 6 hours.",
          dataAffected: "Uploaded receipts.",
          actionsTaken: "Updated the file helper and restarted affected apps.",
          ownerGuidance: "Review your receipts and tell your customers if required.",
          affectedApps: [
            {
              projectId: 2,
              projectName: "Recipes",
              keptData: ["Customer emails", "Delivery addresses"],
            },
            {
              projectId: null,
              projectName: "Old Catering Form",
              keptData: [],
            },
          ],
        }),
      ],
    });

    const noticeRegion = await screen.findByRole("region", {
      name: copy.list.securityNotices.title,
    });
    expect(within(noticeRegion).getByText("Uploaded receipt download window")).toBeVisible();
    expect(
      within(noticeRegion).getByText("A file helper allowed unauthenticated downloads for 6 hours.")
    ).toBeVisible();
    expect(within(noticeRegion).getByText("Uploaded receipts.")).toBeVisible();
    expect(
      within(noticeRegion).getByText("Updated the file helper and restarted affected apps.")
    ).toBeVisible();
    expect(
      within(noticeRegion).getByText("Review your receipts and tell your customers if required.")
    ).toBeVisible();
    expect(within(noticeRegion).getByRole("link", { name: "Recipes" })).toHaveAttribute(
      "href",
      "/projects/2"
    );
    expect(within(noticeRegion).getByText(/Customer emails, Delivery addresses/)).toBeVisible();
    expect(within(noticeRegion).getByText("Old Catering Form")).toBeVisible();
    expect(
      within(noticeRegion).getByRole("link", { name: copy.list.securityNotices.getHelp })
    ).toHaveAttribute("href", "/help");
  });

  it("still renders apps cleanly when projects.securityNotices fails", async () => {
    renderWithApi(<ProjectList />, {
      "projects.list": () => [aListedProject({ id: 2, name: "Recipes", status: "live" })],
      "projects.securityNotices": () => {
        throw new ApiFailure("INTERNAL_SERVER_ERROR", "Notices temporarily unavailable");
      },
    });

    expect(await screen.findByRole("link", { name: "Recipes" })).toHaveAttribute(
      "href",
      "/projects/2"
    );
    expect(screen.queryByRole("region", { name: copy.list.securityNotices.title })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
