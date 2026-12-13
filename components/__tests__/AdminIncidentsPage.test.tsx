import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import type { Session } from "../../utils/session";
import { AdminIncidentsPage } from "../AdminIncidentsPage";
import { anAffectedProjectMatch, aSecurityIncident, renderWithApi } from "./fakeApi";

const admin: Session = {
  person: { name: "Grace", email: "grace@example.com", role: "admin" },
  businesses: [],
};

describe("AdminIncidentsPage", () => {
  it("shows empty state when no incidents are recorded", async () => {
    renderWithApi(<AdminIncidentsPage />, { "admin.incidents.list": () => [] }, admin);

    expect(
      screen.getByRole("heading", { level: 1, name: copy.routes.adminIncidents })
    ).toBeInTheDocument();
    expect(await screen.findByText(copy.incidents.listEmpty)).toBeInTheDocument();
  });

  it("previews affected apps by package and version before recording", async () => {
    const user = userEvent.setup();
    const calls = renderWithApi(
      <AdminIncidentsPage />,
      {
        "admin.incidents.list": () => [],
        "admin.incidents.previewAffected": () => [
          anAffectedProjectMatch({
            projectId: 7,
            projectName: "Order book",
            tenantId: 4,
            tenantName: "Ada's bakery",
            keptData: ["Customer names", "Delivery addresses"],
          }),
          anAffectedProjectMatch({
            projectId: 9,
            projectName: "Client tracker",
            tenantId: 8,
            tenantName: "Bob Plumbing",
            templateSha: null,
            keptData: [],
          }),
        ],
      },
      admin
    );

    await user.type(screen.getByLabelText(copy.incidents.packageNameLabel), "express");
    await user.type(screen.getByLabelText(copy.incidents.packageVersionLabel), "4.18.2");
    await user.click(screen.getByRole("button", { name: copy.incidents.previewAction }));

    expect(await screen.findByText(copy.incidents.previewCount(2, 2))).toBeInTheDocument();
    const previewTable = screen.getByRole("table", { name: copy.incidents.previewCaption });
    expect(within(previewTable).getByText("Order book")).toBeInTheDocument();
    expect(within(previewTable).getByRole("link", { name: "Ada's bakery" })).toHaveAttribute(
      "href",
      "/admin/businesses/4"
    );
    expect(
      within(previewTable).getByText("Customer names, Delivery addresses")
    ).toBeInTheDocument();
    expect(within(previewTable).getByText("Client tracker")).toBeInTheDocument();
    expect(within(previewTable).getByText(copy.incidents.unknownTemplate)).toBeInTheDocument();
    expect(within(previewTable).getByText(copy.incidents.noKeptData)).toBeInTheDocument();

    expect(calls.find(({ path }) => path === "admin.incidents.previewAffected")?.input).toEqual({
      packageName: "express",
      packageVersion: "4.18.2",
    });
  });

  it("validates criteria and required fields before recording", async () => {
    const user = userEvent.setup();
    const calls = renderWithApi(
      <AdminIncidentsPage />,
      { "admin.incidents.list": () => [] },
      admin
    );

    await user.click(screen.getByRole("button", { name: copy.incidents.previewAction }));
    expect(await screen.findByRole("alert")).toHaveTextContent(copy.incidents.selectionNeeded);
    expect(calls.filter(({ path }) => path === "admin.incidents.previewAffected")).toEqual([]);

    await user.type(screen.getByLabelText(copy.incidents.tenantIdsLabel), "abc");
    await user.click(screen.getByRole("button", { name: copy.incidents.previewAction }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      copy.incidents.invalidIds(copy.incidents.tenantIdsLabel)
    );
  });

  it("records a security incident and notifies affected owners", async () => {
    const user = userEvent.setup();
    let incidents = [aSecurityIncident({ id: 1, notifiedAt: null })];

    const calls = renderWithApi(
      <AdminIncidentsPage />,
      {
        "admin.incidents.list": () => incidents,
        "admin.incidents.record": (input) => {
          const created = aSecurityIncident({
            id: 2,
            title: String(input.title),
            summary: String(input.summary),
            targetCount: 2,
            tenantCount: 2,
          });
          incidents = [created, ...incidents];
          return created;
        },
        "admin.incidents.notify": (input) => {
          const notifiedAt = new Date("2026-04-03T12:00:00Z");
          incidents = incidents.map((item) =>
            item.id === input.id
              ? { ...item, notifiedAt, notifiedTargetCount: item.targetCount }
              : item
          );
          return {
            incidentId: Number(input.id),
            notifiedAt,
            tenantsNotified: 1,
            emailsSent: 1,
            emailsDuplicate: 0,
          };
        },
      },
      admin
    );

    // Existing incident appears in table with Notify button.
    const table = await screen.findByRole("table", { name: copy.incidents.listCaption });
    expect(within(table).getByText("Dependency download exposure")).toBeInTheDocument();
    expect(within(table).getByText(copy.incidents.statusDraft)).toBeInTheDocument();

    // Notify existing incident.
    await user.click(within(table).getByRole("button", { name: copy.incidents.notifyAction }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      copy.incidents.notifiedStatus(1, 1, 0)
    );
    expect(calls.find(({ path }) => path === "admin.incidents.notify")?.input).toEqual({ id: 1 });

    // Record a new incident.
    await user.type(screen.getByLabelText(copy.incidents.tenantIdsLabel), "4, 8");
    await user.type(screen.getByLabelText(copy.incidents.titleLabel), "Template header bug");
    await user.type(
      screen.getByLabelText(copy.incidents.summaryLabel),
      "A template update left a cache header open."
    );
    await user.type(screen.getByLabelText(copy.incidents.startedAtLabel), "2026-04-02T10:00");
    await user.type(screen.getByLabelText(copy.incidents.discoveredAtLabel), "2026-04-03T08:00");
    await user.type(
      screen.getByLabelText(copy.incidents.dataAffectedLabel),
      "Cached dashboard pages."
    );
    await user.type(
      screen.getByLabelText(copy.incidents.actionsTakenLabel),
      "Cleared caches and rolled out the template fix."
    );
    await user.type(
      screen.getByLabelText(copy.incidents.ownerGuidanceLabel),
      "Ask staff to sign out and back in."
    );

    await user.click(screen.getByRole("button", { name: copy.incidents.recordAction }));
    await waitFor(() =>
      expect(calls.filter(({ path }) => path === "admin.incidents.record")).toHaveLength(1)
    );
    expect(calls.find(({ path }) => path === "admin.incidents.record")?.input).toMatchObject({
      title: "Template header bug",
      summary: "A template update left a cache header open.",
      selection: { tenantIds: [4, 8] },
    });
    expect(await screen.findByText("Template header bug")).toBeInTheDocument();
  });
});
