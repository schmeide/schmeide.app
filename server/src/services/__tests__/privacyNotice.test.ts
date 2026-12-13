import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, resolveConfig } from "prettier";
import { describe, expect, it } from "vitest";
import {
  NOT_PROVIDED,
  PRIVACY_COPY,
  PRIVACY_FILE,
  USAGE_LOG_TABLE,
  hasUsageLog,
  privacyPage,
  reportUrl,
  tablesIn,
  withFooter,
  writePrivacy,
} from "../privacyNotice.ts";

const INDEX = `<!doctype html>
<html lang="en">
  <head><title>Notes</title></head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

// frontend/index.html as the template has it, formatted by its prettier.
const TEMPLATE_INDEX = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Notes</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`;

// What the app's own \`make check\` asks of a file. The template's .prettierrc is this repo's.
const prettierPasses = async (html: string): Promise<boolean> =>
  check(html, { ...(await resolveConfig(import.meta.filename)), parser: "html" });

const facts = {
  business: "Bäckerei Ode",
  appUrl: "https://notes-abc123.apps.example",
  contact: null,
  retention: null,
  region: null,
};

const app = async (migrations: Readonly<Record<string, string>>) => {
  const dir = await mkdtemp(join(tmpdir(), "schmeide-privacy-"));
  await mkdir(join(dir, "frontend"), { recursive: true });
  await mkdir(join(dir, "backend", "drizzle"), { recursive: true });
  await writeFile(join(dir, "frontend", "index.html"), INDEX);
  for (const [name, sql] of Object.entries(migrations)) {
    await writeFile(join(dir, "backend", "drizzle", name), sql);
  }
  return dir;
};

const NOTES = `CREATE TABLE "notes" (\n\t"id" serial PRIMARY KEY NOT NULL\n);`;
const CUSTOMERS = `CREATE TABLE IF NOT EXISTS "customers" ("id" serial);\nCREATE TABLE orders (id serial);`;
const USAGE_EVENTS = `CREATE TABLE "${USAGE_LOG_TABLE}" (\n\t"id" serial PRIMARY KEY NOT NULL\n);`;

describe("tablesIn", () => {
  it("names every table the migrations create, once, in order", () => {
    expect(tablesIn([NOTES, CUSTOMERS, NOTES])).toEqual(["notes", "customers", "orders"]);
    expect(tablesIn(["ALTER TABLE notes ADD COLUMN x int;"])).toEqual([]);
  });
});

describe("hasUsageLog", () => {
  it("recognizes the usage log table with or without a schema prefix", () => {
    expect(hasUsageLog(["notes", USAGE_LOG_TABLE])).toBe(true);
    expect(hasUsageLog([`public.${USAGE_LOG_TABLE}`])).toBe(true);
    expect(hasUsageLog([USAGE_LOG_TABLE.toUpperCase()])).toBe(true);
    expect(hasUsageLog(["notes", "customers", `my_${USAGE_LOG_TABLE}`])).toBe(false);
    expect(hasUsageLog([])).toBe(false);
  });
});

