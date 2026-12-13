import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import type { AppStatsDay, ProjectStatsResult } from "../../trpc";
import { dateRangeForDays } from "../../utils/appUsers";
import { AppUsersView } from "../AppUsersView";
import { ProjectPage } from "../ProjectPage";
import {
  ApiFailure,
  aBuild,
  aProject,
  aProjectStats,
  projectServer,
  renderWithApi,
} from "./fakeApi";

const TODAY = new Date("2026-12-13T12:00:00Z");
const FETCHED_AT = new Date("2026-12-13T11:30:00Z");

const aDay = (day: string, data: AppStatsDay["data"]): AppStatsDay => ({
  day,
  data,
  fetchedAt: FETCHED_AT,
});

const liveProject = aProject({
  id: 7,
  name: "River Salon",
  status: "live",
  previewUrl: "https://river-salon.example.com",
});

const fullStats = (overrides: Partial<ProjectStatsResult> = {}): ProjectStatsResult =>
  aProjectStats({
    status: "available",
    lastRefreshedAt: FETCHED_AT,
    canRefresh: true,
    days: [
      // Prior 7-day period (2026-11-30..2026-12-06)
      aDay("2026-12-03", {
        hasAccounts: true,
        users: { total: 28, active: 12, new: 4, returning: 8 },
        events: { bookings_made: 29 },
        visits: { total: 80, mobile: 50, desktop: 30 },
      }),
      // Current 7-day period (2026-12-07..2026-12-13)
      aDay("2026-12-10", {
        hasAccounts: true,
        users: { total: 31, active: 10, new: 3, returning: 7 },
        events: { bookings_made: 20 },
        funnel: [
          { label: "Visited booking page", count: 110 },
          { label: "Booking made", count: 20 },
          { label: "Confirmed", count: 18 },
        ],
        cohorts: [{ week: "2026-03-03", joined: 9, returned: 6 }],
        visits: { total: 60, mobile: 45, desktop: 15 },
      }),
      aDay("2026-12-12", {
        hasAccounts: true,
        users: { total: 34, active: 14, new: 3, returning: 11 },
        events: { bookings_made: 21 },
        funnel: [
          { label: "Visited booking page", count: 100 },
          { label: "Booking made", count: 21 },
          { label: "Confirmed", count: 20 },
        ],
        cohorts: [{ week: "2026-03-03", joined: 9, returned: 6 }],
        visits: { total: 70, mobile: 55, desktop: 15 },
      }),
    ],
    ...overrides,
  });

