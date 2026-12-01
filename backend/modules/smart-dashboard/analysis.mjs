import ExcelJS from "exceljs";
import Decimal from "decimal.js";
import { createHash } from "node:crypto";
import yauzl from "yauzl";
import { config } from "./config.mjs";
import { orderArchive } from "./archive.mjs";
import { unlink } from "node:fs/promises";
Decimal.set({ precision: 700 });

export async function validateArchive(path) {
  await new Promise((resolve, reject) =>
    yauzl.open(path, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(Error("Invalid XLSX ZIP container."));
      let total = 0,
        count = 0,
        workbook = false,
        settled = false;
      const fail = (message) => {
        if (!settled) {
          settled = true;
          zip.close();
          reject(Error(message));
        }
      };
      zip.on("error", () => fail("Invalid XLSX archive."));
      zip.on("entry", (entry) => {
        count++;
        total += entry.uncompressedSize;
        workbook ||= entry.fileName === "xl/workbook.xml";
        if (total > config.expandedMB * 1024 * 1024 || count > 10000)
          return fail("Workbook exceeds expanded archive limits.");
        if (
          /vbaProject|externalLinks|embeddings/i.test(entry.fileName) ||
          entry.generalPurposeBitFlag & 1
        )
          return fail(
            "Encrypted files, macros, embedded objects and external links are unsupported.",
          );
        zip.readEntry();
      });
      zip.on("end", () => {
        if (!settled) {
          settled = true;
          workbook ? resolve() : reject(Error("Not an XLSX workbook."));
        }
      });
      zip.readEntry();
    }),
  );
}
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
    label: String(header ?? `Column ${index + 1}`).slice(0, 160),
    types: {},
    missing: 0,
    numericCount: 0,
    sum: "0",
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
    column.sum = new Decimal(column.sum).plus(String(value)).toString();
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
  const types = Object.keys(column.types).filter((t) => t !== "missing");
  return {
    ...column,
    type: types.length === 1 ? types[0] : types.length ? "mixed" : "empty",
    average: column.numericCount
      ? new Decimal(column.sum)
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
  { writeBatch = async () => {}, onProgress = async () => {} } = {},
) {
  await validateArchive(path);
  const ordered = await orderArchive(path);
  try {
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(ordered, {
      worksheets: "emit",
      sharedStrings: "cache",
      styles: "cache",
      hyperlinks: "ignore",
    });
    const sheets = [];
    let total = 0;
    let cells = 0;
    for await (const worksheet of reader) {
      if (sheets.length >= config.maxSheets)
        throw Error("Worksheet limit exceeded.");
      const sheet = {
        id: sheets.length,
        name: worksheet.name,
        rowCount: 0,
        columnCount: 0,
        columns: [],
        missingCells: 0,
        duplicateRows: 0,
      };
      let header = false,
        batch = [];
      for await (const row of worksheet) {
        cells += Math.max(row.cellCount, sheet.columns.length);
        if (cells > config.maxCells) throw Error("Workbook exceeds its cell limit.");
        if (row.cellCount > config.maxColumns)
          throw Error("Column limit exceeded.");
        const values = Array.from({ length: row.cellCount }, (_, i) =>
          cellValue(row.getCell(i + 1).value),
        );
        if (!values.some((v) => v !== null)) continue;
        if (!header) {
          sheet.columns = values.map(makeColumn);
          sheet.headerRow = row.number;
          header = true;
          continue;
        }
        if (++total > config.maxRows)
          throw Error("Workbook row limit exceeded.");
        while (sheet.columns.length < values.length) {
          const c = makeColumn(null, sheet.columns.length);
          c.missing = sheet.rowCount;
          c.types.missing = sheet.rowCount;
          sheet.columns.push(c);
        }
        const record = {};
        sheet.columns.forEach((c, i) => {
          record[c.key] = values[i] ?? null;
          accumulate(c, record[c.key]);
        });
        sheet.rowCount++;
        const canonical = Object.values(record);
        while (canonical.length && canonical.at(-1) === null) canonical.pop();
        batch.push({
          sheet: sheet.id,
          rowNumber: row.number,
          values: record,
          hash: createHash("sha256")
            .update(JSON.stringify(canonical))
            .digest("hex"),
        });
        if (batch.length >= 500) {
          await writeBatch(batch);
          batch = [];
          await onProgress(total, sheets.length);
        }
      }
      if (batch.length) await writeBatch(batch);
      sheet.columns = sheet.columns.map(finishColumn);
      sheet.columnCount = sheet.columns.length;
      sheet.missingCells = sheet.columns.reduce((n, c) => n + c.missing, 0);
      sheets.push(sheet);
      await onProgress(total, sheets.length);
    }
    return {
      sheets,
      relationships: potentialRelationships(sheets),
      totalRows: total,
    };
  } finally {
    await unlink(ordered).catch(() => {});
  }
}
