import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, openAsBlob } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import ExcelJS from "exceljs";
import yauzl from "yauzl";

if (process.argv[2] === "--fixture") {
  const [, , , path, encodedRows, variant] = process.argv;
  const rows = Number(encodedRows);
  const longText = variant === "long";
  const book = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: path, useStyles: true, useSharedStrings: true });
  const dates = ["2026-09-01", "2026-09-02", "2026-09-03"];
  const sheetCount = longText ? 2 : variant === "single" ? 1 : 4;
  for (let sheetId = 0; sheetId < sheetCount; sheetId++) {
    const sheet = book.addWorksheet("Sales " + (sheetId + 1));
    const columns = longText ? 8 : variant === "single" || sheetId === 3 ? 24 : 25;
    sheet.addRow(["Order ID", "Order Date", "Revenue", "Region", "Status", "Notes", "Flag", "Order quantity",
      ...Array.from({ length: columns - 8 }, (_, column) => "Extra " + (column + 1))]).commit();
    const from = Math.floor(rows * sheetId / sheetCount);
    const to = Math.floor(rows * (sheetId + 1) / sheetCount);
    for (let index = from; index < to; index++) {
      const row = sheet.addRow([
        "Order-" + index, index % 6 === 0 ? new Date("2026-09-01T00:00:00Z") : dates[index % dates.length],
        index % 10 === 0 ? { formula: "0.1", result: 0.1 } : 0.1,
        ["East", "North", "West"][index % 3], index % 2 ? "Completed" : "In progress",
        longText ? randomBytes(13230).toString("base64") : variant === "single" ? "Business note " + index + " x".repeat(216) : "Shared note " + (index % 32),
        index % 2 === 0, index % 2 ? 1 : "2",
        ...Array.from({ length: columns - 8 }, (_, column) => column % 7 === 0 ? 0.25 : index + column),
      ]);
      if (index % 6 === 0) row.getCell(2).numFmt = "yyyy-mm-dd";
      row.commit();
    }
    sheet.commit();
  }
  await book.commit();
} else {
  const requested = (process.env.STARLIT_BENCHMARK_ROWS || "10000,25000,50000,100000,200000").split(",").map(Number);
  await benchmark([...requested.map((rows) => ({ rows, variant: process.env.STARLIT_BENCHMARK_VARIANT || "mixed" })),
    ...(process.env.STARLIT_BENCHMARK_LONG_TEXT === "false" ? [] : [{ rows: 3880, variant: "long" }])]);
}

function mib(bytes) { return Math.round(bytes / 1048576 * 10) / 10; }
function p95(samples) {
  const ordered = [...samples].sort((a, b) => a - b);
  return Math.round(ordered[Math.max(0, Math.ceil(ordered.length * 0.95) - 1)] || 0);
}
function generate(path, rows, variant) {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, [process.argv[1], "--fixture", path, String(rows), variant], { stdio: "inherit", windowsHide: true });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? done() : reject(Error("Fixture generator exited with " + code)));
  });
}
function expandedBytes(path) {
  return new Promise((done, reject) => yauzl.open(path, { lazyEntries: true }, (error, zip) => {
    if (error) return reject(error);
    let bytes = 0;
    zip.on("error", reject);
    zip.on("entry", (entry) => { bytes += entry.uncompressedSize; zip.readEntry(); });
    zip.on("end", () => done(bytes));
    zip.readEntry();
  }));
}

