"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  coerceDisplayValue,
  columnIndexToLabel,
  createEmptyGrid,
  csvRowsToGrid,
  ensureGridSize,
  isReadOnlySql,
  keyForCell,
  parseMagicPrompt,
  parseSheetToTable,
  quoteIdentifier,
  stripSqlCodeFence,
  TableColumnSchema,
  toSqlLiteral,
} from "@/lib/spreadsheet";

interface FormulaDefinition {
  prompt: string;
  sql: string;
}

interface SpillCell {
  source: string;
  value: string;
}

interface SpreadsheetModel {
  cells: string[][];
  formulas: Record<string, FormulaDefinition>;
  spills: Record<string, SpillCell>;
}

type CellRow = Record<string, unknown>;

function cloneModel(model: SpreadsheetModel): SpreadsheetModel {
  return {
    cells: model.cells.map((row) => [...row]),
    formulas: { ...model.formulas },
    spills: { ...model.spills },
  };
}

function parseCellKey(key: string): { row: number; col: number } {
  const [row, col] = key.split(":").map((value) => Number(value));
  return { row, col };
}

function toCellRows(cells: string[][], spills: Record<string, SpillCell>) {
  const rows: string[] = [];
  for (let row = 0; row < cells.length; row += 1) {
    const current = cells[row] ?? [];
    for (let col = 0; col < current.length; col += 1) {
      const key = keyForCell(row, col);
      const value = spills[key]?.value ?? current[col] ?? "";
      if (value.trim() === "") {
        continue;
      }
      const cellRef = `${columnIndexToLabel(col)}${row + 1}`;
      rows.push(`('${cellRef}', ${row + 1}, ${col + 1}, '${value.replaceAll("'", "''")}')`);
    }
  }
  return rows;
}

function normalizeRow(row: unknown): CellRow {
  if (!row || typeof row !== "object") {
    return {};
  }

  if ("toJSON" in row && typeof row.toJSON === "function") {
    const json = row.toJSON();
    if (json && typeof json === "object") {
      return json as CellRow;
    }
    return {};
  }

  return row as CellRow;
}

function overlaySpills(
  cells: string[][],
  spills: Record<string, SpillCell>,
): string[][] {
  let next = cells.map((row) => [...row]);
  for (const [key, spill] of Object.entries(spills)) {
    const { row, col } = parseCellKey(key);
    next = ensureGridSize(next, row + 1, col + 1);
    next[row][col] = spill.value;
  }
  return next;
}

