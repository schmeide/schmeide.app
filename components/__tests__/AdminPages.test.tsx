import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import type {
  AuditEntry,
  BehindTemplateProject,
  BusinessEntry,
  BusinessPage,
  HostedProject,
  PersonEntry,
  ProjectResources,
  ReviewItem,
  UsageSummaryData,
} from "../../trpc";
import { ageOf } from "../../utils/reviewAge";
import type { Session } from "../../utils/session";
import { AdminAdminsPage } from "../AdminAdminsPage";
import { AdminAuditPage } from "../AdminAuditPage";
import { AdminBusinessPage } from "../AdminBusinessPage";
import { AdminBusinessesPage } from "../AdminBusinessesPage";
import { AdminOrphansPage } from "../AdminOrphansPage";
import { AdminPage } from "../AdminPage";
import { AdminPeoplePage } from "../AdminPeoplePage";
import { AdminProjectsPage } from "../AdminProjectsPage";
import { AdminReviewPage } from "../AdminReviewPage";
import { AdminUsagePage } from "../AdminUsagePage";
import { ViewAsForm } from "../ViewAsForm";
import {
  anAdminModerationItem,
  anOrphanList,
  ApiFailure,
  renderWithApi,
  type Call,
} from "./fakeApi";

const admin: Session = {
  person: { name: "Grace", email: "grace@example.com", role: "admin" },
  businesses: [],
};

const anEntry = (overrides: Partial<AuditEntry> = {}): AuditEntry => ({
  id: 1,
  admin: "grace@example.com",
  action: "admin.grant",
  targetEmail: null,
  targetBusiness: null,
  targetTenantId: null,
  detail: "",
  createdAt: new Date("2026-11-16T10:00:00Z"),
  ...overrides,
});

const noSummary = (): UsageSummaryData => ({
  businesses: [],
  projects: [],
  models: [],
  runKinds: [],
  times: [],
});

const filters = () => ({
  admins: ["command line", "grace@example.com"],
  businesses: [{ id: 4, name: "Ada's bakery", slug: "ada" }],
});

describe("AdminPage", () => {
  it("links to every admin section, and to no page for viewing as a customer", () => {
    renderWithApi(
      <AdminPage />,
      { "admin.review.open": () => ({ count: 0, oldestAt: null }) },
      admin
    );
    const nav = screen.getByRole("navigation", { name: copy.admin.sectionsNav });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")])
    ).toEqual([
      [copy.routes.adminBusinesses, "/admin/businesses"],
      [copy.routes.adminPeople, "/admin/people"],
      [copy.routes.adminAdmins, "/admin/admins"],
      [copy.routes.adminProjects, "/admin/projects"],
      [copy.routes.adminUsage, "/admin/usage"],
      [copy.routes.adminAudit, "/admin/audit"],
      [copy.routes.adminReview, "/admin/review"],
      [copy.routes.adminOrphans, "/admin/orphans"],
      [copy.routes.adminIncidents, "/admin/incidents"],
    ]);
    expect(
      screen.getAllByRole("link").filter((link) => link.getAttribute("href") === "/admin/view-as")
    ).toEqual([]);
  });

  it("shows how many review items are open, and how old the oldest is", async () => {
    const oldestAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    renderWithApi(<AdminPage />, { "admin.review.open": () => ({ count: 3, oldestAt }) }, admin);
    const age = copy.review.age(
      ageOf(oldestAt, new Date()).amount,
      ageOf(oldestAt, new Date()).unit
    );
    expect(
      await screen.findByRole("link", {
        name: `${copy.routes.adminReview} ${copy.review.openCount(3)}, ${copy.review.oldest(age)}`,
      })
    ).toHaveAttribute("href", "/admin/review");
  });
});

describe("ViewAsForm", () => {
  it("asks only for a reason when it is given the person, and needs one before it starts", async () => {
    const calls = renderWithApi(<ViewAsForm email="ada@example.com" />, {}, admin);
    expect(screen.queryByLabelText(copy.viewAs.emailLabel)).toBeNull();
    await userEvent.type(screen.getByLabelText(copy.viewAs.reasonLabel), "   ");
    await userEvent.click(screen.getByRole("button", { name: copy.viewAs.action }));
    expect(await screen.findByRole("alert")).toHaveTextContent(copy.viewAs.reasonNeeded);
    expect(screen.getByLabelText(copy.viewAs.reasonLabel)).toHaveAttribute("aria-invalid", "true");
    expect(calls.filter(({ path }) => path === "admin.impersonation.start")).toEqual([]);
  });

  it("starts with the email it was given and the reason, then lands on the person's home", async () => {
    window.history.replaceState(null, "", "/admin");
    const calls = renderWithApi(
      <ViewAsForm email="ada@example.com" />,
      {
        "admin.impersonation.start": (input) => ({ name: "Ada", email: input.email }),
        "session.get": () => ({ ...admin, providers: [] }),
      },
      "server"
    );
    await userEvent.type(screen.getByLabelText(copy.viewAs.reasonLabel), "Ticket 42");
    await userEvent.click(screen.getByRole("button", { name: copy.viewAs.action }));
    await waitFor(() => expect(window.location.pathname).toBe("/"));
    expect(calls.find(({ path }) => path === "admin.impersonation.start")?.input).toEqual({
      email: "ada@example.com",
      reason: "Ticket 42",
    });
  });
});

describe("AdminAuditPage", () => {
  it("says when nothing has been recorded", async () => {
    renderWithApi(
      <AdminAuditPage />,
      {
        "admin.audit.list": () => ({ entries: [], nextCursor: null }),
        "admin.audit.filters": () => ({ admins: [], businesses: [] }),
      },
      admin
    );
    expect(await screen.findByText(copy.audit.empty)).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("lists what admins did, newest first as the server sends it", async () => {
    renderWithApi(
      <AdminAuditPage />,
      {
        "admin.audit.list": () => ({
          entries: [
            anEntry({
              id: 2,
              action: "business.suspend",
              targetBusiness: "Ada's bakery",
              targetTenantId: 4,
              detail: "unpaid",
            }),
            anEntry({ id: 1, admin: "command line", targetEmail: "grace@example.com" }),
          ],
          nextCursor: null,
        }),
        "admin.audit.filters": filters,
      },
      admin
    );
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => within(row).getAllByRole("cell")[2].textContent)).toEqual([
      "business.suspend",
      "admin.grant",
    ]);
    expect(within(rows[0]).getByText("Ada's bakery")).toBeInTheDocument();
    expect(within(rows[0]).getByText("unpaid")).toBeInTheDocument();
    expect(within(rows[1]).getByText("command line")).toBeInTheDocument();
  });

  it("filters by admin and by business", async () => {
    const calls = renderWithApi(
      <AdminAuditPage />,
      {
        "admin.audit.list": () => ({ entries: [anEntry()], nextCursor: null }),
        "admin.audit.filters": filters,
      },
      admin
    );
    await screen.findByRole("table");
    await userEvent.selectOptions(
      await screen.findByLabelText(copy.audit.adminLabel),
      "grace@example.com"
    );
    await userEvent.selectOptions(screen.getByLabelText(copy.audit.businessLabel), "Ada's bakery");
    expect(calls.filter(({ path }) => path === "admin.audit.list").at(-1)?.input).toMatchObject({
      admin: "grace@example.com",
      tenantId: 4,
    });
  });

  it("loads older entries a page at a time", async () => {
    const calls = renderWithApi(
      <AdminAuditPage />,
      {
        "admin.audit.list": (input) =>
          input.cursor
            ? { entries: [anEntry({ id: 1, action: "older" })], nextCursor: null }
            : { entries: [anEntry({ id: 2, action: "newer" })], nextCursor: 2 },
        "admin.audit.filters": filters,
      },
      admin
    );
    await userEvent.click(await screen.findByRole("button", { name: copy.audit.more }));
    expect(await screen.findByText("older")).toBeInTheDocument();
    expect(screen.getByText("newer")).toBeInTheDocument();
    expect(calls.at(-1)?.input).toMatchObject({ cursor: 2 });
    expect(screen.queryByRole("button", { name: copy.audit.more })).toBeNull();
  });
});

const created = new Date("2026-11-01T10:00:00Z");

const aBusiness = (overrides: Partial<BusinessEntry> = {}): BusinessEntry => ({
  id: 4,
  name: "Ada's bakery",
  slug: "ada",
  state: "active",
  members: 2,
  projects: 3,
  createdAt: created,
  ...overrides,
});

