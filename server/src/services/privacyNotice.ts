import { readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { BuildSchemaTable } from "./schemaCheck.ts";
import { escapeHtml } from "./site.ts";

// The privacy notice page and the footer that links it, written into every app before deploy
// beside the page title and icon (`writeSite`), so the builder never writes them and a change
// cannot remove them. Filled from data only: what the business has not provided says so.
//
// ponytail: one fixed English text for every country, pending the lawyer's wording (#267). An app
// receives a privacy notice when its tier is `guardrails` (`forceNotice`, #263) or when its
// migrations create a table or usage log.

// Served as a static file, so it is public even on an invite-only app.
export const PRIVACY_FILE = "privacy.html";
// Table created by the template's first-party usage log (schmeide/template#100).
export const USAGE_LOG_TABLE = "usage_events";
const REPORT = "https://schmeide.app/report";

// Single copy source for the app privacy notice and its footer links.
export const PRIVACY_COPY = {
  title: "Privacy notice",
  notProvided: "The business has not provided this yet.",
  who: {
    heading: "Who keeps your details",
    body: (business: string) =>
      `This app belongs to ${business}. Schmeide hosts it on their behalf.`,
  },
  keeps: {
    heading: "What this app keeps",
  },
  where: {
    heading: "Where it is stored",
  },
  retention: {
    heading: "How long it is kept",
  },
  usage: {
    heading: "Usage this app counts",
    paragraphs: [
      "This app records when someone signs up, when they are active, and when they take the app's main actions. It counts these by person inside this app only. Outside this app, the business sees totals and trends only, never one person.",
      "There is no tracking across other sites, no advertising, and nothing is sent to another company.",
      "These usage records are kept for 13 months. To ask about them or have them removed, contact the business using the details below.",
    ],
  },
  contact: {
    heading: "Asking for your details or having them removed",
    prefix: "Contact the business: ",
  },
  report: "Report this app",
} as const;

export const NOT_PROVIDED = PRIVACY_COPY.notProvided;

export type PrivacyFacts = {
  readonly business: string;
  // The app's own address, for the report form; null before its first deploy.
  readonly appUrl: string | null;
  // What only the owner knows (#56) and where the platform stores data (#260); null until known.
  readonly contact: string | null;
  readonly retention: string | null;
  readonly region: string | null;
  // Whether the app keeps the first-party usage log (schmeide/template#100); detected from the
  // migration tables when omitted.
  readonly usageLog?: boolean;
  // Set for projects classified in the guardrails tier (#263), so they always get a privacy notice.
  readonly forceNotice?: boolean;
  // Pre-extracted schema tables recorded by the build schema check (#265); when given, writePrivacy
  // uses them instead of re-parsing workspace migrations.
  readonly recordedTables?: readonly BuildSchemaTable[];
};

const CREATE_TABLE = /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([\w.]+)"?/gi;

// The tables an app's migrations create, each once, in the order they were made.
export const tablesIn = (migrations: readonly string[]): readonly string[] => [
  ...new Set(migrations.flatMap((sql) => [...sql.matchAll(CREATE_TABLE)].map(([, name]) => name))),
];

export const hasUsageLog = (tables: readonly string[]): boolean =>
  tables.some((table) => table.split(".").at(-1)?.toLowerCase() === USAGE_LOG_TABLE);

export const reportUrl = (appUrl: string | null): string =>
  appUrl ? `${REPORT}?app=${encodeURIComponent(appUrl)}` : REPORT;

const given = (value: string | null): string =>
  value?.trim() ? escapeHtml(value.trim()) : NOT_PROVIDED;

export const privacyPage = (facts: PrivacyFacts & { readonly tables: readonly string[] }) => {
  const business = given(facts.business);
  const usageLog = facts.usageLog ?? hasUsageLog(facts.tables);
  const tablesSection =
    facts.tables.length > 0
      ? `      <h2>${PRIVACY_COPY.keeps.heading}</h2>
      <ul>
${facts.tables.map((table) => `        <li>${escapeHtml(table)}</li>`).join("\n")}
      </ul>\n`
      : "";
  const usageSection = usageLog
    ? `      <h2>${PRIVACY_COPY.usage.heading}</h2>
${PRIVACY_COPY.usage.paragraphs.map((paragraph) => `      <p>${paragraph}</p>`).join("\n")}\n`
    : "";
  // prettier-ignore: the app's own `make check` runs prettier, and this page is written for it.
  return `<!doctype html>
<!-- prettier-ignore -->
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${PRIVACY_COPY.title}</title>
    <style>body{font-family:system-ui,sans-serif;line-height:1.5;max-width:40rem;margin:0 auto;padding:1rem;overflow-wrap:anywhere}</style>
  </head>
  <body>
    <main>
      <h1>${PRIVACY_COPY.title}</h1>
      <h2>${PRIVACY_COPY.who.heading}</h2>
      <p>${PRIVACY_COPY.who.body(business)}</p>
${tablesSection}      <h2>${PRIVACY_COPY.where.heading}</h2>
      <p>${given(facts.region)}</p>
      <h2>${PRIVACY_COPY.retention.heading}</h2>
      <p>${given(facts.retention)}</p>
${usageSection}      <h2>${PRIVACY_COPY.contact.heading}</h2>
      <p>${PRIVACY_COPY.contact.prefix}${given(facts.contact)}</p>
      <p><a href="${escapeHtml(reportUrl(facts.appUrl))}">${PRIVACY_COPY.report}</a></p>
    </main>
  </body>
</html>
`;
};

const FOOTER = /[ \t]*<!-- schmeide:footer -->[\s\S]*?<!-- \/schmeide:footer -->\n?/g;

// Replaces the footer it added before, if any, so running it again changes nothing. The footer is
// on its own lines behind prettier-ignore, so the app's prettier check passes on it as written.
export const withFooter = (
  html: string,
  links: { readonly privacy: boolean; readonly report: string }
): string => {
  const privacy = links.privacy ? `<a href="/${PRIVACY_FILE}">${PRIVACY_COPY.title}</a> · ` : "";
  const footer = [
    "<!-- schmeide:footer -->",
    "<!-- prettier-ignore -->",
    `<footer style="text-align:center;font-size:0.875rem;padding:1rem">${privacy}<a href="${escapeHtml(links.report)}">${PRIVACY_COPY.report}</a></footer>`,
    "<!-- /schmeide:footer -->",
  ]
    .map((line) => `    ${line}\n`)
    .join("");
  return html.replace(FOOTER, "").replace(/[ \t]*<\/body>/i, () => `${footer}  </body>`);
};

// Writes frontend/public/privacy.html (or removes it when the app keeps no table or usage log) and
// the footer into frontend/index.html, which the caller has checked exists.
export const writePrivacy = async (workspace: string, facts: PrivacyFacts): Promise<void> => {
  const tables =
    facts.recordedTables !== undefined
      ? facts.recordedTables.map((table) => table.name)
      : await (async () => {
          const drizzle = join(workspace, "backend", "drizzle");
          const names = (await readdir(drizzle).catch(() => [])).filter((name) =>
            name.endsWith(".sql")
          );
          return tablesIn(
            await Promise.all(names.sort().map((name) => readFile(join(drizzle, name), "utf8")))
          );
        })();
  const usageLog = facts.usageLog ?? hasUsageLog(tables);
  const hasNotice = Boolean(facts.forceNotice) || tables.length > 0 || usageLog;
  const frontend = join(workspace, "frontend");
  const page = join(frontend, "public", PRIVACY_FILE);
  if (hasNotice) {
    await mkdir(join(frontend, "public"), { recursive: true });
    await writeFile(page, privacyPage({ ...facts, tables, usageLog }));
  } else await rm(page, { force: true });
  const index = join(frontend, "index.html");
  const html = await readFile(index, "utf8");
  await writeFile(index, withFooter(html, { privacy: hasNotice, report: reportUrl(facts.appUrl) }));
};
