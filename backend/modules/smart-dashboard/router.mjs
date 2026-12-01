import express from "express";
import rateLimit from "express-rate-limit";
import multer from "multer";
import mongoose from "mongoose";
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { randomUUID } from "node:crypto";
import { mkdir, unlink, open } from "node:fs/promises";
import { config, jobLifetime } from "./config.mjs";
import { buildQuery } from "./query.mjs";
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
  const upload = multer({
    storage: multer.diskStorage({
      destination: uploads,
      filename: (_req, _file, cb) => cb(null, `${randomUUID()}.xlsx`),
    }),
    limits: { fileSize: config.uploadMB * 1024 * 1024, files: 1, fields: 0, headerPairs: 32 },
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
  app.post(
    "/workbooks",
    rateLimit({ windowMs: 60000, limit: 10, keyGenerator: (req) => String(req.user._id) }),
    requireJobSlot,
    upload.single("file"),
    async (req, res) => {
      if (!req.file) return res.status(400).json({ error: "Choose a workbook." });
      try {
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
        .select("-sheets -relationships")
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
    const workbook = await Workbook.findOne({ _id: id, owner: String(req.user._id) }).lean();
    if (!workbook) return res.status(404).json({ error: "Workbook not found." });
    req.workbook = workbook;
    next();
  });
  app.get("/workbooks/:id", (req, res) => res.json(req.workbook));
  app.param("sheet", (req, res, next, id) => {
    if (req.workbook.status !== "ready")
      return res.status(409).json({ error: "Workbook is not ready." });
    const sheet = req.workbook.sheets.find((s) => String(s.id) === id);
    if (!sheet) return res.status(404).json({ error: "Worksheet not found." });
    req.sheet = sheet;
    next();
  });
  app.get("/workbooks/:id/sheets/:sheet/rows", async (req, res) => {
    const { match, sort } = buildQuery(req.workbook, req.sheet, req.query);
    const page = Math.max(1, Math.min(200000, parseInt(req.query.page) || 1));
    const pageSize = Math.max(
      1,
      Math.min(100, parseInt(req.query.pageSize) || 25),
    );
    const [rows, total] = await Promise.all([
      DataRow.find(match)
        .sort(sort)
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .select("values rowNumber -_id")
        .lean()
        .maxTimeMS(config.queryTimeout),
      DataRow.countDocuments(match).maxTimeMS(config.queryTimeout),
    ]);
    res.json({ rows, total, page, pageSize });
  });
  app.get("/workbooks/:id/sheets/:sheet/chart", async (req, res) => {
    const { match } = buildQuery(req.workbook, req.sheet, req.query);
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
    const { match, sort } = buildQuery(req.workbook, req.sheet, req.query);
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="worksheet-report.xlsx"',
    );
    const book = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: false,
      useSharedStrings: false,
    });
    const sheet = book.addWorksheet("Data");
    sheet.addRow(req.sheet.columns.map((c) => c.label)).commit();
    const cursor = DataRow.find(match)
      .sort(sort)
      .lean()
      .maxTimeMS(config.queryTimeout)
      .cursor();
    res.on("close", () => void cursor.close().catch(() => {}));
    for await (const row of cursor) {
      if (res.destroyed) break;
      sheet
        .addRow(req.sheet.columns.map((c) => row.values[c.key] ?? null))
        .commit();
    }
    sheet.commit();
    await book.commit();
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
      doc.moveDown().fontSize(16).text(sheet.name);
      doc
        .fontSize(11)
        .text(
          `${sheet.rowCount} records | ${sheet.columnCount} columns | ${sheet.missingCells} missing cells | ${sheet.duplicateRows} duplicate records`,
        );
      for (const c of sheet.columns.filter((c) => c.numericCount)) {
        doc.text(
          `${c.label}: numeric count ${c.numericCount}; sum ${c.sum}; mean ${c.average}; min ${c.min}; max ${c.max}`,
        );
      }
    }
    doc.end();
  });
  app.use((error, req, res, _next) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const status =
      error instanceof multer.MulterError ? 413 : error.status || 500;
    if (status >= 500) console.error(error);
    res.status(status).json({
      error:
        status >= 500
          ? "The request could not be completed. Check the API log."
          : error.message,
    });
  });
  return app;
}