// One business's page as the server answers it, active unless overridden.
const aBusinessPage = (business: Partial<BusinessPage["business"]> = {}): BusinessPage => ({
  business: {
    id: 4,
    name: "Ada's bakery",
    slug: "ada",
    state: "active",
    stateReason: null,
    stateChangedAt: null,
    createdAt: created,
    ...business,
  },
  members: [{ name: "Ada", email: "ada@example.com", role: "owner", admin: false }],
  projects: [{ id: 7, name: "Invoices", status: "live" }],
  lifecycleExemption: null,
});

const aPerson = (overrides: Partial<PersonEntry> = {}): PersonEntry => ({
  name: "Ada",
  email: "ada@example.com",
  approved: true,
  admin: false,
  hasAccount: true,
  businesses: [{ id: 4, name: "Ada's bakery" }],
  ...overrides,
});

const cellsOf = (row: HTMLElement) =>
  within(row)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);

describe("AdminBusinessesPage", () => {
  it("lists every business with its counts, linking to its page", async () => {
    renderWithApi(
      <AdminBusinessesPage />,
      { "admin.businesses.list": () => ({ entries: [aBusiness()], nextCursor: null }) },
      admin
    );
    const table = await screen.findByRole("table", { name: copy.businesses.caption });
    const [row] = within(table).getAllByRole("row").slice(1);
    expect(cellsOf(row)).toEqual([
      "Ada's bakery",
      "ada",
      copy.business.states.active,
      "2",
      "3",
      "Nov 1, 2026",
    ]);
    expect(within(row).getByRole("link", { name: "Ada's bakery" })).toHaveAttribute(
      "href",
      "/admin/businesses/4"
    );
  });

  it("says when nothing matches", async () => {
    renderWithApi(
      <AdminBusinessesPage />,
      { "admin.businesses.list": () => ({ entries: [], nextCursor: null }) },
      admin
    );
    expect(await screen.findByText(copy.businesses.empty)).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("searches by what is typed", async () => {
    const calls = renderWithApi(
      <AdminBusinessesPage />,
      { "admin.businesses.list": () => ({ entries: [aBusiness()], nextCursor: null }) },
      admin
    );
    await screen.findByRole("table");
    await userEvent.type(screen.getByRole("searchbox"), "ada@example.com");
    await userEvent.click(screen.getByRole("button", { name: copy.adminSearch.action }));
    await waitFor(() =>
      expect(
        calls.filter(({ path }) => path === "admin.businesses.list").at(-1)?.input
      ).toMatchObject({ search: "ada@example.com" })
    );
  });

  it("loads more a page at a time", async () => {
    renderWithApi(
      <AdminBusinessesPage />,
      {
        "admin.businesses.list": (input) =>
          input.cursor
            ? { entries: [aBusiness({ id: 5, name: "Older" })], nextCursor: null }
            : { entries: [aBusiness()], nextCursor: 1 },
      },
      admin
    );
    await userEvent.click(await screen.findByRole("button", { name: copy.adminSearch.more }));
    expect(await screen.findByText("Older")).toBeInTheDocument();
  });
});

describe("AdminBusinessPage", () => {
  it("shows the members with their roles and the apps with their state", async () => {
    renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": () => ({
          ...aBusinessPage(),
        }),
        "admin.projects.resources": () => [figures()],
        "admin.usage.summary": noSummary,
      },
      admin
    );
    expect(
      await screen.findByRole("heading", { level: 1, name: "Ada's bakery" })
    ).toBeInTheDocument();
    const members = screen.getByRole("table", { name: copy.business.membersTitle });
    expect(cellsOf(within(members).getAllByRole("row")[1]).slice(0, 3)).toEqual([
      "Ada",
      "ada@example.com",
      copy.business.roles.owner,
    ]);
    const apps = screen.getByRole("table", { name: copy.business.projectsTitle });
    expect(cellsOf(within(apps).getAllByRole("row")[1]).slice(0, 2)).toEqual([
      "Invoices",
      copy.status.live.label,
    ]);
  });

  it("says when it has nobody and no apps", async () => {
    renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": () => ({
          ...aBusinessPage({ name: "" }),
          members: [],
          projects: [],
        }),
        "admin.usage.summary": noSummary,
      },
      admin
    );
    expect(await screen.findByText(copy.business.noMembers)).toBeInTheDocument();
    expect(screen.getByText(copy.business.noProjects)).toBeInTheDocument();
    // A business with no name goes by its slug.
    expect(screen.getByRole("heading", { level: 1, name: "ada" })).toBeInTheDocument();
  });

  it("fills in a reason carried from the review list, and opens the action it names", async () => {
    window.history.pushState(
      null,
      "",
      "/admin/businesses/4?action=suspend&reason=Review%20abc%3A%20health-records"
    );
    renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": () => aBusinessPage(),
        "admin.projects.resources": () => [figures()],
        "admin.usage.summary": noSummary,
      },
      admin
    );
    const suspend = (await screen.findByText(copy.business.suspend)).closest("details");
    expect(suspend).toHaveAttribute("open");
    expect(
      within(suspend as HTMLElement).getByLabelText(copy.adminActions.reasonLabel)
    ).toHaveValue("Review abc: health-records");
    window.history.pushState(null, "", "/admin/businesses/4");
  });

  const withMembers = () => ({
    business: { id: 4, name: "Ada's bakery", slug: "ada", createdAt: created },
    members: [
      { name: "Ada", email: "ada@example.com", role: "owner", admin: false },
      { name: "Stella", email: "stella@example.com", role: "editor", admin: true },
      { name: "Grace", email: admin.person?.email ?? "", role: "editor", admin: false },
      { name: "Eddie", email: "eddie@example.com", role: "editor", admin: false },
    ],
    projects: [],
  });

  it("offers viewing as a member only to customers who are not the admin", async () => {
    renderWithApi(<AdminBusinessPage id={4} />, { "admin.businesses.get": withMembers }, admin);
    const members = await screen.findByRole("table", { name: copy.business.membersTitle });
    const offers = within(members)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).queryByText(copy.people.viewAs(cellsOf(row)[0] ?? "")) !== null);
    // Ada and Eddie, but not another admin, nor yourself.
    expect(offers).toEqual([true, false, false, true]);
  });

  it("needs a reason, and starts with the member's email", async () => {
    const calls = renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": withMembers,
        "admin.impersonation.start": (input) => ({ name: "Eddie", email: input.email }),
        "session.get": () => ({ ...admin, providers: [] }),
      },
      admin
    );
    await userEvent.click(await screen.findByText(copy.people.viewAs("Eddie")));
    const form = screen.getByText(copy.people.viewAs("Eddie")).closest("details") as HTMLElement;
    expect(within(form).queryByLabelText(copy.viewAs.emailLabel)).toBeNull();
    await userEvent.click(within(form).getByRole("button", { name: copy.viewAs.action }));
    expect(await within(form).findByRole("alert")).toHaveTextContent(copy.viewAs.reasonNeeded);
    expect(calls.filter(({ path }) => path === "admin.impersonation.start")).toEqual([]);
    await userEvent.type(within(form).getByLabelText(copy.viewAs.reasonLabel), "Ticket 42");
    await userEvent.click(within(form).getByRole("button", { name: copy.viewAs.action }));
    await waitFor(() =>
      expect(calls.find(({ path }) => path === "admin.impersonation.start")?.input).toEqual({
        email: "eddie@example.com",
        reason: "Ticket 42",
      })
    );
  });
});

