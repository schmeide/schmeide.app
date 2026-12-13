import {
  clearPendingInputs,
  consumePendingInputs,
  defaultAltFromFilename,
  formatPlanItemWithSource,
  formatProposalItems,
  formatWebsiteProposals,
  mapFileReadError,
  mapWebsiteError,
  MAX_ATTACHED_FILES,
  MAX_DOCUMENT_BYTES,
  MAX_PICTURE_BYTES,
  setPendingInputs,
  UploadError,
  uploadProjectFile,
  validateUploadFile,
} from "../uploads";
import { chooseBusiness } from "../chosenBusiness";

describe("uploads utilities", () => {
  afterEach(() => {
    chooseBusiness(null);
    clearPendingInputs(42);
    vi.restoreAllMocks();
  });

  describe("validateUploadFile", () => {
    it("accepts PNG, JPEG, and WebP pictures up to 5 MB", () => {
      expect(
        validateUploadFile({ name: "logo.png", type: "image/png", size: MAX_PICTURE_BYTES })
      ).toEqual({ ok: true, kind: "picture" });
      expect(validateUploadFile({ name: "photo.jpg", type: "image/jpeg", size: 1024 })).toEqual({
        ok: true,
        kind: "picture",
      });
      expect(validateUploadFile({ name: "shot.webp", type: "image/webp", size: 2048 })).toEqual({
        ok: true,
        kind: "picture",
      });
    });

    it("accepts PDF, CSV, and XLSX documents up to 10 MB when documents are allowed", () => {
      expect(
        validateUploadFile({
          name: "form.pdf",
          type: "application/pdf",
          size: MAX_DOCUMENT_BYTES,
        })
      ).toEqual({ ok: true, kind: "document" });
      expect(validateUploadFile({ name: "clients.csv", type: "text/csv", size: 512 })).toEqual({
        ok: true,
        kind: "document",
      });
      expect(
        validateUploadFile({
          name: "sheet.xlsx",
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          size: 4096,
        })
      ).toEqual({ ok: true, kind: "document" });
    });

    it("falls back to file extension when the browser leaves MIME type empty or generic", () => {
      expect(validateUploadFile({ name: "clients.csv", type: "", size: 200 })).toEqual({
        ok: true,
        kind: "document",
      });
      expect(
        validateUploadFile({ name: "scan.png", type: "application/octet-stream", size: 200 })
      ).toEqual({ ok: true, kind: "picture" });
    });

    it("rejects documents when picturesOnly is set", () => {
      const result = validateUploadFile(
        { name: "form.pdf", type: "application/pdf", size: 1024 },
        { picturesOnly: true }
      );
      expect(result).toMatchObject({
        ok: false,
        reason: "unsupported_type",
        message: expect.stringContaining("PNG, JPEG, or WebP"),
      });
      expect(result).toMatchObject({ message: expect.stringContaining("5 MB") });
    });

    it("rejects empty files", () => {
      const result = validateUploadFile({ name: "empty.png", type: "image/png", size: 0 });
      expect(result).toMatchObject({ ok: false, reason: "empty" });
    });

    it("rejects unsupported types with accepted types and size limits", () => {
      const result = validateUploadFile({
        name: "notes.txt",
        type: "text/plain",
        size: 100,
      });
      expect(result).toMatchObject({
        ok: false,
        reason: "unsupported_type",
        message: expect.stringContaining("PNG, JPEG, or WebP"),
      });
      expect(result).toMatchObject({ message: expect.stringContaining("5 MB") });
      expect(result).toMatchObject({ message: expect.stringContaining("10 MB") });
    });

    it("rejects pictures over 5 MB and documents over 10 MB", () => {
      const bigPic = validateUploadFile({
        name: "huge.png",
        type: "image/png",
        size: MAX_PICTURE_BYTES + 1,
      });
      expect(bigPic).toMatchObject({
        ok: false,
        reason: "too_large",
        message: expect.stringContaining("5 MB"),
      });

      const bigDoc = validateUploadFile({
        name: "huge.pdf",
        type: "application/pdf",
        size: MAX_DOCUMENT_BYTES + 1,
      });
      expect(bigDoc).toMatchObject({
        ok: false,
        reason: "too_large",
        message: expect.stringContaining("10 MB"),
      });
    });
  });

  describe("defaultAltFromFilename", () => {
    it("keeps a clean filename and strips directory prefixes", () => {
      expect(defaultAltFromFilename("invoice-photo.png")).toBe("invoice-photo.png");
      expect(defaultAltFromFilename("C:\\fakepath\\menu.jpg")).toBe("menu.jpg");
      expect(defaultAltFromFilename("  /tmp/logo.webp  ")).toBe("logo.webp");
      expect(defaultAltFromFilename("   ")).toBe("picture");
    });
  });

  describe("proposal formatting", () => {
    it("formats file proposals with checked=true and source attribution", () => {
      const items = formatProposalItems(
        [
          { section: "keeps", text: "Customer name" },
          { section: "does", text: "Send invoices" },
        ],
        "invoice.png"
      );
      expect(items).toEqual([
        {
          id: "keeps:0:Customer name",
          section: "keeps",
          group: "keeps",
          text: "Customer name",
          sourceLabel: "invoice.png",
          checked: true,
        },
        {
          id: "does:1:Send invoices",
          section: "does",
          group: "does",
          text: "Send invoices",
          sourceLabel: "invoice.png",
          checked: true,
        },
      ]);
    });

    it("formats own website proposals including business details and features", () => {
      const items = formatWebsiteProposals({
        address: "https://www.bakers.example/menu",
        proposals: {
          whose: "mine",
          businessName: "River Bakery",
          logoUrl: "https://www.bakers.example/logo.png",
          colors: ["#1f6f54", "#f6d86b"],
          offers: ["Sourdough loaves", "Custom wedding cakes"],
          features: [{ section: "does", text: "Take pre-orders for weekend pickup" }],
        },
      });
      expect(items.every((item) => item.checked)).toBe(true);
      expect(items.every((item) => item.sourceLabel === "bakers.example")).toBe(true);
      expect(items.map((item) => [item.group, item.section, item.text])).toEqual([
        ["business_details", "business", "Business name: River Bakery"],
        ["business_details", "business", "Logo found on bakers.example"],
        ["business_details", "business", "Brand colors: #1f6f54, #f6d86b"],
        ["business_details", "business", "Offers: Sourdough loaves"],
        ["business_details", "business", "Offers: Custom wedding cakes"],
        ["does", "does", "Take pre-orders for weekend pickup"],
      ]);
    });

    it("formats someone else's website proposals with features only", () => {
      const items = formatWebsiteProposals({
        address: "https://competitor.example/",
        proposals: {
          whose: "someone_else",
          features: [{ section: "screens", text: "Booking calendar" }],
        },
      });
      expect(items).toEqual([
        {
          id: "screens:0:Booking calendar",
          section: "screens",
          group: "screens",
          text: "Booking calendar",
          sourceLabel: "competitor.example",
          checked: true,
        },
      ]);
    });

    it("appends source attribution cleanly within the 300-character limit", () => {
      expect(formatPlanItemWithSource("Customer name", "invoice.png")).toBe(
        "Customer name (from invoice.png)"
      );
      const longText = "a".repeat(295);
      const formatted = formatPlanItemWithSource(longText, "invoice.png");
      expect(formatted.length).toBeLessThanOrEqual(300);
      expect(formatted).toContain("(from invoice.png)");
    });
  });

  describe("error mappers", () => {
    it("maps website read failures to plain messages", () => {
      expect(mapWebsiteError("needs_sign_in")).toBe(
        "We couldn't read that page. Upload a screenshot of it instead."
      );
      expect(mapWebsiteError("blocks_readers")).toBe(
        "We couldn't read that page. Upload a screenshot of it instead."
      );
      expect(mapWebsiteError("unreachable")).toBe(
        "We couldn't reach that address. Check it and try again."
      );
      expect(mapWebsiteError("refused_address")).toBe(
        "We couldn't reach that address. Check it and try again."
      );
      expect(mapWebsiteError("nothing_found")).toContain("didn't find anything");
    });

    it("maps file read failures to plain messages", () => {
      expect(mapFileReadError("unreadable")).toBe(
        "We couldn't read this picture. Try a closer or sharper one."
      );
      expect(mapFileReadError("nothing_found")).toContain("didn't find anything");
      expect(mapFileReadError("unreadable_file")).toContain("couldn't open this file");
      expect(mapFileReadError("unavailable")).toContain("couldn't read this just now");
    });
  });

  describe("uploadProjectFile", () => {
    it("posts raw bytes with query params, content-type, credentials, and business header", async () => {
      chooseBusiness(9);
      const fakeFile = new File([new Uint8Array([1, 2, 3])], "receipt.png", { type: "image/png" });
      const returned = {
        id: 55,
        projectId: 7,
        uploadedBy: "u1",
        owner: "mine",
        purpose: "reference",
        type: "png",
        size: 3,
        originalName: "receipt.png",
        displayName: "My receipt",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      };
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ file: returned }), {
          status: 201,
          headers: { "content-type": "application/json" },
        })
      );

      const result = await uploadProjectFile({
        projectId: 7,
        file: fakeFile,
        owner: "mine",
        purpose: "reference",
        name: "My receipt",
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      expect(result.id).toBe(55);
      expect(result.displayName).toBe("My receipt");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("/api/projects/7/files?name=My+receipt&owner=mine&purpose=reference");
      expect(init.method).toBe("POST");
      expect(init.credentials).toBe("include");
      expect(init.body).toBe(fakeFile);
      expect(init.headers).toEqual({
        "x-schmeide-business": "9",
        "content-type": "image/png",
      });
    });

    it("prefers explicit businessId over chosen business", async () => {
      chooseBusiness(9);
      const fakeFile = new File([new Uint8Array([1])], "logo.png", { type: "image/png" });
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            file: {
              id: 2,
              projectId: 7,
              uploadedBy: "u1",
              owner: "mine",
              purpose: "in_app",
              type: "png",
              size: 1,
              originalName: "logo.png",
              displayName: "logo.png",
              createdAt: "2026-12-01T00:00:00.000Z",
              updatedAt: "2026-12-01T00:00:00.000Z",
            },
          }),
          { status: 201 }
        )
      );

      await uploadProjectFile({
        projectId: 7,
        file: fakeFile,
        owner: "mine",
        purpose: "in_app",
        businessId: 3,
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(init.headers).toEqual({
        "x-schmeide-business": "3",
        "content-type": "image/png",
      });
    });

    it("throws UploadError with the server code and message on refusal", async () => {
      const fakeFile = new File([new Uint8Array([1])], "bad.png", { type: "image/png" });
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { code: "too_many_files", message: "This app already has 50 files." },
          }),
          { status: 409 }
        )
      );

      await expect(
        uploadProjectFile({
          projectId: 7,
          file: fakeFile,
          owner: "someone_else",
          fetchImpl: fetchMock as unknown as typeof fetch,
        })
      ).rejects.toMatchObject({
        name: "UploadError",
        code: "too_many_files",
        message: "This app already has 50 files.",
      });
      await expect(
        uploadProjectFile({
          projectId: 7,
          file: fakeFile,
          owner: "someone_else",
          fetchImpl: fetchMock as unknown as typeof fetch,
        })
      ).rejects.toBeInstanceOf(UploadError);
    });
  });

  describe("pending start inputs handoff", () => {
    it("stores and consumes queued pictures and website once per project", () => {
      const file = new File(["abc"], "shot.png", { type: "image/png" });
      setPendingInputs(42, {
        files: [{ file, displayName: "Home screen", owner: "mine" }],
        website: "https://example.com",
      });
      const consumed = consumePendingInputs(42);
      expect(consumed).toEqual({
        files: [{ file, displayName: "Home screen", owner: "mine" }],
        website: "https://example.com",
      });
      expect(consumePendingInputs(42)).toBeNull();
    });

    it("exports MAX_ATTACHED_FILES matching server schema", () => {
      expect(MAX_ATTACHED_FILES).toBe(10);
    });
  });
});
