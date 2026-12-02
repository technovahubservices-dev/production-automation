import Decimal from "decimal.js";
import { createHash } from "node:crypto";
import excelUtils from "exceljs/lib/utils/utils.js";
import { config, MiB } from "./config.mjs";
import { readWorksheets } from "./archive.mjs";
import { meaningfulColumns } from "../../../shared/smart-dashboard-semantics.mjs";
Decimal.set({ precision: 700 });

export function cellValue(value) {
  if (value == null) return null;
  if (value instanceof Date)
    return Number.isNaN(+value) ? null : value.toISOString();
  if (typeof value === "object") {
    if ("formula" in value || "sharedFormula" in value)
      return cellValue(value.result);
    if (value.richText) return value.richText.map((x) => x.text).join("");
    if ("text" in value) return String(value.text);
    return null;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return typeof value === "string" ? value.trim() || null : value;
}
function spreadsheetValue(cell, date1904) {
  if (!cell) return null;
  let value = cell.value;
  if (typeof value?.result === "number" && excelUtils.isDateFmt(cell.numFmt)) {
    value = excelUtils.excelToDate(value.result, date1904);
  }
  if (value instanceof Date && !date1904) {
    // ExcelJS uses the modern 1900 offset for all dates, including serial 60.
    const serial = (+value - Date.UTC(1899, 11, 30)) / 86400000;
    if (Math.floor(serial) === 60) return serial;
    if (serial >= 1 && serial < 60) value = new Date(+value + 86400000);
  }
  return cellValue(value);
}
export function valueType(v) {
  return v == null
    ? "missing"
    : typeof v === "number"
      ? "number"
      : typeof v === "boolean"
        ? "boolean"
        : typeof v === "string" &&
            /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:/.test(v) &&
            Number.isFinite(Date.parse(v))
          ? "date"
          : "text";
}
export function makeColumn(header, index) {
  return {
    key: `c${index}`,
    placeholder: header == null,
    label: String(header ?? `Column ${index + 1}`).slice(0, 160),
    types: {},
    missing: 0,
    numericCount: 0,
    sum: new Decimal(0),
    integerSubtotal: 0,
    min: null,
    max: null,
  };
}
export function accumulate(column, value) {
  const type = valueType(value);
  column.types[type] = (column.types[type] || 0) + 1;
  if (type === "missing") column.missing++;
  if (type === "number") {
    column.numericCount++;
    if (Number.isSafeInteger(value) && Number.isSafeInteger(column.integerSubtotal + value)) {
      column.integerSubtotal += value;
    } else column.sum = column.sum.plus(value);
    column.min = column.min == null ? value : Math.min(column.min, value);
    column.max = column.max == null ? value : Math.max(column.max, value);
  }
  if (type === "date") {
    column.dateMin =
      column.dateMin == null || value < column.dateMin ? value : column.dateMin;
    column.dateMax =
      column.dateMax == null || value > column.dateMax ? value : column.dateMax;
  }
}
export function finishColumn(column) {
  const { integerSubtotal, sum, ...profile } = column;
  const total = sum.plus(integerSubtotal);
  const types = Object.keys(profile.types).filter((t) => t !== "missing");
  return {
    ...profile,
    sum: total.toString(),
    type: types.length === 1 ? types[0] : types.length ? "mixed" : "empty",
    average: column.numericCount
      ? total
          .div(column.numericCount)
          .toSignificantDigits(40)
          .toString()
      : null,
  };
}
export function potentialRelationships(sheets) {
  const result = [];
  for (let i = 0; i < sheets.length; i++)
    for (let j = i + 1; j < sheets.length; j++)
      for (const a of sheets[i].columns)
        for (const b of sheets[j].columns) {
          if (result.length >= 100) return result;
          const label = a.label.trim().toLowerCase();
          if (
            label === b.label.trim().toLowerCase() &&
            /(^id$|[ _-]id$|code$|key$)/.test(label) &&
            a.type === b.type &&
            a.type !== "empty"
          )
            result.push({
              fromSheet: sheets[i].id,
              fromColumn: a.key,
              toSheet: sheets[j].id,
              toColumn: b.key,
              label: a.label,
              status: "candidate",
              reason:
                "Matching identifier-like headers and types; values and uniqueness are not verified. No sheets are joined.",
            });
        }
  return result;
}
export async function analyze(
  path,
  { writeBatch = async () => {}, onProgress = async () => {}, scratchPath } = {},
) {
  const sheets = [];
  let total = 0;
  let cells = 0;
  let writtenRows = 0;
  let storedBytes = 0;
  const onArchive = (info) => onProgress({ ...info, rows: total, cells, storedBytes });
  for await (const { worksheet, date1904, stats, sheetCount } of readWorksheets(path, { scratchPath, onArchive })) {
    const sheet = {
      id: sheets.length,
      name: worksheet.name,
      date1904,
      rowCount: 0,
      columnCount: 0,
      columns: [],
      missingCells: 0,
      duplicateRows: 0,
    };
    let header = false;
    let batch = [];
    let batchBytes = 0;
    const progress = () => onProgress({
      ...stats, phase: "reading", rows: writtenRows, cells, storedBytes,
      sheetCount, sheetName: worksheet.name, sheetsFinished: sheets.length,
    });
    const flush = async () => {
      if (batch.length) await writeBatch(batch);
      writtenRows += batch.length;
      batch = [];
      batchBytes = 0;
      await progress();
    };
    await progress();
    for await (const row of worksheet) {
      cells += Math.max(row.cellCount, sheet.columns.length);
      if (cells > config.maxCells) throw Error("Workbook exceeds its cell limit of " + config.maxCells.toLocaleString("en-IN") + ".");
      if (row.cellCount > config.maxColumns)
        throw Error("Column limit exceeded.");
      const values = Array.from({ length: row.cellCount }, (_, i) =>
        spreadsheetValue(row._cells[i], sheet.date1904),
      );
      if (values.some((v) => typeof v === "string" && v.length > 32767)) {
        throw Error("A cell exceeds Excel's 32,767-character limit.");
      }
      if (!values.some((v) => v !== null)) continue;
      if (!header) {
        sheet.columns = values.map(makeColumn);
        sheet.headerRow = row.number;
        header = true;
        continue;
      }
      if (++total > config.maxRows)
        throw Error("Workbook row limit exceeded (" + config.maxRows.toLocaleString("en-IN") + ").");
      while (sheet.columns.length < values.length) {
        const c = makeColumn(null, sheet.columns.length);
        c.missing = sheet.rowCount;
        c.types.missing = sheet.rowCount;
        sheet.columns.push(c);
      }
      const record = {};
      sheet.columns.forEach((c, i) => {
        const value = values[i] ?? null;
        if (value !== null) record[c.key] = value;
        accumulate(c, value);
      });
      sheet.rowCount++;
      const canonical = sheet.columns.map((column) => record[column.key] ?? null);
      while (canonical.length && canonical.at(-1) === null) canonical.pop();
      const json = JSON.stringify(canonical);
      const bytes = Buffer.byteLength(json) + 256 + 12 * Object.keys(record).length;
      if (bytes > MiB) throw Error("An Excel row exceeds the 1 MiB record limit.");
      storedBytes += bytes;
      if (storedBytes > config.storedMB * MiB) {
        throw Error("Workbook records exceed the " + config.storedMB + " MiB data budget after expanding shared values.");
      }
      if (batchBytes + bytes > 2 * MiB) await flush();
      batchBytes += bytes;
      batch.push({
        sheet: sheet.id,
        rowNumber: row.number,
        values: record,
        hash: createHash("sha256")
          .update(json)
          .digest("hex"),
      });
      if (batch.length >= config.batchSize) await flush();
    }
    await flush();
    sheet.columns = sheet.columns.map(finishColumn);
    sheet.columnCount = sheet.columns.length;
    sheet.missingCells = meaningfulColumns(sheet.columns).reduce((n, c) => n + c.missing, 0);
    sheets.push(sheet);
    await progress();
  }
  return {
    sheets,
    relationships: potentialRelationships(sheets),
    totalRows: total,
    totalCells: cells,
    storedBytes,
  };
}