describe("AdminPeoplePage", () => {
  const people = () => ({
    entries: [
      aPerson(),
      aPerson({ name: "Grace", email: "grace@example.com", admin: true, businesses: [] }),
      aPerson({ name: "Ed", email: "ed@example.com", approved: false, businesses: [] }),
    ],
    nextCursor: null,
  });

  it("lists every person with their businesses, approval, and role", async () => {
    renderWithApi(<AdminPeoplePage />, { "admin.people.list": people }, admin);
    const table = await screen.findByRole("table", { name: copy.people.caption });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(cellsOf(rows[0]).slice(0, 5)).toEqual([
      "Ada",
      "ada@example.com",
      "Ada's bakery",
      copy.people.yes,
      copy.people.no,
    ]);
    expect(within(rows[0]).getByRole("link", { name: "Ada's bakery" })).toHaveAttribute(
      "href",
      "/admin/businesses/4"
    );
    expect(cellsOf(rows[1])[4]).toBe(copy.people.yes);
    expect(cellsOf(rows[2])[3]).toBe(copy.people.no);
  });

  it("says when nobody matches, and searches by what is typed", async () => {
    const calls = renderWithApi(
      <AdminPeoplePage />,
      { "admin.people.list": () => ({ entries: [], nextCursor: null }) },
      admin
    );
    expect(await screen.findByText(copy.people.empty)).toBeInTheDocument();
    await userEvent.type(screen.getByRole("searchbox"), "Ada");
    await userEvent.click(screen.getByRole("button", { name: copy.adminSearch.action }));
    await waitFor(() => expect(calls.at(-1)?.input).toMatchObject({ search: "Ada" }));
  });

  it("offers viewing as a person only to customers who are not the admin", async () => {
    renderWithApi(
      <AdminPeoplePage />,
      {
        "admin.people.list": () => ({
          entries: [
            ...people().entries,
            aPerson({ name: "Grace", email: admin.person?.email ?? "", admin: false }),
          ],
          nextCursor: null,
        }),
      },
      admin
    );
    const rows = within(await screen.findByRole("table"))
      .getAllByRole("row")
      .slice(1);
    const offers = rows.map(
      (row) => within(row).queryByText(copy.people.viewAs(cellsOf(row)[0] ?? "")) !== null
    );
    // Ada and Ed (unapproved, which still works) but not another admin, nor yourself.
    expect(offers).toEqual([true, false, true, false]);
  });

  it("needs a reason, and starts with the row's email", async () => {
    const calls = renderWithApi(
      <AdminPeoplePage />,
      {
        "admin.people.list": () => ({ entries: [aPerson()], nextCursor: null }),
        "admin.impersonation.start": (input) => ({ name: "Ada", email: input.email }),
        "session.get": () => ({ ...admin, providers: [] }),
      },
      admin
    );
    await userEvent.click(await screen.findByText(copy.people.viewAs("Ada")));
    const form = screen.getByText(copy.people.viewAs("Ada")).closest("details") as HTMLElement;
    // The email is the row's; only the reason is asked.
    expect(within(form).queryByLabelText(copy.viewAs.emailLabel)).toBeNull();
    await userEvent.click(within(form).getByRole("button", { name: copy.viewAs.action }));
    expect(await within(form).findByRole("alert")).toHaveTextContent(copy.viewAs.reasonNeeded);
    expect(calls.filter(({ path }) => path === "admin.impersonation.start")).toEqual([]);
    await userEvent.type(within(form).getByLabelText(copy.viewAs.reasonLabel), "Ticket 42");
    await userEvent.click(within(form).getByRole("button", { name: copy.viewAs.action }));
    await waitFor(() =>
      expect(calls.find(({ path }) => path === "admin.impersonation.start")?.input).toEqual({
        email: "ada@example.com",
        reason: "Ticket 42",
      })
    );
  });
});

const figures = (overrides: Partial<ProjectResources> = {}): ProjectResources => ({
  id: 7,
  containers: 2,
  memoryBytes: 3 * 1024 ** 2,
  cpuPercent: 1.5,
  workspaceBytes: 2 * 1024 ** 3,
  ...overrides,
});

const aHostedProject = (overrides: Partial<HostedProject> = {}): HostedProject => ({
  id: 7,
  name: "Invoices",
  slug: "invoices",
  status: "live",
  tier: "build",
  webPort: 8101,
  stagingWebPort: 18101,
  business: { id: 4, name: "Ada's bakery" },
  lastBuild: {
    kind: "change",
    status: "passed",
    startedAt: created,
    skills: ["schmeide:mobile-first", "schmeide:better-ui"],
    warned: false,
  },
  ...overrides,
});

