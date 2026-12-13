import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import { copy } from "../../data/copy";
import type { BusinessClosureStatus } from "../../trpc";
import * as downloadModule from "../../utils/download";
import { CloseBusiness } from "../CloseBusiness";
import { aBusiness, aBusinessClosure, renderWithApi, type Handlers } from "./fakeApi";

const text = copy.businessPage.close;
const business = aBusiness({ name: "Ada's bakery" });

const sent = (calls: ReturnType<typeof renderWithApi>, path: string) =>
  calls.filter((call) => call.path === path).map((call) => call.input);

const closingStatus = (
  overrides: Partial<NonNullable<BusinessClosureStatus["closure"]>> = {}
): BusinessClosureStatus =>
  aBusinessClosure({
    state: overrides.state ?? "closing",
    projectCount: 2,
    hasLiveApps: true,
    closure: {
      state: "closing",
      requestedBy: "user-olive",
      requestedAt: new Date("2026-04-10T10:00:00Z"),
      offlineAt: new Date("2026-05-01T00:00:00Z"),
      deleteAt: new Date("2026-05-31T00:00:00Z"),
      reason: "switching",
      feedback: null,
      lastError: null,
      updatedAt: new Date("2026-04-10T10:00:00Z"),
      ...overrides,
    },
  });

const open = (status: BusinessClosureStatus, handlers: Handlers = {}) =>
  renderWithApi(<CloseBusiness business={business} />, {
    "business.closure": () => status,
    ...handlers,
  });

describe("CloseBusiness", () => {
  it("explains what happens, downloads everything first, and validates the business name before scheduling closure", async () => {
    const downloadSpy = vi.spyOn(downloadModule, "downloadFromApi").mockResolvedValue({ ok: true });
    const calls = open(aBusinessClosure({ projectCount: 2, hasLiveApps: true }), {
      "business.close": () => closingStatus(),
    });

    expect(await screen.findByRole("heading", { name: text.title })).toBeInTheDocument();
    expect(screen.getByText(text.intro)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: text.downloadFirst }));
    await waitFor(() =>
      expect(downloadSpy).toHaveBeenCalledWith(
        "/business/export.zip",
        "ada-s-bakery-export.zip",
        text.downloadFailed
      )
    );
    downloadSpy.mockRestore();

    await userEvent.click(screen.getByRole("button", { name: text.start }));
    const confirmInput = screen.getByLabelText(text.confirmLabel("Ada's bakery"));

    // Wrong business name shows error and sends nothing.
    await userEvent.type(confirmInput, "Wrong bakery");
    await userEvent.click(screen.getByRole("button", { name: text.confirm }));
    expect(screen.getByRole("alert")).toHaveTextContent(text.mismatch("Ada's bakery"));
    expect(sent(calls, "business.close")).toEqual([]);

    // Exact business name + optional reason + feedback submits cleanly.
    await userEvent.clear(confirmInput);
    await userEvent.type(confirmInput, "Ada's bakery");
    await userEvent.selectOptions(screen.getByLabelText(text.reasonLabel), "switching");
    await userEvent.type(screen.getByLabelText(text.feedbackLabel), "Moving in-house");
    await userEvent.click(screen.getByRole("button", { name: text.confirm }));

    await waitFor(() =>
      expect(sent(calls, "business.close")).toEqual([
        {
          confirmName: "Ada's bakery",
          reason: "switching",
          feedback: "Moving in-house",
        },
      ])
    );
  });

  it("shows scheduled dates, lets an owner undo closure, and requires double confirmation to delete everything now", async () => {
    const calls = open(closingStatus(), {
      "business.reopen": () => aBusinessClosure(),
      "business.deleteNow": () => ({
        deleted: true as const,
        tenantId: 1,
        businessName: "Ada's bakery",
        deletedProjects: 2,
      }),
    });

    expect(await screen.findByRole("heading", { name: text.scheduledTitle })).toBeInTheDocument();
    expect(screen.getByText(text.offlineDateLabel)).toBeInTheDocument();
    expect(screen.getByText(text.deleteDateLabel)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: text.downloadAgain })).toBeEnabled();

    // Undo closure works.
    await userEvent.click(screen.getByRole("button", { name: text.reopen }));
    await waitFor(() => expect(sent(calls, "business.reopen")).toHaveLength(1));

    // Delete everything now requires both re-typing the name AND checking the box.
    await userEvent.click(screen.getByRole("button", { name: text.deleteNowStart }));
    const confirmInput = screen.getByLabelText(text.deleteNowConfirmLabel("Ada's bakery"));
    const checkbox = screen.getByRole("checkbox", { name: text.deleteNowCheckbox });

    await userEvent.type(confirmInput, "Ada's bakery");
    await userEvent.click(screen.getByRole("button", { name: text.deleteNowSubmit }));
    expect(screen.getByRole("alert")).toHaveTextContent(text.deleteNowCheckboxError);
    expect(sent(calls, "business.deleteNow")).toEqual([]);

    await userEvent.click(checkbox);
    await userEvent.click(screen.getByRole("button", { name: text.deleteNowSubmit }));
    await waitFor(() =>
      expect(sent(calls, "business.deleteNow")).toEqual([{ confirmName: "Ada's bakery" }])
    );
  });

  it("shows the recorded error and hides undo when deletion failed mid-flight", async () => {
    open(closingStatus({ state: "deleting", lastError: "Forgejo timeout" }));

    expect(await screen.findByRole("heading", { name: text.deletingTitle })).toBeInTheDocument();
    expect(screen.getByText("Forgejo timeout")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: text.reopen })).toBeNull();
    expect(screen.getByRole("button", { name: text.deleteNowStart })).toBeEnabled();
  });
});
