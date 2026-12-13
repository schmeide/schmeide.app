import { describe, expect, it } from "vitest";
import {
  DEFAULT_FRAME_ANCESTORS,
  appHeaderProblems,
  parseFrameAncestors,
  withSecurityHeaders,
} from "../headers.ts";

describe("parseFrameAncestors", () => {
  it("defaults to https://schmeide.app when unset or blank", () => {
    expect(parseFrameAncestors(undefined)).toBe(DEFAULT_FRAME_ANCESTORS);
    expect(parseFrameAncestors("")).toBe(DEFAULT_FRAME_ANCESTORS);
    expect(parseFrameAncestors("   ")).toBe(DEFAULT_FRAME_ANCESTORS);
  });

  it("accepts one or more http(s) origins, normalizing case, whitespace, and duplicates", () => {
    expect(parseFrameAncestors("https://schmeide.app")).toBe("https://schmeide.app");
    expect(
      parseFrameAncestors("  https://SCHMEIDE.APP   http://localhost:5173 https://schmeide.app ")
    ).toBe("https://schmeide.app http://localhost:5173");
  });

  it("refuses wildcards, non-http(s) schemes, paths, and header-breaking characters", () => {
    for (const bad of [
      "*",
      "https://*.schmeide.app",
      "https://schmeide.app *",
      "https://schmeide.app/",
      "https://schmeide.app/path",
      "https://schmeide.app; default-src *",
      "https:",
      "'none'",
      "'self'",
      "javascript:alert(1)",
      "not-a-url",
    ]) {
      expect(() => parseFrameAncestors(bad)).toThrow(/SCHMEIDE_FRAME_ANCESTORS/);
    }
  });
});

describe("appHeaderProblems", () => {
  const headers = (entries: Readonly<Record<string, string>>) => new Headers(entries);

  it("accepts responses with the expected frame-ancestors and X-Robots-Tag noindex", () => {
    expect(
      appHeaderProblems(
        headers({
          "Content-Security-Policy": "frame-ancestors https://schmeide.app",
          "X-Robots-Tag": "noindex",
        })
      )
    ).toEqual([]);
  });

  it("accepts extra CSP directives, case variations, trailing semicolons, and noindex with nofollow", () => {
    expect(
      appHeaderProblems(
        headers({
          "Content-Security-Policy":
            "default-src 'self'; FRAME-ANCESTORS https://SCHMEIDE.APP; upgrade-insecure-requests",
          "X-Robots-Tag": "NOINDEX, nofollow",
        })
      )
    ).toEqual([]);
  });

  it("matches multiple configured frame ancestors in any order", () => {
    expect(
      appHeaderProblems(
        headers({
          "Content-Security-Policy": "frame-ancestors http://localhost:5173 https://schmeide.app",
          "X-Robots-Tag": "noindex",
        }),
        "https://schmeide.app http://localhost:5173"
      )
    ).toEqual([]);
  });

  it("reports missing Content-Security-Policy and missing X-Robots-Tag", () => {
    const problems = appHeaderProblems(headers({}));
    expect(problems).toEqual([
      expect.stringMatching(
        /missing Content-Security-Policy.*frame-ancestors https:\/\/schmeide\.app/
      ),
      expect.stringMatching(/missing X-Robots-Tag.*noindex/),
    ]);
  });

  it("rejects Content-Security-Policy without a frame-ancestors directive", () => {
    const problems = appHeaderProblems(
      headers({
        "Content-Security-Policy": "default-src 'self'",
        "X-Robots-Tag": "noindex",
      })
    );
    expect(problems).toEqual([expect.stringMatching(/missing frame-ancestors/)]);
  });

  it("rejects overly permissive, wrong, or conflicting frame-ancestors values", () => {
    for (const csp of [
      "frame-ancestors *",
      "frame-ancestors https://schmeide.app *",
      "frame-ancestors https://schmeide.app https://evil.example",
      "frame-ancestors 'none'",
      "frame-ancestors 'self'",
      "frame-ancestors https:",
      "frame-ancestors https://evil.example",
      "frame-ancestors https://schmeide.app, frame-ancestors 'none'",
      "frame-ancestors https://schmeide.app, frame-ancestors *",
    ]) {
      const problems = appHeaderProblems(
        headers({ "Content-Security-Policy": csp, "X-Robots-Tag": "noindex" })
      );
      expect([csp, problems]).toEqual([csp, [expect.stringMatching(/frame-ancestors/)]]);
    }
  });

  it("allows an additional CSP header that does not redefine frame-ancestors", () => {
    expect(
      appHeaderProblems(
        headers({
          "Content-Security-Policy": "default-src 'self', frame-ancestors https://schmeide.app",
          "X-Robots-Tag": "noindex",
        })
      )
    ).toEqual([]);
  });

  it("rejects X-Robots-Tag values that do not enforce unscoped noindex", () => {
    for (const robots of [
      "nofollow",
      "index",
      "all",
      "noindex, index",
      "noindex, all",
      "googlebot: noindex",
      "not-noindex",
    ]) {
      const problems = appHeaderProblems(
        headers({
          "Content-Security-Policy": "frame-ancestors https://schmeide.app",
          "X-Robots-Tag": robots,
        })
      );
      expect([robots, problems]).toEqual([
        robots,
        [expect.stringMatching(/X-Robots-Tag.*noindex/)],
      ]);
    }
  });
});

