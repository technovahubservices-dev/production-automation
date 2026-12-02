import express from "express";
import rateLimit from "express-rate-limit";
import multer from "multer";
import mongoose from "mongoose";
import PDFDocument from "pdfkit";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { unlink, open } from "node:fs/promises";
import { join } from "node:path";
import { config, jobLifetime, MiB, uploadLimits } from "./config.mjs";
import { buildQuery } from "./query.mjs";
import { businessContext, drillPredicate, refreshDeadlines, summarizeBusiness } from "./business.mjs";
import { openScratch, requireDisk, scratchBudget } from "./scratch.mjs";
import { streamWorksheet } from "./export.mjs";
import { parseBusinessDate } from "../../../shared/smart-dashboard-semantics.mjs";
export function createRouter({ uploads, Workbook, DataRow, jobs }) {
  const app = express.Router();
  app.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.use(rateLimit({ windowMs: 60000, limit: 180, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => String(req.user._id) }));
  const requireJobSlot = jobs.reserveUpload;
  let exportActive = false;
  function reserveExport(_req, res, next) {
    if (exportActive) return res.status(429).json({ error: "An export is in progress. Try again shortly." });
    exportActive = true;
    const timeout = setTimeout(() => res.destroy(), config.timeout);
    const release = () => {
      clearTimeout(timeout);
      exportActive = false;
    };
    res.once("close", release);
    next();
  }
  const activeQueries = new Set();
  async function withScratch(sheet, res, operation, sortBytes = 0, lane = "records") {
    if (activeQueries.has(lane)) throw Object.assign(Error("A large worksheet query is running. Try again shortly."), { status: 429 });
    activeQueries.add(lane);
    const path = join(uploads, "query-" + randomUUID() + ".sqlite");
    const budget = scratchBudget(sheet.rowCount, 0) + 3 * sortBytes;
    const controller = new AbortController();
    const close = () => controller.abort();
    res.once("close", close);
    try {
      await requireDisk(uploads, budget);
      return await operation(path, controller.signal, budget);
    } catch (error) {
      if (error.errcode === 13 || error.code === "ENOSPC") {
        throw Object.assign(Error("Temporary space for this query ran out. Try a narrower filter."), { status: 507 });
      }
      throw error;
    } finally {
      res.off("close", close);
      await unlink(path).catch(() => {});
      activeQueries.delete(lane);
    }
  }
  async function* scan(match, keys, signal, limit = config.queryTimeout, pageOptions = {}) {
    const projection = keys ? Object.fromEntries(keys.map((key) => ["values." + key, 1])) : { values: 1 };
    const cursor = DataRow.collection.find(match, {
      projection: { ...projection, rowNumber: 1, _id: 0 },
      sort: { rowNumber: 1 }, batchSize: keys ? 64 : 8, maxTimeMS: limit, signal, ...pageOptions,
    });
    try {
      for await (const row of cursor) yield { rowNumber: row.rowNumber, values: row.values || {} };
    } finally {
      await cursor.close();
    }
  }
  async function* queryRows(match, keys, signal) {
    const deadline = AbortSignal.timeout(config.queryTimeout);
    try {
      yield* scan(match, keys, AbortSignal.any([signal, deadline]));
    } catch (error) {
      if (deadline.aborted && !signal.aborted) {
        throw Object.assign(Error("The worksheet query timed out. Try a narrower filter."), { status: 503 });
      }
      throw error;
    }
  }
  function worksheetQuery(req) {
    const context = businessContext(req.sheet);
    const keys = new Set(context.dates.map((column) => column.key));
    const query = buildQuery(req.workbook, req.sheet, req.query, keys);
    const parseDate = (row, key) => parseBusinessDate(row.values[key], req.sheet.date1904);
    const filteredDates = (row) => query.dateFilters.every(({ key, op, date }) => {
      const value = parseDate(row, key);
      return value && (op === "eq" ? value === date : op === "gte" ? value >= date : value <= date);
    });
    return { ...query, context, parseDate, filteredDates };
  }
  function matchesSelection(req, query, drill = true) {
    const predicate = drill && req.query.drill !== undefined ? drillPredicate(query.context, req.query.drill) : null;
    return (row) => (!predicate || predicate(row)) && query.filteredDates(row);
  }
  async function indexSelection(path, budget, descending, dates, signal) {
    const worker = new Worker(new URL("./sort-scratch.mjs", import.meta.url), {
      workerData: { path, budget, descending, dates }, resourceLimits: { maxOldGenerationSizeMb: 32 },
    });
    const deadline = AbortSignal.timeout(config.queryTimeout);
    try {
      const [code] = await once(worker, "exit", { signal: AbortSignal.any([signal, deadline]) });
      if (code !== 0) throw Error("The worksheet sort did not finish.");
    } catch (error) {
      await worker.terminate();
      if (deadline.aborted && !signal.aborted) {
        throw Object.assign(Error("The worksheet sort timed out. Try a narrower filter."), { status: 503 });
      }
      throw error;
    }
  }
  async function materialize(req, res, query, operation) {
    const key = req.query.sort;
    const semanticDate = query.dateSort;
    const direction = req.query.direction === "desc" ? "DESC" : "ASC";
    const sortBytes = key && !semanticDate ? Math.min(req.workbook.storedBytes || config.storedMB * MiB, config.storedMB * MiB) : 0;
    const select = matchesSelection(req, query);
    return withScratch(req.sheet, res, async (path, signal, budget) => {
      let db = openScratch(path, budget);
      try {
        db.exec("CREATE TABLE selected (rowNumber INTEGER PRIMARY KEY, kind INTEGER, value); BEGIN");
        const insert = db.prepare("INSERT INTO selected VALUES (?, ?, ?)");
        const candidate = typeof req.query.drill === "string" ? JSON.parse(req.query.drill).key : undefined;
        const extra = req.sheet.columns.find((column) => column.key === candidate)?.key;
        const needsData = req.query.drill !== undefined || query.dateFilters.length;
        const keys = [...new Set([...(needsData ? query.context.keys : []), key, extra].filter(Boolean))];
        let total = 0;
        for await (const row of queryRows(query.match, keys, signal)) {
          if (!select(row)) continue;
          const value = key ? (semanticDate ? query.parseDate(row, key) : row.values[key]) : null;
          const kind = semanticDate ? Number(value == null) :
            value == null ? 0 : typeof value === "number" ? 1 : typeof value === "boolean" ? 3 : 2;
          insert.run(row.rowNumber, kind, value == null ? null : typeof value === "boolean" ? Number(value) : value);
          total++;
        }
        db.exec("COMMIT");
        if (key) {
          db.close();
          db = undefined;
          await indexSelection(path, budget, direction === "DESC", Boolean(semanticDate), signal);
          db = openScratch(path, budget);
        }
        const order = key ? "kind " + (semanticDate ? "ASC" : direction) + ", value " + direction + ", rowNumber" : "rowNumber";
        const page = db.prepare("SELECT rowNumber FROM selected ORDER BY " + order + " LIMIT ? OFFSET ?");
        const ids = db.prepare("SELECT rowNumber FROM selected ORDER BY " + order);
        return await operation({ total, page, ids, signal });
      } finally {
        db?.close();
      }
    }, sortBytes);
  }
  async function orderedRows(match, numbers, signal) {
    if (!numbers.length) return [];
    const rows = await DataRow.collection.find({ ...match, rowNumber: { $in: numbers } }, {
      projection: { values: 1, rowNumber: 1, _id: 0 }, maxTimeMS: config.queryTimeout, signal, batchSize: 8,
    }).toArray();
    const byNumber = new Map(rows.map((row) => [row.rowNumber, row]));
    return numbers.map((number) => byNumber.get(number)).filter(Boolean);
  }
  async function* recordsByNumber(match, ids, signal) {
    let batch = [];
    for (const { rowNumber } of ids) {
      batch.push(rowNumber);
      if (batch.length < 8) continue;
      yield* await orderedRows(match, batch, signal);
      batch = [];
    }
    yield* await orderedRows(match, batch, signal);
  }
  async function sendRows(res, records, page, pageSize, total, signal) {
    res.type("json");
    res.write('{"rows":[');
    let separator = "";
    for await (const row of records) {
      if (!res.write(separator + JSON.stringify(row))) await once(res, "drain", { signal });
      separator = ",";
    }
    res.end('],"total":' + total + ',"page":' + page + ',"pageSize":' + pageSize + '}');
  }
  const upload = multer({
    storage: multer.diskStorage({
      destination: uploads,
      filename: (_req, _file, cb) => cb(null, `${randomUUID()}.xlsx`),
    }),
    limits: { fileSize: uploadLimits.maxUploadBytes + 1, files: 1, fields: 0, headerPairs: 32 },
    fileFilter: (_req, file, cb) => {
      if (!/\.xlsx$/i.test(file.originalname))
        return cb(
          Object.assign(
            Error(
              "Only .xlsx is supported. Convert legacy .xls to .xlsx in Excel first.",
            ),
            { status: 415 },
          ),
        );
      if (
        ![
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "application/octet-stream",
          "application/zip",
        ].includes(file.mimetype)
      )
        return cb(
          Object.assign(Error("Unsupported file content type."), { status: 415 }),
        );
      cb(null, true);
    },
  });
  app.get("/limits", (_req, res) => res.json(uploadLimits));
  app.post(
    "/workbooks",
    rateLimit({ windowMs: 60000, limit: 10, keyGenerator: (req) => String(req.user._id) }),
    requireJobSlot,
    upload.single("file"),
    async (req, res) => {
      if (!req.file) return res.status(400).json({ error: "Choose a workbook." });
      try {
        if (req.file.size > uploadLimits.maxUploadBytes) throw new multer.MulterError("LIMIT_FILE_SIZE");
        const file = await open(req.file.path, "r");
        const signature = Buffer.alloc(4);
        try {
          await file.read(signature, 0, 4, 0);
        } finally {
          await file.close();
        }
        if (!signature.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])))
          throw Object.assign(
            Error("The file is not a valid XLSX ZIP container."),
            { status: 415 },
          );
        if (res.destroyed) { await unlink(req.file.path).catch(() => {}); return; }
        const workbook = await Workbook.create({
          owner: String(req.user._id),
          name: req.file.originalname.slice(0, 200),
          size: req.file.size,
          deadline: new Date(Date.now() + jobLifetime),
        });
        if (res.destroyed) {
          await Workbook.updateOne({ _id: workbook._id }, { $set: { status: "failed", error: "Upload was interrupted. Upload again to retry." } });
          await unlink(req.file.path).catch(() => {});
          return;
        }
        jobs.enqueue(req, String(workbook._id), req.file.path);
        res.status(202).json(workbook);
      } catch (error) {
        await unlink(req.file.path).catch(() => {});
        throw error;
      }
    },
  );
  app.get("/workbooks", async (req, res) => {
    const page = Math.max(1, Math.min(10000, parseInt(req.query.page) || 1));
    const filter = { owner: String(req.user._id) };
    const [items, total] = await Promise.all([
      Workbook.find(filter)
        .select("-sheets -relationships -summaries -cleanupPending")
        .sort({ createdAt: -1 })
        .skip((page - 1) * 20)
        .limit(20)
        .lean(),
      Workbook.countDocuments(filter),
    ]);
    res.json({ items, total, page, pageSize: 20 });
  });
  app.param("id", async (req, res, next, id) => {
    if (!mongoose.isValidObjectId(id))
      return res.status(400).json({ error: "Invalid workbook ID." });
    const workbook = await Workbook.findOne({ _id: id, owner: String(req.user._id) }).select("-summaries -cleanupPending").lean();
    if (!workbook) return res.status(404).json({ error: "Workbook not found." });
    req.workbook = workbook;
    next();
  });
  app.get("/workbooks/:id", (req, res) => res.json(req.workbook));
  app.post("/workbooks/:id/cancel", async (req, res) => {
    if (!await jobs.cancel(String(req.workbook._id))) return res.status(409).json({ error: "This workbook is no longer processing." });
    res.status(202).json({ status: "failed", error: "Processing cancelled. Upload the workbook again to retry." });
  });
  app.param("sheet", (req, res, next, id) => {
    if (req.workbook.status !== "ready")
      return res.status(409).json({ error: "Workbook is not ready." });
    const sheet = req.workbook.sheets.find((s) => String(s.id) === id);
    if (!sheet) return res.status(404).json({ error: "Worksheet not found." });
    req.sheet = sheet;
    next();
  });
  app.get("/workbooks/:id/sheets/:sheet/business", async (req, res) => {
    const query = worksheetQuery(req);
    const unfiltered = !req.query.search && !req.query.filters && !req.query.filterColumn;
    const key = "summaries." + req.sheet.id;
    if (unfiltered) {
      const cached = await Workbook.findById(req.workbook._id).select(key).lean();
      const summary = cached?.summaries?.[req.sheet.id];
      if (summary) return res.json(refreshDeadlines(summary));
    }
    const summary = await withScratch(req.sheet, res, async (path, signal) => {
      async function* filtered() {
        for await (const row of queryRows(query.match, query.context.keys, signal)) {
          if (query.filteredDates(row)) yield row;
        }
      }
      return summarizeBusiness(query.context, filtered(), path);
    }, 0, "summary");
    if (res.destroyed) return;
    if (unfiltered) await Workbook.updateOne({ _id: req.workbook._id, status: "ready" }, { $set: { [key]: summary } });
    res.json(summary);
  });
  app.get("/workbooks/:id/sheets/:sheet/rows", async (req, res) => {
    const query = worksheetQuery(req);
    const page = Math.max(1, Math.min(200000, parseInt(req.query.page) || 1));
    const pageSize = Math.max(1, Math.min(100, parseInt(req.query.pageSize) || 25));
    if (req.query.sort || req.query.drill !== undefined || query.dateFilters.length) {
      return materialize(req, res, query, async (selection) => {
        const ids = selection.page.all(pageSize, (page - 1) * pageSize);
        await sendRows(res, recordsByNumber(query.match, ids, selection.signal), page, pageSize, selection.total, selection.signal);
      });
    }
    const total = req.query.search || req.query.filters || req.query.filterColumn ?
      await DataRow.countDocuments(query.match).maxTimeMS(config.queryTimeout) : req.sheet.rowCount;
    const controller = new AbortController();
    const close = () => controller.abort();
    res.once("close", close);
    try {
      const records = scan(query.match, null, controller.signal, config.queryTimeout, { skip: (page - 1) * pageSize, limit: pageSize });
      await sendRows(res, records, page, pageSize, total, controller.signal);
    } finally {
      res.off("close", close);
    }
  });
  app.get("/workbooks/:id/sheets/:sheet/chart", async (req, res) => {
    const query = worksheetQuery(req);
    const { match } = query;
    if (query.dateFilters.length) {
      const numbers = await withScratch(req.sheet, res, async (_path, signal) => {
        const ids = [];
        for await (const row of queryRows(match, query.context.keys, signal)) {
          if (query.filteredDates(row)) ids.push(row.rowNumber);
        }
        return ids;
      });
      if (res.destroyed) return;
      match.rowNumber = { $in: numbers };
    }
    const column = req.sheet.columns.find((c) => c.key === req.query.column);
    if (!column) return res.status(400).json({ error: "Choose a chart column." });
    const key = `$values.${column.key}`;
    const pipeline =
      column.type === "number"
        ? [
            {
              $match: { ...match, [`values.${column.key}`]: { $type: "number" } },
            },
            {
              $bucketAuto: {
                groupBy: key,
                buckets: 10,
                output: { count: { $sum: 1 } },
              },
            },
          ]
        : [
            { $match: match },
            {
              $group: {
                _id:
                  column.type === "date"
                    ? { $substrBytes: [{ $ifNull: [key, "Missing"] }, 0, 7] }
                    : key,
                count: { $sum: 1 },
              },
            },
            { $sort: { count: -1, _id: 1 } },
            { $limit: 12 },
          ];
    const result = await DataRow.aggregate(pipeline).option({ maxTimeMS: config.queryTimeout, allowDiskUse: false });
    res.json({
      kind:
        column.type === "number"
          ? "distribution"
          : column.type === "date"
            ? "monthly count"
            : "top values",
      column: column.label,
      data: result.map((r) => ({
        label:
          column.type === "number"
            ? `${r._id.min} – ${r._id.max}`
            : String(r._id ?? "Missing"),
        count: r.count,
      })),
    });
  });
  app.get("/workbooks/:id/sheets/:sheet/export.xlsx", reserveExport, async (req, res) => {
    const query = worksheetQuery(req);
    const send = (records) => {
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", 'attachment; filename="worksheet-report.xlsx"');
      return streamWorksheet(res, req.sheet.columns, records);
    };
    if (req.query.sort || req.query.drill !== undefined || query.dateFilters.length) {
      return materialize(req, res, query, ({ ids, signal }) => send(recordsByNumber(query.match, ids.iterate(), signal)));
    }
    const controller = new AbortController();
    const close = () => controller.abort();
    res.once("close", close);
    try {
      await send(scan(query.match, null, controller.signal, config.timeout));
    } finally {
      res.off("close", close);
    }
  });
  app.get("/workbooks/:id/export.pdf", reserveExport, (req, res) => {
    if (req.workbook.status !== "ready") return res.status(409).json({ error: "Workbook is not ready." });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="workbook-summary.pdf"',
    );
    const doc = new PDFDocument({ margin: 45 });
    doc.pipe(res);
    doc.fontSize(22).text("Starlit Smart Dashboard");
    doc
      .fontSize(12)
      .text(req.workbook.name)
      .text(`Status: ${req.workbook.status}`)
      .text("Workbook-wide summary; interactive filters are not applied.");
    for (const sheet of req.workbook.sheets) {
      const context = businessContext(sheet);
      const missing = context.meaningful.reduce((total, column) => total + column.missing, 0);
      doc.moveDown().fontSize(16).text(sheet.name);
      doc
        .fontSize(11)
        .text(
          `${sheet.rowCount} records | ${context.meaningful.length} columns | ${missing} missing cells | ${sheet.duplicateRows} duplicate records`,
        );
      for (const c of context.metrics.filter((c) => c.numericCount)) {
        doc.text(
          `${c.label}: numeric count ${c.numericCount}; sum ${c.sum}; mean ${c.average}; min ${c.min}; max ${c.max}`,
        );
      }
    }
    doc.end();
  });
  app.use((error, req, res, _next) => {
    if (res.destroyed) return;
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const status =
      error instanceof multer.MulterError ? 413 : error.status || 500;
    if (status >= 500 && ![503, 507].includes(status)) console.error("Smart Dashboard:", error.name, error.code);
    res.status(status).json({
      error:
        error.code === "LIMIT_FILE_SIZE" ? "Choose an Excel workbook up to " + config.uploadMB + " MiB." :
          status >= 500 && ![503, 507].includes(status)
            ? "The request could not be completed. Check the API log."
            : error.message,
    });
  });
  return app;
}
