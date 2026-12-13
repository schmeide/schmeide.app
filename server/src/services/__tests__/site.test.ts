import { describe, expect, it } from "vitest";
import {
  ICON_MAX_BYTES,
  LOGO_MAX_BYTES,
  iconType,
  lookSchema,
  primaryBrandColor,
  siteSchema,
  updateBrandColors,
  validateAndStripLogo,
  withBrand,
  withSite,
} from "../site.ts";
import {
  JPEG,
  PNG as VALID_PNG,
  WEBP,
  exifPayload,
  jpegSegment,
  jpegWith,
  pngChunk,
  pngWith,
} from "./fileFixtures.ts";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const ICO = Buffer.from("0000010001001010000001002000", "hex");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Notes</title>
  </head>
  <body></body>
</html>
`;

describe("iconType", () => {
  it("knows PNG and ICO by their bytes, and nothing else", () => {
    expect(iconType(PNG)).toBe("png");
    expect(iconType(ICO)).toBe("ico");
    expect(iconType(SVG)).toBeUndefined();
    expect(iconType(Buffer.from("GIF89a"))).toBeUndefined();
    expect(iconType(Buffer.alloc(0))).toBeUndefined();
  });
});

describe("siteSchema", () => {
  const parse = (input: Record<string, unknown>) => siteSchema.safeParse({ id: 1, ...input });

  it("trims the title and caps its length", () => {
    expect(parse({ title: "  Invoices  " }).data?.title).toBe("Invoices");
    expect(parse({ title: "x".repeat(101) }).success).toBe(false);
  });

  it("takes a PNG or ICO icon, null to remove it, or none to keep it", () => {
    expect(parse({ title: "", icon: PNG.toString("base64") }).success).toBe(true);
    expect(parse({ title: "", icon: ICO.toString("base64") }).success).toBe(true);
    expect(parse({ title: "", icon: null }).data?.icon).toBeNull();
    expect(parse({ title: "" }).data?.icon).toBeUndefined();
  });

  it("refuses an SVG named .png, a file that is too big, and text that is not base64", () => {
    expect(parse({ title: "", icon: SVG.toString("base64") }).success).toBe(false);
    const big = Buffer.concat([PNG, Buffer.alloc(ICON_MAX_BYTES)]);
    expect(parse({ title: "", icon: big.toString("base64") }).success).toBe(false);
    expect(parse({ title: "", icon: "not base64!" }).success).toBe(false);
  });
});

describe("withSite", () => {
  it("escapes the title", () => {
    const html = withSite(HTML, `</title><script>alert("x")</script> & $1 'q'`, undefined);
    expect(html).toContain(
      "<title>&lt;/title&gt;&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; $1 &#39;q&#39;</title>"
    );
    expect(html).not.toContain("<script>");
  });

  it("adds a title when the page has none", () => {
    expect(withSite("<html><head></head></html>", "Mine", undefined)).toContain(
      "<title>Mine</title>"
    );
  });

  it("links the icon in place of any other, and takes only its own link away again", () => {
    const own = HTML.replace("</head>", '<link rel="icon" href="/vite.svg" />\n  </head>');

    const linked = withSite(own, "Notes", "png");
    expect(linked).toContain('<link rel="icon" type="image/png" href="/site-icon.png" />');
    expect(linked).not.toContain("vite.svg");
    expect(withSite(linked, "Notes", "ico").match(/rel="icon"/g)).toHaveLength(1);

    expect(withSite(linked, "Notes", undefined)).toBe(HTML);
    expect(withSite(own, "Notes", undefined)).toBe(own);
  });
});

describe("lookSchema", () => {
  const parse = (input: Record<string, unknown>) => lookSchema.safeParse({ id: 1, ...input });

  it("accepts a 6-digit hex color, null to clear, or undefined to keep", () => {
    expect(parse({ brandColor: "#2d6a4f" }).success).toBe(true);
    expect(parse({ brandColor: "  #AABBCC  " }).data?.brandColor).toBe("#AABBCC");
    expect(parse({ brandColor: null }).data?.brandColor).toBeNull();
    expect(parse({}).data?.brandColor).toBeUndefined();
  });

  it("rejects invalid color strings", () => {
    for (const bad of ["", "#fff", "2d6a4f", "red", "#gggggg", "#1234567"]) {
      expect(parse({ brandColor: bad }).success).toBe(false);
    }
  });

  it("accepts PNG, JPEG, and WebP logos, null to remove, or undefined to keep", () => {
    expect(parse({ logo: VALID_PNG.toString("base64") }).success).toBe(true);
    expect(parse({ logo: JPEG.toString("base64") }).success).toBe(true);
    expect(parse({ logo: WEBP.toString("base64") }).success).toBe(true);
    expect(parse({ logo: null }).data?.logo).toBeNull();
    expect(parse({}).data?.logo).toBeUndefined();
  });

  it("rejects SVG, ICO, oversized files, empty files, and invalid base64", () => {
    expect(parse({ logo: SVG.toString("base64") }).success).toBe(false);
    expect(parse({ logo: ICO.toString("base64") }).success).toBe(false);
    expect(parse({ logo: "" }).success).toBe(false);
    expect(parse({ logo: "not base64!" }).success).toBe(false);
    const big = Buffer.concat([VALID_PNG, Buffer.alloc(LOGO_MAX_BYTES)]);
    expect(parse({ logo: big.toString("base64") }).success).toBe(false);
  });
});

describe("validateAndStripLogo", () => {
  it("strips EXIF/text metadata from uploaded PNG and JPEG logos", () => {
    const pngWithText = pngWith(pngChunk("tEXt", Buffer.from("Author\0Secret")));
    const strippedPng = validateAndStripLogo(pngWithText.toString("base64"));
    expect(strippedPng.type).toBe("png");
    expect(strippedPng.bytes.includes(Buffer.from("Secret"))).toBe(false);

    const jpegWithExif = jpegWith(JPEG, jpegSegment(0xe1, exifPayload(1)));
    const strippedJpeg = validateAndStripLogo(jpegWithExif.toString("base64"));
    expect(strippedJpeg.type).toBe("jpeg");
    expect(strippedJpeg.bytes.includes(Buffer.from("SecretCam"))).toBe(false);

    const strippedWebp = validateAndStripLogo(WEBP.toString("base64"));
    expect(strippedWebp.type).toBe("webp");
  });

  it("rejects damaged PNG files and non-picture files", () => {
    // Valid PNG magic header, but truncated before IEND.
    expect(() => validateAndStripLogo(PNG.toString("base64"))).toThrow();
    expect(() => validateAndStripLogo(SVG.toString("base64"))).toThrow();
  });
});

describe("brand color helpers", () => {
  it("resolves primaryBrandColor and updates brandColors cleanly", () => {
    expect(primaryBrandColor([])).toBeNull();
    expect(primaryBrandColor(["not-a-color", "#2D6A4F"])).toBe("#2d6a4f");

    expect(updateBrandColors([], "#2D6A4F")).toEqual(["#2d6a4f"]);
    expect(updateBrandColors(["#112233", "#2d6a4f"], "#2D6A4F")).toEqual(["#2d6a4f", "#112233"]);
    expect(updateBrandColors(["#2d6a4f", "#112233"], null)).toEqual([]);
    expect(updateBrandColors(["#2d6a4f"], undefined)).toEqual(["#2d6a4f"]);
  });
});

describe("withBrand", () => {
  it("injects theme-color meta and brand CSS variable idempotently, and removes them cleanly when cleared", () => {
    const branded = withBrand(HTML, "#2D6A4F");
    expect(branded).toContain(
      '<meta name="theme-color" content="#2d6a4f" data-schmeide-brand="true" />'
    );
    expect(branded).toContain(
      '<style id="schmeide-brand">:root { --brand-color: #2d6a4f; }</style>'
    );

    // Idempotent when applied twice.
    expect(withBrand(branded, "#2d6a4f")).toBe(branded);

    // Updating replaces without duplicating tags.
    const updated = withBrand(branded, "#c0392b");
    expect(updated.match(/name="theme-color"/g)).toHaveLength(1);
    expect(updated.match(/id="schmeide-brand"/g)).toHaveLength(1);
    expect(updated).toContain('content="#c0392b"');
    expect(updated).toContain("--brand-color: #c0392b;");

    // Clearing restores the original HTML.
    expect(withBrand(updated, null)).toBe(HTML);
  });

  it("leaves the app's own theme-color meta untouched when no brand color is set", () => {
    const own = HTML.replace(
      "</head>",
      '  <meta name="theme-color" content="#ffffff" />\n  </head>'
    );
    expect(withBrand(own, null)).toBe(own);

    // Setting a brand color replaces the app's theme-color with one tag.
    const branded = withBrand(own, "#2d6a4f");
    expect(branded.match(/name="theme-color"/g)).toHaveLength(1);
    expect(branded).toContain('content="#2d6a4f"');
  });
});
