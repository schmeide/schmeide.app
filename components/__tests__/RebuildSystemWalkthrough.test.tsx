import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import {
  clearPendingRebuildMode,
  OWNERSHIP_CHECK_RULE_ID,
  setPendingRebuildMode,
} from "../../utils/rebuildWalkthrough";
import { InterviewStep } from "../InterviewStep";
import { RebuildSystemWalkthrough } from "../RebuildSystemWalkthrough";
import {
  anInterview,
  aProject,
  aProjectHeadsUps,
  aQuestion,
  renderWithApi,
  type Handlers,
} from "./fakeApi";

const { rebuild } = copy;

const pngFile = (name = "dashboard.png", bytes = 128) =>
  new File([new Uint8Array(bytes)], name, { type: "image/png" });

const csvFile = (name = "customers.csv", bytes = 256) =>
  new File([new Uint8Array(bytes)], name, { type: "text/csv" });

const uploadResponse = (overrides: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      file: {
        id: 201,
        projectId: 7,
        uploadedBy: "user-olive",
        owner: "mine",
        purpose: "reference",
        type: "png",
        size: 128,
        originalName: "dashboard.png",
        displayName: "dashboard.png",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        ...overrides,
      },
    }),
    { status: 201, headers: { "content-type": "application/json" } }
  );

const confirmedHeadsUps = () =>
  aProjectHeadsUps({
    confirmations: [
      {
        id: 1,
        ruleId: OWNERSHIP_CHECK_RULE_ID,
        ruleVersion: "2026-04-v1",
        wording: rebuild.ownershipCheckbox,
        confirmedBy: "user-olive",
        confirmedAt: new Date("2026-12-01T10:00:00Z"),
      },
    ],
  });

