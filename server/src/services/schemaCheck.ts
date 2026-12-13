// Checks that a built app's SQL migrations keep only data allowed by its project tier (#265).
// Pure file-only parsing and rule evaluation — no DB or runtime server imports, so both host checks
// and Kubernetes checks pods (`sandbox/schema.ts`) run the exact same code.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { listReport } from "./buildChecks.ts";
import {
  NON_PAYMENT_CARD,
  classifyProjectTier,
  type ProjectTier,
  type TierCause,
} from "./tierRules.ts";

export type BuildSchemaColumn = {
  readonly name: string;
  readonly dataType: string;
};

export type BuildSchemaTable = {
  readonly name: string;
  readonly columns: readonly BuildSchemaColumn[];
};

export type SchemaTierCheckInput = {
  readonly tables: readonly BuildSchemaTable[];
  readonly allowedTier: ProjectTier;
  readonly specKeeps?: readonly string[];
};

export const MIGRATION_DIRS: readonly (readonly string[])[] = [
  ["backend", "drizzle"],
  ["server", "drizzle"],
  ["migrations"],
  ["db", "migrations"],
  ["backend", "migrations"],
  ["server", "migrations"],
  ["drizzle"],
];

const TIER_RANK: Readonly<Record<ProjectTier, number>> = {
  build: 0,
  guardrails: 1,
  needs_review: 2,
  cant_build: 3,
};

// Only build (0) and guardrails (1) apps may keep data; cant_build columns always fail.
const maxAllowedRank = (allowedTier: ProjectTier): number =>
  allowedTier === "guardrails" ? TIER_RANK.guardrails : TIER_RANK.build;

// --- SQL comment stripping & statement splitting ---

const matchDollarTag = (sql: string, index: number): string | undefined => {
  if (sql[index] !== "$") return undefined;
  const rest = sql.slice(index);
  const match = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(rest);
  return match?.[0];
};

// Strips `--` line comments and `/* ... */` block comments while preserving string literals,
// quoted identifiers, and dollar-quoted blocks.
const stripSqlComments = (sql: string): string => {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Single-quoted string literal
    if (ch === "'") {
      out += ch;
      i += 1;
      while (i < sql.length) {
        out += sql[i];
        if (sql[i] === "'" && sql[i + 1] === "'") {
          out += sql[i + 1];
          i += 2;
        } else if (sql[i] === "'") {
          i += 1;
          break;
        } else {
          i += 1;
        }
      }
      continue;
    }

    // Double-quoted identifier
    if (ch === '"') {
      out += ch;
      i += 1;
      while (i < sql.length) {
        out += sql[i];
        if (sql[i] === '"' && sql[i + 1] === '"') {
          out += sql[i + 1];
          i += 2;
        } else if (sql[i] === '"') {
          i += 1;
          break;
        } else {
          i += 1;
        }
      }
      continue;
    }

    // Dollar-quoted literal (e.g. $$...$$ or $fn$...$fn$)
    if (ch === "$") {
      const tag = matchDollarTag(sql, i);
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        if (end >= 0) {
          out += sql.slice(i, end + tag.length);
          i = end + tag.length;
          continue;
        }
      }
    }

    // Line comment
    if (ch === "-" && next === "-") {
      while (i < sql.length && sql[i] !== "\n") i += 1;
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) i += 1;
      i += 2;
      out += " ";
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
};

// Splits comment-stripped SQL on top-level semicolons outside quotes and dollar-quoted blocks.
const splitStatements = (sql: string): readonly string[] => {
  const statements: string[] = [];
  let start = 0;
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") i += 2;
        else if (sql[i] === "'") {
          i += 1;
          break;
        } else i += 1;
      }
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < sql.length) {
        if (sql[i] === '"' && sql[i + 1] === '"') i += 2;
        else if (sql[i] === '"') {
          i += 1;
          break;
        } else i += 1;
      }
      continue;
    }
    if (ch === "$") {
      const tag = matchDollarTag(sql, i);
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        if (end >= 0) {
          i = end + tag.length;
          continue;
        }
      }
    }
    if (ch === ";") {
      const stmt = sql.slice(start, i).trim();
      if (stmt) statements.push(stmt);
      start = i + 1;
    }
    i += 1;
  }
  const tail = sql.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
};