describe("AdminProjectsPage", () => {
  it("lists every project with its business, both copies' ports, last build, and what both take up", async () => {
    const calls = renderWithApi(
      <AdminProjectsPage />,
      {
        "admin.projects.list": () => ({ entries: [aHostedProject()], nextCursor: null }),
        "admin.projects.resources": () => [figures()],
      },
      admin
    );
    const table = await screen.findByRole("table", { name: copy.hosting.caption });
    const [row] = within(table).getAllByRole("row").slice(1);
    expect(await within(row).findByText("3.0 MiB")).toBeInTheDocument();
    expect(cellsOf(row).slice(0, 3)).toEqual(["Invoices", "Ada's bakery", copy.status.live.label]);
    expect(cellsOf(row)[3]).toContain(copy.hosting.tier.labels.build);
    expect(cellsOf(row).slice(4)).toEqual([
      copy.hosting.ports(8101, 18101),
      `${copy.project.buildStatus.passed}Nov 1, 2026${copy.hosting.skills(["schmeide:mobile-first", "schmeide:better-ui"])}`,
      "2",
      "3.0 MiB",
      "1.5%",
      "2.0 GiB",
    ]);
    expect(within(row).getByRole("link", { name: "Ada's bakery" })).toHaveAttribute(
      "href",
      "/admin/businesses/4"
    );
    expect(calls.find(({ path }) => path === "admin.projects.resources")?.input).toEqual({
      ids: [7],
    });
  });

  it("flags a last build that changed the screens without a design skill, and counts them", async () => {
    const warned = aHostedProject({
      id: 8,
      lastBuild: { kind: "change", status: "passed", startedAt: created, skills: [], warned: true },
    });
    renderWithApi(
      <AdminProjectsPage />,
      {
        "admin.projects.list": () => ({
          entries: [aHostedProject(), warned, aHostedProject({ id: 9, lastBuild: null })],
          nextCursor: null,
        }),
        "admin.projects.resources": () => [],
      },
      admin
    );
    expect(await screen.findByText(copy.hosting.withoutDesignSkills(1, 2))).toBeInTheDocument();
    const rows = within(await screen.findByRole("table"))
      .getAllByRole("row")
      .slice(1);
    expect(cellsOf(rows[1])[5]).toBe(
      `${copy.project.buildStatus.passed}Nov 1, 2026${copy.hosting.noDesignSkills}`
    );
  });

  it("says unknown for figures that could not be read", async () => {
    renderWithApi(
      <AdminProjectsPage />,
      {
        "admin.projects.list": () => ({
          entries: [aHostedProject({ lastBuild: null })],
          nextCursor: null,
        }),
        "admin.projects.resources": () => [
          figures({ containers: null, memoryBytes: null, cpuPercent: null }),
        ],
      },
      admin
    );
    const table = await screen.findByRole("table");
    const [row] = within(table).getAllByRole("row").slice(1);
    expect(await within(row).findAllByText(copy.resources.unknown)).toHaveLength(3);
    expect(cellsOf(row)[5]).toBe(copy.hosting.neverBuilt);
  });

  it("says when nothing matches, and searches by what is typed", async () => {
    const calls = renderWithApi(
      <AdminProjectsPage />,
      { "admin.projects.list": () => ({ entries: [], nextCursor: null }) },
      admin
    );
    expect(await screen.findByText(copy.hosting.empty)).toBeInTheDocument();
    await userEvent.type(screen.getByRole("searchbox"), "bakery");
    await userEvent.click(screen.getByRole("button", { name: copy.adminSearch.action }));
    await waitFor(() =>
      expect(
        calls.filter(({ path }) => path === "admin.projects.list").at(-1)?.input
      ).toMatchObject({ search: "bakery" })
    );
    // Nothing listed, nothing to read.
    expect(calls.filter(({ path }) => path === "admin.projects.resources")).toEqual([]);
  });

  it("hides the template updates panel when no apps are behind", async () => {
    renderWithApi(
      <AdminProjectsPage />,
      {
        "admin.projects.list": () => ({ entries: [aHostedProject()], nextCursor: null }),
        "admin.projects.resources": () => [figures()],
        "admin.templates.behind": () => ({ latestTemplateSha: "a".repeat(40), behind: [] }),
      },
      admin
    );
    await screen.findByRole("table", { name: copy.hosting.caption });
    expect(screen.queryByRole("heading", { name: copy.hosting.templates.title })).toBeNull();
  });

  it("lists behind apps with pending and failed details, and runs Upgrade all", async () => {
    const latestSha = "abcdef1234567890abcdef1234567890abcdef12";
    const oldSha = "1234567890abcdef1234567890abcdef12345678";
    let upgraded = false;
    const behindEntry = (
      overrides: Partial<BehindTemplateProject> = {}
    ): BehindTemplateProject => ({
      id: 7,
      name: "Invoices",
      slug: "invoices",
      tenantId: 4,
      tenantName: "Ada's bakery",
      tenantState: "active",
      status: "live",
      templateSha: oldSha,
      pendingTemplateBuildId: null,
      lastFailedTemplateError: null,
      lastFailedTemplateAt: null,
      ...overrides,
    });

    const calls = renderWithApi(
      <AdminProjectsPage />,
      {
        "admin.projects.list": () => ({ entries: [], nextCursor: null }),
        "admin.templates.behind": () => ({
          latestTemplateSha: latestSha,
          behind: [
            behindEntry({
              id: 7,
              name: "Invoices",
              templateSha: oldSha,
              pendingTemplateBuildId: upgraded ? 101 : null,
            }),
            behindEntry({
              id: 8,
              name: "Bookings",
              templateSha: null,
              status: "failed",
              pendingTemplateBuildId: upgraded ? 102 : null,
              lastFailedTemplateError: "make test failed on migrations",
              lastFailedTemplateAt: created,
            }),
            behindEntry({
              id: 9,
              name: "Inventory",
              templateSha: oldSha,
              pendingTemplateBuildId: 55,
            }),
          ],
        }),
        "admin.templates.upgradeAll": () => {
          upgraded = true;
          return {
            latestTemplateSha: latestSha,
            queued: 2,
            skipped: 1,
            projectIds: [7, 8],
          };
        },
      },
      admin
    );

    const panel = await screen.findByRole("region", { name: copy.hosting.templates.title });
    expect(
      within(panel).getByText(copy.hosting.templates.summary(3, "abcdef1"))
    ).toBeInTheDocument();

    const table = within(panel).getByRole("table", { name: copy.hosting.templates.caption });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    expect(cellsOf(rows[0])).toEqual([
      "Invoices",
      "Ada's bakery",
      copy.status.live.label,
      "1234567",
      copy.hosting.templates.ready,
    ]);
    expect(cellsOf(rows[1])[3]).toBe(copy.hosting.templates.unknownSha);
    expect(
      within(rows[1]).getByText(copy.hosting.templates.lastFailed("make test failed on migrations"))
    ).toBeInTheDocument();
    expect(within(rows[2]).getByText(copy.hosting.templates.pending)).toBeInTheDocument();

    const button = within(panel).getByRole("button", { name: copy.hosting.templates.upgradeAll });
    expect(button).toBeEnabled();
    await userEvent.click(button);

    expect(
      await within(panel).findByText(copy.hosting.templates.queuedResult(2, 1))
    ).toBeInTheDocument();
    expect(calls.filter(({ path }) => path === "admin.templates.upgradeAll")).toHaveLength(1);
    await waitFor(() => expect(button).toBeDisabled());
  });

  it("disables Upgrade all when builds are off or only suspended apps are behind", async () => {
    const latestSha = "abcdef1234567890abcdef1234567890abcdef12";
    renderWithApi(
      <AdminProjectsPage />,
      {
        "admin.projects.list": () => ({ entries: [], nextCursor: null }),
        "admin.templates.behind": () => ({
          latestTemplateSha: latestSha,
          behind: [
            {
              id: 12,
              name: "Paused Shop",
              slug: "paused-shop",
              tenantId: 9,
              tenantName: "Paused Co",
              tenantState: "suspended",
              status: "live",
              templateSha: "1234567890abcdef1234567890abcdef12345678",
              pendingTemplateBuildId: null,
              lastFailedTemplateError: null,
              lastFailedTemplateAt: null,
            },
          ],
        }),
      },
      admin
    );

    const panel = await screen.findByRole("region", { name: copy.hosting.templates.title });
    expect(within(panel).getByText(copy.hosting.templates.suspended)).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: copy.hosting.templates.upgradeAll })
    ).toBeDisabled();
  });

  it("opens the Change tier form from query params, validates reason, and saves the override", async () => {
    window.history.replaceState(
      null,
      "",
      "/admin/projects?project=7&reason=Review+tier-1%3A+customer+contacts"
    );
    try {
      const calls = renderWithApi(
        <AdminProjectsPage />,
        {
          "admin.projects.list": () => ({
            entries: [aHostedProject({ id: 7, tier: "guardrails" })],
            nextCursor: null,
          }),
          "admin.projects.resources": () => [figures()],
          "admin.projects.setTier": (input) => ({
            projectId: Number(input.projectId),
            tier: input.tier,
            ruleVersion: "2026-04-v1",
            causes: [],
            overriddenBy: "admin-grace",
            overrideReason: String(input.reason),
            updatedAt: created,
          }),
        },
        admin
      );

      const table = await screen.findByRole("table", { name: copy.hosting.caption });
      const [row] = within(table).getAllByRole("row").slice(1);
      expect(within(row).getByLabelText(copy.hosting.tier.selectLabel)).toHaveValue("guardrails");

      const reasonInput = within(row).getByLabelText(copy.hosting.tier.reasonLabel);
      expect(reasonInput).toHaveValue("Review tier-1: customer contacts");

      await userEvent.clear(reasonInput);
      await userEvent.click(within(row).getByRole("button", { name: copy.hosting.tier.action }));
      expect(await within(row).findByRole("alert")).toHaveTextContent(
        copy.hosting.tier.reasonMissing
      );
      expect(calls.filter(({ path }) => path === "admin.projects.setTier")).toEqual([]);

      await userEvent.type(reasonInput, "Review tier-1: customer contacts");
      await userEvent.selectOptions(
        within(row).getByLabelText(copy.hosting.tier.selectLabel),
        "build"
      );
      await userEvent.click(within(row).getByRole("button", { name: copy.hosting.tier.action }));

      expect(await within(row).findByText(copy.hosting.tier.done)).toBeVisible();
      expect(calls.find(({ path }) => path === "admin.projects.setTier")?.input).toEqual({
        projectId: 7,
        tier: "build",
        reason: "Review tier-1: customer contacts",
      });
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });
});

describe("with builds off", () => {
  const buildsOff: Session = { ...admin, buildsOff: true };

  it("says so on the projects page", async () => {
    renderWithApi(
      <AdminProjectsPage />,
      { "admin.projects.list": () => ({ entries: [], nextCursor: null }) },
      buildsOff
    );
    expect(await screen.findByText(copy.resources.buildsOff)).toBeInTheDocument();
  });

  it("says so where a business's apps would be measured", async () => {
    renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": () => ({ ...aBusinessPage(), projects: [] }),
        "admin.usage.summary": noSummary,
      },
      buildsOff
    );
    const region = within(await screen.findByRole("region", { name: copy.resources.title }));
    expect(region.getByText(copy.resources.buildsOff)).toBeInTheDocument();
  });
});

describe("AdminBusinessPage's resources", () => {
  const business = (projects: readonly { readonly id: number }[]) => () => ({
    business: aBusinessPage().business,
    members: [],
    projects: projects.map(({ id }) => ({ id, name: `App ${id}`, status: "live" })),
  });
  const totals = async () =>
    within(await screen.findByRole("region", { name: copy.resources.title }));

  it("sums what its apps take up", async () => {
    renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": business([{ id: 7 }, { id: 8 }]),
        "admin.projects.resources": () => [figures(), figures({ id: 8, containers: 1 })],
        "admin.usage.summary": noSummary,
      },
      admin
    );
    const region = await totals();
    expect(await region.findByText("6.0 MiB")).toBeInTheDocument();
    expect(region.getByText("3")).toBeInTheDocument();
    expect(region.getByText("4.0 GiB")).toBeInTheDocument();
  });

  it("says unknown rather than undercount when one app could not be read", async () => {
    renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": business([{ id: 7 }, { id: 8 }]),
        "admin.projects.resources": () => [figures(), figures({ id: 8, memoryBytes: null })],
        "admin.usage.summary": noSummary,
      },
      admin
    );
    const region = await totals();
    expect(await region.findByText(copy.resources.unknown)).toBeInTheDocument();
    expect(region.getByText("4")).toBeInTheDocument();
  });
});

const spent = {
  inputTokens: 1200,
  outputTokens: 340,
  cacheReadTokens: 5000,
  cacheCreationTokens: 60,
  costUsd: 2.5,
};

