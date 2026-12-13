// Audited per-person search, JSON export, and transactional delete/blank for a built app's
// production database (#268). Never stores personal details or search strings in audit logs.
import { z } from "zod";
import type { Db } from "../db/client.ts";
import {
  assertAllowedIdentifier,
  describeTableInPlanWords,
  escapeLikePattern,
  introspectAppDatabase,
  logAppDataAccess,
  quoteIdent,
  safeSegment,
  toBrowseCell,
  withAppDb,
  type AppBrowseCell,
  type AppColumnInfo,
  type AppDataProject,
  type AppDbClient,
  type AppDbConnector,
  type AppTableDescription,
} from "./appData.ts";
import { BadInputError } from "./errors.ts";

export const PERSON_SEARCH_KINDS = ["any", "email", "name", "phone"] as const;
export type PersonSearchKind = (typeof PERSON_SEARCH_KINDS)[number];
export type PersonColumnKind = Exclude<PersonSearchKind, "any">;
export type PersonTableAction = "delete" | "blank";

export const PERSON_BLANK_MARKER = "[removed]";
export const NO_PRODUCTION_COPY_MESSAGE =
  "This app does not have a live copy yet. Only live apps store customer information that can be searched, downloaded, or removed.";
export const MUST_KEEP_REASON_DEFAULT =
  "Financial and tax records are usually kept for accounting and legal reasons. Blanking removes this person's contact details while keeping amounts and dates intact.";

const MAX_MATCHES_PER_TABLE = 200;

export const DEFAULT_MUST_KEEP_TABLES: ReadonlySet<string> = new Set([
  "invoices",
  "invoice",
  "invoice_items",
  "invoice_line_items",
  "payments",
  "payment",
  "receipts",
  "receipt",
  "transactions",
  "transaction",
  "orders",
  "order",
  "order_items",
  "tax_records",
  "tax_record",
  "bills",
  "bill",
  "ledger",
  "ledgers",
  "credit_notes",
  "refunds",
]);

const EXACT_NAME_PHRASES: ReadonlySet<string> = new Set([
  "name",
  "full name",
  "first name",
  "last name",
  "given name",
  "family name",
  "surname",
  "middle name",
  "display name",
  "legal name",
  "preferred name",
  "nickname",
  "username",
  "user name",
]);

const PERSON_NAME_PREFIXES: ReadonlySet<string> = new Set([
  "client",
  "customer",
  "contact",
  "person",
  "member",
  "user",
  "guest",
  "patient",
  "student",
  "employee",
  "staff",
  "owner",
  "recipient",
  "billing",
  "payer",
  "buyer",
  "seller",
  "attendee",
  "applicant",
  "lead",
  "subscriber",
  "requester",
  "sender",
  "author",
  "signer",
  "holder",
  "visitor",
  "parent",
  "guardian",
  "spouse",
  "beneficiary",
  "driver",
  "passenger",
  "account",
]);

const PHONE_TAIL_WORDS: ReadonlySet<string> = new Set([
  "phone",
  "mobile",
  "telephone",
  "tel",
  "cell",
]);

const PHONE_NUMBER_TAILS: ReadonlySet<string> = new Set(["number", "num", "no"]);

export type PersonColumnClassification = {
  readonly email: readonly string[];
  readonly name: readonly string[];
  readonly phone: readonly string[];
  readonly all: readonly string[];
};

export type PersonTableColumnHeader = {
  readonly name: string;
  readonly label: string;
};

export type PersonMatchedRow = {
  readonly key: string;
  readonly values: Readonly<Record<string, AppBrowseCell>>;
};

export type PersonTableMatch = {
  readonly tableName: string;
  readonly tableLabel: string;
  readonly primaryKeyColumn: string | null;
  readonly mustKeepDefault: boolean;
  readonly mustKeepReason: string | null;
  readonly searchableColumns: readonly string[];
  readonly blankableColumns: readonly string[];
  readonly columns: readonly PersonTableColumnHeader[];
  readonly rows: readonly PersonMatchedRow[];
};

export type UnsearchableTable = {
  readonly tableName: string;
  readonly tableLabel: string;
};

export type PersonSearchResult = {
  readonly matches: readonly PersonTableMatch[];
  readonly unsearchableTables: readonly UnsearchableTable[];
  readonly totalMatches: number;
};

export type PersonExportResult = {
  readonly filename: string;
  readonly contentJson: string;
  readonly totalMatches: number;
};

export type PersonDeleteSelection = {
  readonly tableName: string;
  readonly keys: readonly string[];
  readonly action: PersonTableAction;
};

