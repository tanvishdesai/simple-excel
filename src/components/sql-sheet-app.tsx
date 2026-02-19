"use client";

import Papa from "papaparse";
import { ChangeEvent, KeyboardEvent, useMemo, useState } from "react";
import { useSpreadsheet } from "@/hooks/useSpreadsheet";
import { cellToA1, columnIndexToLabel, keyForCell, MAGIC_TRIGGER } from "@/lib/spreadsheet";

export function SqlSheetApp() {
  const {
    rawCells,
    displayCells,
    formulas,
    spills,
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
  } = useSpreadsheet();

  const [selected, setSelected] = useState({ row: 1, col: 0 });
  const [draftByCell, setDraftByCell] = useState<Record<string, string>>({});

  const selectedLabel = useMemo(
    () => cellToA1(selected.row, selected.col),
    [selected.col, selected.row],
  );
  const selectedKey = useMemo(
    () => keyForCell(selected.row, selected.col),
    [selected.col, selected.row],
  );
  const editorValue =
    draftByCell[selectedKey] ?? rawCells[selected.row]?.[selected.col] ?? "";

  const selectedFormula = formulas[selectedKey];

  const handleApply = async () => {
    await setCellValue(selected.row, selected.col, editorValue);
    setDraftByCell((previous) => {
      if (!(selectedKey in previous)) {
        return previous;
      }
      const next = { ...previous };
      delete next[selectedKey];
      return next;
    });
  };

  const onFormulaKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void handleApply();
    }
  };

  const onCsvUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    Papa.parse<string[]>(file, {
      skipEmptyLines: false,
      complete: (result) => {
        const rows = (result.data as string[][]).map((row) =>
          row.map((value) => (typeof value === "string" ? value : String(value ?? ""))),
        );
        importCsvRows(rows);
      },
    });

    event.target.value = "";
  };

  return (
    <main className="min-h-screen bg-slate-50 p-4 text-slate-900">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-4">
        <header className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h1 className="text-2xl font-semibold">SQL-Sheet AI</h1>
          <p className="mt-1 text-sm text-slate-600">
            Type normal values in cells. Prefix with{" "}
            <code className="rounded bg-slate-100 px-1 py-0.5">{MAGIC_TRIGGER}</code>{" "}
            to generate SQL from natural language and execute it against DuckDB.
          </p>
        </header>

        {!isDbReady && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Initializing DuckDB-Wasm runtime...
          </div>
        )}

        {error && (
          <div className="flex items-start justify-between rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-900">
            <p>{error}</p>
            <button
              type="button"
              onClick={clearError}
              className="ml-3 rounded border border-rose-300 bg-white px-2 py-0.5 text-xs"
            >
              Dismiss
            </button>
          </div>
        )}

        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={addRow}
              className="rounded border border-slate-300 bg-white px-3 py-1 text-sm hover:bg-slate-50 disabled:opacity-50"
              disabled={isBusy}
            >
              Add row
            </button>
            <button
              type="button"
              onClick={addColumn}
              className="rounded border border-slate-300 bg-white px-3 py-1 text-sm hover:bg-slate-50 disabled:opacity-50"
              disabled={isBusy}
            >
              Add column
            </button>
            <button
              type="button"
              onClick={() => void recalculateAll()}
              className="rounded border border-slate-300 bg-white px-3 py-1 text-sm hover:bg-slate-50 disabled:opacity-50"
              disabled={isBusy || !isDbReady}
            >
              Recalculate formulas
            </button>
            <label className="cursor-pointer rounded border border-slate-300 bg-white px-3 py-1 text-sm hover:bg-slate-50">
              Import CSV
              <input type="file" accept=".csv,text/csv" onChange={onCsvUpload} className="hidden" />
            </label>
            {isBusy && <span className="text-sm text-slate-500">Running...</span>}
          </div>

          <div className="mt-4 grid gap-3 md:grid-cols-[200px_1fr_auto]">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Selected cell
              </p>
              <p className="mt-1 font-mono text-lg">{selectedLabel}</p>
            </div>
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Formula / value
              </p>
              <input
                value={editorValue}
                onChange={(event) =>
                  setDraftByCell((previous) => ({
                    ...previous,
                    [selectedKey]: event.target.value,
                  }))
                }
                onKeyDown={onFormulaKeyDown}
                className="mt-1 w-full rounded border border-slate-300 px-3 py-2 font-mono text-sm outline-none ring-sky-200 focus:ring"
                placeholder={`${MAGIC_TRIGGER} total sales by month`}
              />
            </div>
            <div className="self-end">
              <button
                type="button"
                onClick={() => void handleApply()}
                disabled={isBusy}
                className="rounded bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                Apply to {selectedLabel}
              </button>
            </div>
          </div>

          {selectedFormula && (
            <p className="mt-2 text-xs text-slate-600">
              Stored SQL formula for {selectedLabel}:{" "}
              <code className="rounded bg-slate-100 px-1 py-0.5">{selectedFormula.sql}</code>
            </p>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="overflow-auto">
            <table className="border-collapse text-sm">
              <thead>
                <tr>
                  <th className="sticky left-0 top-0 z-20 border border-slate-200 bg-slate-100 px-2 py-1 text-right text-xs font-semibold text-slate-500">
                    #
                  </th>
                  {(displayCells[0] ?? []).map((_, colIndex) => (
                    <th
                      key={`column-${colIndex}`}
                      className="sticky top-0 z-10 border border-slate-200 bg-slate-100 px-3 py-1 text-center text-xs font-semibold text-slate-500"
                    >
                      {columnIndexToLabel(colIndex)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {displayCells.map((row, rowIndex) => (
                  <tr key={`row-${rowIndex}`}>
                    <th className="sticky left-0 z-10 border border-slate-200 bg-slate-100 px-2 py-1 text-right text-xs font-semibold text-slate-500">
                      {rowIndex + 1}
                    </th>
                    {row.map((value, colIndex) => {
                      const key = keyForCell(rowIndex, colIndex);
                      const isSelected =
                        selected.row === rowIndex && selected.col === colIndex;
                      const isFormulaCell = Boolean(formulas[key]);
                      const isSpilledCell = Boolean(spills[key]) && !isFormulaCell;
                      return (
                        <td key={key} className="border border-slate-200">
                          <button
                            type="button"
                            onClick={() => setSelected({ row: rowIndex, col: colIndex })}
                            className={[
                              "h-9 min-w-32 max-w-56 px-2 text-left align-top font-mono text-xs",
                              "truncate",
                              isSelected
                                ? "bg-sky-100 ring-2 ring-inset ring-sky-400"
                                : "bg-white hover:bg-slate-50",
                              isFormulaCell ? "text-indigo-700" : "",
                              isSpilledCell ? "text-emerald-700" : "",
                            ].join(" ")}
                            title={value}
                          >
                            {value || "\u00A0"}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-600">
              Data table schema
            </h2>
            <ul className="mt-2 space-y-1 text-sm">
              {schema.map((column) => (
                <li key={`${column.name}-${column.index}`} className="font-mono">
                  {column.name} <span className="text-slate-500">({column.type})</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-600">
              Last generated SQL
            </h2>
            {lastGeneratedSql ? (
              <>
                <p className="mt-2 text-xs text-slate-500">
                  Prompt: <span className="font-medium text-slate-700">{lastPrompt}</span>
                </p>
                <pre className="mt-2 overflow-auto rounded bg-slate-900 p-3 text-xs text-slate-100">
                  <code>{lastGeneratedSql}</code>
                </pre>
              </>
            ) : (
              <p className="mt-2 text-sm text-slate-500">
                No AI SQL generated yet. Enter a prompt with {MAGIC_TRIGGER}.
              </p>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
