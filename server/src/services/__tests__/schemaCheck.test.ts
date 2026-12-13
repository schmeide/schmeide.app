import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHECKING_SCHEMA,
  SCHEMA_OK,
  extractWorkspaceSchema,
  parseMigrationSchemas,
  schemaNotOk,
  schemaReport,
  schemaTierProblems,
  tierPromptRules,
} from "../schemaCheck.ts";

const tempDirs: string[] = [];

const makeWorkspace = async (files: Readonly<Record<string, string>>): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "schmeide-schema-check-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(dir, relPath);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  return dir;
};

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("parseMigrationSchemas", () => {
  it("parses CREATE TABLE and ALTER TABLE ADD COLUMN across migrations, ignoring comments and constraints", () => {
    const m1 = `
      -- CREATE TABLE "ignored_comment_table" ("ssn" text);
      /*
        CREATE TABLE "ignored_block_table" ("medical_notes" text);
      */
      CREATE TABLE IF NOT EXISTS "public"."items" (
        "id" serial PRIMARY KEY NOT NULL,
        "sku" varchar(64) NOT NULL UNIQUE,
        "unit_price" numeric(10, 2) DEFAULT 0.00 NOT NULL,
        "note" text DEFAULT '-- not a comment',
        "created_at" timestamp with time zone DEFAULT now() NOT NULL,
        CONSTRAINT "items_sku_check" CHECK (length(sku) > 0),
        PRIMARY KEY ("id")
      );
      --> statement-breakpoint
      CREATE TABLE categories (
        id serial PRIMARY KEY,
        name text NOT NULL
      );
    `;
    const m2 = `
      ALTER TABLE "items" ADD COLUMN "category_id" integer REFERENCES "categories"("id");
      ALTER TABLE "public"."items" ADD IF NOT EXISTS "active" boolean DEFAULT true NOT NULL,
        ADD CONSTRAINT "items_cat_fk" FOREIGN KEY ("category_id") REFERENCES "categories"("id");
      ALTER TABLE categories ADD "sort_order" integer DEFAULT 0;
    `;

    expect(parseMigrationSchemas([m1, m2])).toEqual([
      {
        name: "categories",
        columns: [
          { name: "id", dataType: "serial" },
          { name: "name", dataType: "text" },
          { name: "sort_order", dataType: "integer" },
        ],
      },
      {
        name: "public.items",
        columns: [
          { name: "active", dataType: "boolean" },
          { name: "category_id", dataType: "integer" },
          { name: "created_at", dataType: "timestamp with time zone" },
          { name: "id", dataType: "serial" },
          { name: "note", dataType: "text" },
          { name: "sku", dataType: "varchar(64)" },
          { name: "unit_price", dataType: "numeric(10, 2)" },
        ],
      },
    ]);
  });

  it("handles DROP COLUMN, RENAME COLUMN, and DROP TABLE from later corrective migrations", () => {
    const m1 = `
      CREATE TABLE "clients" (
        "id" serial PRIMARY KEY,
        "medical_notes" text,
        "old_name" text
      );
      CREATE TABLE "scratch" ("id" serial);
    `;
    const m2 = `
      ALTER TABLE "clients" DROP COLUMN IF EXISTS "medical_notes";
      ALTER TABLE "clients" RENAME COLUMN "old_name" TO "display_label";
      DROP TABLE IF EXISTS "scratch";
    `;

    expect(parseMigrationSchemas([m1, m2])).toEqual([
      {
        name: "clients",
        columns: [
          { name: "display_label", dataType: "text" },
          { name: "id", dataType: "serial" },
        ],
      },
    ]);
  });
});

describe("extractWorkspaceSchema", () => {
  it("returns [] cleanly when a workspace has no SQL migrations (e.g. fake e2e)", async () => {
    const dir = await makeWorkspace({ "README.md": "# empty\n" });
    expect(await extractWorkspaceSchema(dir)).toEqual([]);
  });

  it("reads migrations in sorted filename order from backend/drizzle and other standard directories", async () => {
    const dir = await makeWorkspace({
      "backend/drizzle/0000_init.sql": `CREATE TABLE "orders" ("id" serial PRIMARY KEY);`,
      "backend/drizzle/0001_add_card.sql": `ALTER TABLE "orders" ADD COLUMN "card_number" varchar(32);`,
    });

    expect(await extractWorkspaceSchema(dir)).toEqual([
      {
        name: "orders",
        columns: [
          { name: "card_number", dataType: "varchar(32)" },
          { name: "id", dataType: "serial" },
        ],
      },
    ]);
  });

  it("also finds migrations under server/drizzle, migrations, or db/migrations", async () => {
    const dir = await makeWorkspace({
      "migrations/0001_init.sql": `CREATE TABLE "products" ("id" serial, "sku" text);`,
    });

    expect(await extractWorkspaceSchema(dir)).toEqual([
      {
        name: "products",
        columns: [
          { name: "id", dataType: "serial" },
          { name: "sku", dataType: "text" },
        ],
      },
    ]);
  });
});