export type PersonDeleteResult = {
  readonly deletedCount: number;
  readonly blankedCount: number;
  readonly backupTaken: boolean;
};

export const searchPersonSchema = z.object({
  id: z.number().int().positive(),
  query: z.string().trim().min(1, "Enter a name, email, or phone number to search.").max(200),
  kind: z.enum(PERSON_SEARCH_KINDS).default("any"),
  keepTables: z.array(z.string().trim().min(1).max(128)).max(100).optional(),
});

export const exportPersonSchema = z.object({
  id: z.number().int().positive(),
  query: z.string().trim().min(1, "Enter a name, email, or phone number to download.").max(200),
  kind: z.enum(PERSON_SEARCH_KINDS).default("any"),
});

export const personDeleteSelectionSchema = z.object({
  tableName: z.string().trim().min(1).max(128),
  keys: z.array(z.string().min(1).max(200)).min(1).max(500),
  action: z.enum(["delete", "blank"]),
});

export const deletePersonSchema = z.object({
  id: z.number().int().positive(),
  selections: z.array(personDeleteSelectionSchema).min(1).max(100),
});

const tokenizeColumnName = (name: string): readonly string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

const isEmailColumn = (tokens: readonly string[]): boolean => {
  if (tokens.length === 0) return false;
  const last = tokens[tokens.length - 1];
  const prev = tokens.length >= 2 ? tokens[tokens.length - 2] : "";
  if (last === "email" || last === "emails") return true;
  if ((last === "address" || last === "addr") && prev === "email") return true;
  const joined = tokens.join(" ");
  return joined === "e mail" || joined === "e mail address" || joined === "mail";
};

const isPhoneColumn = (tokens: readonly string[]): boolean => {
  if (tokens.length === 0) return false;
  const last = tokens[tokens.length - 1];
  const prev = tokens.length >= 2 ? tokens[tokens.length - 2] : "";
  if (PHONE_TAIL_WORDS.has(last)) return true;
  if (PHONE_NUMBER_TAILS.has(last) && PHONE_TAIL_WORDS.has(prev)) return true;
  if (last === "sms" || last === "whatsapp") return true;
  return false;
};

const isNameColumn = (tokens: readonly string[]): boolean => {
  if (tokens.length === 0) return false;
  const joined = tokens.join(" ");
  if (EXACT_NAME_PHRASES.has(joined)) return true;
  const last = tokens[tokens.length - 1];
  if (last !== "name" && last !== "surname") return false;
  const first = tokens[0];
  if (!PERSON_NAME_PREFIXES.has(first)) return false;
  if (tokens.length === 2) return true;
  if (tokens.length === 3) {
    const middle = tokens[1];
    return (
      middle === "full" ||
      middle === "first" ||
      middle === "last" ||
      middle === "given" ||
      middle === "family" ||
      middle === "middle" ||
      middle === "display" ||
      middle === "legal"
    );
  }
  return false;
};

const isSearchableTextColumn = (column: AppColumnInfo): boolean =>
  column.kind === "text" || column.kind === "other";

// Classifies columns that can identify a person by email, name, or phone.
export const identifyPersonColumns = (
  table: Pick<AppTableDescription, "columns">
): PersonColumnClassification => {
  const email: string[] = [];
  const name: string[] = [];
  const phone: string[] = [];

  for (const column of table.columns) {
    if (!isSearchableTextColumn(column)) continue;
    const tokens = tokenizeColumnName(column.name);
    if (isEmailColumn(tokens)) {
      email.push(column.name);
    } else if (isPhoneColumn(tokens)) {
      phone.push(column.name);
    } else if (isNameColumn(tokens)) {
      name.push(column.name);
    }
  }

  return {
    email,
    name,
    phone,
    all: [...email, ...name, ...phone],
  };
};

// Defaults to true for financial/legal tables and any table explicitly marked by the owner.
export const isMustKeepTable = (tableName: string, keepTables?: readonly string[]): boolean => {
  const normalized = tableName.trim().toLowerCase();
  if (DEFAULT_MUST_KEEP_TABLES.has(normalized)) return true;
  if (!keepTables || keepTables.length === 0) return false;
  return keepTables.some((entry) => entry.trim().toLowerCase() === normalized);
};