describe("privacyPage", () => {
  it("lists the tables and says what the business has not provided, never inventing it", () => {
    const page = privacyPage({ ...facts, tables: ["notes", "customers"] });
    expect(page).toContain("<li>notes</li>");
    expect(page).toContain("<li>customers</li>");
    expect(page).toContain("Bäckerei Ode");
    expect(page).toContain("Schmeide");
    expect(page.split(NOT_PROVIDED).length - 1).toBe(3);
  });

  it("is left as written by the app's prettier", async () => {
    const tables = ["notes", "a_table_with_a_name_long_enough_to_wrap_".repeat(3)];
    expect(await prettierPasses(privacyPage({ ...facts, business: "B".repeat(150), tables }))).toBe(
      true
    );
    expect(
      await prettierPasses(
        privacyPage({ ...facts, business: "B".repeat(150), tables, usageLog: true })
      )
    ).toBe(true);
  });

  it("omits the usage section when the app does not keep the usage log", () => {
    const page = privacyPage({ ...facts, tables: ["notes", "customers"] });
    expect(page).not.toContain(PRIVACY_COPY.usage.heading);
    for (const paragraph of PRIVACY_COPY.usage.paragraphs) {
      expect(page).not.toContain(paragraph);
    }
    expect(page).not.toContain("13 months");

    const suppressed = privacyPage({
      ...facts,
      tables: ["notes", USAGE_LOG_TABLE],
      usageLog: false,
    });
    expect(suppressed).not.toContain(PRIVACY_COPY.usage.heading);
  });

  it("includes the usage section from the same copy source when the app keeps the usage log", () => {
    for (const page of [
      privacyPage({ ...facts, tables: ["notes", USAGE_LOG_TABLE] }),
      privacyPage({ ...facts, tables: ["notes"], usageLog: true }),
    ]) {
      expect(page).toContain(`<h1>${PRIVACY_COPY.title}</h1>`);
      expect(page).toContain(`<h2>${PRIVACY_COPY.who.heading}</h2>`);
      expect(page).toContain(`<h2>${PRIVACY_COPY.keeps.heading}</h2>`);
      expect(page).toContain(`<h2>${PRIVACY_COPY.where.heading}</h2>`);
      expect(page).toContain(`<h2>${PRIVACY_COPY.retention.heading}</h2>`);
      expect(page).toContain(`<h2>${PRIVACY_COPY.usage.heading}</h2>`);
      expect(page).toContain(`<h2>${PRIVACY_COPY.contact.heading}</h2>`);
      expect(page).toContain(PRIVACY_COPY.report);
      expect(NOT_PROVIDED).toBe(PRIVACY_COPY.notProvided);

      for (const paragraph of PRIVACY_COPY.usage.paragraphs) {
        expect(page).toContain(`<p>${paragraph}</p>`);
      }

      // Guard the required disclosures so a copy edit cannot silently drop one.
      expect(page).toMatch(/signs up/i);
      expect(page).toMatch(/active/i);
      expect(page).toMatch(/main actions/i);
      expect(page).toMatch(/by person/i);
      expect(page).toMatch(/inside this app only/i);
      expect(page).toMatch(/totals and trends only/i);
      expect(page).toMatch(/never one person/i);
      expect(page).toMatch(/no tracking across other sites/i);
      expect(page).toMatch(/no advertising/i);
      expect(page).toMatch(/nothing is sent to another company/i);
      expect(page).toContain("13 months");
      expect(page).toMatch(/contact the business/i);
    }
  });

  it("omits the tables list when only the usage log is enabled with no tables", async () => {
    const page = privacyPage({ ...facts, tables: [], usageLog: true });
    expect(page).toContain(`<h2>${PRIVACY_COPY.usage.heading}</h2>`);
    expect(page).not.toContain(`<h2>${PRIVACY_COPY.keeps.heading}</h2>`);
    expect(page).not.toContain("<ul>");
    expect(await prettierPasses(page)).toBe(true);
  });

  it("shows what the business provided, escaped", () => {
    const page = privacyPage({
      ...facts,
      business: "A & <B>",
      contact: "privacy@ode.example",
      retention: "Two years",
      region: "Germany",
      tables: ["notes"],
    });
    expect(page).toContain("A &amp; &lt;B&gt;");
    expect(page).toContain("privacy@ode.example");
    expect(page).toContain("Two years");
    expect(page).toContain("Germany");
    expect(page).not.toContain(NOT_PROVIDED);
  });
});

describe("withFooter", () => {
  it("adds the links once, however often it runs", () => {
    const once = withFooter(INDEX, { privacy: true, report: reportUrl(facts.appUrl) });
    expect(withFooter(once, { privacy: true, report: reportUrl(facts.appUrl) })).toBe(once);
    expect(once).toContain(`href="/${PRIVACY_FILE}"`);
    expect(once).toContain(
      `href="https://schmeide.app/report?app=https%3A%2F%2Fnotes-abc123.apps.example"`
    );
  });

  it("leaves the template's index.html as prettier wants it, so the app's checks still pass", async () => {
    expect(await prettierPasses(TEMPLATE_INDEX)).toBe(true);
    const long = reportUrl(`https://${"a".repeat(80)}.apps.example`);
    for (const links of [
      { privacy: true, report: long },
      { privacy: false, report: reportUrl(null) },
    ]) {
      expect(await prettierPasses(withFooter(TEMPLATE_INDEX, links))).toBe(true);
    }
  });

  it("replaces a footer written the old way, on one line, with no second footer", () => {
    const old = TEMPLATE_INDEX.replace(
      "  </body>",
      `      <!-- schmeide:footer --><footer style="text-align:center"><a href="https://schmeide.app/report">Report this app</a></footer><!-- /schmeide:footer -->\n  </body>`
    );
    const html = withFooter(old, { privacy: true, report: reportUrl(facts.appUrl) });
    expect(html.split("<footer").length - 1).toBe(1);
    expect(html).toBe(
      withFooter(TEMPLATE_INDEX, { privacy: true, report: reportUrl(facts.appUrl) })
    );
  });

  it("drops the privacy link when the app keeps nothing", () => {
    const footer = withFooter(INDEX, { privacy: false, report: reportUrl(null) });
    expect(footer).not.toContain(PRIVACY_FILE);
    expect(footer).toContain(`href="https://schmeide.app/report"`);
  });
});