describe("AppUsersView", () => {
  it("shows a loading state while stats are being fetched", () => {
    renderWithApi(<AppUsersView project={liveProject} today={TODAY} />, {
      "projects.stats": () => new Promise<ProjectStatsResult>(() => {}),
    });

    expect(screen.getByText(copy.loading)).toBeInTheDocument();
  });

  it("shows the no-data state before any activity is recorded", async () => {
    renderWithApi(<AppUsersView project={liveProject} today={TODAY} />, {
      "projects.stats": () => aProjectStats({ status: "no_data", days: [] }),
    });

    expect(
      await screen.findByRole("heading", { name: copy.project.users.states.noDataTitle })
    ).toBeInTheDocument();
    expect(screen.getByText(copy.project.users.states.noDataBody)).toBeInTheDocument();
  });

  it("shows the visits-only state when the app does not have accounts yet", async () => {
    renderWithApi(<AppUsersView project={liveProject} today={TODAY} />, {
      "projects.stats": () =>
        aProjectStats({
          status: "available",
          lastRefreshedAt: FETCHED_AT,
          canRefresh: true,
          days: [
            aDay("2026-12-10", {
              hasAccounts: false,
              visits: { total: 6, mobile: 4, desktop: 2 },
            }),
            aDay("2026-12-12", {
              hasAccounts: false,
              visits: { total: 5, mobile: 4, desktop: 1 },
            }),
          ],
        }),
    });

    expect(await screen.findByText(copy.project.users.states.visitsOnlyBanner)).toBeInTheDocument();
    expect(screen.getByText(/River Salon had 11 visits in the last 30 days/i)).toBeInTheDocument();
    // Small sample (< 20): shows raw counts and no percentages.
    expect(screen.getByText("8 of 11")).toBeInTheDocument();
    expect(screen.getByText("3 of 11")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: copy.project.users.people.title })).toBeNull();
    expect(screen.queryByRole("heading", { name: copy.project.users.cohorts.title })).toBeNull();
  });

  it("shows the unsupported state for apps built before stats existed", async () => {
    const serverMessage = "Not available for this app yet. It will be after its next change.";
    renderWithApi(<AppUsersView project={liveProject} today={TODAY} />, {
      "projects.stats": () =>
        aProjectStats({
          status: "unsupported",
          message: serverMessage,
          canRefresh: false,
        }),
    });

    expect(
      await screen.findByRole("heading", { name: copy.project.users.states.unsupportedTitle })
    ).toBeInTheDocument();
    expect(screen.getByText(serverMessage)).toBeInTheDocument();
  });

  it("shows the unavailable state on server status or network error and retries", async () => {
    let attempts = 0;
    renderWithApi(<AppUsersView project={liveProject} today={TODAY} />, {
      "projects.stats": () => {
        attempts += 1;
        if (attempts === 1) throw new ApiFailure("INTERNAL_SERVER_ERROR", "Stats unreachable");
        return fullStats();
      },
    });

    expect(
      await screen.findByRole("heading", { name: copy.project.users.states.unavailableTitle })
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: copy.project.users.retry }));
    expect(
      await screen.findByRole("heading", { name: copy.project.users.people.title })
    ).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("shows server-reported unavailable state and refreshes when retrying", async () => {
    const calls = renderWithApi(<AppUsersView project={liveProject} today={TODAY} />, {
      "projects.stats": (input) =>
        input.refresh
          ? fullStats({ canRefresh: false })
          : aProjectStats({
              status: "unavailable",
              message: "Stats could not be reached right now.",
              canRefresh: true,
            }),
    });

    expect(await screen.findByText("Stats could not be reached right now.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: copy.project.users.retry }));
    expect(
      await screen.findByRole("heading", { name: copy.project.users.people.title })
    ).toBeInTheDocument();
    expect(
      calls.some((call) => call.path === "projects.stats" && call.input.refresh === true)
    ).toBe(true);
  });

  it("renders full stats in plain language without jargon, with charts, tables, and the people link", async () => {
    renderWithApi(<AppUsersView project={liveProject} today={TODAY} />, {
      "projects.stats": () => fullStats(),
    });

    // Switch to 7 days so prior period (Dec 3) compares against current period (Dec 10 + Dec 12).
    const sevenDaysButton = await screen.findByRole("button", {
      name: copy.project.users.periods[7],
    });
    await userEvent.click(sevenDaysButton);

    expect(
      await screen.findByText(
        "34 people use River Salon. 6 signed up in the last 7 days, 2 more than the 7 days before. Most visits come from phones."
      )
    ).toBeInTheDocument();

    // People section with SVG chart + accessible table
    const peopleSection = screen.getByRole("region", { name: copy.project.users.people.title });
    expect(within(peopleSection).getByText("34")).toBeInTheDocument();
    expect(within(peopleSection).getByText("2 more than the 7 days before")).toBeInTheDocument();
    expect(within(peopleSection).getByRole("table")).toBeInTheDocument();

    // What they do section
    const eventsSection = screen.getByRole("region", { name: copy.project.users.events.title });
    expect(within(eventsSection).getByText("Bookings made")).toBeInTheDocument();
    expect(within(eventsSection).getByText("41")).toBeInTheDocument();
    expect(within(eventsSection).getByText("12 more than the 7 days before")).toBeInTheDocument();

    // The main path section
    const funnelSection = screen.getByRole("region", { name: copy.project.users.funnel.title });
    expect(within(funnelSection).getByText("Visited booking page")).toBeInTheDocument();
    expect(within(funnelSection).getByText("210")).toBeInTheDocument();
    expect(within(funnelSection).getByText("Booking made")).toBeInTheDocument();
    expect(
      within(funnelSection).getByText("41 of 210 continued (20%), 169 stopped here")
    ).toBeInTheDocument();

    // Coming back section (small cohort of 9 -> raw count, no percentage)
    const cohortsSection = screen.getByRole("region", { name: copy.project.users.cohorts.title });
    expect(
      within(cohortsSection).getByText(
        "Of the 9 people who joined the week of March 3, 6 came back the week after."
      )
    ).toBeInTheDocument();

    // Visits section with phone vs computer split and daily table
    const visitsSection = screen.getByRole("region", { name: copy.project.users.visits.title });
    expect(within(visitsSection).getByText("77% (100 of 130)")).toBeInTheDocument();
    expect(within(visitsSection).getByText("23% (30 of 130)")).toBeInTheDocument();
    expect(within(visitsSection).getByRole("table")).toBeInTheDocument();

    // See the people link + privacy note
    const peopleLink = screen.getByRole("link", {
      name: `${copy.project.users.seePeople.link} ${copy.project.opensInNewTab}`,
    });
    expect(peopleLink).toHaveAttribute("href", "https://river-salon.example.com/people");
    expect(peopleLink).toHaveAttribute("target", "_blank");
    expect(peopleLink).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText(copy.project.users.seePeople.note)).toBeInTheDocument();

    // Strict plain-language check: no analytics jargon anywhere on screen.
    const pageText = document.body.textContent ?? "";
    expect(pageText).not.toMatch(/\b(MAU|DAU|WAU|retention|churn)\b/i);
  });

  it("defaults to 30 days and requests the matching 2x window when switching between 7, 30, and 90 days", async () => {
    const calls = renderWithApi(<AppUsersView project={liveProject} today={TODAY} />, {
      "projects.stats": () => fullStats(),
    });

    await screen.findByRole("heading", { name: copy.project.users.people.title });
    const range30 = dateRangeForDays(30, TODAY);
    expect(calls).toContainEqual({
      path: "projects.stats",
      input: { id: 7, from: range30.from, to: range30.to },
    });

    await userEvent.click(screen.getByRole("button", { name: copy.project.users.periods[7] }));
    const range7 = dateRangeForDays(7, TODAY);
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.stats",
        input: { id: 7, from: range7.from, to: range7.to },
      })
    );

    await userEvent.click(screen.getByRole("button", { name: copy.project.users.periods[90] }));
    const range90 = dateRangeForDays(90, TODAY);
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.stats",
        input: { id: 7, from: range90.from, to: range90.to },
      })
    );
  });

  it("supports on-demand refresh and disables it with an explanation once the hourly limit applies", async () => {
    const calls = renderWithApi(<AppUsersView project={liveProject} today={TODAY} />, {
      "projects.stats": (input) =>
        input.refresh
          ? fullStats({ canRefresh: false, lastRefreshedAt: TODAY })
          : fullStats({ canRefresh: true }),
    });

    const refreshButton = await screen.findByRole("button", {
      name: copy.project.users.refresh,
    });
    expect(refreshButton).toBeEnabled();

    await userEvent.click(refreshButton);

    const range30 = dateRangeForDays(30, TODAY);
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.stats",
        input: { id: 7, from: range30.from, to: range30.to, refresh: true },
      })
    );

    expect(screen.getByRole("button", { name: copy.project.users.refresh })).toBeDisabled();
    expect(screen.getByText(copy.project.users.refreshLimit)).toBeInTheDocument();
  });

  it("never renders percentages for small denominators below 20", async () => {
    renderWithApi(<AppUsersView project={liveProject} today={TODAY} />, {
      "projects.stats": () =>
        aProjectStats({
          status: "available",
          lastRefreshedAt: FETCHED_AT,
          canRefresh: true,
          days: [
            aDay("2026-12-12", {
              hasAccounts: true,
              users: { total: 5, active: 3, new: 2, returning: 1 },
              funnel: [
                { label: "Opened form", count: 3 },
                { label: "Sent request", count: 1 },
              ],
              cohorts: [{ week: "2026-12-01", joined: 3, returned: 1 }],
              visits: { total: 5, mobile: 3, desktop: 2 },
            }),
          ],
        }),
    });

    await screen.findByRole("heading", { name: copy.project.users.people.title });
    expect(screen.getByText("1 of 3 continued (2 stopped here)")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Of the 3 people who joined the week of December 1, 1 came back the week after."
      )
    ).toBeInTheDocument();
    expect(screen.getByText("3 of 5")).toBeInTheDocument();
    expect(screen.getByText("2 of 5")).toBeInTheDocument();
    expect(document.body.textContent ?? "").not.toContain("%");
  });

  it("appears as a tab in ProjectWorkspace beside Designer, Versions, and Settings", async () => {
    renderWithApi(
      <ProjectPage id={7} view="users" />,
      projectServer({
        project: liveProject,
        latestBuild: aBuild({ status: "passed", finishedAt: FETCHED_AT }),
        hasBeenLive: true,
        stats: fullStats(),
      })
    );

    const nav = await screen.findByRole("navigation", { name: copy.project.views.label });
    const usersTab = within(nav).getByRole("link", { name: copy.project.views.users });
    expect(usersTab).toHaveAttribute("href", "/projects/7/users");
    expect(usersTab).toHaveAttribute("aria-current", "page");
    expect(
      within(nav).getByRole("link", { name: copy.project.views.designer })
    ).toBeInTheDocument();
    expect(
      within(nav).getByRole("link", { name: copy.project.views.versions })
    ).toBeInTheDocument();
    expect(
      within(nav).getByRole("link", { name: copy.project.views.settings })
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: copy.project.users.people.title })
    ).toBeInTheDocument();
  });
});