async function benchmark(fixtures) {
  const require = createRequire(import.meta.url);
  const { MongoMemoryServer } = require("mongodb-memory-server");
  const { createApp } = require("../app");
  const User = require("../models/User");
  const jwt = require("jsonwebtoken");
  const mongoose = require("mongoose");
  const { startSmartDashboard } = await import("../modules/smart-dashboard/index.mjs");
  process.env.JWT_SECRET = randomBytes(32).toString("hex");
  const workspace = await mkdtemp(join(tmpdir(), "starlit-benchmark-"));
  const mongo = await MongoMemoryServer.create({
    binary: { version: "8.0.17", downloadDir: resolve(import.meta.dirname, "../../.test-mongodb") },
  });
  let analytics;
  let server;
  try {
    await mongoose.connect(mongo.getUri("analytics_benchmark_attendance"));
    let workerBytes = 0;
    let workerUsage;
    let combinedPeak = 0;
    let parentPeak = 0;
    const sampleMemory = () => {
      const parent = process.memoryUsage.rss();
      parentPeak = Math.max(parentPeak, parent);
      combinedPeak = Math.max(combinedPeak, parent + workerBytes);
    };
    analytics = await startSmartDashboard(mongo.getUri(), {
      uploads: join(workspace, "uploads"),
      onWorkerMetrics(metric) {
        workerBytes = metric.rssBytes || 0;
        if (metric.peakMiB) workerUsage = metric;
        sampleMemory();
      },
    });
    const owner = await User.create({ name: "Benchmark", username: "benchmark-owner", password: "local-benchmark-only", role: "superadmin", active: true });
    const token = jwt.sign({ id: owner._id }, process.env.JWT_SECRET, { expiresIn: "1h" });
    server = createApp({ NODE_ENV: "test" }, null, analytics.router).listen(0, "127.0.0.1");
    await new Promise((done) => server.once("listening", done));
    const base = "http://127.0.0.1:" + server.address().port;
    const root = "/api/smart-dashboard";
    const call = (path, init = {}) => fetch(base + path, { ...init, headers: { Authorization: "Bearer " + token } });
    const plan = await (await call(root + "/limits")).json();
    console.log("LIMITS " + JSON.stringify(plan));
    const timing = async (path, parse = (response) => response.json()) => {
      const started = performance.now();
      const response = await call(path);
      assert.equal(response.status, 200, await (response.ok ? "" : response.text()));
      return { value: await parse(response), ms: Math.round(performance.now() - started) };
    };
    const attendance = async (samples) => {
      const result = await timing("/api/attendance?date=2026-09-01");
      samples.push(result.ms);
    };
    const sizes = async () => {
      const db = analytics.connection.db;
      await db.admin().command({ fsync: 1 });
      const data = await db.command({ collStats: "analytics_rows" });
      const books = await db.command({ collStats: "analytics_workbooks" });
      return { logical: data.size + books.size, storage: data.storageSize + books.storageSize,
        indexes: data.totalIndexSize + books.totalIndexSize };
    };
    const baseline = [];
    for (let index = 0; index < 20; index++) await attendance(baseline);
    for (const { rows, variant } of fixtures) {
      const path = join(workspace, variant + "-" + rows + ".xlsx");
      await generate(path, rows, variant);
      const before = await sizes();
      const fileBytes = (await stat(path)).size;
      const expanded = await expandedBytes(path);
      let finished = false;
      const samples = [];
      workerUsage = undefined;
      workerBytes = parentPeak = combinedPeak = 0;
      const cpu = process.cpuUsage();
      const timer = setInterval(sampleMemory, 100);
      const monitor = (async () => {
        while (!finished) {
          await attendance(samples);
          await delay(150);
        }
      })();
      let seenSheets = 0;
      try {
        const form = new FormData();
        form.append("file", await openAsBlob(path, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), basename(path));
        const started = performance.now();
        const accepted = await call(root + "/workbooks", { method: "POST", body: form });
        assert.equal(accepted.status, 202, await (accepted.ok ? "" : accepted.text()));
        const uploadMs = Math.round(performance.now() - started);
        const { _id } = await accepted.json();
        const workbookRoute = root + "/workbooks/" + _id;
        let book;
        while (performance.now() - started < 330000) {
          book = await (await call(workbookRoute)).json();
          seenSheets = Math.max(seenSheets, book.worksheetCount || 0);
          if (["ready", "failed"].includes(book.status)) break;
          await delay(350);
        }
        const ingestMs = Math.round(performance.now() - started);
        assert.equal(book.status, "ready", book.error);
        assert.equal(book.processedRows, rows);
        assert.equal(book.worksheetsProcessed, variant === "long" ? 2 : variant === "single" ? 1 : 4);
        assert.ok(seenSheets > 0);
        const sheet = workbookRoute + "/sheets/0";
        const expected = Math.floor(rows / book.worksheetsProcessed);
        const summary = await timing(sheet + "/business");
        assert.equal(summary.value.rowCount, expected);
        assert.equal(summary.value.cards.find((card) => card.label === "Total revenue").value, String(expected / 10));
        assert.equal(summary.value.cards.find((card) => card.label === "Orders").value, expected);
        const dateFilter = { filterColumn: "c1", op: "eq", value: "2026-09-01" };
        const filter = new URLSearchParams({ filters: JSON.stringify([dateFilter]) });
        const filtered = await timing(sheet + "/business?" + filter);
        assert.equal(filtered.value.rowCount, Math.ceil(expected / 3));
        const search = await timing(sheet + "/rows?search=Order-123");
        assert.ok(search.value.total >= 1);
        const drill = new URLSearchParams({ drill: JSON.stringify({ kind: "group", key: "c3", value: "east" }), sort: "c1", direction: "desc" });
        const drilled = await timing(sheet + "/rows?" + drill);
        assert.equal(drilled.value.total, Math.ceil(expected / 3));
        assert.ok(drilled.value.rows.every((row) => row.values.c3 === "East"));
        const out = join(workspace, "export-" + variant + "-" + rows + ".xlsx");
        const excel = await timing(sheet + "/export.xlsx", async (response) => {
          await pipeline(Readable.fromWeb(response.body), createWriteStream(out));
          return (await stat(out)).size;
        });
        const pdf = await timing(workbookRoute + "/export.pdf", async (response) => Buffer.from(await response.arrayBuffer()).subarray(0, 4).toString());
        assert.equal(pdf.value, "%PDF");
        const used = process.cpuUsage(cpu);
        finished = true;
        clearInterval(timer);
        await monitor;
        const after = await sizes();
        console.log("BENCHMARK " + JSON.stringify({
          rows, variant, cells: book.processedCells, fileMiB: mib(fileBytes), expandedMiB: mib(expanded), uploadMs, ingestMs,
          parentPeakMiB: mib(parentPeak), combinedPeakMiB: mib(combinedPeak), worker: workerUsage,
          apiCpuMs: Math.round((used.user + used.system) / 1000),
          cachedSummaryMs: summary.ms, filteredSummaryMs: filtered.ms, searchMs: search.ms, drillMs: drilled.ms,
          xlsxMs: excel.ms, xlsxMiB: mib(excel.value), pdfMs: pdf.ms,
          attendanceBaselineP95Ms: p95(baseline), attendanceConcurrentP95Ms: p95(samples), attendanceSamples: samples.length,
          logicalDataGrowthMiB: mib(after.logical - before.logical), storageGrowthMiB: mib(after.storage - before.storage),
          indexGrowthMiB: mib(after.indexes - before.indexes), storedBudgetMiB: mib(book.storedBytes),
        }));
      } finally {
        finished = true;
        clearInterval(timer);
        await monitor;
      }
    }
  } finally {
    if (server) await new Promise((done) => server.close(done));
    await analytics?.connection.close();
    await mongoose.disconnect();
    await mongo.stop();
    if (resolve(workspace).startsWith(resolve(tmpdir(), "starlit-benchmark-"))) await rm(workspace, { recursive: true, force: true });
  }
}
