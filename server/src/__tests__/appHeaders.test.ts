import { afterAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.ts";
import type { AppContext } from "../router.ts";

const app = buildApp({} as unknown as AppContext);
afterAll(() => app.close());

describe("platform API framing headers", () => {
  it("refuses to be framed on every API response", async () => {
    for (const url of ["/healthz", "/plans", "/not-a-route"]) {
      const response = await app.inject({ method: "GET", url });
      expect([url, response.headers["x-frame-options"]]).toEqual([url, "DENY"]);
      expect([url, response.headers["content-security-policy"]]).toEqual([
        url,
        "frame-ancestors 'none'",
      ]);
    }
  });
});
