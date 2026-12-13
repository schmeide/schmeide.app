import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.ts";
import { createDb } from "../db/client.ts";
import {
  appDataAccessLog,
  appDataImports,
  builds,
  databaseCopies,
  projects,
  users,
} from "../db/schema.ts";
import type { AppContext } from "../router.ts";
import {
  NO_LIVE_DATABASE_MESSAGE,
  connectAppDbByUrl,
  type AppBrowseResult,
  type AppDatabaseCopy,
  type AppImportPreview,
  type AppImportResult,
  type AppTableDescription,
  type AppUndoImportResult,
} from "../services/appData.ts";
import { uploadFile } from "../services/files.ts";
import type { FileKey, FileStore } from "../services/fileStore.ts";
import { createProject, deleteProjectRows } from "../services/projects.ts";
import { readZipEntry, zipEntries } from "../services/zip.ts";
import { xlsxOf } from "../services/__tests__/fileFixtures.ts";
import { aSignedInPerson, callApi, testAuth } from "./testAuth.ts";

const databaseUrl = process.env.DATABASE_URL ?? "";
const db = createDb(databaseUrl);
afterAll(() => db.$client.end());

// In-memory FileStore for uploaded CSV/XLSX fixtures.
const fileBytes = new Map<string, Buffer>();
const keyOf = (key: FileKey) => `${key.tenantId}/${key.projectId}/${key.fileId}`;
const fileStore: FileStore = {
  put: async (key, bytes) => {
    fileBytes.set(keyOf(key), bytes);
  },
  get: async (key) => {
    const bytes = fileBytes.get(keyOf(key));
    if (!bytes) throw new Error(`Missing test file ${keyOf(key)}`);
    return bytes;
  },
  remove: async (key) => {
    fileBytes.delete(keyOf(key));
  },
  removeProject: async () => undefined,
};

// Maps projectId -> isolated Postgres schema name representing that app's own database.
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

const createIsolatedAppSchema = async (projectId: number): Promise<string> => {
  const schema = `app_data_test_${projectId}_${randomUUID().replaceAll("-", "").slice(0, 10)}`;
  createdSchemas.push(schema);
  projectSchemas.set(projectId, schema);
  await runAdminSql(`
    CREATE SCHEMA "${schema}";
    CREATE TABLE "${schema}"."__drizzle_migrations" (
      id serial PRIMARY KEY,
      hash text NOT NULL
    );
    INSERT INTO "${schema}"."__drizzle_migrations" (hash) VALUES ('0001_init');

    CREATE TABLE "${schema}"."clients" (
      id serial PRIMARY KEY,
      name varchar(80) NOT NULL,
      email text NOT NULL UNIQUE,
      amount_owed numeric(10, 2) NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
      notes text
    );

    CREATE TABLE "${schema}"."invoices" (
      id serial PRIMARY KEY,
      client_id integer NOT NULL REFERENCES "${schema}"."clients"(id),
      total numeric(10, 2) NOT NULL,
      paid boolean NOT NULL DEFAULT false,
      due_date date
    );

    INSERT INTO "${schema}"."clients" (name, email, amount_owed, status, notes)
    VALUES
      ('Existing Alpha', 'alpha@example.com', 50.00, 'active', 'Long-time customer'),
      ('Formula Client', 'formula@example.com', 12.50, 'active', '=CMD|'' /C calc''!A0');

    INSERT INTO "${schema}"."invoices" (client_id, total, paid, due_date)
    VALUES (1, 50.00, true, '2026-01-15');
  `);
  return schema;
};