// Splits a comma-separated clause list at paren-depth 0 outside single and double quotes.
const splitTopLevelCommas = (text: string): readonly string[] => {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'") {
      i += 1;
      while (i < text.length) {
        if (text[i] === "'" && text[i + 1] === "'") i += 2;
        else if (text[i] === "'") {
          i += 1;
          break;
        } else i += 1;
      }
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < text.length) {
        if (text[i] === '"' && text[i + 1] === '"') i += 2;
        else if (text[i] === '"') {
          i += 1;
          break;
        } else i += 1;
      }
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
    i += 1;
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
};

// Extracts the balanced parenthesized body starting at `openIndex`.
const extractBalancedParens = (text: string, openIndex: number): string | undefined => {
  if (text[openIndex] !== "(") return undefined;
  let depth = 0;
  let i = openIndex;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'") {
      i += 1;
      while (i < text.length) {
        if (text[i] === "'" && text[i + 1] === "'") i += 2;
        else if (text[i] === "'") {
          i += 1;
          break;
        } else i += 1;
      }
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < text.length) {
        if (text[i] === '"' && text[i + 1] === '"') i += 2;
        else if (text[i] === '"') {
          i += 1;
          break;
        } else i += 1;
      }
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(openIndex + 1, i);
    }
    i += 1;
  }
  return undefined;
};

// Reads a single quoted or unquoted SQL identifier from `text` starting at `startIndex`.
const readIdentifier = (
  text: string,
  startIndex = 0
): { readonly name: string; readonly end: number } | undefined => {
  let i = startIndex;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  if (i >= text.length) return undefined;

  if (text[i] === '"') {
    let name = "";
    i += 1;
    while (i < text.length) {
      if (text[i] === '"' && text[i + 1] === '"') {
        name += '"';
        i += 2;
      } else if (text[i] === '"') {
        return { name, end: i + 1 };
      } else {
        name += text[i];
        i += 1;
      }
    }
    return undefined;
  }

  const match = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(text.slice(i));
  if (!match) return undefined;
  return { name: match[0], end: i + match[0].length };
};

// Reads a possibly schema-qualified table name (`"public"."items"` -> `public.items`).
const readQualifiedName = (
  text: string,
  startIndex = 0
): { readonly name: string; readonly end: number } | undefined => {
  const first = readIdentifier(text, startIndex);
  if (!first) return undefined;
  let i = first.end;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  if (text[i] === ".") {
    const second = readIdentifier(text, i + 1);
    if (!second) return undefined;
    return { name: `${first.name}.${second.name}`, end: second.end };
  }
  return first;
};

const TABLE_CONSTRAINT_STARTER =
  /^(?:CONSTRAINT|PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|EXCLUDE|LIKE)\b/i;

const COLUMN_CONSTRAINT_KEYWORD =
  /^(?:NOT|NULL|PRIMARY|UNIQUE|REFERENCES|DEFAULT|CHECK|CONSTRAINT|GENERATED|COLLATE|DEFERRABLE|INITIALLY)\b/i;