describe("writePrivacy", () => {
  it("writes the page and the link, and puts them back after a change deletes them", async () => {
    const dir = await app({ "0000_notes.sql": NOTES, "0001_customers.sql": CUSTOMERS });
    try {
      await writePrivacy(dir, facts);
      const page = join(dir, "frontend", "public", PRIVACY_FILE);
      expect(await readFile(page, "utf8")).toContain("<li>orders</li>");
      expect(await readFile(join(dir, "frontend", "index.html"), "utf8")).toContain(PRIVACY_FILE);

      await rm(page);
      await writeFile(join(dir, "frontend", "index.html"), INDEX);
      await writePrivacy(dir, facts);
      expect(await readFile(page, "utf8")).toContain("<li>notes</li>");
      expect(await readFile(join(dir, "frontend", "index.html"), "utf8")).toContain(PRIVACY_FILE);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("gives an app without tables only the report link, unless forceNotice is set for guardrails", async () => {
    const dir = await app({});
    try {
      await writePrivacy(dir, facts);
      const html = await readFile(join(dir, "frontend", "index.html"), "utf8");
      expect(html).toContain("schmeide.app/report");
      expect(html).not.toContain(PRIVACY_FILE);
      await expect(readFile(join(dir, "frontend", "public", PRIVACY_FILE))).rejects.toThrow();

      await writePrivacy(dir, { ...facts, forceNotice: true });
      const withNoticeHtml = await readFile(join(dir, "frontend", "index.html"), "utf8");
      expect(withNoticeHtml).toContain(PRIVACY_FILE);
      const page = await readFile(join(dir, "frontend", "public", PRIVACY_FILE), "utf8");
      expect(page).toContain(`<h1>${PRIVACY_COPY.title}</h1>`);
      expect(await prettierPasses(page)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("writes the usage section only for apps with the usage log", async () => {
    const withLog = await app({ "0000_notes.sql": NOTES, "0001_usage.sql": USAGE_EVENTS });
    const withoutLog = await app({ "0000_notes.sql": NOTES });
    const logOnly = await app({ "0000_usage.sql": USAGE_EVENTS });
    try {
      await writePrivacy(withLog, facts);
      await writePrivacy(withoutLog, facts);
      await writePrivacy(logOnly, facts);

      const withLogPage = await readFile(join(withLog, "frontend", "public", PRIVACY_FILE), "utf8");
      expect(withLogPage).toContain(`<h2>${PRIVACY_COPY.usage.heading}</h2>`);
      expect(withLogPage).toContain("13 months");
      expect(await prettierPasses(withLogPage)).toBe(true);

      const withoutLogPage = await readFile(
        join(withoutLog, "frontend", "public", PRIVACY_FILE),
        "utf8"
      );
      expect(withoutLogPage).not.toContain(PRIVACY_COPY.usage.heading);
      expect(withoutLogPage).not.toContain("13 months");

      const logOnlyPage = await readFile(join(logOnly, "frontend", "public", PRIVACY_FILE), "utf8");
      expect(logOnlyPage).toContain(`<h2>${PRIVACY_COPY.usage.heading}</h2>`);
      expect(await readFile(join(logOnly, "frontend", "index.html"), "utf8")).toContain(
        PRIVACY_FILE
      );
    } finally {
      await rm(withLog, { recursive: true, force: true });
      await rm(withoutLog, { recursive: true, force: true });
      await rm(logOnly, { recursive: true, force: true });
    }
  });

  it("uses pre-extracted recordedTables when provided instead of re-parsing migrations", async () => {
    const dir = await app({});
    try {
      await writePrivacy(dir, {
        ...facts,
        recordedTables: [
          { name: "clients", columns: [{ name: "id", dataType: "serial" }] },
          { name: USAGE_LOG_TABLE, columns: [{ name: "id", dataType: "serial" }] },
        ],
      });
      const page = await readFile(join(dir, "frontend", "public", PRIVACY_FILE), "utf8");
      expect(page).toContain("<li>clients</li>");
      expect(page).toContain(`<h2>${PRIVACY_COPY.usage.heading}</h2>`);
      expect(await readFile(join(dir, "frontend", "index.html"), "utf8")).toContain(PRIVACY_FILE);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
