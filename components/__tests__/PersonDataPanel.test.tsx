import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { copy } from "../../data/copy";
import type { PersonSearchResult } from "../../trpc";
import { PersonDataPanel } from "../PersonDataPanel";
import { aProject, renderWithApi } from "./fakeApi";

const liveProject = aProject({
  id: 7,
  slug: "sunrise-bakery",
  name: "Sunrise Bakery",
  status: "live",
  previewUrl: "https://sunrise-bakery.apps.schmeide.com",
});

const aliceSearchResult: PersonSearchResult = {
  totalMatches: 2,
  unsearchableTables: [{ tableName: "settings", tableLabel: "Settings" }],
  matches: [
    {
      tableName: "clients",
      tableLabel: "Clients",
      primaryKeyColumn: "id",
      mustKeepDefault: false,
      mustKeepReason: null,
      searchableColumns: ["email"],
      blankableColumns: ["name", "email", "phone"],
      columns: [
        { name: "id", label: "Id" },
        { name: "name", label: "Name" },
        { name: "email", label: "Email" },
      ],
      rows: [
        {
          key: "1",
          values: { id: 1, name: "Alice Baker", email: "alice@example.com" },
        },
      ],
    },
    {
      tableName: "invoices",
      tableLabel: "Invoices",
      primaryKeyColumn: "id",
      mustKeepDefault: true,
      mustKeepReason:
        "Financial and tax records are usually kept for accounting and legal reasons.",
      searchableColumns: ["customer_email"],
      blankableColumns: ["customer_name", "customer_email"],
      columns: [
        { name: "id", label: "Id" },
        { name: "invoice_number", label: "Invoice number" },
        { name: "customer_name", label: "Customer name" },
        { name: "customer_email", label: "Customer email" },
        { name: "total", label: "Total" },
      ],
      rows: [
        {
          key: "10",
          values: {
            id: 10,
            invoice_number: "INV-1001",
            customer_name: "Alice Baker",
            customer_email: "alice@example.com",
            total: 145.5,
          },
        },
      ],
    },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PersonDataPanel (#268)", () => {
  const personCopy = copy.project.information.personData;

  it("shows a validation alert when searching with an empty query", async () => {
    const calls = renderWithApi(<PersonDataPanel project={liveProject} />, {});

    await userEvent.click(screen.getByRole("button", { name: personCopy.searchButton }));

    expect(screen.getByRole("alert")).toHaveTextContent(personCopy.emptyQueryError);
    expect(calls).toEqual([]);
  });

  it("searches for a person, displays must-keep defaults, warns about unsearchable tables, downloads JSON via Blob, and confirms removal", async () => {
    const createObjectURL = vi.fn(() => "blob:person-export");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const onDataChanged = vi.fn(async () => undefined);
    const calls = renderWithApi(
      <PersonDataPanel project={liveProject} onDataChanged={onDataChanged} />,
      {
        "projects.searchPersonData": () => aliceSearchResult,
        "projects.exportPersonData": () => ({
          filename: "sunrise-bakery-person-export.json",
          contentJson: JSON.stringify({
            exportedAt: "2026-05-01T10:00:00.000Z",
            appName: "Sunrise Bakery",
            tables: [],
            unsearchableTables: [{ tableLabel: "Settings" }],
          }),
          totalMatches: 2,
        }),
        "projects.deletePersonData": () => ({
          deletedCount: 1,
          blankedCount: 1,
          backupTaken: true,
        }),
      }
    );

    const queryInput = screen.getByLabelText(personCopy.queryLabel);
    const kindSelect = screen.getByLabelText(personCopy.kindLabel);
    await userEvent.type(queryInput, "alice@example.com");
    await userEvent.selectOptions(kindSelect, "email");
    await userEvent.click(screen.getByRole("button", { name: personCopy.searchButton }));

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.searchPersonData",
        input: { id: 7, query: "alice@example.com", kind: "email" },
      })
    );

    // Displays match summary, grouped tables, and unsearchable tables warning.
    expect(await screen.findByText(personCopy.matchesSummary(2, 2))).toBeVisible();
    expect(screen.getByText(personCopy.unsearchableWarning(["Settings"]))).toBeVisible();
    expect(screen.getByText("INV-1001")).toBeVisible();
    expect(screen.getByText(personCopy.mustKeepBadge)).toBeVisible();
    expect(
      screen.getByText(
        "Financial and tax records are usually kept for accounting and legal reasons."
      )
    ).toBeVisible();

    // Default actions: Clients -> delete, Invoices -> blank.
    const clientsAction = screen.getByLabelText(personCopy.actionLabel("Clients"));
    const invoicesAction = screen.getByLabelText(personCopy.actionLabel("Invoices"));
    expect(clientsAction).toHaveValue("delete");
    expect(invoicesAction).toHaveValue("blank");

    // Download triggers projects.exportPersonData mutation and client Blob download.
    await userEvent.click(screen.getByRole("button", { name: personCopy.downloadButton }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.exportPersonData",
        input: { id: 7, query: "alice@example.com", kind: "email" },
      })
    );
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(clickSpy).toHaveBeenCalledOnce();
    expect(revokeObjectURL).toHaveBeenCalledOnce();
    expect(screen.getByText(personCopy.downloadReady)).toBeVisible();

    // Remove confirmation flow shows exact summary and backup note before submitting.
    await userEvent.click(screen.getByRole("button", { name: personCopy.removeButton }));
    const confirmRegion = screen.getByRole("region", { name: personCopy.confirmTitle });
    expect(within(confirmRegion).getByText(personCopy.confirmSummary(1, 1))).toBeVisible();
    expect(within(confirmRegion).getByText(personCopy.confirmBackupNote)).toBeVisible();

    await userEvent.click(
      within(confirmRegion).getByRole("button", { name: personCopy.confirmProceed })
    );

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.deletePersonData",
        input: {
          id: 7,
          selections: [
            { tableName: "clients", keys: ["1"], action: "delete" },
            { tableName: "invoices", keys: ["10"], action: "blank" },
          ],
        },
      })
    );

    expect(await screen.findByText(personCopy.removeSuccess(1, 1))).toBeVisible();
    expect(onDataChanged).toHaveBeenCalledOnce();
  });

  it("lets the owner override a table's default action before confirming removal", async () => {
    const calls = renderWithApi(<PersonDataPanel project={liveProject} />, {
      "projects.searchPersonData": () => aliceSearchResult,
      "projects.deletePersonData": () => ({
        deletedCount: 0,
        blankedCount: 2,
        backupTaken: true,
      }),
    });

    await userEvent.type(screen.getByLabelText(personCopy.queryLabel), "Alice");
    await userEvent.click(screen.getByRole("button", { name: personCopy.searchButton }));

    const clientsAction = await screen.findByLabelText(personCopy.actionLabel("Clients"));
    await userEvent.selectOptions(clientsAction, "blank");

    await userEvent.click(screen.getByRole("button", { name: personCopy.removeButton }));
    const confirmRegion = screen.getByRole("region", { name: personCopy.confirmTitle });
    expect(within(confirmRegion).getByText(personCopy.confirmSummary(0, 2))).toBeVisible();

    await userEvent.click(
      within(confirmRegion).getByRole("button", { name: personCopy.confirmProceed })
    );

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.deletePersonData",
        input: {
          id: 7,
          selections: [
            { tableName: "clients", keys: ["1"], action: "blank" },
            { tableName: "invoices", keys: ["10"], action: "blank" },
          ],
        },
      })
    );
  });

  it("reports zero matches while still displaying unsearchable tables", async () => {
    renderWithApi(<PersonDataPanel project={liveProject} />, {
      "projects.searchPersonData": () => ({
        matches: [],
        unsearchableTables: [{ tableName: "settings", tableLabel: "Settings" }],
        totalMatches: 0,
      }),
    });

    await userEvent.type(screen.getByLabelText(personCopy.queryLabel), "nobody@example.com");
    await userEvent.click(screen.getByRole("button", { name: personCopy.searchButton }));

    expect(await screen.findByText(personCopy.noMatches)).toBeVisible();
    expect(screen.getByText(personCopy.unsearchableWarning(["Settings"]))).toBeVisible();
    expect(screen.queryByRole("button", { name: personCopy.removeButton })).toBeNull();
  });
});
