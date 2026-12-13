import { render, screen, within } from "@testing-library/react";

import { copy } from "../../data/copy";
import type { SpecSections } from "../../trpc";
import { Spec } from "../Spec";

describe("Spec", () => {
  it("shows plain-language visibility badges on whatItKeeps items when present and omits them when absent", () => {
    const sections: SpecSections = {
      whoUsesIt: [
        { text: "Staff", planItemId: 1 },
        { text: "Clients", planItemId: 2 },
      ],
      whatItDoes: [{ text: "View invoices", planItemId: 3 }],
      screens: [{ text: "Invoices", planItemId: 4 }],
      whatItKeeps: [
        { text: "Invoices and receipts", planItemId: 5, visibility: "own" },
        { text: "Service catalog", planItemId: 6, visibility: "everyone" },
        { text: "Shop opening hours", planItemId: 7 },
      ],
      later: [],
    };

    render(<Spec source="" sections={sections} onFixItem={vi.fn()} />);

    const keepsRegion = screen.getByRole("region", {
      name: copy.project.specSections.whatItKeeps,
    });
    const items = within(keepsRegion).getAllByRole("listitem");
    expect(items).toHaveLength(3);

    expect(within(items[0]).getByText("Invoices and receipts")).toBeVisible();
    expect(within(items[0]).getByText(copy.project.specSections.visibility.own)).toBeVisible();

    expect(within(items[1]).getByText("Service catalog")).toBeVisible();
    expect(within(items[1]).getByText(copy.project.specSections.visibility.everyone)).toBeVisible();

    expect(within(items[2]).getByText("Shop opening hours")).toBeVisible();
    expect(within(items[2]).queryByText(copy.project.specSections.visibility.own)).toBeNull();
    expect(within(items[2]).queryByText(copy.project.specSections.visibility.everyone)).toBeNull();
  });

  it("also renders visibility badges in read-only mode without onFixItem", () => {
    const sections: SpecSections = {
      whoUsesIt: [{ text: "Clients", planItemId: 1 }],
      whatItDoes: [{ text: "Check appointments", planItemId: 2 }],
      screens: [{ text: "Appointments", planItemId: 3 }],
      whatItKeeps: [{ text: "Appointment history", planItemId: null, visibility: "own" }],
      later: [],
    };

    render(<Spec source="" sections={sections} />);

    const keepsRegion = screen.getByRole("region", {
      name: copy.project.specSections.whatItKeeps,
    });
    expect(within(keepsRegion).getByText("Appointment history")).toBeVisible();
    expect(within(keepsRegion).getByText(copy.project.specSections.visibility.own)).toBeVisible();
  });
});
