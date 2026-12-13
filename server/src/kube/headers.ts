// Response header policy for deployed tenant apps (#91, docs/stage2.md, "Previews and domains"):
// - Content-Security-Policy must restrict framing to the configured platform origin(s) only.
// - X-Robots-Tag must include an unscoped `noindex` directive on every response.
// Pure: parses configuration and checks fetched response headers without touching the network.

export const DEFAULT_FRAME_ANCESTORS = "https://schmeide.app";

const INVALID_ORIGIN_HINT =
  "use space-separated http(s) origins such as https://schmeide.app (no wildcards or paths)";

// Parses SCHMEIDE_FRAME_ANCESTORS into a normalized space-separated list of unique http(s) origins.
// Unset or blank defaults to https://schmeide.app.
export const parseFrameAncestors = (value: string | undefined): string => {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") return DEFAULT_FRAME_ANCESTORS;
  const seen = new Set<string>();
  const origins: string[] = [];
  for (const token of trimmed.split(/\s+/)) {
    if (token.includes("*") || token.includes(";") || token.includes(",")) {
      throw new Error(
        `SCHMEIDE_FRAME_ANCESTORS contains invalid origin "${token}"; ${INVALID_ORIGIN_HINT}.`
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(token);
    } catch {
      throw new Error(
        `SCHMEIDE_FRAME_ANCESTORS contains invalid origin "${token}"; ${INVALID_ORIGIN_HINT}.`
      );
    }
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.origin !== token.toLowerCase()
    ) {
      throw new Error(
        `SCHMEIDE_FRAME_ANCESTORS contains invalid origin "${token}"; ${INVALID_ORIGIN_HINT}.`
      );
    }
    if (!seen.has(parsed.origin)) {
      seen.add(parsed.origin);
      origins.push(parsed.origin);
    }
  }
  return origins.join(" ");
};

// Extracts the effective `frame-ancestors` source list from each comma-separated CSP policy.
// Per CSP Level 3, only the first `frame-ancestors` directive inside a single policy takes effect.
const frameAncestorsDirectives = (csp: string): readonly (readonly string[])[] => {
  const directives: (readonly string[])[] = [];
  for (const policy of csp.split(",")) {
    for (const raw of policy.split(";")) {
      const parts = raw.trim().split(/\s+/).filter(Boolean);
      if (parts.length === 0) continue;
      if (parts[0].toLowerCase() === "frame-ancestors") {
        directives.push(parts.slice(1).map((source) => source.toLowerCase()));
        break;
      }
    }
  }
  return directives;
};

const sameSourceSet = (actual: readonly string[], expected: ReadonlySet<string>): boolean => {
  if (actual.length === 0) return false;
  const seen = new Set(actual);
  if (seen.size !== expected.size) return false;
  for (const source of seen) {
    if (!expected.has(source)) return false;
  }
  return true;
};

const hasUnscopedNoindex = (robots: string): boolean => {
  const directives = robots
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  return (
    directives.includes("noindex") && !directives.includes("index") && !directives.includes("all")
  );
};

// Problems found in a deployed app's response headers; empty when framing and indexing are locked down.
export const appHeaderProblems = (
  headers: Pick<Headers, "get">,
  expectedFrameAncestors: string = DEFAULT_FRAME_ANCESTORS
): readonly string[] => {
  const expectedNormalized = parseFrameAncestors(expectedFrameAncestors);
  const expectedSet = new Set(expectedNormalized.split(" "));
  const problems: string[] = [];

  const csp = headers.get("content-security-policy")?.trim() ?? "";
  if (csp === "") {
    problems.push(
      `missing Content-Security-Policy header (expected frame-ancestors ${expectedNormalized})`
    );
  } else {
    const directives = frameAncestorsDirectives(csp);
    if (directives.length === 0) {
      problems.push(
        `Content-Security-Policy is missing frame-ancestors (expected ${expectedNormalized}; got "${csp}")`
      );
    } else if (!directives.every((sources) => sameSourceSet(sources, expectedSet))) {
      problems.push(
        `Content-Security-Policy frame-ancestors must be "${expectedNormalized}" (got "${csp}")`
      );
    }
  }

  const robots = headers.get("x-robots-tag")?.trim() ?? "";
  if (robots === "") {
    problems.push("missing X-Robots-Tag header (expected noindex)");
  } else if (!hasUnscopedNoindex(robots)) {
    problems.push(`X-Robots-Tag must include noindex (got "${robots}")`);
  }

  return problems;
};

const SECURITY_HEADERS = {
  frameAncestors:
    'add_header Content-Security-Policy "frame-ancestors ${FRAME_ANCESTORS};" always;',
  robotsTag: 'add_header X-Robots-Tag "noindex" always;',
} as const;

// Injects frame-ancestors CSP and X-Robots-Tag noindex into frontend/nginx.conf's server block
// when the template does not already define them (#91). Idempotent if either is already present.
export const withSecurityHeaders = (nginxConf: string): string => {
  const active = nginxConf.replace(/^\s*#.*$/gm, "");
  const missing: string[] = [];
  if (!/\bframe-ancestors\b/i.test(active)) missing.push(SECURITY_HEADERS.frameAncestors);
  if (!/\bx-robots-tag\b/i.test(active)) missing.push(SECURITY_HEADERS.robotsTag);
  if (missing.length === 0) return nginxConf;
  return nginxConf.replace(
    /^([ \t]*)(server\s*\{)[ \t]*(\r?\n)?/gm,
    (_match, indent: string, open: string, eol: string | undefined) => {
      const nl = eol ?? "\n";
      const block = missing.map((line) => `${indent}  ${line}`).join(nl);
      return `${indent}${open}${nl}${block}${nl}`;
    }
  );
};