// Extracts the data type portion of a column definition, stopping before column constraints.
const parseDataType = (rest: string): string => {
  let depth = 0;
  let i = 0;
  while (i < rest.length) {
    const ch = rest[i];
    if (ch === "'") {
      i += 1;
      while (i < rest.length) {
        if (rest[i] === "'" && rest[i + 1] === "'") i += 2;
        else if (rest[i] === "'") {
          i += 1;
          break;
        } else i += 1;
      }
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < rest.length) {
        if (textAt(rest, i) === '"' && textAt(rest, i + 1) === '"') i += 2;
        else if (rest[i] === '"') {
          i += 1;
          break;
        } else i += 1;
      }
      continue;
    }
    if (ch === "(") {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ")") {
      depth = Math.max(0, depth - 1);
      i += 1;
      continue;
    }
    if (depth === 0 && (i === 0 || /\s/.test(rest[i - 1]))) {
      const slice = rest.slice(i);
      if (COLUMN_CONSTRAINT_KEYWORD.test(slice)) {
        return rest.slice(0, i).replace(/\s+/g, " ").trim();
      }
    }
    i += 1;
  }
  return rest.replace(/\s+/g, " ").trim();
};

const textAt = (value: string, index: number): string => value[index] ?? "";

const parseColumnDefinition = (entry: string): BuildSchemaColumn | undefined => {
  const trimmed = entry.trim();
  if (!trimmed) return undefined;
  if (!trimmed.startsWith('"') && TABLE_CONSTRAINT_STARTER.test(trimmed)) return undefined;
  const ident = readIdentifier(trimmed, 0);
  if (!ident) return undefined;
  const dataType = parseDataType(trimmed.slice(ident.end).trim());
  if (!dataType) return undefined;
  return { name: ident.name, dataType };
};

type MutableTable = {
  name: string;
  readonly columns: Map<string, BuildSchemaColumn>;
};

const unqualifiedLower = (name: string): string => {
  const parts = name.split(".");
  return (parts.at(-1) ?? name).toLowerCase();
};

const findTableKey = (tables: ReadonlyMap<string, MutableTable>, name: string): string => {
  const exact = name.toLowerCase();
  if (tables.has(exact)) return exact;
  const bare = unqualifiedLower(name);
  for (const [key, table] of tables) {
    if (unqualifiedLower(table.name) === bare) return key;
  }
  return exact;
};

const getOrCreateTable = (tables: Map<string, MutableTable>, name: string): MutableTable => {
  const key = findTableKey(tables, name);
  const existing = tables.get(key);
  if (existing) return existing;
  const created: MutableTable = { name, columns: new Map() };
  tables.set(key, created);
  return created;
};

