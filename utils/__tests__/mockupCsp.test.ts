import { describe, expect, it } from "vitest";
import { MOCKUP_CSP, withMockupCsp } from "../mockupCsp";

describe("withMockupCsp", () => {
  it("injects strict CSP meta tag inside <head>", () => {
    const out = withMockupCsp(
      "<!doctype html><html><head><title>Home</title></head><body>Hi</body></html>"
    );
    expect(out).toContain(
      `<head><meta http-equiv="Content-Security-Policy" content="${MOCKUP_CSP}" /><title>Home</title></head>`
    );
  });

  it("strips any pre-existing CSP meta tag before injecting the strict one", () => {
    const out = withMockupCsp(
      '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src *"></head><body>Hi</body></html>'
    );
    expect(out).not.toContain("default-src *");
    expect(out).toContain(`content="${MOCKUP_CSP}"`);
  });

  it("wraps bare HTML fragments with a head containing the strict CSP meta tag", () => {
    const out = withMockupCsp("<main><h1>Invoices</h1></main>");
    expect(out).toContain(`content="${MOCKUP_CSP}"`);
    expect(out).toContain("<main><h1>Invoices</h1></main>");
  });
});
