import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import { appDataAccessLog, projects, users } from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import { connectAppDbByUrl } from "../services/appData.ts";
import {
  NO_PRODUCTION_COPY_MESSAGE,
  PERSON_BLANK_MARKER,
  type PersonDeleteResult,
  type PersonExportResult,
  type PersonSearchResult,
} from "../services/personData.ts";
import { createProject } from "../services/projects.ts";
import { aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const databaseUrl = process.env.DATABASE_URL ?? "";
const db = createDb(databaseUrl);
afterAll(() => db.$client.end());

const projectSchemas = new Map<number, string>();
const createdSchemas: string[] = [];

const runAdminSql = async (sqlText: string): Promise<void> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(sqlText);
  } finally {
    await client.end();
  }
};

const querySchema = async <T extends Record<string, unknown>>(
  sqlText: string
): Promise<readonly T[]> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const res = await client.query(sqlText);
    return res.rows as readonly T[];
  } finally {
    await client.end();
  }
};

const createIsolatedPersonSchema = async (projectId: number): Promise<string> => {
  const schema = `person_data_test_${projectId}_${randomUUID().replaceAll("-", "").slice(0, 10)}`;
  createdSchemas.push(schema);
  projectSchemas.set(projectId, schema);
  await runAdminSql(`
    CREATE SCHEMA "${schema}";

    CREATE TABLE "${schema}"."clients" (
      id serial PRIMARY KEY,
      name text NOT NULL,
      email text NOT NULL,
      phone text,
      notes text
    );

    CREATE TABLE "${schema}"."invoices" (
      id serial PRIMARY KEY,
      invoice_number text NOT NULL,
      customer_name text NOT NULL,
      customer_email text,
      total numeric(10, 2) NOT NULL,
      due_date date NOT NULL
    );

    CREATE TABLE "${schema}"."settings" (
      id serial PRIMARY KEY,
      setting_key text NOT NULL,
      value text NOT NULL
    );

    INSERT INTO "${schema}"."clients" (name, email, phone, notes)
    VALUES
      ('Alice Baker', 'alice@example.com', '555-0101', 'Regular sourdough order'),
      ('Bob Miller', 'bob@example.com', '555-0202', 'Weekend delivery');

    INSERT INTO "${schema}"."invoices" (invoice_number, customer_name, customer_email, total, due_date)
    VALUES
      ('INV-1001', 'Alice Baker', 'alice@example.com', 145.50, '2026-04-10'),
      ('INV-1002', 'Bob Miller', 'bob@example.com', 88.00, '2026-04-12');

    INSERT INTO "${schema}"."settings" (setting_key, value)
    VALUES ('currency', 'USD');
  `);
  return schema;
};

