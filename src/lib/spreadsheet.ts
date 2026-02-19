export const MAGIC_TRIGGER = "??";
export const DEFAULT_ROW_COUNT = 20;
export const DEFAULT_COLUMN_COUNT = 8;

export type DuckColumnType = "DOUBLE" | "BOOLEAN" | "TEXT";

export interface TableColumnSchema {
  index: number;
  name: string;
  type: DuckColumnType;
}

export interface ParsedSheetTable {
  columns: TableColumnSchema[];
  rows: string[][];
}

const NUMBER_PATTERN = /^-?(?:\d+\.?\d*|\.\d+)$/;
const BOOLEAN_PATTERN = /^(true|false|1|0)$/i;

export function createEmptyGrid(
  rows = DEFAULT_ROW_COUNT,
  cols = DEFAULT_COLUMN_COUNT,
): string[][] {
  const grid = Array.from({ length: rows }, () => Array(cols).fill(""));
  for (let col = 0; col < cols; col += 1) {
    grid[0][col] = `col_${columnIndexToLabel(col).toLowerCase()}`;
  }
  return grid;
}

export function cloneGrid(cells: string[][]): string[][] {
  return cells.map((row) => [...row]);
}

export function ensureGridSize(
  cells: string[][],
  minRows: number,
  minCols: number,
): string[][] {
  const next = cloneGrid(cells);
  const rowCount = Math.max(next.length, minRows);

  while (next.length < rowCount) {
    next.push(Array(minCols).fill(""));
  }

  for (let row = 0; row < rowCount; row += 1) {
    const existing = next[row] ?? [];
    if (existing.length < minCols) {
      next[row] = [...existing, ...Array(minCols - existing.length).fill("")];
    }
  }

  if (next[0]) {
    for (let col = 0; col < minCols; col += 1) {
      if (!next[0][col]) {
        next[0][col] = `col_${columnIndexToLabel(col).toLowerCase()}`;
      }
    }
  }

  return next;
}

export function columnIndexToLabel(index: number): string {
  let value = "";
  let working = index;
  while (working >= 0) {
    value = String.fromCharCode((working % 26) + 65) + value;
    working = Math.floor(working / 26) - 1;
  }
  return value;
}

export function cellToA1(row: number, col: number): string {
  return `${columnIndexToLabel(col)}${row + 1}`;
}

export function keyForCell(row: number, col: number): string {
  return `${row}:${col}`;
}

export function parseMagicPrompt(value: string): string | null {
  const trimmedStart = value.trimStart();
  if (!trimmedStart.startsWith(MAGIC_TRIGGER)) {
    return null;
  }

  const prompt = trimmedStart.slice(MAGIC_TRIGGER.length).trim();
  return prompt.length > 0 ? prompt : null;
}

export function parseSheetToTable(cells: string[][]): ParsedSheetTable {
  const columnCount = Math.max(...cells.map((row) => row.length), 1);
  const headerRow = cells[0] ?? [];
  const seen = new Set<string>();

  const columns: TableColumnSchema[] = Array.from(
    { length: columnCount },
    (_, index) => {
      const normalized = normalizeColumnName(
        headerRow[index] ?? `col_${index + 1}`,
        index,
      );
      let unique = normalized;
      let suffix = 2;
      while (seen.has(unique)) {
        unique = `${normalized}_${suffix}`;
        suffix += 1;
      }
      seen.add(unique);

      const values = cells
        .slice(1)
        .map((row) => row[index] ?? "")
        .filter((value) => value.trim() !== "");

      return {
        index,
        name: unique,
        type: inferColumnType(values),
      };
    },
  );

  const rows = cells.slice(1).map((row) => {
    const normalized = Array.from({ length: columnCount }, (_, col) => {
      return row[col] ?? "";
    });
    return normalized;
  });

  return { columns, rows };
}

function normalizeColumnName(value: string, index: number): string {
  const trimmed = value.trim();
  const fallback = `col_${index + 1}`;
  const raw = trimmed.length > 0 ? trimmed : fallback;
  const snakeCase = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const safe = snakeCase.length > 0 ? snakeCase : fallback;
  return safe.replace(/^[^a-z_]+/, "col_");
}

function inferColumnType(values: string[]): DuckColumnType {
  if (values.length === 0) {
    return "TEXT";
  }

  const isNumberOnly = values.every((value) => NUMBER_PATTERN.test(value.trim()));
  if (isNumberOnly) {
    return "DOUBLE";
  }

  const isBooleanOnly = values.every((value) =>
    BOOLEAN_PATTERN.test(value.trim()),
  );
  if (isBooleanOnly) {
    return "BOOLEAN";
  }

  return "TEXT";
}

export function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

export function toSqlLiteral(value: string, columnType: DuckColumnType): string {
  const trimmed = value.trim();
  if (trimmed === "") {
    return "NULL";
  }

  if (columnType === "DOUBLE") {
    return NUMBER_PATTERN.test(trimmed) ? trimmed : "NULL";
  }

  if (columnType === "BOOLEAN") {
    const normalized = trimmed.toLowerCase();
    if (normalized === "true" || normalized === "1") {
      return "TRUE";
    }
    if (normalized === "false" || normalized === "0") {
      return "FALSE";
    }
    return "NULL";
  }

  return `'${trimmed.replaceAll("'", "''")}'`;
}

export function coerceDisplayValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function stripSqlCodeFence(sql: string): string {
  return sql
    .replace(/```sql/gi, "")
    .replace(/```/g, "")
    .trim();
}

export function isReadOnlySql(sql: string): boolean {
  return /^\s*(with|select)\b/i.test(sql.trim());
}

export function csvRowsToGrid(
  rows: string[][],
  minRows = DEFAULT_ROW_COUNT,
  minCols = DEFAULT_COLUMN_COUNT,
): string[][] {
  const rowCount = Math.max(rows.length, minRows);
  const colCount = Math.max(
    rows.reduce((max, row) => Math.max(max, row.length), 0),
    minCols,
  );

  const grid = Array.from({ length: rowCount }, () => Array(colCount).fill(""));
  for (let row = 0; row < rows.length; row += 1) {
    for (let col = 0; col < rows[row].length; col += 1) {
      grid[row][col] = rows[row][col] ?? "";
    }
  }

  if (!grid[0].some((cell) => cell.trim() !== "")) {
    for (let col = 0; col < colCount; col += 1) {
      grid[0][col] = `col_${columnIndexToLabel(col).toLowerCase()}`;
    }
  }

  return grid;
}