const applyCreateTable = (stmt: string, tables: Map<string, MutableTable>): void => {
  const header =
    /^CREATE\s+(?:(?:GLOBAL|LOCAL)\s+)?(?:TEMPORARY|TEMP|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(
      stmt
    );
  if (!header) return;
  const qualified = readQualifiedName(stmt, header[0].length);
  if (!qualified) return;
  let i = qualified.end;
  while (i < stmt.length && /\s/.test(stmt[i])) i += 1;
  if (stmt[i] !== "(") return;
  const body = extractBalancedParens(stmt, i);
  if (body === undefined) return;

  const table = getOrCreateTable(tables, qualified.name);
  for (const entry of splitTopLevelCommas(body)) {
    const column = parseColumnDefinition(entry);
    if (column) table.columns.set(column.name.toLowerCase(), column);
  }
};

const applyAlterTable = (stmt: string, tables: Map<string, MutableTable>): void => {
  const header = /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?/i.exec(stmt);
  if (!header) return;
  const qualified = readQualifiedName(stmt, header[0].length);
  if (!qualified) return;
  const rest = stmt.slice(qualified.end).trim();
  if (!rest) return;

  for (const action of splitTopLevelCommas(rest)) {
    const addCol =
      /^ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(action) ??
      /^ADD\s+(?!CONSTRAINT\b|PRIMARY\b|FOREIGN\b|UNIQUE\b|CHECK\b|EXCLUDE\b)(?:IF\s+NOT\s+EXISTS\s+)?/i.exec(
        action
      );
    if (addCol) {
      const column = parseColumnDefinition(action.slice(addCol[0].length));
      if (column) {
        const table = getOrCreateTable(tables, qualified.name);
        table.columns.set(column.name.toLowerCase(), column);
      }
      continue;
    }

    const dropCol = /^DROP\s+(?:COLUMN\s+)?(?!CONSTRAINT\b)(?:IF\s+EXISTS\s+)?/i.exec(action);
    if (dropCol) {
      const ident = readIdentifier(action, dropCol[0].length);
      if (ident) {
        const key = findTableKey(tables, qualified.name);
        tables.get(key)?.columns.delete(ident.name.toLowerCase());
      }
      continue;
    }

    const renameCol = /^RENAME\s+(?:COLUMN\s+)?/i.exec(action);
    if (renameCol && !/^RENAME\s+TO\b/i.test(action)) {
      const from = readIdentifier(action, renameCol[0].length);
      if (from) {
        const toMatch = /^\s+TO\s+/i.exec(action.slice(from.end));
        if (toMatch) {
          const to = readIdentifier(action, from.end + toMatch[0].length);
          if (to) {
            const key = findTableKey(tables, qualified.name);
            const table = tables.get(key);
            const existing = table?.columns.get(from.name.toLowerCase());
            if (table && existing) {
              table.columns.delete(from.name.toLowerCase());
              table.columns.set(to.name.toLowerCase(), {
                name: to.name,
                dataType: existing.dataType,
              });
            }
          }
        }
      }
      continue;
    }

    const renameTable = /^RENAME\s+TO\s+/i.exec(action);
    if (renameTable) {
      const next = readIdentifier(action, renameTable[0].length);
      if (next) {
        const oldKey = findTableKey(tables, qualified.name);
        const existing = tables.get(oldKey);
        if (existing) {
          tables.delete(oldKey);
          existing.name = next.name;
          tables.set(next.name.toLowerCase(), existing);
        }
      }
    }
  }
};

const applyDropTable = (stmt: string, tables: Map<string, MutableTable>): void => {
  const header = /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?/i.exec(stmt);
  if (!header) return;
  const tail = stmt
    .slice(header[0].length)
    .replace(/\s+(?:CASCADE|RESTRICT)\s*$/i, "")
    .trim();
  for (const part of splitTopLevelCommas(tail)) {
    const qualified = readQualifiedName(part, 0);
    if (!qualified) continue;
    const key = findTableKey(tables, qualified.name);
    tables.delete(key);
  }
};

const compareNames = (left: string, right: string): number =>
  left.toLowerCase() < right.toLowerCase() ? -1 : left.toLowerCase() > right.toLowerCase() ? 1 : 0;

// Parses an ordered list of SQL migrations into deterministic sorted tables and columns.
export const parseMigrationSchemas = (
  migrations: readonly string[]
): readonly BuildSchemaTable[] => {
  const tables = new Map<string, MutableTable>();
  for (const sql of migrations) {
    const clean = stripSqlComments(sql);
    for (const stmt of splitStatements(clean)) {
      if (/^CREATE\s+/i.test(stmt)) applyCreateTable(stmt, tables);
      else if (/^ALTER\s+TABLE\b/i.test(stmt)) applyAlterTable(stmt, tables);
      else if (/^DROP\s+TABLE\b/i.test(stmt)) applyDropTable(stmt, tables);
    }
  }

  return [...tables.values()]
    .map((table): BuildSchemaTable => ({
      name: table.name,
      columns: [...table.columns.values()].sort((a, b) => compareNames(a.name, b.name)),
    }))
    .sort((a, b) => compareNames(a.name, b.name));
};

// Reads all SQL migration files from the standard migration directories in a workspace, sorted
// deterministically by filename within each directory.
export const readWorkspaceMigrationSql = async (
  workspaceDir: string
): Promise<readonly string[]> => {
  const chunks: string[] = [];
  for (const segments of MIGRATION_DIRS) {
    const dir = join(workspaceDir, ...segments);
    const names = (await readdir(dir).catch(() => [] as string[]))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    if (names.length === 0) continue;
    const texts = await Promise.all(names.map((name) => readFile(join(dir, name), "utf8")));
    chunks.push(...texts);
  }
  return chunks;
};

// Pure file-only extractor: parses every SQL migration in `workspaceDir` into sorted tables and
// columns. Returns `[]` cleanly when a workspace has no SQL migrations (e.g. `make e2e/fake`).
export const extractWorkspaceSchema = async (
  workspaceDir: string
): Promise<readonly BuildSchemaTable[]> =>
  parseMigrationSchemas(await readWorkspaceMigrationSql(workspaceDir));

// --- Tier checking ---

const normalizeIdent = (ident: string): string =>
  ident
    .split(".")
    .at(-1)!
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-/.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const BARE_NON_PAYMENT_CARD_COL = /^(?:card\s+numbers?|card\s+nos?|card\s+expir(?:y|ation))$/i;

const isBenignNonPaymentCardColumn = (tableName: string, columnName: string): boolean =>
  NON_PAYMENT_CARD.test(normalizeIdent(tableName)) &&
  BARE_NON_PAYMENT_CARD_COL.test(normalizeIdent(columnName));

const formatProblem = (target: string, cause: TierCause, allowedTier: ProjectTier): string => {
  const reason = cause.label.charAt(0).toLowerCase() + cause.label.slice(1);
  if (cause.tier === "cant_build") {
    return `${target} looks like ${reason}, which Schmeide cannot keep in any app. Remove it from your migrations and code, or stop and explain plainly that Schmeide cannot store this information.`;
  }
  return `${target} looks like ${reason}, which is not allowed in this ${allowedTier}-tier app's spec. Remove it from your migrations and code, or stop and explain why it is needed.`;
};

const aboveAllowed = (cause: TierCause, maxRank: number): boolean =>
  TIER_RANK[cause.tier] > maxRank;

// Checks every table and column against DATA_RULES and compound DRIFT_RULES using
// `classifyProjectTier`, returning actionable problem messages naming each offending `table.column`.
export const schemaTierProblems = ({
  tables,
  allowedTier,
}: SchemaTierCheckInput): readonly string[] => {
  if (tables.length === 0) return [];
  const maxRank = maxAllowedRank(allowedTier);
  const problems: string[] = [];
  const seen = new Set<string>();

  const record = (key: string, message: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    problems.push(message);
  };

  for (const table of tables) {
    const bareTable = table.name.split(".").at(-1) ?? table.name;
    const tableOnlyResult = classifyProjectTier({
      planItems: [],
      spreadsheetColumns: [bareTable],
    });
    const tableOnlyRuleIds = new Set(tableOnlyResult.causes.map((cause) => cause.ruleId));

    const flaggedColumnsForTable = new Set<string>();

    for (const column of table.columns) {
      const bareResult = classifyProjectTier({
        planItems: [],
        spreadsheetColumns: [column.name],
      });
      const combinedResult = classifyProjectTier({
        planItems: [],
        spreadsheetColumns: [`${bareTable} ${column.name}`],
      });

      const columnCauses = [
        ...bareResult.causes,
        ...combinedResult.causes.filter(
          (cause) =>
            !tableOnlyRuleIds.has(cause.ruleId) ||
            bareResult.causes.some((bareCause) => bareCause.ruleId === cause.ruleId)
        ),
      ].filter(
        (cause) =>
          !(
            cause.ruleId === "data.payment_cards_and_bank_logins" &&
            isBenignNonPaymentCardColumn(bareTable, column.name)
          )
      );

      for (const cause of columnCauses) {
        if (!aboveAllowed(cause, maxRank)) continue;
        const target = `${table.name}.${column.name}`;
        flaggedColumnsForTable.add(column.name.toLowerCase());
        record(`${target}:${cause.ruleId}`, formatProblem(target, cause, allowedTier));
      }
    }

    // Check table-level name violations (e.g. a `build`-tier app adding an `appointments` or
    // `medical_records` table whose individual column names are generic like `id` / `body`).
    for (const cause of tableOnlyResult.causes) {
      if (!aboveAllowed(cause, maxRank)) continue;
      const alreadyReportedOnColumn = [...seen].some(
        (key) => key.startsWith(`${table.name}.`) && key.endsWith(`:${cause.ruleId}`)
      );
      if (!alreadyReportedOnColumn) {
        record(
          `${table.name}:${cause.ruleId}`,
          formatProblem(`table "${table.name}"`, cause, allowedTier)
        );
      }
    }

    // Whole-table compound drift check (catches e.g. `appointments` + `notes` + `treatment_given`).
    if (!NON_PAYMENT_CARD.test(normalizeIdent(bareTable))) {
      const tablePhrases = [
        bareTable,
        ...table.columns.flatMap((column) => [column.name, `${bareTable} ${column.name}`]),
      ];
      const wholeTableResult = classifyProjectTier({
        planItems: [],
        spreadsheetColumns: tablePhrases,
      });
      for (const cause of wholeTableResult.causes) {
        if (!aboveAllowed(cause, maxRank)) continue;
        const matchedColumn = table.columns.find(
          (column) =>
            cause.matchedText === column.name || cause.matchedText === `${bareTable} ${column.name}`
        );
        if (matchedColumn) {
          if (flaggedColumnsForTable.has(matchedColumn.name.toLowerCase())) continue;
          const target = `${table.name}.${matchedColumn.name}`;
          record(`${target}:${cause.ruleId}`, formatProblem(target, cause, allowedTier));
        } else {
          const alreadyReportedForRule = [...seen].some(
            (key) =>
              (key.startsWith(`${table.name}.`) || key.startsWith(`${table.name}:`)) &&
              key.endsWith(`:${cause.ruleId}`)
          );
          if (!alreadyReportedForRule) {
            record(
              `${table.name}:${cause.ruleId}`,
              formatProblem(`table "${table.name}"`, cause, allowedTier)
            );
          }
        }
      }
    }
  }

  return problems;
};

// Plain-language prompt rules placed beside INTERFACE_RULES in `buildPrompt` (#265).
export const tierPromptRules = (tier: ProjectTier): string => {
  const tierLine =
    tier === "guardrails"
      ? "Data boundaries (project tier: guardrails): This app may keep the personal or business records explicitly described in the spec (such as customer contacts, bookings, or invoices), and nothing beyond them."
      : `Data boundaries (project tier: ${tier}): Keep only the operational data described in the spec.`;
  const extraBuildRule =
    tier === "guardrails"
      ? ""
      : "\n- Do NOT add unrequested personal details (such as customer emails, phone numbers, home or street addresses, or dates of birth) to the database schema.";
  return `${tierLine}
- Never add tables or columns to the database schema for:
  - clinical or medical records, patient notes, diagnoses, prescriptions, or medication dosing;
  - stored payment card numbers, CVV/security codes, card expiry dates, or bank login credentials;
  - government IDs, Social Security numbers (SSNs), passport numbers or scans, driver's license scans, or biometrics.${extraBuildRule}
- Schmeide checks every migration's tables and columns against these boundaries after the build. If a request asks for data this app cannot keep, stop and explain plainly that Schmeide cannot store it rather than renaming columns or working around the rule.`;
};

export const CHECKING_SCHEMA = "Checking that the database keeps only what the spec allows";
export const SCHEMA_OK = "The database keeps only what the spec allows";
export const schemaNotOk = (count: number): string =>
  `The database adds information the app may not keep (${count} ${count === 1 ? "problem" : "problems"})`;

export const schemaReport = (problems: readonly string[]): string =>
  listReport(
    "Schmeide's check of the database schema against the app's allowed data found:",
    problems
  );