// Computes safe blank/anonymized values for personal columns in must-keep tables while leaving
// amounts, dates, invoice numbers, primary keys, and non-personal columns untouched.
export const buildBlankValues = (
  table: Pick<AppTableDescription, "columns" | "primaryKeyColumn">,
  personColumns: PersonColumnClassification
): Readonly<Record<string, string | null>> => {
  const personalSet = new Set(personColumns.all);
  const blankValues: Record<string, string | null> = {};

  for (const column of table.columns) {
    if (!personalSet.has(column.name)) continue;
    if (column.isPrimaryKey || column.name === table.primaryKeyColumn) continue;
    if (column.nullable) {
      blankValues[column.name] = null;
      continue;
    }
    if (column.enumValues && column.enumValues.length > 0) continue;
    const marker =
      column.maxLength !== null && column.maxLength < PERSON_BLANK_MARKER.length
        ? PERSON_BLANK_MARKER.slice(0, Math.max(1, column.maxLength))
        : PERSON_BLANK_MARKER;
    blankValues[column.name] = marker;
  }

  return blankValues;
};

// Production-only safeguard: refuses draft, spec, or staging-only apps.
export const hasProductionCopy = (
  project: Pick<AppDataProject, "status" | "productionCommit" | "previewUrl">
): boolean => {
  if (
    project.status === "draft" ||
    project.status === "spec_generating" ||
    project.status === "spec_ready"
  ) {
    return false;
  }
  if (project.status === "live") return true;
  return (project.productionCommit ?? null) !== null || (project.previewUrl ?? null) !== null;
};

const assertProductionCopy = (
  project: Pick<AppDataProject, "status" | "productionCommit" | "previewUrl">
): void => {
  if (!hasProductionCopy(project)) {
    throw new BadInputError(NO_PRODUCTION_COPY_MESSAGE);
  }
};

export const safePersonExportFilename = (slug: string): string =>
  `${safeSegment(slug, "app")}-person-export.json`;

type InternalSearchResult = PersonSearchResult & {
  readonly tableCount: number;
};

const runPersonSearchOnConn = async (
  conn: AppDbClient,
  project: AppDataProject,
  query: string,
  kind: PersonSearchKind,
  keepTables?: readonly string[]
): Promise<InternalSearchResult> => {
  const introspected = await introspectAppDatabase(conn);
  const described = describeTableInPlanWords(introspected, project.specSections?.whatItKeeps ?? []);

  const matches: PersonTableMatch[] = [];
  const unsearchableTables: UnsearchableTable[] = [];
  const pattern = `%${escapeLikePattern(query)}%`;

  for (const table of described) {
    const personCols = identifyPersonColumns(table);
    const searchCols = kind === "any" ? personCols.all : personCols[kind];
    if (searchCols.length === 0) {
      unsearchableTables.push({ tableName: table.name, tableLabel: table.label });
      continue;
    }

    const predicates = searchCols.map(
      (colName) => `COALESCE(CAST(${quoteIdent(colName)} AS text), '') ILIKE $1 ESCAPE '\\'`
    );
    const colSelect = table.columns.map((column) => quoteIdent(column.name)).join(", ");
    const orderCol = table.primaryKeyColumn ?? table.columns[0]?.name;
    const orderClause = orderCol ? ` ORDER BY ${quoteIdent(orderCol)} ASC` : "";
    const res = await conn.query<Record<string, unknown>>(
      `SELECT ${colSelect} FROM ${quoteIdent(table.name)} WHERE ${predicates.join(" OR ")}${orderClause} LIMIT $2`,
      [pattern, MAX_MATCHES_PER_TABLE]
    );

    if (res.rows.length === 0) continue;

    const rows: PersonMatchedRow[] = res.rows.map((raw, index) => {
      const values: Record<string, AppBrowseCell> = {};
      for (const column of table.columns) {
        values[column.name] = toBrowseCell(raw[column.name]);
      }
      const pkValue = table.primaryKeyColumn ? raw[table.primaryKeyColumn] : null;
      const key = pkValue !== null && pkValue !== undefined ? String(pkValue) : `row-${index + 1}`;
      return { key, values };
    });

    const mustKeepDefault = isMustKeepTable(table.name, keepTables);
    const blankableColumns = Object.keys(buildBlankValues(table, personCols));
    matches.push({
      tableName: table.name,
      tableLabel: table.label,
      primaryKeyColumn: table.primaryKeyColumn,
      mustKeepDefault,
      mustKeepReason: mustKeepDefault ? MUST_KEEP_REASON_DEFAULT : null,
      searchableColumns: searchCols,
      blankableColumns,
      columns: table.columns.map((column) => ({ name: column.name, label: column.label })),
      rows,
    });
  }

  const totalMatches = matches.reduce((sum, tableMatch) => sum + tableMatch.rows.length, 0);
  return {
    matches,
    unsearchableTables,
    totalMatches,
    tableCount: described.length,
  };
};