afterAll(async () => {
  for (const schema of createdSchemas) {
    await runAdminSql(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
  }
});

const takeAppDbCopy = vi.fn(async () => undefined);

const deps: AppContext = {
  db,
  workflows: { start: vi.fn(async () => ({}) as never), getHandle: vi.fn() as never },
  taskQueue: "test",
  interviewer: vi.fn(),
  siteFetcher: vi.fn(),
  websiteReader: vi.fn(),
  files: {
    put: vi.fn(),
    get: vi.fn(),
    remove: vi.fn(),
    removeProject: vi.fn(),
  },
  reader: vi.fn(),
  resources: {} as never,
  auth: testAuth(db),
  providers: [],
  appDbConnector: async (project) => {
    const schema = projectSchemas.get(project.id);
    if (!schema) return null;
    return connectAppDbByUrl(databaseUrl, schema);
  },
  takeAppDbCopy,
};

const app = buildApp(deps);
afterAll(() => app.close());

beforeEach(() => {
  takeAppDbCopy.mockClear();
});

const userIdOf = async (email: string): Promise<string> => {
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  return row.id;
};

describe("per-person search, export, delete/blank, and audit (#268)", () => {
  it("refuses draft and staging-only apps because only production copies may be touched", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada" });
    const draft = await createProject(db, { name: "Draft bakery", tenantId: owner.tenantId });
    const stagingOnly = await createProject(db, {
      name: "Staging bakery",
      tenantId: owner.tenantId,
    });
    await db
      .update(projects)
      .set({
        status: "building",
        stagingUrl: "https://staging.apps.test",
        stagingCommit: "b".repeat(40),
        productionCommit: null,
        previewUrl: null,
      })
      .where(eq(projects.id, stagingOnly.id));

    for (const project of [draft, stagingOnly]) {
      const searchRes = await callApi(
        app,
        "projects.searchPersonData",
        { id: project.id, query: "alice@example.com" },
        owner.cookie
      );
      expect(searchRes.code).toBe("BAD_REQUEST");
      expect(searchRes.message).toBe(NO_PRODUCTION_COPY_MESSAGE);

      const exportRes = await callApi(
        app,
        "projects.exportPersonData",
        { id: project.id, query: "alice@example.com" },
        owner.cookie
      );
      expect(exportRes.code).toBe("BAD_REQUEST");
      expect(exportRes.message).toBe(NO_PRODUCTION_COPY_MESSAGE);

      const deleteRes = await callApi(
        app,
        "projects.deletePersonData",
        {
          id: project.id,
          selections: [{ tableName: "clients", keys: ["1"], action: "delete" }],
        },
        owner.cookie
      );
      expect(deleteRes.code).toBe("BAD_REQUEST");
      expect(deleteRes.message).toBe(NO_PRODUCTION_COPY_MESSAGE);
    }
    expect(takeAppDbCopy).not.toHaveBeenCalled();
  });

  it("finds, exports, and deletes/blanks Alice while leaving Bob untouched, auditing with zero PII, and enforcing tenant isolation", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada Lovelace" });
    const ownerId = await userIdOf(owner.email);
    const outsider = await aSignedInPerson(app, deps, { name: "Mallory" });
    const project = await createProject(db, { name: "Sunrise Bakery", tenantId: owner.tenantId });

    await db
      .update(projects)
      .set({
        status: "live",
        productionCommit: "a".repeat(40),
        previewUrl: "https://sunrise-bakery.apps.test",
        specSections: {
          whoUsesIt: [],
          whatItDoes: [],
          screens: [],
          whatItKeeps: [
            { text: "Clients — contact info and order notes", planItemId: null },
            { text: "Invoices — totals and due dates", planItemId: null },
          ],
          later: [],
        },
      })
      .where(eq(projects.id, project.id));

    const schema = await createIsolatedPersonSchema(project.id);

    // 1. Cross-tenant isolation: outsider receives NOT_FOUND for search, export, and delete.
    expect(
      (
        await callApi(
          app,
          "projects.searchPersonData",
          { id: project.id, query: "alice@example.com" },
          outsider.cookie
        )
      ).code
    ).toBe("NOT_FOUND");
    expect(
      (
        await callApi(
          app,
          "projects.exportPersonData",
          { id: project.id, query: "alice@example.com" },
          outsider.cookie
        )
      ).code
    ).toBe("NOT_FOUND");
    expect(
      (
        await callApi(
          app,
          "projects.deletePersonData",
          {
            id: project.id,
            selections: [{ tableName: "clients", keys: ["1"], action: "delete" }],
          },
          outsider.cookie
        )
      ).code
    ).toBe("NOT_FOUND");
    expect(takeAppDbCopy).not.toHaveBeenCalled();

    // 2. Search for Alice: returns Alice in clients (delete default) and invoices (must-keep default),
    // excludes Bob, and explicitly reports settings in unsearchableTables.
    const searchRes = await callApi(
      app,
      "projects.searchPersonData",
      { id: project.id, query: "alice@example.com", kind: "email" },
      owner.cookie
    );
    expect(searchRes.status).toBe(200);
    const searched = searchRes.data as PersonSearchResult;
    expect(searched.totalMatches).toBe(2);
    expect(searched.unsearchableTables).toEqual([
      { tableName: "settings", tableLabel: "Settings" },
    ]);
    expect(searched.matches.map((m) => [m.tableName, m.tableLabel, m.mustKeepDefault])).toEqual([
      ["clients", "Clients", false],
      ["invoices", "Invoices", true],
    ]);

    const clientsMatch = searched.matches.find((m) => m.tableName === "clients");
    const invoicesMatch = searched.matches.find((m) => m.tableName === "invoices");
    expect(clientsMatch?.rows).toHaveLength(1);
    expect(clientsMatch?.rows[0].values.email).toBe("alice@example.com");
    expect(invoicesMatch?.rows).toHaveLength(1);
    expect(invoicesMatch?.rows[0].values.customer_email).toBe("alice@example.com");
    expect(invoicesMatch?.mustKeepReason).toBeTruthy();
    expect(JSON.stringify(searched.matches)).not.toContain("bob@example.com");

    // 3. Download Alice's information as JSON: includes Alice and unsearchableTables, excludes Bob.
    const exportRes = await callApi(
      app,
      "projects.exportPersonData",
      { id: project.id, query: "alice@example.com", kind: "email" },
      owner.cookie
    );
    expect(exportRes.status).toBe(200);
    const exported = exportRes.data as PersonExportResult;
    expect(exported.filename).toBe(`${project.slug}-person-export.json`);
    expect(exported.totalMatches).toBe(2);
    const parsedExport = JSON.parse(exported.contentJson) as {
      readonly exportedAt: string;
      readonly appName: string;
      readonly tables: readonly {
        readonly tableLabel: string;
        readonly rows: readonly Record<string, unknown>[];
      }[];
      readonly unsearchableTables: readonly { readonly tableLabel: string }[];
    };
    expect(typeof parsedExport.exportedAt).toBe("string");
    expect(Number.isNaN(Date.parse(parsedExport.exportedAt))).toBe(false);
    expect(parsedExport.appName).toBe("Sunrise Bakery");
    expect(parsedExport.tables.map((t) => t.tableLabel)).toEqual(["Clients", "Invoices"]);
    expect(parsedExport.unsearchableTables).toEqual([{ tableLabel: "Settings" }]);
    expect(exported.contentJson).toContain("Alice Baker");
    expect(exported.contentJson).not.toContain("Bob Miller");
    expect(exported.contentJson).not.toContain("bob@example.com");

    // 4. Delete Alice from clients and blank Alice in invoices (keeping financial record intact).
    const deleteRes = await callApi(
      app,
      "projects.deletePersonData",
      {
        id: project.id,
        selections: [
          {
            tableName: "clients",
            keys: clientsMatch ? clientsMatch.rows.map((r) => r.key) : [],
            action: "delete",
          },
          {
            tableName: "invoices",
            keys: invoicesMatch ? invoicesMatch.rows.map((r) => r.key) : [],
            action: "blank",
          },
        ],
      },
      owner.cookie
    );
    expect(deleteRes.status).toBe(200);
    expect(deleteRes.data as PersonDeleteResult).toEqual({
      deletedCount: 1,
      blankedCount: 1,
      backupTaken: true,
    });
    expect(takeAppDbCopy).toHaveBeenCalledOnce();

    // 5. Verify production database state directly:
    // - Alice's clients row is deleted; Bob's clients row is untouched.
    const remainingClients = await querySchema<{
      readonly name: string;
      readonly email: string;
      readonly phone: string | null;
    }>(`SELECT name, email, phone FROM "${schema}"."clients" ORDER BY id ASC`);
    expect(remainingClients).toEqual([
      { name: "Bob Miller", email: "bob@example.com", phone: "555-0202" },
    ]);

    // - Alice's invoice still exists with amount & invoice number intact and personal details blanked;
    // - Bob's invoice is completely untouched.
    const remainingInvoices = await querySchema<{
      readonly invoice_number: string;
      readonly customer_name: string;
      readonly customer_email: string | null;
      readonly total: string;
    }>(
      `SELECT invoice_number, customer_name, customer_email, total FROM "${schema}"."invoices" ORDER BY id ASC`
    );
    expect(remainingInvoices).toEqual([
      {
        invoice_number: "INV-1001",
        customer_name: PERSON_BLANK_MARKER,
        customer_email: null,
        total: "145.50",
      },
      {
        invoice_number: "INV-1002",
        customer_name: "Bob Miller",
        customer_email: "bob@example.com",
        total: "88.00",
      },
    ]);

    // 6. Verify app_data_access_log recorded person_search, person_export, and person_delete
    // with ZERO occurrences of Alice's personal details anywhere in the log!
    const logRows = await db
      .select()
      .from(appDataAccessLog)
      .where(eq(appDataAccessLog.projectId, project.id))
      .orderBy(asc(appDataAccessLog.id));
    expect(logRows.map((row) => row.action)).toEqual([
      "person_search",
      "person_export",
      "person_delete",
    ]);
    expect(logRows.every((row) => row.userId === ownerId && row.tenantId === owner.tenantId)).toBe(
      true
    );
    const serializedLog = JSON.stringify(logRows).toLowerCase();
    expect(serializedLog).not.toContain("alice");
    expect(serializedLog).not.toContain("555-0101");
    expect(serializedLog).not.toContain("bob");
  });
});