const aSummary = (): UsageSummaryData => ({
  businesses: [
    { id: 4, name: "Ada's bakery", ...spent },
    { id: 5, name: "Bea's books", ...spent, costUsd: 0.25 },
  ],
  projects: [{ id: 7, name: "Invoices", business: { id: 4, name: "Ada's bakery" }, ...spent }],
  models: [{ model: "claude-opus", ...spent }],
  runKinds: [{ runKind: "change", ...spent }],
  times: [
    {
      id: 4,
      name: "Ada's bakery",
      buildingMs: 5_430_000,
      failedBuildingMs: 65_000,
      builderMs: 900_000,
    },
    { id: 5, name: "Bea's books", buildingMs: 30_000, failedBuildingMs: 0, builderMs: 0 },
  ],
});

describe("AdminUsagePage", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-16T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("asks for the current month in UTC, and shows businesses as the server orders them", async () => {
    const calls = renderWithApi(<AdminUsagePage />, { "admin.usage.summary": aSummary }, admin);
    const table = await screen.findByRole("table", { name: copy.usage.businessesCaption });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(cellsOf(rows[0])).toEqual(["Ada's bakery", "1,200", "340", "5,000", "60", "$2.50"]);
    expect(cellsOf(rows[1])[0]).toBe("Bea's books");
    expect(within(rows[0]).getByRole("link", { name: "Ada's bakery" })).toHaveAttribute(
      "href",
      "/admin/businesses/4"
    );
    expect(calls[0].input).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(screen.getByLabelText(copy.usage.from)).toHaveValue("2026-11-01");
    expect(screen.getByRole("table", { name: copy.usage.projectsCaption })).toBeInTheDocument();
    expect(screen.getByRole("table", { name: copy.usage.modelsCaption })).toHaveTextContent(
      "claude-opus"
    );
    expect(screen.getByRole("table", { name: copy.usage.runKindsCaption })).toHaveTextContent(
      "change"
    );
    // The timezone, and what happens to a deleted app's usage, are said on the page.
    expect(screen.getByText(copy.usage.timezone)).toBeInTheDocument();
    expect(screen.getByText(copy.usage.deletedProjects)).toBeInTheDocument();
  });

  it("shows building time, its failed part, and builder time per business", async () => {
    renderWithApi(<AdminUsagePage />, { "admin.usage.summary": aSummary }, admin);
    const table = await screen.findByRole("table", { name: copy.usage.timeCaption });
    const rows = within(table).getAllByRole("row");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent)
    ).toEqual([
      copy.usage.business,
      copy.project.time.building,
      copy.usage.failedBuilding,
      copy.project.time.builder,
    ]);
    expect(cellsOf(rows[1])).toEqual(["Ada's bakery", "1 h 30 min", "1 min 5 s", "15 min 0 s"]);
    expect(cellsOf(rows[2])).toEqual(["Bea's books", "30 s", "0 s", "0 s"]);
    expect(within(rows[1]).getByRole("link", { name: "Ada's bakery" })).toHaveAttribute(
      "href",
      "/admin/businesses/4"
    );
  });

  it("asks again for the period chosen", async () => {
    const calls = renderWithApi(<AdminUsagePage />, { "admin.usage.summary": aSummary }, admin);
    await screen.findByRole("table", { name: copy.usage.businessesCaption });
    fireEvent.change(screen.getByLabelText(copy.usage.from), { target: { value: "2026-10-01" } });
    fireEvent.change(screen.getByLabelText(copy.usage.to), { target: { value: "2026-10-15" } });
    await waitFor(() =>
      expect(calls.at(-1)?.input).toEqual({ from: "2026-10-01", to: "2026-10-15" })
    );
  });

  it("says when nothing was used in the period", async () => {
    renderWithApi(<AdminUsagePage />, { "admin.usage.summary": noSummary }, admin);
    expect(await screen.findByText(copy.usage.empty)).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("AdminBusinessPage's usage", () => {
  it("shows the business's totals over all time", async () => {
    const calls = renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": () => ({
          business: aBusinessPage().business,
          members: [],
          projects: [],
        }),
        "admin.usage.summary": () => ({ ...noSummary(), businesses: [aSummary().businesses[0]] }),
      },
      admin
    );
    const region = within(await screen.findByRole("region", { name: copy.project.usageTitle }));
    expect(await region.findByText("$2.50")).toBeInTheDocument();
    expect(region.getByText("1,200")).toBeInTheDocument();
    expect(calls.find(({ path }) => path === "admin.usage.summary")?.input).toEqual({
      tenantId: 4,
    });
  });
});

// Opens the disclosure named `summary` and answers its form.
const openForm = async (summary: string) => {
  await userEvent.click(await screen.findByText(summary));
  return screen.getByText(summary).closest("details") as HTMLElement;
};
const submit = (form: HTMLElement, action: string) =>
  userEvent.click(within(form).getByRole("button", { name: action }));
const callsTo = (calls: readonly Call[], path: string) =>
  calls.filter((call) => call.path === path);

describe("suspending and restoring a business", () => {
  it("shows the state and why in the list and on the page", async () => {
    renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": () =>
          aBusinessPage({
            state: "suspended",
            stateReason: "Ticket 9",
            stateChangedAt: created,
          }),
        "admin.projects.resources": () => [figures()],
        "admin.usage.summary": noSummary,
      },
      admin
    );
    const header = (await screen.findByRole("heading", { level: 1, name: "Ada's bakery" })).closest(
      "header"
    );
    expect(header).toHaveTextContent(copy.business.states.suspended);
    expect(header).toHaveTextContent("Ticket 9");
    expect(within(header as HTMLElement).getByText(copy.business.restore)).toBeInTheDocument();
    expect(screen.queryByText(copy.business.suspend)).toBeNull();
  });

  it("needs a reason, then suspends with it", async () => {
    const calls = renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": () => aBusinessPage(),
        "admin.projects.resources": () => [figures()],
        "admin.usage.summary": noSummary,
        "admin.businesses.suspend": () => ({ id: 4, state: "suspended" }),
      },
      admin
    );
    const form = await openForm(copy.business.suspend);
    await submit(form, copy.business.suspendAction);
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      copy.adminActions.reasonNeeded
    );
    expect(callsTo(calls, "admin.businesses.suspend")).toEqual([]);
    await userEvent.type(within(form).getByLabelText(copy.adminActions.reasonLabel), "Abuse");
    await submit(form, copy.business.suspendAction);
    await waitFor(() =>
      expect(callsTo(calls, "admin.businesses.suspend")).toEqual([
        { path: "admin.businesses.suspend", input: { id: 4, reason: "Abuse" } },
      ])
    );
    expect(await within(form).findByText(copy.adminActions.done)).toBeInTheDocument();
  });

  it("restores a suspended one", async () => {
    const calls = renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": () => aBusinessPage({ state: "suspended", stateReason: "x" }),
        "admin.projects.resources": () => [figures()],
        "admin.usage.summary": noSummary,
        "admin.businesses.restore": () => ({ id: 4, state: "active" }),
      },
      admin
    );
    const form = await openForm(copy.business.restore);
    await userEvent.type(within(form).getByLabelText(copy.adminActions.reasonLabel), "Paid");
    await submit(form, copy.business.restoreAction);
    await waitFor(() =>
      expect(callsTo(calls, "admin.businesses.restore")[0]?.input).toEqual({
        id: 4,
        reason: "Paid",
      })
    );
  });

  it("is shown in the businesses list", async () => {
    renderWithApi(
      <AdminBusinessesPage />,
      {
        "admin.businesses.list": () => ({
          entries: [aBusiness({ state: "suspended" })],
          nextCursor: null,
        }),
      },
      admin
    );
    const table = await screen.findByRole("table", { name: copy.businesses.caption });
    expect(cellsOf(within(table).getAllByRole("row")[1])[2]).toBe(copy.business.states.suspended);
  });
});