describe("withSecurityHeaders", () => {
  const TEMPLATE_NGINX_CONF = `server {
  listen 8080;
  root /usr/share/nginx/html;
  index index.html;

  resolver 127.0.0.11 valid=10s;
  set $backend \${API_UPSTREAM};

  location /api/ {
    proxy_pass $backend;
    proxy_set_header Host $host;
  }

  location / {
    try_files $uri $uri/ /index.html;
  }
}
`;

  it("injects frame-ancestors CSP and X-Robots-Tag into the template server block", () => {
    const result = withSecurityHeaders(TEMPLATE_NGINX_CONF);
    expect(result).toBe(`server {
  add_header Content-Security-Policy "frame-ancestors \${FRAME_ANCESTORS};" always;
  add_header X-Robots-Tag "noindex" always;
  listen 8080;
  root /usr/share/nginx/html;
  index index.html;

  resolver 127.0.0.11 valid=10s;
  set $backend \${API_UPSTREAM};

  location /api/ {
    proxy_pass $backend;
    proxy_set_header Host $host;
  }

  location / {
    try_files $uri $uri/ /index.html;
  }
}
`);
  });

  it("is idempotent when called repeatedly or when both headers are already present", () => {
    const once = withSecurityHeaders(TEMPLATE_NGINX_CONF);
    expect(withSecurityHeaders(once)).toBe(once);

    const alreadyConfigured = `server {
  listen 8080;
  add_header Content-Security-Policy "default-src 'self'; FRAME-ANCESTORS \${FRAME_ANCESTORS};" always;
  add_header x-robots-tag "noindex, nofollow" always;
}
`;
    expect(withSecurityHeaders(alreadyConfigured)).toBe(alreadyConfigured);
  });

  it("injects only whichever header is missing", () => {
    const onlyCsp = `server {
  listen 8080;
  add_header Content-Security-Policy "frame-ancestors \${FRAME_ANCESTORS};" always;
}
`;
    expect(withSecurityHeaders(onlyCsp)).toBe(`server {
  add_header X-Robots-Tag "noindex" always;
  listen 8080;
  add_header Content-Security-Policy "frame-ancestors \${FRAME_ANCESTORS};" always;
}
`);

    const onlyRobots = `server {
  listen 8080;
  add_header X-Robots-Tag "noindex" always;
}
`;
    expect(withSecurityHeaders(onlyRobots)).toBe(`server {
  add_header Content-Security-Policy "frame-ancestors \${FRAME_ANCESTORS};" always;
  listen 8080;
  add_header X-Robots-Tag "noindex" always;
}
`);
  });

  it("ignores commented-out headers and commented-out server blocks", () => {
    const commented = `# server {
#   add_header Content-Security-Policy "frame-ancestors \${FRAME_ANCESTORS};" always;
#   add_header X-Robots-Tag "noindex" always;
# }
server {
  listen 8080;
}
`;
    expect(withSecurityHeaders(commented)).toBe(`# server {
#   add_header Content-Security-Policy "frame-ancestors \${FRAME_ANCESTORS};" always;
#   add_header X-Robots-Tag "noindex" always;
# }
server {
  add_header Content-Security-Policy "frame-ancestors \${FRAME_ANCESTORS};" always;
  add_header X-Robots-Tag "noindex" always;
  listen 8080;
}
`);
  });

  it("returns input unchanged when there is no server block", () => {
    const placeholder = "template frontend/nginx.conf\n";
    expect(withSecurityHeaders(placeholder)).toBe(placeholder);
  });
});