afterAll(async () => {
  for (const schema of createdSchemas) {
    await runAdminSql(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
  }
});

const deps: AppContext = {
  db,
  workflows: { start: vi.fn(async () => ({}) as never), getHandle: vi.fn() as never },
  taskQueue: "test",
  interviewer: vi.fn(),
  siteFetcher: vi.fn(),
  websiteReader: vi.fn(),
  files: fileStore,
  reader: vi.fn(),
  resources: {} as never,
  auth: testAuth(db),
  providers: [],
  appDbConnector: async (project) => {
    const schema = projectSchemas.get(project.id);
    if (!schema) return null;
    return connectAppDbByUrl(databaseUrl, schema);
  },
};

const app = buildApp(deps);
afterAll(() => app.close());

const userIdOf = async (email: string): Promise<string> => {
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  return row.id;
};

const expectIsoTimestamp = (value: unknown) => {
  expect(typeof value).toBe("string");
  expect(Number.isNaN(Date.parse(String(value)))).toBe(false);
};

// `callApi` returns raw JSON without superjson Date deserialization.
type SerializedTableDescription = Omit<AppTableDescription, "lastImport"> & {
  readonly lastImport:
    | (Omit<NonNullable<AppTableDescription["lastImport"]>, "createdAt"> & {
        readonly createdAt: string;
      })
    | null;
};

type SerializedDatabaseCopy = Omit<AppDatabaseCopy, "takenAt"> & {
  readonly takenAt: string;
};

const countSchemaClients = async (schema: string): Promise<number> => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const res = await client.query<{ readonly count: number }>(
      `SELECT COUNT(*)::int AS count FROM "${schema}"."clients"`
    );
    return Number(res.rows[0].count);
  } finally {
    await client.end();
  }
};