describe("RebuildSystemWalkthrough", () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => "blob:screen-preview");
    URL.revokeObjectURL = vi.fn();
    clearPendingRebuildMode();
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows upfront expectations, plain ownership help, and gates uploads behind check.own_site_or_system", async () => {
    const handlers: Handlers = {
      "projects.headsUps": () => aProjectHeadsUps(),
      "projects.confirmCheck": () => confirmedHeadsUps(),
    };
    const calls = renderWithApi(<RebuildSystemWalkthrough project={aProject()} />, handlers);

    expect(screen.getByText(rebuild.expectations)).toBeVisible();
    expect(screen.getByText(rebuild.ownershipHelp)).toBeVisible();
    expect(screen.getByText(rebuild.ownershipLockedNote)).toBeVisible();
    expect(screen.queryByLabelText(rebuild.screensChoose)).toBeNull();

    const checkbox = screen.getByRole("checkbox", { name: rebuild.ownershipCheckbox });
    expect(checkbox).not.toBeChecked();

    await userEvent.click(checkbox);

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "projects.confirmCheck",
        input: { id: 7, ruleId: OWNERSHIP_CHECK_RULE_ID },
      })
    );
    expect(await screen.findByLabelText(rebuild.screensChoose)).toBeInTheDocument();
    expect(screen.getByText(rebuild.screensEmpty)).toBeVisible();
  });

  it("starts unlocked when check.own_site_or_system is already confirmed on the project", async () => {
    renderWithApi(<RebuildSystemWalkthrough project={aProject()} />, {
      "projects.headsUps": () => confirmedHeadsUps(),
    });

    expect(await screen.findByLabelText(rebuild.screensChoose)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: rebuild.ownershipCheckbox })).toBeChecked();
  });

  it("uploads multiple screenshots, reads them, and collects what you do and keep/differently/leave decisions", async () => {
    let nextId = 201;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      const name = new URL(url, "http://localhost").searchParams.get("name") ?? "screen.png";
      return Promise.resolve(
        uploadResponse({
          id: nextId++,
          originalName: name,
          displayName: name,
        })
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const calls = renderWithApi(<RebuildSystemWalkthrough project={aProject()} />, {
      "projects.headsUps": () => confirmedHeadsUps(),
      "files.read": (input) => {
        if (input.fileId === 201) {
          return {
            status: "read" as const,
            fileId: 201,
            proposals: [{ section: "does" as const, text: "Create a work order" }],
            table: null,
          };
        }
        return {
          status: "read" as const,
          fileId: 202,
          proposals: [{ section: "does" as const, text: "Filter reports by month" }],
          table: null,
        };
      },
    });

    const picker = await screen.findByLabelText(rebuild.screensChoose);
    fireEvent.change(picker, {
      target: { files: [pngFile("jobs.png"), pngFile("reports.png")] },
    });

    expect(await screen.findByText("Create a work order")).toBeVisible();
    expect(await screen.findByText("Filter reports by month")).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("owner=mine");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("purpose=reference");
    expect(calls.filter((call) => call.path === "files.read")).toHaveLength(2);

    const whatInputs = screen.getAllByLabelText(rebuild.whatYouDoLabel);
    expect(whatInputs).toHaveLength(2);
    await userEvent.type(whatInputs[0], "Schedule jobs for the week");
    await userEvent.type(whatInputs[1], "Check monthly totals");

    // Mark the second screen as "It should work differently" and add a note.
    const differentRadios = screen.getAllByRole("radio", {
      name: rebuild.decisions.differently,
    });
    await userEvent.click(differentRadios[1]);
    const changeNote = await screen.findByLabelText(rebuild.changeNoteLabel);
    await userEvent.type(changeNote, "Group totals by customer instead of job");

    expect(changeNote).toHaveValue("Group totals by customer instead of job");
  });

  it("handles an unreadable screenshot gracefully without blocking other screens", async () => {
    let nextId = 301;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      const name = new URL(url, "http://localhost").searchParams.get("name") ?? "screen.png";
      return Promise.resolve(
        uploadResponse({ id: nextId++, originalName: name, displayName: name })
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithApi(<RebuildSystemWalkthrough project={aProject()} />, {
      "projects.headsUps": () => confirmedHeadsUps(),
      "files.read": (input) => {
        if (input.fileId === 301) {
          return {
            status: "failed" as const,
            fileId: 301,
            reason: "unreadable" as const,
            message: copy.attachments.errors.unreadablePicture,
          };
        }
        return {
          status: "read" as const,
          fileId: 302,
          proposals: [{ section: "does" as const, text: "Send invoice" }],
          table: null,
        };
      },
    });

    const picker = await screen.findByLabelText(rebuild.screensChoose);
    fireEvent.change(picker, {
      target: { files: [pngFile("blurry.png"), pngFile("clear.png")] },
    });

    expect(await screen.findByText(rebuild.screenUnreadable)).toBeVisible();
    expect(await screen.findByText("Send invoice")).toBeVisible();

    // User can still describe the unreadable screen and continue.
    const whatInputs = screen.getAllByLabelText(rebuild.whatYouDoLabel);
    expect(whatInputs).toHaveLength(2);
    await userEvent.type(whatInputs[0], "Enter customer notes by hand");
    expect(whatInputs[0]).toHaveValue("Enter customer notes by hand");
  });

  it("supports optional CSV/XLSX export upload, toggles extracted fields, and handles unreadable exports non-blockingly", async () => {
    let nextId = 401;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      const name = new URL(url, "http://localhost").searchParams.get("name") ?? "export.csv";
      return Promise.resolve(
        uploadResponse({
          id: nextId++,
          type: "csv",
          originalName: name,
          displayName: name,
        })
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithApi(<RebuildSystemWalkthrough project={aProject()} />, {
      "projects.headsUps": () => confirmedHeadsUps(),
      "files.read": (input) => {
        if (input.fileId === 401) {
          return {
            status: "failed" as const,
            fileId: 401,
            reason: "unreadable_file" as const,
            message: copy.attachments.errors.unreadableFile,
          };
        }
        return {
          status: "read" as const,
          fileId: 402,
          proposals: [
            { section: "keeps" as const, text: "Customer name" },
            { section: "keeps" as const, text: "Legacy fax" },
          ],
          table: {
            columns: ["Customer name", "Legacy fax"],
            rowCount: 12,
          },
        };
      },
    });

    const exportPicker = await screen.findByLabelText(rebuild.exportChoose);
    fireEvent.change(exportPicker, { target: { files: [csvFile("broken.csv")] } });

    expect(await screen.findByText(rebuild.exportUnreadable)).toBeVisible();

    // Uploading a valid export afterwards succeeds and shows fields + kept-for-import note.
    fireEvent.change(exportPicker, { target: { files: [csvFile("clients.csv")] } });

    expect(await screen.findByText(rebuild.exportKeptNote)).toBeVisible();
    const customerBox = screen.getByRole("checkbox", { name: "Customer name" });
    const faxBox = screen.getByRole("checkbox", { name: "Legacy fax" });
    expect(customerBox).toBeChecked();
    expect(faxBox).toBeChecked();

    // Unticking a field moves it into the visible Left behind section.
    await userEvent.click(faxBox);
    const leftBehind = screen.getByRole("region", { name: rebuild.leftBehindHeading });
    expect(within(leftBehind).getByText("Legacy fax")).toBeVisible();
    expect(
      within(leftBehind).getByRole("button", { name: rebuild.bringBackName("Legacy fax") })
    ).toBeVisible();
  });

  it("shows Left behind with Bring back, handles all-screens-left-behind state, and submits only kept items to interview.addItem", async () => {
    let nextId = 501;
    let nextPlanId = 900;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      const name = new URL(url, "http://localhost").searchParams.get("name") ?? "file";
      const isCsv = name.endsWith(".csv");
      return Promise.resolve(
        uploadResponse({
          id: nextId++,
          type: isCsv ? "csv" : "png",
          originalName: name,
          displayName: name,
        })
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const addedBatches: number[] = [];
    const calls = renderWithApi(
      <RebuildSystemWalkthrough
        project={aProject()}
        onItemsAdded={(items) => addedBatches.push(items.length)}
      />,
      {
        "projects.headsUps": () => confirmedHeadsUps(),
        "files.read": (input) => {
          if (input.fileId === 501) {
            return {
              status: "read" as const,
              fileId: 501,
              proposals: [{ section: "does" as const, text: "Assign technician" }],
              table: null,
            };
          }
          if (input.fileId === 502) {
            return {
              status: "read" as const,
              fileId: 502,
              proposals: [{ section: "does" as const, text: "Print fax cover" }],
              table: null,
            };
          }
          return {
            status: "read" as const,
            fileId: 503,
            proposals: [
              { section: "keeps" as const, text: "Phone number" },
              { section: "keeps" as const, text: "Old fax number" },
            ],
            table: { columns: ["Phone number", "Old fax number"], rowCount: 5 },
          };
        },
        "interview.addItem": (input) => ({
          id: nextPlanId++,
          projectId: Number(input.id),
          section: String(input.section),
          text: String(input.text),
          source: "you" as const,
          phase: "day_one" as const,
          open: false,
          createdAt: new Date("2026-12-01T10:00:00Z"),
        }),
      }
    );

    const picker = await screen.findByLabelText(rebuild.screensChoose);
    fireEvent.change(picker, {
      target: { files: [pngFile("jobs.png"), pngFile("fax.png")] },
    });
    expect(await screen.findByText("Assign technician")).toBeVisible();
    expect(await screen.findByText("Print fax cover")).toBeVisible();

    // Mark BOTH screens "No, leave it behind" to verify the all-left-behind state.
    await userEvent.click(
      screen.getAllByRole("radio", { name: rebuild.decisions.leave_behind })[0]
    );
    await userEvent.click(screen.getByRole("radio", { name: rebuild.decisions.leave_behind }));

    expect(screen.getByText(rebuild.allLeftBehind)).toBeVisible();
    expect(screen.getByRole("button", { name: rebuild.addToPlan })).toBeDisabled();

    // Bring back the first screen ("jobs.png").
    const leftBehind = screen.getByRole("region", { name: rebuild.leftBehindHeading });
    await userEvent.click(
      within(leftBehind).getByRole("button", { name: rebuild.bringBackName("jobs.png") })
    );
    expect(screen.queryByText(rebuild.allLeftBehind)).toBeNull();
    expect(within(leftBehind).getByText("fax.png")).toBeVisible();

    // Fill in "What do you do here?" for jobs.png.
    await userEvent.type(screen.getByLabelText(rebuild.whatYouDoLabel), "Track daily jobs");

    // Upload CSV export and leave behind "Old fax number".
    fireEvent.change(screen.getByLabelText(rebuild.exportChoose), {
      target: { files: [csvFile("contacts.csv")] },
    });
    const oldFax = await screen.findByRole("checkbox", { name: "Old fax number" });
    await userEvent.click(oldFax);

    // Click "Add to my plan" and verify ONLY kept items are submitted.
    await userEvent.click(screen.getByRole("button", { name: rebuild.addToPlan }));

    expect(await screen.findByText(rebuild.addedSummary(1, 1))).toBeVisible();
    const addedCalls = calls
      .filter((call) => call.path === "interview.addItem")
      .map((call) => ({ section: call.input.section, text: call.input.text }));

    expect(addedCalls).toEqual([
      { section: "screens", text: "jobs.png: Track daily jobs" },
      { section: "does", text: "Assign technician (from jobs.png)" },
      { section: "keeps", text: "Phone number (from contacts.csv)" },
    ]);
    expect(addedBatches).toEqual([3]);
  });

  it("requires describing kept screens and change notes before submitting, and lets users bring back left-behind export fields", async () => {
    let nextId = 601;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      const name = new URL(url, "http://localhost").searchParams.get("name") ?? "file";
      const isCsv = name.endsWith(".csv");
      return Promise.resolve(
        uploadResponse({
          id: nextId++,
          type: isCsv ? "csv" : "png",
          originalName: name,
          displayName: name,
        })
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const calls = renderWithApi(<RebuildSystemWalkthrough project={aProject()} />, {
      "projects.headsUps": () => confirmedHeadsUps(),
      "files.read": (input) => {
        if (input.fileId === 601) {
          return { status: "read" as const, fileId: 601, proposals: [], table: null };
        }
        return {
          status: "read" as const,
          fileId: 602,
          proposals: [{ section: "keeps" as const, text: "Customer email" }],
          table: { columns: ["Customer email"], rowCount: 4 },
        };
      },
      "interview.addItem": (input) => ({
        id: 700,
        projectId: Number(input.id),
        section: String(input.section),
        text: String(input.text),
        source: "you" as const,
        phase: "day_one" as const,
        open: false,
        createdAt: new Date("2026-12-01T10:00:00Z"),
      }),
    });

    fireEvent.change(await screen.findByLabelText(rebuild.screensChoose), {
      target: { files: [pngFile("orders.png")] },
    });
    await waitFor(() => expect(calls.filter((call) => call.path === "files.read")).toHaveLength(1));

    // Submitting without "What do you do here?" flags validation and submits nothing.
    await userEvent.click(screen.getByRole("button", { name: rebuild.addToPlan }));
    expect(screen.getByText(rebuild.whatYouDoMissing)).toBeVisible();
    expect(calls.filter((call) => call.path === "interview.addItem")).toHaveLength(0);

    await userEvent.type(screen.getByLabelText(rebuild.whatYouDoLabel), "Track incoming orders");
    await userEvent.click(screen.getByRole("radio", { name: rebuild.decisions.differently }));
    await userEvent.click(screen.getByRole("button", { name: rebuild.addToPlan }));
    expect(screen.getByText(rebuild.changeNoteMissing)).toBeVisible();
    expect(calls.filter((call) => call.path === "interview.addItem")).toHaveLength(0);

    // Upload CSV export, leave field behind, then bring it back.
    fireEvent.change(screen.getByLabelText(rebuild.exportChoose), {
      target: { files: [csvFile("orders.csv")] },
    });
    const emailBox = await screen.findByRole("checkbox", { name: "Customer email" });
    await userEvent.click(emailBox);
    expect(emailBox).not.toBeChecked();
    const leftBehind = screen.getByRole("region", { name: rebuild.leftBehindHeading });
    await userEvent.click(
      within(leftBehind).getByRole("button", { name: rebuild.bringBackName("Customer email") })
    );
    expect(emailBox).toBeChecked();
    expect(screen.queryByRole("region", { name: rebuild.leftBehindHeading })).toBeNull();
  });

  it("toggles cleanly inside InterviewStep and opens directly when pending rebuild mode is set", async () => {
    const project = aProject();
    const interview = anInterview({ current: aQuestion() });

    renderWithApi(
      <InterviewStep
        project={project}
        interview={interview}
        editing={false}
        onEditingChange={() => {}}
        onWriteMyself={() => {}}
        specFailed={null}
      />,
      {}
    );

    const openButton = await screen.findByRole("button", { name: rebuild.openWalkthrough });
    await userEvent.click(openButton);
    expect(screen.getByRole("heading", { level: 3, name: rebuild.title })).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: rebuild.backToInterview }));
    expect(screen.queryByRole("heading", { level: 3, name: rebuild.title })).toBeNull();
    cleanup();

    // Starting with pending rebuild mode set opens directly into the walk-through.
    setPendingRebuildMode(true);
    renderWithApi(
      <InterviewStep
        project={project}
        interview={interview}
        editing={false}
        onEditingChange={() => {}}
        onWriteMyself={() => {}}
        specFailed={null}
      />,
      {}
    );
    expect(await screen.findByRole("heading", { level: 3, name: rebuild.title })).toBeVisible();
  });
});