export function useSpreadsheet() {
  const [model, setModel] = useState<SpreadsheetModel>(() => ({
    cells: createEmptyGrid(),
    formulas: {},
    spills: {},
  }));
  const [isDbReady, setIsDbReady] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastPrompt, setLastPrompt] = useState("");
  const [lastGeneratedSql, setLastGeneratedSql] = useState("");

  const dbRef = useRef<import("@duckdb/duckdb-wasm").AsyncDuckDB | null>(null);
  const connRef = useRef<
    import("@duckdb/duckdb-wasm").AsyncDuckDBConnection | null
  >(null);
  const duckdbModuleRef = useRef<typeof import("@duckdb/duckdb-wasm") | null>(
    null,
  );
  const workerRef = useRef<Worker | null>(null);
  const modelRef = useRef(model);

  useEffect(() => {
    modelRef.current = model;
  }, [model]);

  useEffect(() => {
    let cancelled = false;

    const initialize = async () => {
      try {
        const duckdbModule = (await import(
          "@duckdb/duckdb-wasm/dist/duckdb-browser.mjs"
        )) as typeof import("@duckdb/duckdb-wasm");
        duckdbModuleRef.current = duckdbModule;

        const bundles = duckdbModule.getJsDelivrBundles();
        const bundle = await duckdbModule.selectBundle(bundles);
        const workerUrl = URL.createObjectURL(
          new Blob([`importScripts("${bundle.mainWorker}");`], {
            type: "text/javascript",
          }),
        );

        const worker = new Worker(workerUrl);
        workerRef.current = worker;

        const logger = new duckdbModule.ConsoleLogger(
          duckdbModule.LogLevel.WARNING,
        );
        const db = new duckdbModule.AsyncDuckDB(logger, worker);
        await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
        const connection = await db.connect();
        URL.revokeObjectURL(workerUrl);

        if (cancelled) {
          await connection.close();
          await db.terminate();
          worker.terminate();
          return;
        }

        dbRef.current = db;
        connRef.current = connection;
        setIsDbReady(true);
        setError(null);
      } catch (setupError) {
        setError(
          setupError instanceof Error
            ? setupError.message
            : "Failed to initialize DuckDB-Wasm.",
        );
      }
    };

    void initialize();

    return () => {
      cancelled = true;
      const cleanup = async () => {
        if (connRef.current) {
          await connRef.current.close().catch(() => undefined);
          connRef.current = null;
        }
        if (dbRef.current) {
          await dbRef.current.terminate().catch(() => undefined);
          dbRef.current = null;
        }
        if (workerRef.current) {
          workerRef.current.terminate();
          workerRef.current = null;
        }
      };

      void cleanup();
    };
  }, []);

  const syncDatabase = useCallback(
    async (draft: SpreadsheetModel): Promise<TableColumnSchema[]> => {
      const conn = connRef.current;
      if (!conn) {
        throw new Error("DuckDB connection is not ready yet.");
      }

      const table = parseSheetToTable(draft.cells);
      await conn.query("DROP TABLE IF EXISTS data");
      const columnSql = table.columns
        .map((column) => `${quoteIdentifier(column.name)} ${column.type}`)
        .join(", ");
      await conn.query(`CREATE TABLE data (${columnSql})`);

      const dataRows = table.rows.filter((row) =>
        row.some((cell) => cell.trim() !== ""),
      );
      if (dataRows.length > 0) {
        const chunkSize = 250;
        for (let index = 0; index < dataRows.length; index += chunkSize) {
          const chunk = dataRows.slice(index, index + chunkSize);
          const valuesSql = chunk
            .map((row) => {
              const rowSql = table.columns
                .map((column) => toSqlLiteral(row[column.index] ?? "", column.type))
                .join(", ");
              return `(${rowSql})`;
            })
            .join(", ");
          await conn.query(`INSERT INTO data VALUES ${valuesSql}`);
        }
      }

      await conn.query("DROP TABLE IF EXISTS cells");
      await conn.query(
        "CREATE TABLE cells (cell TEXT, row_index INTEGER, col_index INTEGER, value TEXT)",
      );
      const cellRows = toCellRows(draft.cells, draft.spills);
      if (cellRows.length > 0) {
        const chunkSize = 500;
        for (let index = 0; index < cellRows.length; index += chunkSize) {
          const chunk = cellRows.slice(index, index + chunkSize).join(", ");
          await conn.query(
            `INSERT INTO cells (cell, row_index, col_index, value) VALUES ${chunk}`,
          );
        }
      }

      return table.columns;
    },
    [],
  );

  const executeFormulas = useCallback(
    async (draft: SpreadsheetModel) => {
      const conn = connRef.current;
      if (!conn) {
        throw new Error("DuckDB connection is not ready yet.");
      }

      const nextSpills: Record<string, SpillCell> = {};
      const formulaEntries = Object.entries(draft.formulas).sort(([a], [b]) =>
        a.localeCompare(b, undefined, { numeric: true }),
      );

      for (const [source, formula] of formulaEntries) {
        if (!isReadOnlySql(formula.sql)) {
          nextSpills[source] = { source, value: "#BLOCKED" };
          continue;
        }

        const { row, col } = parseCellKey(source);

        try {
          const result = await conn.query(formula.sql);
          const columns = result.schema.fields.map((field) => field.name);
          const records = result.toArray().map((record) => normalizeRow(record));

          if (records.length === 0 || columns.length === 0) {
            nextSpills[source] = { source, value: "" };
            continue;
          }

          draft.cells = ensureGridSize(
            draft.cells,
            row + records.length,
            col + columns.length,
          );

          for (let rowOffset = 0; rowOffset < records.length; rowOffset += 1) {
            const record = records[rowOffset];
            for (
              let columnOffset = 0;
              columnOffset < columns.length;
              columnOffset += 1
            ) {
              const name = columns[columnOffset];
              const target = keyForCell(row + rowOffset, col + columnOffset);
              nextSpills[target] = {
                source,
                value: coerceDisplayValue(record[name]),
              };
            }
          }
        } catch {
          nextSpills[source] = { source, value: "#ERROR" };
        }
      }

      return nextSpills;
    },
    [],
  );

  const requestSql = useCallback(
    async (prompt: string, columns: TableColumnSchema[]) => {
      const response = await fetch("/api/text-to-sql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prompt,
          schema: {
            table: "data",
            columns: columns.map((column) => ({
              name: column.name,
              type: column.type,
            })),
            helperTables: [
              {
                table: "cells",
                columns: [
                  { name: "cell", type: "TEXT" },
                  { name: "row_index", type: "INTEGER" },
                  { name: "col_index", type: "INTEGER" },
                  { name: "value", type: "TEXT" },
                ],
              },
            ],
          },
        }),
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as
          | { error?: string }
          | null;
        throw new Error(payload?.error ?? "Failed to generate SQL with Gemini.");
      }

      const payload = (await response.json()) as { sql?: string };
      const sql = stripSqlCodeFence(payload.sql ?? "");
      if (!sql) {
        throw new Error("Gemini returned an empty SQL response.");
      }
      if (!isReadOnlySql(sql)) {
        throw new Error("Gemini returned non-read-only SQL. Query was blocked.");
      }
      return sql;
    },
    [],
  );

  const recalculateAll = useCallback(
    async (nextDraft?: SpreadsheetModel) => {
      const draft = nextDraft ? cloneModel(nextDraft) : cloneModel(modelRef.current);
      draft.spills = {};

      if (!isDbReady) {
        setModel(draft);
        return;
      }

      setIsBusy(true);
      setError(null);
      try {
        await syncDatabase(draft);
        draft.spills = await executeFormulas(draft);
        setModel(draft);
      } catch (calcError) {
        setModel(draft);
        setError(
          calcError instanceof Error
            ? calcError.message
            : "Failed to recalculate spreadsheet formulas.",
        );
      } finally {
        setIsBusy(false);
      }
    },
    [executeFormulas, isDbReady, syncDatabase],
  );

  const setCellValue = useCallback(
    async (row: number, col: number, input: string) => {
      const draft = cloneModel(modelRef.current);
      draft.cells = ensureGridSize(draft.cells, row + 1, col + 1);
      draft.cells[row][col] = input;
      draft.spills = {};

      const cellKey = keyForCell(row, col);
      const prompt = parseMagicPrompt(input);
      if (!prompt) {
        delete draft.formulas[cellKey];
      }

      if (!isDbReady) {
        setModel(draft);
        return;
      }

      setIsBusy(true);
      setError(null);

      try {
        const schema = await syncDatabase(draft);
        if (prompt) {
          const sql = await requestSql(prompt, schema);
          draft.formulas[cellKey] = { prompt, sql };
          setLastPrompt(prompt);
          setLastGeneratedSql(sql);
        }

        await syncDatabase(draft);
        draft.spills = await executeFormulas(draft);
        setModel(draft);
      } catch (calcError) {
        setModel(draft);
        setError(
          calcError instanceof Error
            ? calcError.message
            : "Failed to update the selected cell.",
        );
      } finally {
        setIsBusy(false);
      }
    },
    [executeFormulas, isDbReady, requestSql, syncDatabase],
  );

  const addRow = useCallback(() => {
    const draft = cloneModel(modelRef.current);
    const width = Math.max(...draft.cells.map((row) => row.length), 1);
    draft.cells = ensureGridSize(draft.cells, draft.cells.length + 1, width);
    void recalculateAll(draft);
  }, [recalculateAll]);

  const addColumn = useCallback(() => {
    const draft = cloneModel(modelRef.current);
    const width = Math.max(...draft.cells.map((row) => row.length), 1);
    draft.cells = ensureGridSize(draft.cells, draft.cells.length, width + 1);
    if (!draft.cells[0][width]) {
      draft.cells[0][width] = `col_${columnIndexToLabel(width).toLowerCase()}`;
    }
    void recalculateAll(draft);
  }, [recalculateAll]);

  const importCsvRows = useCallback(
    (rows: string[][]) => {
      const draft: SpreadsheetModel = {
        cells: csvRowsToGrid(rows),
        formulas: {},
        spills: {},
      };
      setLastPrompt("");
      setLastGeneratedSql("");
      void recalculateAll(draft);
    },
    [recalculateAll],
  );

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const displayCells = useMemo(
    () => overlaySpills(model.cells, model.spills),
    [model.cells, model.spills],
  );

  const schema = useMemo(() => parseSheetToTable(model.cells).columns, [model.cells]);

  return {
    rawCells: model.cells,
    displayCells,
    formulas: model.formulas,
    spills: model.spills,
    schema,
    isDbReady,
    isBusy,
    error,
    lastPrompt,
    lastGeneratedSql,
    setCellValue,
    addRow,
    addColumn,
    recalculateAll,
    importCsvRows,
    clearError,
  };
}