describe("removing a member", () => {
  it("needs a reason, then removes that member", async () => {
    const calls = renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": () => aBusinessPage(),
        "admin.projects.resources": () => [figures()],
        "admin.usage.summary": noSummary,
        "admin.businesses.removeMember": () => ({ removed: true }),
      },
      admin
    );
    const form = await openForm(copy.business.removeMember("Ada"));
    await submit(form, copy.business.removeMemberAction);
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      copy.adminActions.reasonNeeded
    );
    await userEvent.type(within(form).getByLabelText(copy.adminActions.reasonLabel), "Left");
    await submit(form, copy.business.removeMemberAction);
    await waitFor(() =>
      expect(callsTo(calls, "admin.businesses.removeMember")[0]?.input).toEqual({
        id: 4,
        email: "ada@example.com",
        reason: "Left",
      })
    );
  });

  it("says why when the server refuses", async () => {
    renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": () => aBusinessPage(),
        "admin.projects.resources": () => [figures()],
        "admin.usage.summary": noSummary,
        "admin.businesses.removeMember": () => {
          throw new ApiFailure(
            "CONFLICT",
            "The last owner of a business cannot be removed from it"
          );
        },
      },
      admin
    );
    const form = await openForm(copy.business.removeMember("Ada"));
    await userEvent.type(within(form).getByLabelText(copy.adminActions.reasonLabel), "Left");
    await submit(form, copy.business.removeMemberAction);
    expect(await within(form).findByRole("alert")).toHaveTextContent("last owner");
  });
});

describe("creating a business", () => {
  it("asks for a name, the first owner's email, and a reason, then shows the link once", async () => {
    window.history.replaceState(null, "", "/admin/businesses");
    const calls = renderWithApi(
      <AdminBusinessesPage />,
      {
        "admin.businesses.list": () => ({ entries: [], nextCursor: null }),
        "admin.businesses.create": () => ({
          id: 9,
          created: true,
          email: "bea@example.com",
          hasAccount: false,
          token: "the-token",
        }),
      },
      admin
    );
    const form = await openForm(copy.businesses.create);
    await userEvent.type(within(form).getByLabelText(copy.businesses.nameLabel), "Bea's bakes");
    await userEvent.type(
      within(form).getByLabelText(copy.businesses.ownerLabel),
      "bea@example.com"
    );
    await submit(form, copy.businesses.createAction);
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      copy.adminActions.reasonNeeded
    );
    await userEvent.type(within(form).getByLabelText(copy.adminActions.reasonLabel), "Phone");
    await submit(form, copy.businesses.createAction);
    expect(
      await within(form).findByText(
        `${window.location.origin}/set-password?token=the-token&next=%2Fgo`
      )
    ).toBeInTheDocument();
    expect(callsTo(calls, "admin.businesses.create")[0]?.input).toEqual({
      name: "Bea's bakes",
      ownerEmail: "bea@example.com",
      reason: "Phone",
    });
  });
});

describe("a person's access", () => {
  it("lists an approved email that has not signed in yet", async () => {
    renderWithApi(
      <AdminPeoplePage />,
      {
        "admin.people.list": () => ({
          entries: [
            aPerson({ name: null, email: "new@example.com", hasAccount: false, businesses: [] }),
          ],
          nextCursor: null,
        }),
      },
      admin
    );
    const table = await screen.findByRole("table", { name: copy.people.caption });
    const row = within(table).getAllByRole("row")[1];
    expect(cellsOf(row)[0]).toBe(copy.people.notSignedIn);
    // Nobody to view as yet.
    expect(within(row).queryByText(copy.people.viewAs(copy.people.notSignedIn))).toBeNull();
  });

  it("is removed with a reason, and not offered for an admin or yourself", async () => {
    const calls = renderWithApi(
      <AdminPeoplePage />,
      {
        "admin.people.list": () => ({
          entries: [aPerson(), aPerson({ name: "Grace", email: "grace@example.com", admin: true })],
          nextCursor: null,
        }),
        "admin.access.remove": () => ({ removed: true }),
      },
      admin
    );
    expect(await screen.findAllByText(copy.people.removeAccess("Ada"))).toHaveLength(1);
    expect(screen.queryByText(copy.people.removeAccess("Grace"))).toBeNull();
    const form = await openForm(copy.people.removeAccess("Ada"));
    await submit(form, copy.people.removeAction);
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      copy.adminActions.reasonNeeded
    );
    await userEvent.type(within(form).getByLabelText(copy.adminActions.reasonLabel), "Left");
    await submit(form, copy.people.removeAction);
    await waitFor(() =>
      expect(callsTo(calls, "admin.access.remove")[0]?.input).toEqual({
        email: "ada@example.com",
        reason: "Left",
      })
    );
  });

  it("is given back with a reason, showing a link only when the server sends one", async () => {
    const calls = renderWithApi(
      <AdminPeoplePage />,
      {
        "admin.people.list": () => ({
          entries: [aPerson({ approved: false })],
          nextCursor: null,
        }),
        "admin.access.approve": () => ({
          email: "ada@example.com",
          hasAccount: true,
          token: null,
        }),
      },
      admin
    );
    const form = await openForm(copy.people.restoreAccess("Ada"));
    await userEvent.type(within(form).getByLabelText(copy.adminActions.reasonLabel), "Back");
    await submit(form, copy.people.restoreAction);
    expect(await within(form).findByText(copy.adminActions.done)).toBeInTheDocument();
    expect(within(form).queryByText(/set-password/)).toBeNull();
    expect(callsTo(calls, "admin.access.approve")[0]?.input).toEqual({
      email: "ada@example.com",
      reason: "Back",
    });
  });

  it("is given to someone new by email, with their link", async () => {
    const calls = renderWithApi(
      <AdminPeoplePage />,
      {
        "admin.people.list": () => ({ entries: [], nextCursor: null }),
        "admin.access.approve": (input) => ({
          email: input.email,
          hasAccount: false,
          token: "tok",
        }),
      },
      admin
    );
    const form = await openForm(copy.people.approve);
    await userEvent.type(within(form).getByLabelText(copy.adminActions.emailLabel), "n@e.com");
    await userEvent.type(within(form).getByLabelText(copy.adminActions.reasonLabel), "New");
    await submit(form, copy.people.approveAction);
    expect(
      await within(form).findByText(`${window.location.origin}/set-password?token=tok&next=%2Fgo`)
    ).toBeInTheDocument();
    expect(callsTo(calls, "admin.access.approve")[0]?.input).toEqual({
      email: "n@e.com",
      reason: "New",
    });
  });
});

describe("AdminAdminsPage", () => {
  const admins = () => [
    { name: "Grace", email: "grace@example.com", pending: false, approved: true },
    { name: "Hal", email: "hal@example.com", pending: false, approved: true },
    { name: null, email: "new@example.com", pending: true, approved: true },
  ];

  it("lists the admins, one who has not signed in yet as waiting", async () => {
    renderWithApi(<AdminAdminsPage />, { "admin.admins.list": admins }, admin);
    const table = await screen.findByRole("table", { name: copy.admins.caption });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => cellsOf(row).slice(0, 3))).toEqual([
      ["Grace", "grace@example.com", copy.admins.active],
      ["Hal", "hal@example.com", copy.admins.active],
      [copy.people.notSignedIn, "new@example.com", copy.admins.pending],
    ]);
  });

  it("offers taking the role away from everyone but yourself", async () => {
    renderWithApi(<AdminAdminsPage />, { "admin.admins.list": admins }, admin);
    await screen.findByRole("table", { name: copy.admins.caption });
    expect(screen.queryByText(copy.admins.revoke("Grace"))).toBeNull();
    expect(screen.getByText(copy.admins.revoke("Hal"))).toBeInTheDocument();
    expect(screen.getByText(copy.admins.revoke(copy.people.notSignedIn))).toBeInTheDocument();
  });

  it("takes the role away with a reason", async () => {
    const calls = renderWithApi(
      <AdminAdminsPage />,
      { "admin.admins.list": admins, "admin.admins.revoke": (input) => ({ email: input.email }) },
      admin
    );
    const form = await openForm(copy.admins.revoke("Hal"));
    await submit(form, copy.admins.revokeAction);
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      copy.adminActions.reasonNeeded
    );
    await userEvent.type(within(form).getByLabelText(copy.adminActions.reasonLabel), "Left");
    await submit(form, copy.admins.revokeAction);
    await waitFor(() =>
      expect(callsTo(calls, "admin.admins.revoke")[0]?.input).toEqual({
        email: "hal@example.com",
        reason: "Left",
      })
    );
  });

  it("makes someone an admin by email with a reason, showing their link when there is one", async () => {
    const calls = renderWithApi(
      <AdminAdminsPage />,
      {
        "admin.admins.list": admins,
        "admin.admins.grant": (input) => ({ email: input.email, pending: true, token: "tok" }),
      },
      admin
    );
    const form = await openForm(copy.admins.grant);
    await userEvent.type(within(form).getByLabelText(copy.adminActions.emailLabel), "n@e.com");
    await submit(form, copy.admins.grantAction);
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      copy.adminActions.reasonNeeded
    );
    await userEvent.type(within(form).getByLabelText(copy.adminActions.reasonLabel), "Hire");
    await submit(form, copy.admins.grantAction);
    expect(
      await within(form).findByText(`${window.location.origin}/set-password?token=tok&next=%2Fgo`)
    ).toBeInTheDocument();
    expect(callsTo(calls, "admin.admins.grant")[0]?.input).toEqual({
      email: "n@e.com",
      reason: "Hire",
    });
  });
});