// Searches every searchable table in the app's production database for one person and reports
// unsearchable tables explicitly. Never stores the search string in the audit log.
export const searchPersonInApp = async (
  db: Db,
  connector: AppDbConnector | undefined,
  project: AppDataProject,
  userId: string,
  input: {
    readonly query: string;
    readonly kind?: PersonSearchKind;
    readonly keepTables?: readonly string[];
  }
): Promise<PersonSearchResult> => {
  assertProductionCopy(project);
  const query = input.query.trim();
  if (!query) {
    throw new BadInputError("Enter a name, email, or phone number to search.");
  }
  const kind = input.kind ?? "any";

  return withAppDb(connector, project, async (conn) => {
    const found = await runPersonSearchOnConn(conn, project, query, kind, input.keepTables);
    await logAppDataAccess(db, {
      projectId: project.id,
      tenantId: project.tenantId,
      userId,
      action: "person_search",
      tableName: null,
      detail: {
        kind,
        tableCount: found.tableCount,
        matchedTableCount: found.matches.length,
        totalMatches: found.totalMatches,
        unsearchableCount: found.unsearchableTables.length,
      },
    });
    return {
      matches: found.matches,
      unsearchableTables: found.unsearchableTables,
      totalMatches: found.totalMatches,
    };
  });
};

// Produces a plain-language JSON export of one person's records from the production database.
// Never stores personal details or the search query in the audit log.
export const exportPersonData = async (
  db: Db,
  connector: AppDbConnector | undefined,
  project: AppDataProject,
  userId: string,
  input: {
    readonly query: string;
    readonly kind?: PersonSearchKind;
  }
): Promise<PersonExportResult> => {
  assertProductionCopy(project);
  const query = input.query.trim();
  if (!query) {
    throw new BadInputError("Enter a name, email, or phone number to download.");
  }
  const kind = input.kind ?? "any";

  return withAppDb(connector, project, async (conn) => {
    const found = await runPersonSearchOnConn(conn, project, query, kind);
    const payload = {
      exportedAt: new Date().toISOString(),
      appName: project.name,
      tables: found.matches.map((match) => ({
        tableLabel: match.tableLabel,
        rows: match.rows.map((row) => {
          const labeled: Record<string, AppBrowseCell> = {};
          for (const column of match.columns) {
            const key = column.label in labeled ? `${column.label} (${column.name})` : column.label;
            labeled[key] = row.values[column.name] ?? null;
          }
          return labeled;
        }),
      })),
      unsearchableTables: found.unsearchableTables.map((table) => ({
        tableLabel: table.tableLabel,
      })),
    };

    const filename = safePersonExportFilename(project.slug);

    await logAppDataAccess(db, {
      projectId: project.id,
      tenantId: project.tenantId,
      userId,
      action: "person_export",
      tableName: null,
      detail: {
        kind,
        tableCount: found.tableCount,
        matchedTableCount: found.matches.length,
        totalMatches: found.totalMatches,
        unsearchableCount: found.unsearchableTables.length,
      },
    });

    return {
      filename,
      contentJson: JSON.stringify(payload, null, 2),
      totalMatches: found.totalMatches,
    };
  });
};

type ValidatedMutationPlan = {
  readonly table: AppTableDescription;
  readonly pkCol: string;
  readonly keys: readonly string[];
  readonly action: PersonTableAction;
  readonly blankValues: Readonly<Record<string, string | null>>;
};

const translatePgDeleteError = (error: unknown, tableLabel: string): BadInputError => {
  const pgCode = (error as { readonly code?: string } | null)?.code;
  if (pgCode === "23503") {
    return new BadInputError(
      `Could not delete rows from ${tableLabel} because another record still links to them. Choose "Blank personal details" for linked records instead.`
    );
  }
  if (pgCode === "23505") {
    return new BadInputError(
      `Could not blank rows in ${tableLabel} because a unique field would conflict with another blanked record.`
    );
  }
  return new BadInputError(
    `Could not update ${tableLabel} because the database rejected the change. Nothing was changed.`
  );
};