describe("schemaTierProblems", () => {
  it("fails cant_build columns on both build and guardrails projects and names table.column", () => {
    const tables = [
      {
        name: "clients",
        columns: [
          { name: "id", dataType: "serial" },
          { name: "medical_notes", dataType: "text" },
          { name: "diagnosis", dataType: "text" },
          { name: "ssn", dataType: "varchar(16)" },
          { name: "passport_number", dataType: "varchar(32)" },
          { name: "card_number", dataType: "varchar(32)" },
        ],
      },
    ] as const;

    for (const allowedTier of ["build", "guardrails"] as const) {
      const problems = schemaTierProblems({ tables, allowedTier });
      expect(problems.length).toBeGreaterThanOrEqual(5);
      const joined = problems.join("\n");
      expect(joined).toContain("clients.medical_notes");
      expect(joined).toContain("clients.diagnosis");
      expect(joined).toContain("clients.ssn");
      expect(joined).toContain("clients.passport_number");
      expect(joined).toContain("clients.card_number");
    }
  });

  it("fails guardrails personal-data columns on a build-tier project", () => {
    const tables = [
      {
        name: "customers",
        columns: [
          { name: "id", dataType: "serial" },
          { name: "customer_email", dataType: "text" },
          { name: "date_of_birth", dataType: "date" },
          { name: "phone_number", dataType: "text" },
        ],
      },
    ] as const;

    const problems = schemaTierProblems({
      tables,
      allowedTier: "build",
      specKeeps: ["Product SKUs and stock counts"],
    });
    expect(problems.length).toBeGreaterThanOrEqual(3);
    const joined = problems.join("\n");
    expect(joined).toContain("customers.customer_email");
    expect(joined).toContain("customers.date_of_birth");
    expect(joined).toContain("customers.phone_number");
  });

  it("passes guardrails personal-data columns when allowedTier is guardrails", () => {
    const tables = [
      {
        name: "clients",
        columns: [
          { name: "id", dataType: "serial" },
          { name: "email", dataType: "text" },
          { name: "phone_number", dataType: "text" },
          { name: "date_of_birth", dataType: "date" },
        ],
      },
    ] as const;

    expect(
      schemaTierProblems({
        tables,
        allowedTier: "guardrails",
        specKeeps: ["Client email addresses, phone numbers, and dates of birth"],
      })
    ).toEqual([]);
  });

  it("catches compound clinical drift across columns on a guardrails project", () => {
    const tables = [
      {
        name: "appointments",
        columns: [
          { name: "id", dataType: "serial" },
          { name: "notes", dataType: "text" },
          { name: "treatment_given", dataType: "text" },
        ],
      },
    ] as const;

    const problems = schemaTierProblems({ tables, allowedTier: "guardrails" });
    expect(problems.length).toBeGreaterThanOrEqual(1);
    expect(problems.join("\n")).toContain("appointments.treatment_given");
  });

  it("passes safe build-tier columns, loyalty card numbers, and empty schemas", () => {
    expect(
      schemaTierProblems({
        tables: [
          {
            name: "items",
            columns: [
              { name: "id", dataType: "serial" },
              { name: "sku", dataType: "varchar(64)" },
              { name: "unit_price", dataType: "integer" },
            ],
          },
          {
            name: "loyalty_cards",
            columns: [
              { name: "id", dataType: "serial" },
              { name: "card_number", dataType: "varchar(32)" },
            ],
          },
        ],
        allowedTier: "build",
      })
    ).toEqual([]);

    expect(schemaTierProblems({ tables: [], allowedTier: "build" })).toEqual([]);
    expect(schemaTierProblems({ tables: [], allowedTier: "guardrails" })).toEqual([]);
  });

  it("formats check status messages and reports cleanly", () => {
    expect(CHECKING_SCHEMA).toBeTruthy();
    expect(SCHEMA_OK).toBeTruthy();
    expect(schemaNotOk(1)).toContain("1 problem");
    expect(schemaNotOk(2)).toContain("2 problems");
    expect(schemaReport(["clients.ssn is not allowed"])).toContain("- clients.ssn is not allowed");
  });
});

describe("tierPromptRules", () => {
  it("names the project tier, forbidden categories, and instructs the builder to stop rather than work around rules", () => {
    const buildRules = tierPromptRules("build");
    expect(buildRules).toContain("build");
    expect(buildRules).toMatch(/clinical|medical/i);
    expect(buildRules).toMatch(/payment card/i);
    expect(buildRules).toMatch(/government id|ssn|passport/i);
    expect(buildRules).toMatch(/email|phone|address|dates? of birth/i);
    expect(buildRules).toMatch(/stop/i);

    const guardrailsRules = tierPromptRules("guardrails");
    expect(guardrailsRules).toContain("guardrails");
    expect(guardrailsRules).toMatch(/clinical|medical/i);
    expect(guardrailsRules).toMatch(/payment card/i);
    expect(guardrailsRules).toMatch(/government id|ssn|passport/i);
    expect(guardrailsRules).not.toMatch(/Do NOT add unrequested personal details/i);
  });
});
