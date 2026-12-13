import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { copy } from "../../data/copy";
import { MAX_PICTURE_BYTES, type SelectableProposal } from "../../utils/uploads";
import { AttachmentInput } from "../AttachmentInput";
import { aFile, aHeadsUpItem, renderWithApi, type Handlers } from "./fakeApi";

const pngFile = (name = "invoice.png", bytes = 128) =>
  new File([new Uint8Array(bytes)], name, { type: "image/png" });

const pdfFile = (name = "form.pdf", bytes = 256) =>
  new File([new Uint8Array(bytes)], name, { type: "application/pdf" });

const uploadResponse = (overrides: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      file: {
        id: 101,
        projectId: 7,
        uploadedBy: "user-olive",
        owner: "mine",
        purpose: "reference",
        type: "png",
        size: 128,
        originalName: "invoice.png",
        displayName: "invoice.png",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        ...overrides,
      },
    }),
    { status: 201, headers: { "content-type": "application/json" } }
  );

describe("AttachmentInput", () => {
  beforeEach(() => {
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:preview"),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders nothing-added state with file picker and optional website address", () => {
    renderWithApi(<AttachmentInput projectId={7} mode="interview" allowWebsite />, {});

    expect(screen.getByText(copy.attachments.dropHint)).toBeVisible();
    expect(screen.getByLabelText(copy.attachments.chooseFiles)).toBeInTheDocument();
    expect(screen.getByLabelText(copy.attachments.website.label)).toBeVisible();
  });

  it("omits the website input in change mode and accepts pictures only", async () => {
    renderWithApi(<AttachmentInput projectId={7} mode="change" allowWebsite={false} />, {});

    expect(screen.queryByLabelText(copy.attachments.website.label)).toBeNull();
    const input = screen.getByLabelText(copy.attachments.choosePictures);
    fireEvent.change(input, { target: { files: [pdfFile()] } });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      copy.attachments.errors.unsupportedPictures
    );
  });

  it("asks whose each picture is before uploading, reads asynchronously, and lets the user pick items to add", async () => {
    let releaseRead: (value: unknown) => void = () => {};
    const fetchMock = vi
      .fn()
      .mockResolvedValue(uploadResponse({ id: 101, displayName: "invoice.png" }));
    vi.stubGlobal("fetch", fetchMock);
    const added: SelectableProposal[][] = [];
    const handlers: Handlers = {
      "files.read": () =>
        new Promise((resolve) => {
          releaseRead = resolve;
        }),
    };
    const calls = renderWithApi(
      <AttachmentInput
        projectId={7}
        mode="interview"
        allowWebsite
        onAddToPlan={async (items) => {
          added.push([...items]);
        }}
      />,
      handlers
    );

    const input = screen.getByLabelText(copy.attachments.chooseFiles);
    fireEvent.change(input, { target: { files: [pngFile("invoice.png"), pngFile("menu.png")] } });

    // Both chips appear, each asking "Whose is it?", and nothing uploaded yet.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getAllByText(copy.attachments.whose.title)).toHaveLength(2);
    expect(screen.getByDisplayValue("invoice.png")).toBeVisible();
    expect(screen.getByDisplayValue("menu.png")).toBeVisible();

    // Remove the second picture before uploading: no server delete call needed.
    await userEvent.click(
      screen.getByRole("button", { name: copy.attachments.removeName("menu.png") })
    );
    expect(screen.queryByDisplayValue("menu.png")).toBeNull();
    expect(calls.filter((call) => call.path === "files.delete")).toHaveLength(0);

    // Choose "It's mine" for the first picture.
    await userEvent.click(screen.getByRole("button", { name: copy.attachments.whose.mine }));

    expect(await screen.findByText(copy.attachments.readingPicture)).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [uploadUrl] = fetchMock.mock.calls[0] as [string];
    expect(uploadUrl).toContain("owner=mine");
    expect(uploadUrl).toContain("purpose=reference");

    // Finish reading with proposals across two sections.
    releaseRead({
      status: "read",
      fileId: 101,
      proposals: [
        { section: "keeps", text: "Customer name" },
        { section: "keeps", text: "Invoice total" },
        { section: "does", text: "Send invoices by email" },
      ],
      table: null,
    });

    const results = await screen.findByRole("region", { name: copy.attachments.results.title });
    expect(within(results).getByText(copy.attachments.whose.mineCheckNote)).toBeVisible();
    expect(within(results).getByRole("checkbox", { name: "Customer name" })).toBeChecked();
    expect(within(results).getByRole("checkbox", { name: "Invoice total" })).toBeChecked();
    expect(within(results).getByRole("checkbox", { name: "Send invoices by email" })).toBeChecked();

    // Untick one item and click "Add to my plan".
    await userEvent.click(within(results).getByRole("checkbox", { name: "Invoice total" }));
    await userEvent.click(
      within(results).getByRole("button", { name: copy.attachments.results.addToPlan })
    );

    await waitFor(() => expect(added).toHaveLength(1));
    expect(added[0].map((item) => [item.section, item.text, item.sourceLabel])).toEqual([
      ["keeps", "Customer name", "invoice.png"],
      ["does", "Send invoices by email", "invoice.png"],
    ]);
    expect(await screen.findByText(copy.attachments.results.added(2))).toBeVisible();
  });

  it("supports drag-and-drop and clipboard paste, and lets the user rename and remove uploaded pictures", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(uploadResponse({ id: 101, displayName: "dropped.png" }))
      .mockResolvedValueOnce(uploadResponse({ id: 102, displayName: "pasted-picture.png" }));
    vi.stubGlobal("fetch", fetchMock);
    const calls = renderWithApi(
      <AttachmentInput projectId={7} mode="interview" allowWebsite={false} />,
      {
        "files.read": (input) => ({
          status: "failed",
          fileId: Number(input.fileId),
          reason: "nothing_found",
          message: copy.attachments.errors.nothingFoundFile,
        }),
        "files.rename": (input) =>
          aFile({ id: Number(input.fileId), displayName: String(input.displayName) }),
        "files.delete": (input) => aFile({ id: Number(input.fileId) }),
      }
    );

    const dropzone = screen.getByTestId("picture-dropzone");
    fireEvent.drop(dropzone, { dataTransfer: { files: [pngFile("dropped.png")] } });
    expect(screen.getByDisplayValue("dropped.png")).toBeVisible();

    // Paste a picture from clipboard.
    const pasted = new File([new Uint8Array(64)], "", { type: "image/png" });
    fireEvent.paste(dropzone, { clipboardData: { files: [pasted], items: [] } });
    expect(screen.getByDisplayValue("pasted-picture.png")).toBeVisible();

    // Answer "It's someone else's" on the first picture.
    const someoneElseButtons = screen.getAllByRole("button", {
      name: copy.attachments.whose.someoneElse,
    });
    await userEvent.click(someoneElseButtons[0]);

    // Nothing found message shows and does not block.
    expect(await screen.findByText(copy.attachments.errors.nothingFoundFile)).toBeVisible();

    // Rename the uploaded picture.
    const nameField = screen.getByDisplayValue("dropped.png");
    await userEvent.clear(nameField);
    await userEvent.type(nameField, "Front counter form");
    fireEvent.blur(nameField);

    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "files.rename",
        input: { id: 7, fileId: 101, displayName: "Front counter form" },
      })
    );

    // Remove the uploaded picture -> calls files.delete.
    await userEvent.click(
      screen.getByRole("button", { name: copy.attachments.removeName("Front counter form") })
    );
    await waitFor(() =>
      expect(calls).toContainEqual({
        path: "files.delete",
        input: { id: 7, fileId: 101 },
      })
    );
    expect(screen.queryByDisplayValue("Front counter form")).toBeNull();
  });

  it("shows exact unreadable picture message and allows retrying", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(uploadResponse({ id: 201, displayName: "blurry.png" }));
    vi.stubGlobal("fetch", fetchMock);
    let attempt = 0;
    renderWithApi(<AttachmentInput projectId={7} mode="interview" allowWebsite={false} />, {
      "files.read": () => {
        attempt += 1;
        if (attempt === 1) {
          return {
            status: "failed",
            fileId: 201,
            reason: "unreadable",
            message: copy.attachments.errors.unreadablePicture,
          };
        }
        return {
          status: "read",
          fileId: 201,
          proposals: [{ section: "does", text: "Record daily takings" }],
          table: null,
        };
      },
    });

    fireEvent.change(screen.getByLabelText(copy.attachments.chooseFiles), {
      target: { files: [pngFile("blurry.png")] },
    });
    await userEvent.click(screen.getByRole("button", { name: copy.attachments.whose.mine }));

    expect(await screen.findByText(copy.attachments.errors.unreadablePicture)).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: copy.attachments.retryRead }));
    expect(await screen.findByRole("checkbox", { name: "Record daily takings" })).toBeChecked();
  });

  it("rejects files that are too large or exceed the 10-file limit", async () => {
    renderWithApi(<AttachmentInput projectId={7} mode="interview" allowWebsite={false} />, {});

    const input = screen.getByLabelText(copy.attachments.chooseFiles);
    const tooBig = new File([new Uint8Array(10)], "big.png", { type: "image/png" });
    Object.defineProperty(tooBig, "size", { value: MAX_PICTURE_BYTES + 1 });
    fireEvent.change(input, { target: { files: [tooBig] } });

    expect(await screen.findByRole("alert")).toHaveTextContent(copy.attachments.errors.tooLargeAll);

    const eleven = Array.from({ length: 11 }, (_, i) => pngFile(`pic-${i + 1}.png`));
    fireEvent.change(input, { target: { files: eleven } });
    expect(await screen.findByRole("alert")).toHaveTextContent(copy.attachments.tooMany(10));
  });

  it("handles website address auto-recognition, ask_whose flow, and error states", async () => {
    let readCall = 0;
    const calls = renderWithApi(<AttachmentInput projectId={7} mode="interview" allowWebsite />, {
      "website.read": (input) => {
        readCall += 1;
        const address = String(input.address);
        if (address.includes("blocked.example")) {
          return { status: "failed", reason: "blocks_readers" };
        }
        if (address.includes("missing.example")) {
          return { status: "failed", reason: "unreachable" };
        }
        if (address.includes("empty.example")) {
          return { status: "failed", reason: "nothing_found" };
        }
        if (address.includes("myshop.example")) {
          return {
            status: "read",
            address: "https://myshop.example",
            ownedBy: "domain",
            proposals: {
              whose: "mine",
              businessName: "My Shop",
              logoUrl: null,
              colors: ["#1f6f54"],
              offers: ["Custom mugs"],
              features: [{ section: "does", text: "Sell custom mugs" }],
            },
          };
        }
        if (!input.whose) return { status: "ask_whose" };
        return {
          status: "read",
          address: "https://other.example",
          ownedBy: null,
          proposals: {
            whose: "someone_else",
            features: [{ section: "screens", text: "Order status screen" }],
          },
        };
      },
    });

    const urlField = screen.getByLabelText(copy.attachments.website.label);
    const readButton = screen.getByRole("button", { name: copy.attachments.website.read });

    // 1. Blocked page -> screenshot suggestion.
    await userEvent.type(urlField, "https://blocked.example");
    await userEvent.click(readButton);
    expect(await screen.findByText(copy.attachments.errors.websiteBlocked)).toBeVisible();

    // 2. Unreachable page -> check and try again.
    await userEvent.clear(urlField);
    await userEvent.type(urlField, "https://missing.example");
    await userEvent.click(readButton);
    expect(await screen.findByText(copy.attachments.errors.websiteUnreachable)).toBeVisible();

    // 3. Nothing found -> carry on message.
    await userEvent.clear(urlField);
    await userEvent.type(urlField, "https://empty.example");
    await userEvent.click(readButton);
    expect(await screen.findByText(copy.attachments.errors.websiteNothingFound)).toBeVisible();

    // 4. Auto-recognized own website -> reads directly without asking whose.
    await userEvent.clear(urlField);
    await userEvent.type(urlField, "https://myshop.example");
    await userEvent.click(readButton);
    expect(await screen.findByText(copy.attachments.whose.mineDomainNote)).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "Business name: My Shop" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Sell custom mugs" })).toBeChecked();

    // 5. Unknown domain -> asks whose -> re-calls with chosen owner.
    await userEvent.clear(urlField);
    await userEvent.type(urlField, "https://other.example");
    await userEvent.click(readButton);
    expect(await screen.findByText(copy.attachments.whose.title)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: copy.attachments.whose.someoneElse }));

    expect(await screen.findByText(copy.attachments.whose.someoneElseNote)).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "Order status screen" })).toBeChecked();
    expect(calls).toContainEqual({
      path: "website.read",
      input: { id: 7, address: "https://other.example", whose: "someone_else" },
    });
    expect(readCall).toBeGreaterThanOrEqual(6);
  });

  it("defaults change-mode pictures to reference and requires explicit confirmation for in_app", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        uploadResponse({ id: 301, purpose: "reference", displayName: "bug.png" })
      )
      .mockResolvedValueOnce(
        uploadResponse({ id: 302, purpose: "in_app", displayName: "logo.png" })
      );
    vi.stubGlobal("fetch", fetchMock);
    const attachedHistory: (readonly number[])[] = [];

    renderWithApi(
      <AttachmentInput
        projectId={7}
        mode="change"
        allowWebsite={false}
        onAttachedIdsChange={(ids) => attachedHistory.push(ids)}
      />,
      {}
    );

    const input = screen.getByLabelText(copy.attachments.choosePictures);

    // First picture: "It's mine" without ticking "Put this picture into my app (I own it)" -> reference.
    fireEvent.change(input, { target: { files: [pngFile("bug.png")] } });
    const inAppCheckbox = screen.getByRole("checkbox", { name: copy.attachments.inAppCheckbox });
    expect(inAppCheckbox).not.toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: copy.attachments.whose.mine }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect((fetchMock.mock.calls[0] as [string])[0]).toContain("owner=mine&purpose=reference");
    expect(await screen.findByText(copy.attachments.purposeReference)).toBeVisible();

    // Second picture: tick "Put this picture into my app (I own it)" -> owner=mine & purpose=in_app.
    fireEvent.change(input, { target: { files: [pngFile("logo.png")] } });
    const checkbox2 = screen.getByRole("checkbox", { name: copy.attachments.inAppCheckbox });
    await userEvent.click(checkbox2);
    expect(screen.getByRole("button", { name: copy.attachments.whose.someoneElse })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: copy.attachments.whose.mine }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect((fetchMock.mock.calls[1] as [string])[0]).toContain("owner=mine&purpose=in_app");
    expect(await screen.findByText(copy.attachments.purposeInApp)).toBeVisible();
    expect(attachedHistory.at(-1)).toEqual([301, 302]);
  });

  it("shows heads-ups on Here's what we read before Add to my plan (#50)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        uploadResponse({ id: 405, owner: "someone_else", displayName: "ref.png" })
      );
    vi.stubGlobal("fetch", fetchMock);
    const refNote = aHeadsUpItem({
      ruleId: "note.someone_elses_reference",
      level: "note",
      message:
        "Used to understand what you like about it. Its text, pictures, and layout are not copied.",
      source: "upload",
    });

    const calls = renderWithApi(
      <AttachmentInput projectId={7} mode="interview" allowWebsite={false} />,
      {
        "files.read": () => ({
          status: "read" as const,
          fileId: 405,
          proposals: [{ section: "screens" as const, text: "Order tracking board" }],
          table: null,
        }),
        "projects.checkHeadsUp": () => ({
          status: "ok" as const,
          ruleVersion: "2026-04-v1",
          headsUps: [refNote],
        }),
      }
    );

    fireEvent.change(screen.getByLabelText(copy.attachments.chooseFiles), {
      target: { files: [pngFile("ref.png")] },
    });
    await userEvent.click(screen.getByRole("button", { name: copy.attachments.whose.someoneElse }));

    const results = await screen.findByRole("region", { name: copy.attachments.results.title });
    expect(await within(results).findByText(refNote.message)).toBeVisible();
    expect(within(results).getByText(copy.project.headsUps.levels.note)).toBeVisible();
    expect(calls).toContainEqual(
      expect.objectContaining({
        path: "projects.checkHeadsUp",
        input: expect.objectContaining({ id: 7, source: "upload", owner: "someone_else" }),
      })
    );
  });
});