// Deletes or blanks explicit person records across tables in ONE Postgres transaction, taking a
// safety copy first when provided and logging only aggregate counts with zero personal details.
export const deletePersonFromApp = async (
  db: Db,
  connector: AppDbConnector | undefined,
  project: AppDataProject,
  userId: string,
  input: {
    readonly selections: readonly PersonDeleteSelection[];
    readonly takeCopy?: () => Promise<void>;
  }
): Promise<PersonDeleteResult> => {
  assertProductionCopy(project);
  if (input.selections.length === 0) {
    throw new BadInputError("Select at least one record to remove or blank.");
  }

  return withAppDb(connector, project, async (conn) => {
    const introspected = await introspectAppDatabase(conn);
    const described = describeTableInPlanWords(
      introspected,
      project.specSections?.whatItKeeps ?? []
    );
    const tableByName = new Map(described.map((table) => [table.name, table]));
    const allowedTables = new Set(tableByName.keys());

    const plan: ValidatedMutationPlan[] = [];
    for (const selection of input.selections) {
      const tableName = assertAllowedIdentifier(selection.tableName, allowedTables, "table");
      const table = tableByName.get(tableName);
      if (!table) {
        throw new BadInputError("Unknown table.");
      }
      if (!table.primaryKeyColumn) {
        throw new BadInputError(
          `${table.label} does not have a single primary key, so individual records cannot be removed automatically.`
        );
      }
      const allowedCols = new Set(table.columns.map((column) => column.name));
      const pkCol = assertAllowedIdentifier(table.primaryKeyColumn, allowedCols, "column");
      const keys = Array.from(new Set(selection.keys.map((key) => key.trim()).filter(Boolean)));
      if (keys.length === 0) {
        throw new BadInputError(`Select at least one record in ${table.label}.`);
      }

      let blankValues: Readonly<Record<string, string | null>> = {};
      if (selection.action === "blank") {
        const personCols = identifyPersonColumns(table);
        blankValues = buildBlankValues(table, personCols);
        const blankColNames = Object.keys(blankValues);
        if (blankColNames.length === 0) {
          throw new BadInputError(
            `${table.label} has no personal columns that can be blanked automatically.`
          );
        }
        for (const colName of blankColNames) {
          assertAllowedIdentifier(colName, allowedCols, "column");
        }
      }

      plan.push({
        table,
        pkCol,
        keys,
        action: selection.action,
        blankValues,
      });
    }

    // Take a safety copy BEFORE modifying any row.
    const backupTaken = Boolean(input.takeCopy);
    if (input.takeCopy) {
      await input.takeCopy();
    }

    // Run blanking operations before deletes, all inside ONE transaction.
    const orderedPlan = [
      ...plan.filter((item) => item.action === "blank"),
      ...plan.filter((item) => item.action === "delete"),
    ];

    const summary = await conn.withTransaction(async (tx) => {
      let deletedCount = 0;
      let blankedCount = 0;
      const touched = new Set<string>();

      for (const item of orderedPlan) {
        try {
          if (item.action === "delete") {
            const res = await tx.query<{ readonly pk: string }>(
              `DELETE FROM ${quoteIdent(item.table.name)} WHERE (${quoteIdent(item.pkCol)})::text = ANY($1::text[]) RETURNING (${quoteIdent(item.pkCol)})::text AS pk`,
              [item.keys]
            );
            if (res.rows.length > 0) {
              deletedCount += res.rows.length;
              touched.add(item.table.name);
            }
          } else {
            const entries = Object.entries(item.blankValues);
            const setClauses = entries.map(
              ([colName], index) => `${quoteIdent(colName)} = $${index + 1}`
            );
            const params: unknown[] = [...entries.map(([, value]) => value), item.keys];
            const keysPlaceholder = `$${entries.length + 1}`;
            const res = await tx.query<{ readonly pk: string }>(
              `UPDATE ${quoteIdent(item.table.name)} SET ${setClauses.join(", ")} WHERE (${quoteIdent(item.pkCol)})::text = ANY(${keysPlaceholder}::text[]) RETURNING (${quoteIdent(item.pkCol)})::text AS pk`,
              params
            );
            if (res.rows.length > 0) {
              blankedCount += res.rows.length;
              touched.add(item.table.name);
            }
          }
        } catch (error) {
          if (error instanceof BadInputError) throw error;
          throw translatePgDeleteError(error, item.table.label);
        }
      }

      return { deletedCount, blankedCount, tablesTouched: touched.size };
    });

    await logAppDataAccess(db, {
      projectId: project.id,
      tenantId: project.tenantId,
      userId,
      action: "person_delete",
      tableName: null,
      detail: {
        deletedCount: summary.deletedCount,
        blankedCount: summary.blankedCount,
        tablesTouched: summary.tablesTouched,
        backupTaken,
      },
    });

    return {
      deletedCount: summary.deletedCount,
      blankedCount: summary.blankedCount,
      backupTaken,
    };
  });
};
