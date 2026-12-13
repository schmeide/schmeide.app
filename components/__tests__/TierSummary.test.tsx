import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import { TierSummary } from "../TierSummary";
import { aProjectTier } from "./fakeApi";

describe("TierSummary", () => {
  it("shows a calm confirmation for build tier", () => {
    render(<TierSummary tier={aProjectTier({ tier: "build", causes: [] })} />);

    const region = screen.getByRole("region", { name: copy.project.tier.title });
    expect(within(region).getByText(copy.project.tier.labels.build)).toBeVisible();
    expect(within(region).getByText(copy.project.tier.summary.build)).toBeVisible();
    expect(
      within(region).queryByRole("heading", { name: copy.project.tier.alternativesHeading })
    ).toBeNull();
  });

  it("explains included guardrails and lists triggering items for guardrails tier", () => {
    render(
      <TierSummary
        tier={aProjectTier({
          tier: "guardrails",
          causes: [
            {
              ruleId: "data.customer_contacts",
              tier: "guardrails",
              category: "data",
              label: "Customer or client contact details",
              explanation: "This app keeps customer contact details.",
              matchedText: "Customer phone numbers and home addresses",
              source: "plan_item",
              planItemId: 14,
            },
          ],
        })}
      />
    );

    const region = screen.getByRole("region", { name: copy.project.tier.title });
    expect(within(region).getByText(copy.project.tier.labels.guardrails)).toBeVisible();
    expect(within(region).getByText(copy.project.tier.summary.guardrails)).toBeVisible();
    expect(within(region).getByText("Customer or client contact details")).toBeVisible();
    expect(
      within(region).getByText(
        copy.project.tier.causeMatch(
          copy.project.tier.sources.plan_item,
          "Customer phone numbers and home addresses"
        )
      )
    ).toBeVisible();
  });

  it("explains why cant_build is blocked, lists alternatives, and offers Fix this on plan items", async () => {
    const onFixItem = vi.fn();
    render(
      <TierSummary
        tier={aProjectTier({
          tier: "cant_build",
          causes: [
            {
              ruleId: "data.payment_cards_and_bank_logins",
              tier: "cant_build",
              category: "data",
              label: "Stored payment card numbers or bank logins",
              explanation:
                "Schmeide cannot build apps that store payment card numbers, security codes, or bank login credentials.",
              matchedText: "Store credit card numbers and CVV codes",
              source: "plan_item",
              planItemId: 42,
              alternative:
                "Track invoices and paid or unpaid statuses in your app, and send customers to a payment processor like Stripe or Square to pay by card.",
            },
          ],
        })}
        onFixItem={onFixItem}
      />
    );

    const region = screen.getByRole("region", { name: copy.project.tier.title });
    expect(within(region).getByText(copy.project.tier.labels.cant_build)).toBeVisible();
    expect(within(region).getByText(copy.project.tier.summary.cant_build)).toBeVisible();
    expect(within(region).getByText("Stored payment card numbers or bank logins")).toBeVisible();
    expect(
      within(region).getByRole("heading", { name: copy.project.tier.alternativesHeading })
    ).toBeVisible();
    expect(within(region).getByText(/payment processor like Stripe or Square/i)).toBeVisible();

    await userEvent.click(
      within(region).getByRole("button", {
        name: copy.project.specFixItemName("Store credit card numbers and CVV codes"),
      })
    );
    expect(onFixItem).toHaveBeenCalledWith(42);
  });

  it("shows a review note for needs_review tier", () => {
    render(
      <TierSummary
        tier={aProjectTier({
          tier: "needs_review",
          causes: [
            {
              ruleId: "system.classification_error",
              tier: "needs_review",
              category: "system",
              label: "Needs review",
              explanation: "Could not classify automatically.",
              matchedText: "",
              source: "request",
            },
          ],
        })}
      />
    );

    const region = screen.getByRole("region", { name: copy.project.tier.title });
    expect(within(region).getByText(copy.project.tier.labels.needs_review)).toBeVisible();
    expect(within(region).getByText(copy.project.tier.summary.needs_review)).toBeVisible();
  });
});
