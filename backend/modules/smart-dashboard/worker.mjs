import mongoose from "mongoose";
import { constants, setPriority } from "node:os";
import { unlink } from "node:fs/promises";
import { config, databaseName } from "./config.mjs";
import { models } from "./models.mjs";
import { analyze } from "./analysis.mjs";
import { businessContext, summarizeBusiness } from "./business.mjs";
import { openScratch } from "./scratch.mjs";

process.once("message", async ({ id, path, mongoUri }) => {
  try { setPriority(constants.priority.PRIORITY_BELOW_NORMAL); } catch {
    // Limits on CPU and memory still apply if the host does not permit changing process priority.
  }
  const connection = mongoose.createConnection(mongoUri, { dbName: databaseName, maxPoolSize: 2, serverSelectionTimeoutMS: 5000 });
  const { Workbook, DataRow } = models(connection);
  const workbookId = new mongoose.Types.ObjectId(id);
  const pending = { _id: workbookId, status: "processing" };
  let hashes;
  let owned = false;
  const sampler = process.env.SMART_DASHBOARD_WORKER_METRICS === "true" ? setInterval(() => {
    if (process.connected) process.send({ rssBytes: process.memoryUsage.rss() });
  }, 100) : undefined;
  sampler?.unref();
  try {
    await connection.asPromise();
    owned = Boolean((await Workbook.updateOne({ _id: workbookId, status: "queued" }, {
      $set: { status: "processing", phase: "validating" },
    })).modifiedCount);
    if (!owned) return;

    hashes = openScratch(path + ".hashes.sqlite");
    hashes.exec("CREATE TABLE hashes (sheet INTEGER, hash TEXT, PRIMARY KEY (sheet, hash)) WITHOUT ROWID; BEGIN");
    const seen = hashes.prepare("INSERT OR IGNORE INTO hashes VALUES (?, ?)");
    const duplicates = new Map();
    let lastUpdate = 0;
    let lastSheet;
    const result = await analyze(path, {
      scratchPath: path + ".strings.sqlite",
      async writeBatch(rows) {
        for (const row of rows) {
          if (!seen.run(row.sheet, row.hash).changes) duplicates.set(row.sheet, (duplicates.get(row.sheet) || 0) + 1);
          row.workbook = workbookId;
        }
        await DataRow.collection.insertMany(rows, { ordered: true });
      },
      async onProgress(info) {
        const now = Date.now();
        if (now - lastUpdate < 750 && info.sheetName === lastSheet) return;
        lastUpdate = now;
        lastSheet = info.sheetName;
        await Workbook.updateOne(pending, { $set: {
          phase: info.phase,
          processedRows: info.rows,
          processedCells: info.cells,
          worksheetCount: info.sheetCount,
          worksheetsProcessed: info.sheetsFinished ?? 0,
          activeWorksheet: info.sheetName ?? null,
          progress: info.totalBytes ? Math.min(85, Math.floor(info.bytes / info.totalBytes * 85)) : 0,
        } });
      },
    });
    hashes.close();
    hashes = undefined;
    await Promise.all([".strings.sqlite", ".hashes.sqlite"].map((suffix) => unlink(path + suffix).catch(() => {})));

    const summaries = {};
    for (const [index, sheet] of result.sheets.entries()) {
      sheet.duplicateRows = duplicates.get(sheet.id) || 0;
      await Workbook.updateOne(pending, { $set: {
        phase: "summarizing", activeWorksheet: sheet.name, worksheetCount: result.sheets.length,
        worksheetsProcessed: result.sheets.length, processedRows: result.totalRows, processedCells: result.totalCells,
        progress: 85 + Math.floor(index / result.sheets.length * 14),
      } });
      const context = businessContext(sheet);
      const projection = Object.fromEntries(context.keys.map((key) => ["values." + key, 1]));
      const cursor = DataRow.collection.find({ workbook: workbookId, sheet: sheet.id }, {
        projection: { ...projection, rowNumber: 1, _id: 0 }, maxTimeMS: config.timeout, batchSize: 64, sort: { rowNumber: 1 },
      });
      const scratchPath = path + ".summary.sqlite";
      try {
        async function* rows() {
          for await (const row of cursor) yield { rowNumber: row.rowNumber, values: row.values || {} };
        }
        summaries[sheet.id] = await summarizeBusiness(context, rows(), scratchPath);
      } finally {
        await cursor.close();
        await unlink(scratchPath).catch(() => {});
      }
    }
    await Workbook.updateOne(pending, {
      $set: {
        status: "ready", phase: "ready", progress: 100, activeWorksheet: null,
        worksheetCount: result.sheets.length, worksheetsProcessed: result.sheets.length,
        processedRows: result.totalRows, processedCells: result.totalCells, storedBytes: result.storedBytes,
        sheets: result.sheets, relationships: result.relationships, summaries,
      },
    });
  } catch (error) {
    if (!owned) console.error("Smart Dashboard worker startup:", error.name, error.code);
    if (owned) {
      try {
        const message = error.code === "SQLITE_FULL" || error.code === "ENOSPC" ?
          "Temporary workbook storage filled up. Try a smaller workbook." :
          error.name === "MongoServerError" || error.name === "MongoServerSelectionError" ?
            "The workbook could not be saved. Check the database capacity and try again." : String(error.message).slice(0, 300);
        await Workbook.updateOne(pending, { $set: { status: "failed", error: message, cleanupPending: true } });
      } catch (cleanupError) {
        console.error("Smart Dashboard worker cleanup:", cleanupError.name);
      }
    }
  } finally {
    clearInterval(sampler);
    hashes?.close();
    await connection.close();
    const { maxRSS, userCPUTime, systemCPUTime } = process.resourceUsage();
    process.send({ peakMiB: Math.round(maxRSS / 1024), cpuMs: Math.round((userCPUTime + systemCPUTime) / 1000) }, () => process.disconnect());
  }
});

// The parent releases partial rows and temporary files when a job terminates.
process.once("disconnect", () => process.exit(0));