const aReview = (overrides: Partial<ReviewItem>): ReviewItem => ({
  id: "item-1",
  kind: "request",
  at: new Date("2026-11-02T12:00:00Z"),
  status: "open",
  disposition: null,
  closeReason: null,
  requestText: null,
  rule: null,
  outcome: null,
  cause: null,
  fromTier: null,
  toTier: null,
  fileName: null,
  fileType: null,
  address: null,
  replyEmail: null,
  reportId: null,
  count: null,
  tenantId: 4,
  businessName: "Ada's bakery",
  projectId: 9,
  projectName: "Orders",
  customerEmail: "ada@example.com",
  ...overrides,
});

const reviewItems = (): ReviewItem[] => [
  aReview({
    id: "request-1",
    kind: "request",
    at: new Date("2026-11-01T12:00:00Z"),
    requestText: "a clinic's patient records",
    rule: "health-records",
    outcome: "refused",
  }),
  aReview({
    id: "tier-1",
    kind: "tier",
    at: new Date("2026-11-04T12:00:00Z"),
    fromTier: "build",
    toTier: "guardrails",
    cause: "the plan started keeping customer contacts",
  }),
  aReview({
    id: "upload-1",
    kind: "upload",
    at: new Date("2026-11-03T12:00:00Z"),
    fileName: "catalogue.pdf",
    fileType: "pdf",
    rule: "PDF has a JavaScript action",
  }),
  aReview({
    id: "report-1",
    kind: "report",
    at: new Date("2020-01-06T12:00:00Z"),
    requestText: "the photos are mine",
    rule: "it copies my work",
    address: "https://orders.example",
    replyEmail: "pat@example.com",
  }),
  aReview({
    id: "repeated-4",
    kind: "repeated",
    at: new Date("2026-11-02T12:00:00Z"),
    count: 3,
    projectId: null,
    projectName: null,
  }),
];