describe("app database introspection, import, undo, browse, export, and audit (#85)", () => {
  it("answers BAD_REQUEST when an app has no live database yet", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada" });
    const project = await createProject(db, { name: "Draft app", tenantId: owner.tenantId });

    const response = await callApi(app, "projects.dataTables", { id: project.id }, owner.cookie);
    expect(response.code).toBe("BAD_REQUEST");
    expect(response.message).toBe(NO_LIVE_DATABASE_MESSAGE);

    const csvResponse = await app.inject({
      method: "GET",
      url: `/projects/${project.id}/data/clients.csv`,
      headers: { cookie: owner.cookie },
    });
    expect(csvResponse.statusCode).toBe(400);
    expect(csvResponse.json()).toEqual({
      error: { code: "bad_request", message: NO_LIVE_DATABASE_MESSAGE },
    });
  });

  it("describes tables in plan words, runs full import lifecycle (preview -> import -> rollback -> undo), browses, exports CSV/ZIP, and audits every action", async () => {
    const owner = await aSignedInPerson(app, deps, { name: "Ada Lovelace" });
    const ownerId = await userIdOf(owner.email);
    const outsider = await aSignedInPerson(app, deps, { name: "Mallory" });
    const project = await createProject(db, { name: "Bakery books", tenantId: owner.tenantId });
    await db
      .update(projects)
      .set({
        specSections: {
          whoUsesIt: [],
          whatItDoes: [],
          screens: [],
          whatItKeeps: [
            { text: "Clients — contact info and balance owed", planItemId: null },
            { text: "Customer invoices (total, due date, paid)", planItemId: null },
          ],
          later: [],
        },
      })
      .where(eq(projects.id, project.id));

    const schema = await createIsolatedAppSchema(project.id);

    // 1. Describe tables in plan words (internal __drizzle_migrations excluded).
    const described = await callApi(app, "projects.dataTables", { id: project.id }, owner.cookie);
    expect(described.status).toBe(200);
    const tables = (described.data as { readonly tables: readonly SerializedTableDescription[] })
      .tables;
    expect(tables.map((t) => [t.name, t.label, t.rowCount])).toEqual([
      ["clients", "Clients", 2],
      ["invoices", "Customer invoices", 1],
    ]);
    expect(tables[0].planNote).toBe("Clients — contact info and balance owed");
    expect(tables[0].primaryKeyColumn).toBe("id");
    expect(tables[0].columns.find((c) => c.name === "amount_owed")?.label).toBe("Amount owed");
    expect(tables[0].columns.find((c) => c.name === "status")?.enumValues).toEqual([
      "active",
      "paused",
    ]);

    // 2. Upload a CSV with 2 valid rows and 1 problem row (bad amount + bad status).
    const mixedCsv = await uploadFile(
      { db, files: fileStore },
      {
        tenantId: owner.tenantId,
        projectId: project.id,
        uploadedBy: ownerId,
        name: "clients-batch.csv",
        owner: "mine",
        purpose: "reference",
        declared: "csv",
        bytes: Buffer.from(
          [
            "Client Name,Email,Amount owed,Status,Notes",
            "Nora Baker,nora@example.com,75.25,active,New wholesale account",
            ",bad-row@example.com,not-a-number,unknown,Broken row",
            "Sam Roaster,sam@example.com,$10.00,paused,Monthly coffee supply",
          ].join("\n"),
          "utf8"
        ),
      }
    );

    // Preview import reports suggested mapping and per-row problems without writing anything.
    const preview = await callApi(
      app,
      "projects.previewImport",
      { id: project.id, fileId: mixedCsv.id, tableName: "clients" },
      owner.cookie
    );
    expect(preview.status).toBe(200);
    const previewData = preview.data as AppImportPreview;
    expect(previewData.suggestedMapping).toEqual({
      "Client Name": "name",
      Email: "email",
      "Amount owed": "amount_owed",
      Status: "status",
      Notes: "notes",
    });
    expect(previewData.totalRows).toBe(3);
    expect(previewData.validCount).toBe(2);
    expect(previewData.problemCount).toBe(1);
    expect(previewData.problems.map((p) => [p.rowNumber, p.column])).toEqual([
      [2, "name"],
      [2, "amount_owed"],
      [2, "status"],
    ]);
    expect(previewData.previewRows).toHaveLength(2);
    expect(await countSchemaClients(schema)).toBe(2);

    // 3. runImport refuses when problems exist and skipProblemRows is false.
    const refused = await callApi(
      app,
      "projects.runImport",
      {
        id: project.id,
        fileId: mixedCsv.id,
        tableName: "clients",
        mapping: previewData.suggestedMapping,
        skipProblemRows: false,
      },
      owner.cookie
    );
    expect(refused.code).toBe("BAD_REQUEST");
    expect(await countSchemaClients(schema)).toBe(2);

    // 4. runImport with skipProblemRows: true inserts the 2 valid rows transactionally.
    const imported = await callApi(
      app,
      "projects.runImport",
      {
        id: project.id,
        fileId: mixedCsv.id,
        tableName: "clients",
        mapping: previewData.suggestedMapping,
        skipProblemRows: true,
      },
      owner.cookie
    );
    expect(imported.status).toBe(200);
    const importResult = imported.data as AppImportResult;
    expect(importResult).toMatchObject({
      tableName: "clients",
      insertedCount: 2,
      skippedCount: 1,
      canUndo: true,
    });
    expect(await countSchemaClients(schema)).toBe(4);

    // dataTables now exposes lastImport with ISO createdAt timestamp.
    const describedAfter = await callApi(
      app,
      "projects.dataTables",
      { id: project.id },
      owner.cookie
    );
    const clientsTableAfter = (
      describedAfter.data as { readonly tables: readonly SerializedTableDescription[] }
    ).tables.find((t) => t.name === "clients");
    expect(clientsTableAfter?.rowCount).toBe(4);
    expect(clientsTableAfter?.lastImport).toMatchObject({
      id: importResult.importId,
      fileName: "clients-batch.csv",
      insertedCount: 2,
      skippedCount: 1,
      canUndo: true,
    });
    expectIsoTimestamp(clientsTableAfter?.lastImport?.createdAt);

    // 5. Transactional rollback on DB UNIQUE constraint violation leaves 0 partial rows added!
    const dupXlsx = await uploadFile(
      { db, files: fileStore },
      {
        tenantId: owner.tenantId,
        projectId: project.id,
        uploadedBy: ownerId,
        name: "duplicate-clients.xlsx",
        owner: "mine",
        purpose: "reference",
        declared: "xlsx",
        bytes: xlsxOf([
          ["Name", "Email", "Amount owed"],
          ["Should Roll Back", "rollback@example.com", 15],
          ["Duplicate Existing", "alpha@example.com", 20],
        ]),
      }
    );
    const dupImport = await callApi(
      app,
      "projects.runImport",
      {
        id: project.id,
        fileId: dupXlsx.id,
        tableName: "clients",
        mapping: { Name: "name", Email: "email", "Amount owed": "amount_owed" },
        skipProblemRows: false,
      },
      owner.cookie
    );
    expect(dupImport.code).toBe("BAD_REQUEST");
    expect(dupImport.message).toContain("row 2");
    expect(await countSchemaClients(schema)).toBe(4);

    // 6. Browse table with pagination and search.
    const paged = await callApi(
      app,
      "projects.browseTable",
      { id: project.id, tableName: "clients", limit: 2, offset: 1 },
      owner.cookie
    );
    expect(paged.status).toBe(200);
    const pagedData = paged.data as AppBrowseResult;
    expect(pagedData.totalCount).toBe(4);
    expect(pagedData.rows).toHaveLength(2);
    expect(pagedData.limit).toBe(2);
    expect(pagedData.offset).toBe(1);

    const searched = await callApi(
      app,
      "projects.browseTable",
      { id: project.id, tableName: "clients", search: "roaster" },
      owner.cookie
    );
    expect(searched.status).toBe(200);
    const searchedData = searched.data as AppBrowseResult;
    expect(searchedData.totalCount).toBe(1);
    expect(searchedData.rows[0].name).toBe("Sam Roaster");

    // 7. Export single table CSV: formula neutralization + headers + auth/tenant isolation.
    const csvOk = await app.inject({
      method: "GET",
      url: `/projects/${project.id}/data/clients.csv`,
      headers: { cookie: owner.cookie },
    });
    expect(csvOk.statusCode).toBe(200);
    expect(csvOk.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(csvOk.headers["content-disposition"]).toBe(
      `attachment; filename="${project.slug}-clients.csv"`
    );
    expect(csvOk.headers["x-content-type-options"]).toBe("nosniff");
    expect(csvOk.body).toContain("Nora Baker");
    // Formula cell from DB (`=CMD|' /C calc'!A0`) is neutralized with a leading apostrophe.
    expect(csvOk.body).toContain("'=CMD|' /C calc'!A0");

    // Signed-out caller gets 401; outsider gets 404; missing table gets 404.
    expect(
      (await app.inject({ method: "GET", url: `/projects/${project.id}/data/clients.csv` }))
        .statusCode
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/projects/${project.id}/data/clients.csv`,
          headers: { cookie: outsider.cookie },
        })
      ).statusCode
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/projects/${project.id}/data/no_such_table.csv`,
          headers: { cookie: owner.cookie },
        })
      ).statusCode
    ).toBe(404);

    // 8. Export full database ZIP: README.txt + database.sql + every table CSV.
    const zipOk = await app.inject({
      method: "GET",
      url: `/projects/${project.id}/data.zip`,
      headers: { cookie: owner.cookie },
    });
    expect(zipOk.statusCode).toBe(200);
    expect(zipOk.headers["content-type"]).toBe("application/zip");
    expect(zipOk.headers["content-disposition"]).toBe(
      `attachment; filename="${project.slug}-data.zip"`
    );
    expect(zipOk.headers["x-content-type-options"]).toBe("nosniff");
    const zipBytes = zipOk.rawPayload;
    const entries = zipEntries(zipBytes);
    expect(entries.map((entry) => entry.name)).toEqual([
      "README.txt",
      "database.sql",
      "tables/clients.csv",
      "tables/invoices.csv",
    ]);
    const sqlDump = (await readZipEntry(zipBytes, entries[1], 1024 * 1024)).toString("utf8");
    expect(sqlDump).toContain('INSERT INTO "clients"');
    expect(sqlDump).toContain('INSERT INTO "invoices"');
    expect(sqlDump).not.toContain("__drizzle_migrations");

    expect(
      (await app.inject({ method: "GET", url: `/projects/${project.id}/data.zip` })).statusCode
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/projects/${project.id}/data.zip`,
          headers: { cookie: outsider.cookie },
        })
      ).statusCode
    ).toBe(404);

    // 9. Undo removes ONLY the 2 imported rows, preserving the 2 pre-existing rows.
    const undone = await callApi(
      app,
      "projects.undoImport",
      { id: project.id, importId: importResult.importId },
      owner.cookie
    );
    expect(undone.status).toBe(200);
    expect(undone.data as AppUndoImportResult).toEqual({
      importId: importResult.importId,
      tableName: "clients",
      removedCount: 2,
    });
    expect(await countSchemaClients(schema)).toBe(2);

    // Second undo is refused with CONFLICT.
    const undoneTwice = await callApi(
      app,
      "projects.undoImport",
      { id: project.id, importId: importResult.importId },
      owner.cookie
    );
    expect(undoneTwice.code).toBe("CONFLICT");

    // 10. Every operation wrote an audit entry to app_data_access_log.
    const logRows = await db
      .select()
      .from(appDataAccessLog)
      .where(eq(appDataAccessLog.projectId, project.id))
      .orderBy(asc(appDataAccessLog.id));
    expect(logRows.map((row) => row.action)).toEqual([
      "describe",
      "preview_import",
      "import",
      "describe",
      "browse",
      "browse",
      "export_csv",
      "export_dump",
      "undo_import",
    ]);
    expect(logRows.every((row) => row.userId === ownerId && row.tenantId === owner.tenantId)).toBe(
      true
    );

    // 11. Database copies list returns newest-first without exposing internal disk path.
    const [build] = await db
      .insert(builds)
      .values({ projectId: project.id, kind: "initial", request: "init", status: "passed" })
      .returning();
    await db.insert(databaseCopies).values([
      {
        projectId: project.id,
        buildId: build.id,
        version: 1,
        takenAt: new Date("2026-05-01T10:00:00Z"),
        path: "/secret/internal/v1.dump",
        bytes: 4096,
      },
      {
        projectId: project.id,
        buildId: build.id,
        version: 2,
        takenAt: new Date("2026-05-02T10:00:00Z"),
        path: "/secret/internal/v2.dump",
        bytes: 8192,
      },
    ]);
    const copiesRes = await callApi(
      app,
      "projects.databaseCopies",
      { id: project.id },
      owner.cookie
    );
    expect(copiesRes.status).toBe(200);
    const copies = copiesRes.data as readonly SerializedDatabaseCopy[];
    expect(copies).toHaveLength(2);
    expect(copies.map((c) => [c.version, c.bytes])).toEqual([
      [2, 8192],
      [1, 4096],
    ]);
    expectIsoTimestamp(copies[0].takenAt);
    expect(JSON.stringify(copies)).not.toContain("/secret/internal");

    // 12. deleteProjectRows removes app_data_imports while retaining app_data_access_log with projectId = null.
    await deleteProjectRows(db, project.id);
    expect(
      await db.select().from(appDataImports).where(eq(appDataImports.projectId, project.id))
    ).toEqual([]);
    const retainedLogs = await db
      .select()
      .from(appDataAccessLog)
      .where(eq(appDataAccessLog.tenantId, owner.tenantId));
    expect(retainedLogs).toHaveLength(logRows.length);
    expect(retainedLogs.every((row) => row.projectId === null)).toBe(true);
  });
});