describe("AdminReviewPage", () => {
  const handlers = {
    "admin.review.list": () => ({ entries: reviewItems(), nextCursor: null }),
    "admin.review.open": () => ({ count: 5, oldestAt: new Date("2020-01-06T12:00:00Z") }),
  };

  it("renders each kind, the request and the rule, and no app database", async () => {
    renderWithApi(<AdminReviewPage />, handlers, admin);
    expect(
      await screen.findByRole("article", { name: copy.review.kinds.request })
    ).toBeInTheDocument();
    expect(screen.getByRole("article", { name: copy.review.kinds.tier })).toHaveTextContent(
      "the plan started keeping customer contacts"
    );
    expect(screen.getByRole("article", { name: copy.review.kinds.upload })).toHaveTextContent(
      "catalogue.pdf (pdf)"
    );
    const report = screen.getByRole("article", { name: copy.review.kinds.report });
    expect(report).toHaveTextContent("the photos are mine");
    expect(report).toHaveTextContent("Ada's bakery");
    expect(report).toHaveTextContent("Orders");
    expect(report).toHaveTextContent(copy.review.overdue);
    expect(screen.getByRole("article", { name: copy.review.kinds.repeated })).toHaveTextContent(
      "3 refusals"
    );
    expect(screen.getByText("a clinic's patient records")).toBeInTheDocument();
    expect(screen.getByText("health-records")).toBeInTheDocument();
    expect(screen.queryByText("patients")).toBeNull();
    expect(screen.getByText(copy.review.lookedAt)).toBeInTheDocument();

    const request = screen.getByRole("article", { name: copy.review.kinds.request });
    const suspend = within(request).getByRole("link", { name: copy.review.suspend });
    const suspendUrl = new URL(suspend.getAttribute("href") ?? "", "http://localhost");
    expect(suspendUrl.pathname).toBe("/admin/businesses/4");
    expect(suspendUrl.searchParams.get("action")).toBe("suspend");
    expect(suspendUrl.searchParams.get("reason")).toContain("health-records");
    const tier = within(request).getByRole("link", { name: copy.review.changeTier });
    expect(new URL(tier.getAttribute("href") ?? "", "http://localhost").pathname).toBe(
      "/admin/projects"
    );
    expect(
      within(request).getByRole("link", { name: copy.review.takeOffline })
    ).toBeInTheDocument();
    expect(within(request).getByRole("link", { name: copy.review.viewAs })).toBeInTheDocument();
    expect(
      within(screen.getByRole("article", { name: copy.review.kinds.repeated })).queryByRole(
        "link",
        {
          name: copy.review.changeTier,
        }
      )
    ).toBeNull();
  });

  it("asks for a reason before it closes an item", async () => {
    const calls = renderWithApi(
      <AdminReviewPage />,
      { ...handlers, "admin.review.close": () => null },
      admin
    );
    const request = await screen.findByRole("article", { name: copy.review.kinds.request });
    await userEvent.click(within(request).getByRole("button", { name: copy.review.close }));
    expect(within(request).getByText(copy.adminActions.reasonNeeded)).toBeInTheDocument();
    expect(calls.filter(({ path }) => path === "admin.review.close")).toEqual([]);

    await userEvent.selectOptions(
      within(request).getByLabelText(copy.review.dispositionLabel),
      copy.review.dispositions.owner_contacted
    );
    await userEvent.type(
      within(request).getByLabelText(copy.adminActions.reasonLabel),
      "Wrote to Ada"
    );
    await userEvent.click(within(request).getByRole("button", { name: copy.review.close }));
    await waitFor(() =>
      expect(calls.filter(({ path }) => path === "admin.review.close").at(-1)?.input).toEqual({
        id: "request-1",
        disposition: "owner_contacted",
        reason: "Wrote to Ada",
      })
    );
  });

  it("shows a non-admin the answer of a procedure that does not exist", async () => {
    const missing = () => {
      throw new ApiFailure("NOT_FOUND", 'No procedure found on path "admin.review.list"');
    };
    renderWithApi(
      <AdminReviewPage />,
      { "admin.review.list": missing, "admin.review.open": missing },
      {
        person: { name: "Ada", email: "ada@example.com" },
        businesses: [{ id: 4, name: "Ada's bakery" }],
      }
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(copy.errors.notFound);
    expect(screen.queryByRole("article")).toBeNull();
  });
});

describe("AdminOrphansPage", () => {
  it("says when no orphaned cloud resources are detected", async () => {
    renderWithApi(<AdminOrphansPage />, { "admin.orphans.list": () => anOrphanList() }, admin);
    expect(await screen.findByText(copy.orphans.empty)).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("lists detected orphans with age, runs seen, and total estimated monthly cost", async () => {
    const firstSeen = new Date("2026-12-01T00:00:00Z");
    const lastSeen = new Date("2026-12-09T00:00:00Z");
    renderWithApi(
      <AdminOrphansPage />,
      {
        "admin.orphans.list": () =>
          anOrphanList({
            totalEstimatedMonthlyUsd: 5.0,
            orphans: [
              {
                id: 1,
                kind: "kube_app",
                identifier: "tenant-42/app-99",
                estimatedMonthlyUsd: 4,
                firstSeenAt: firstSeen,
                lastSeenAt: lastSeen,
                seenCount: 3,
                ageDays: 8,
                eligibleForDeletion: false,
              },
              {
                id: 2,
                kind: "app_database",
                identifier: "app_99",
                estimatedMonthlyUsd: 1,
                firstSeenAt: firstSeen,
                lastSeenAt: lastSeen,
                seenCount: 3,
                ageDays: 8,
                eligibleForDeletion: true,
              },
            ],
            config: [
              { kind: "kube_namespace", deleteEnabled: false, updatedAt: null },
              { kind: "kube_app", deleteEnabled: false, updatedAt: null },
              { kind: "app_database", deleteEnabled: true, updatedAt: lastSeen },
              { kind: "forgejo_repo", deleteEnabled: false, updatedAt: null },
              { kind: "acr_repo", deleteEnabled: false, updatedAt: null },
              { kind: "file_prefix", deleteEnabled: false, updatedAt: null },
            ],
          }),
      },
      admin
    );

    expect(await screen.findByText(copy.orphans.summary(2, "$5.00"))).toBeInTheDocument();

    const table = screen.getByRole("table", { name: copy.orphans.caption });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map(cellsOf)).toEqual([
      [
        copy.orphans.kinds.kube_app,
        "tenant-42/app-99",
        copy.orphans.age(8),
        "3",
        "$4.00",
        copy.orphans.statusReportOnly,
      ],
      [
        copy.orphans.kinds.app_database,
        "app_99",
        copy.orphans.age(8),
        "3",
        "$1.00",
        copy.orphans.statusEligible,
      ],
    ]);
  });

  it("toggles per-kind auto-delete and triggers an on-demand scan", async () => {
    let dbEnabled = false;
    const calls = renderWithApi(
      <AdminOrphansPage />,
      {
        "admin.orphans.list": () =>
          anOrphanList({
            config: [
              { kind: "kube_namespace", deleteEnabled: false, updatedAt: null },
              { kind: "kube_app", deleteEnabled: false, updatedAt: null },
              { kind: "app_database", deleteEnabled: dbEnabled, updatedAt: null },
              { kind: "forgejo_repo", deleteEnabled: false, updatedAt: null },
              { kind: "acr_repo", deleteEnabled: false, updatedAt: null },
              { kind: "file_prefix", deleteEnabled: false, updatedAt: null },
            ],
          }),
        "admin.orphans.setDeleteEnabled": (input) => {
          dbEnabled = Boolean(input.enabled);
          return { kind: input.kind, deleteEnabled: dbEnabled };
        },
        "admin.orphans.scan": () => ({
          scannedKinds: ["app_database"],
          activeCount: 1,
          deletedCount: 0,
          deleted: [],
        }),
      },
      admin
    );

    const dbToggle = await screen.findByRole("checkbox", {
      name: copy.orphans.kinds.app_database,
    });
    expect(dbToggle).not.toBeChecked();

    await userEvent.click(dbToggle);
    await waitFor(() =>
      expect(calls.find(({ path }) => path === "admin.orphans.setDeleteEnabled")?.input).toEqual({
        kind: "app_database",
        enabled: true,
      })
    );
    await waitFor(() => expect(dbToggle).toBeChecked());

    await userEvent.click(screen.getByRole("button", { name: copy.orphans.scan }));
    expect(await screen.findByRole("status")).toHaveTextContent(copy.orphans.scanDone(1, 0));
  });
});

describe("moderating reported apps on AdminBusinessPage", () => {
  it("prefills and submits taking an app offline from a review link", async () => {
    window.history.replaceState(
      null,
      "",
      "/admin/businesses/4?action=offline&project=7&reportId=12&reason=Copied%20photos"
    );
    const calls = renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": () => aBusinessPage(),
        "admin.projects.resources": () => [figures()],
        "admin.usage.summary": noSummary,
        "admin.moderation.takeOffline": () => ({ ok: true }),
      },
      admin
    );

    const apps = await screen.findByRole("table", { name: copy.business.projectsTitle });
    const explanation = within(apps).getByLabelText(copy.moderation.admin.explanationLabel);
    expect(explanation).toHaveValue("Copied photos");

    await userEvent.selectOptions(
      within(apps).getByLabelText(copy.moderation.admin.reasonLabel),
      "copies_my_work"
    );
    await userEvent.click(
      within(apps).getByRole("button", { name: copy.moderation.admin.takeOfflineAction })
    );

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "admin.moderation.takeOffline",
        input: {
          projectId: 7,
          reportId: 12,
          reason: "copies_my_work",
          explanation: "Copied photos",
        },
      })
    );
    window.history.replaceState(null, "", "/");
  });

  it("shows an owner's appeal and lets an admin restore or uphold it", async () => {
    const calls = renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": () => ({
          ...aBusinessPage(),
          projects: [{ id: 7, name: "Invoices", status: "taken_offline" }],
        }),
        "admin.projects.resources": () => [figures()],
        "admin.usage.summary": noSummary,
        "admin.moderation.list": () => [
          anAdminModerationItem({
            projectId: 7,
            status: "appealed",
            appealText: "We own the photos.",
            canAppeal: false,
          }),
        ],
        "admin.moderation.restore": () => ({ ok: true }),
        "admin.moderation.upholdAppeal": () => ({ ok: true }),
      },
      admin
    );

    const apps = await screen.findByRole("table", { name: copy.business.projectsTitle });
    expect(within(apps).getByText(copy.status.taken_offline.label)).toBeInTheDocument();
    expect(within(apps).getByText(copy.moderation.admin.appealBadge)).toBeInTheDocument();
    expect(within(apps).getByText(/We own the photos\./)).toBeInTheDocument();

    const restoreSummary = within(apps).getByText(copy.moderation.admin.restore);
    await userEvent.click(restoreSummary);
    const restoreDetails = restoreSummary.closest("details");
    expect(restoreDetails).not.toBeNull();
    await userEvent.type(
      within(restoreDetails as HTMLElement).getByLabelText(copy.moderation.admin.outcomeLabel),
      "Verified ownership."
    );
    await userEvent.click(
      within(restoreDetails as HTMLElement).getByRole("button", {
        name: copy.moderation.admin.restoreAction,
      })
    );

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "admin.moderation.restore",
        input: { projectId: 7, outcome: "Verified ownership." },
      })
    );

    const upholdSummary = within(apps).getByText(copy.moderation.admin.upholdAppeal);
    await userEvent.click(upholdSummary);
    const upholdDetails = upholdSummary.closest("details");
    expect(upholdDetails).not.toBeNull();
    await userEvent.type(
      within(upholdDetails as HTMLElement).getByLabelText(copy.moderation.admin.outcomeLabel),
      "Still infringes."
    );
    await userEvent.click(
      within(upholdDetails as HTMLElement).getByRole("button", {
        name: copy.moderation.admin.upholdAction,
      })
    );

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "admin.moderation.upholdAppeal",
        input: { projectId: 7, outcome: "Still infringes." },
      })
    );
  });

  it("shows lifecycle exemption status and lets an admin toggle exemption with a reason", async () => {
    let exemption: BusinessPage["lifecycleExemption"] = null;
    const calls = renderWithApi(
      <AdminBusinessPage id={4} />,
      {
        "admin.businesses.get": () => ({
          ...aBusinessPage(),
          lifecycleExemption: exemption,
        }),
        "admin.projects.resources": () => [figures()],
        "admin.usage.summary": noSummary,
        "admin.lifecycle.setExempt": (input) => {
          exemption = input.exempt
            ? {
                reason: String(input.reason ?? ""),
                exemptedBy: "admin-1",
                createdAt: created,
              }
            : null;
          return {
            tenantId: 4,
            exempt: Boolean(input.exempt),
            reason: exemption?.reason ?? null,
            exemptedBy: exemption?.exemptedBy ?? null,
            createdAt: exemption?.createdAt ?? null,
          };
        },
      },
      admin
    );

    expect(await screen.findByText(copy.business.lifecycleStandard)).toBeInTheDocument();
    const exemptSummary = screen.getByText(copy.business.exemptBusiness);
    await userEvent.click(exemptSummary);
    const exemptDetails = exemptSummary.closest("details") as HTMLElement;
    await userEvent.type(
      within(exemptDetails).getByLabelText(copy.adminActions.reasonLabel),
      "VIP contract"
    );
    await userEvent.click(
      within(exemptDetails).getByRole("button", { name: copy.business.exemptBusinessAction })
    );

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "admin.lifecycle.setExempt",
        input: { tenantId: 4, exempt: true, reason: "VIP contract" },
      })
    );
    expect(await screen.findByText(copy.business.lifecycleExempt)).toBeInTheDocument();

    const removeSummary = screen.getByText(copy.business.removeExemption);
    await userEvent.click(removeSummary);
    const removeDetails = removeSummary.closest("details") as HTMLElement;
    await userEvent.type(
      within(removeDetails).getByLabelText(copy.adminActions.reasonLabel),
      "Contract ended"
    );
    await userEvent.click(
      within(removeDetails).getByRole("button", { name: copy.business.removeExemptionAction })
    );

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "admin.lifecycle.setExempt",
        input: { tenantId: 4, exempt: false, reason: "Contract ended" },
      })
    );
    expect(await screen.findByText(copy.business.lifecycleStandard)).toBeInTheDocument();
  });
});
