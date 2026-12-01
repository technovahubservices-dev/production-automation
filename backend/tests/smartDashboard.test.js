const { test } = require("node:test");
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { readFile, mkdtemp, rm, readdir } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const ExcelJS = require("exceljs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { createApp } = require("../app");
const User = require("../models/User");

test("Smart Dashboard access, processing, reports and storage isolation", { timeout: 120000 }, async (t) => {
  process.env.JWT_SECRET = "isolated-smart-dashboard-test-secret";
  const mongo = await MongoMemoryServer.create({
    binary: { version: "8.0.17", downloadDir: join(__dirname, "../../.test-mongodb") },
  });
  t.after(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });
  await mongoose.connect(mongo.getUri("smart_dashboard_test"));
  const { startSmartDashboard } = await import("../modules/smart-dashboard/index.mjs");
  const metrics = [];
  const analytics = await startSmartDashboard(mongo.getUri("smart_dashboard_test"), {
    onWorkerMetrics: (result) => metrics.push(result),
  });
  t.after(async () => {
    await analytics.connection.close();
  });
  const ids = await Promise.all(["superadmin", "superadmin", "admin", "superadmin"].map((role, i) =>
    User.create({ name: "Analytics test user", username: "analytics-user-" + i, password: "local-test-password", role, active: i !== 3 })));
  const token = (user, expiresIn = "15m") => jwt.sign({ id: user._id, role: "superadmin" }, process.env.JWT_SECRET, { expiresIn });
  const [owner, other, admin, inactive] = ids.map((user) => token(user));
  const server = createApp(process.env, null, analytics.router).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  const root = "/api/smart-dashboard/workbooks";
  const call = (route = "", session = owner, options = {}) => fetch(base + root + route, {
    ...options, headers: session ? { Authorization: "Bearer " + session } : {},
  });
  const upload = (data, name = "sample.xlsx", session = owner) => {
    const form = new FormData();
    form.append("file", new Blob([data]), name);
    return call("", session, { method: "POST", body: form });
  };
  const terminal = async (id) => {
    for (let i = 0; i < 360; i++) {
      const response = await call("/" + id);
      assert.equal(response.status, 200);
      const workbook = await response.json();
      if (["failed", "ready"].includes(workbook.status)) return workbook;
      await delay(400);
    }
    throw Error("Workbook did not finish");
  };

  await t.test("requires an active Super Admin and returns 403 before handling an Admin upload", async () => {
    assert.equal((await call("", null)).status, 401);
    assert.equal((await call("", token(ids[0], -1))).status, 401);
    assert.equal((await call("", inactive)).status, 403);
    assert.equal((await call("", admin)).status, 403);
    assert.equal((await call("/000000000000000000000000/export.pdf", admin)).status, 403);
    assert.equal((await upload("data", "bad.xls", admin)).status, 403);
    assert.equal((await call()).status, 200);
  });

  await t.test("rejects unsupported, oversized and corrupted workbooks", async () => {
    assert.equal((await upload("data", "bad.xls")).status, 415);
    assert.equal((await upload("text only")).status, 415);
    assert.equal((await upload(Buffer.alloc(4 * 1024 * 1024 + 1))).status, 413);
    const corrupt = await upload(Buffer.from([0x50, 0x4b, 3, 4, 0]));
    assert.equal(corrupt.status, 202);
    const failed = await terminal((await corrupt.json())._id);
    assert.equal(failed.status, "failed");
    assert.match(failed.error, /invalid xlsx/i);
  });

  await t.test("retains values and quality across two sheets, reports and account boundaries", async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet("Production").addRows([
      ["ID", "Amount", "Region", "When"], ["A", 0.1, "East", new Date("2026-01-01")],
      ["B", 0.2, "West", new Date("2026-02-01")], ["B", 0.2, "West", new Date("2026-02-01")],
      ["C", null, "East", null], ["D", { formula: "0.1+0.2", result: 0.3 }, "West", null],
    ]);
    book.getWorksheet("Production").getColumn(4).numFmt = "yyyy-mm-dd";
    book.addWorksheet("Reference").addRows([["ID", "Label"], ["A", "Alpha"], ["B", "Beta"]]);
    const accepted = await upload(await book.xlsx.writeBuffer());
    assert.equal(accepted.status, 202);
    const { _id: id } = await accepted.json();
    const ready = await terminal(id);
    assert.equal(ready.status, "ready", ready.error);
    assert.equal(ready.processedRows, 7);
    assert.equal(ready.sheets[0].columns[1].sum, "0.8");
    assert.equal(ready.sheets[0].columns[1].average, "0.2");
    assert.equal(ready.sheets[0].columns[3].type, "date");
    assert.equal(ready.sheets[0].duplicateRows, 1);
    assert.equal(ready.sheets[0].missingCells, 3);
    assert.equal(ready.sheets[1].name, "Reference");

    const history = await (await call()).json();
    assert.ok(history.items.some((workbook) => workbook._id === id));
    assert.deepEqual((await (await call("", other)).json()).items, []);
    for (const path of ["", "/sheets/0/rows", "/sheets/0/chart", "/export.pdf", "/sheets/0/export.xlsx"]) {
      assert.equal((await call("/" + id + path, other)).status, 404);
    }
    const [, amount, region] = ready.sheets[0].columns;
    const scope = "/" + id + "/sheets/0";
    const query = new URLSearchParams({
      search: "West", filters: JSON.stringify([{ filterColumn: amount.key, op: "gte", value: "0.2" }]),
      sort: amount.key, direction: "desc", pageSize: "1", page: "2",
    });
    const rows = await (await call(scope + "/rows?" + query)).json();
    assert.equal(rows.total, 3);
    assert.equal(rows.rows[0].values[amount.key], 0.2);
    const chart = await (await call(scope + "/chart?" + query + "&column=" + region.key)).json();
    assert.deepEqual(chart.data, [{ label: "West", count: 3 }]);
    const numericChart = await (await call(scope + "/chart?column=" + amount.key)).json();
    assert.equal(numericChart.data.reduce((n, bucket) => n + bucket.count, 0), 4);
    const reference = await (await call("/" + id + "/sheets/1/rows")).json();
    assert.equal(reference.total, 2);
    const xlsx = await call(scope + "/export.xlsx?" + query);
    assert.equal(xlsx.status, 200);
    const exported = new ExcelJS.Workbook();
    await exported.xlsx.load(await xlsx.arrayBuffer());
    assert.deepEqual(exported.worksheets[0].getRows(2, 3).map((row) => row.getCell(2).value), [0.3, 0.2, 0.2]);
    const pdf = await call("/" + id + "/export.pdf");
    assert.equal(pdf.status, 200);
    assert.match(Buffer.from(await pdf.arrayBuffer()).subarray(0, 8).toString(), /^%PDF/);
    const originalCollections = await mongoose.connection.db.listCollections().toArray();
    assert.ok(originalCollections.every(({ name }) => !name.startsWith("analytics_")));
    assert.equal(analytics.connection.name, "starlit_analytics");
  });

  await t.test("one active job and one waiting job bound the shared upload queue", async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet("Queue").addRows([["Amount"], [1]]);
    const data = await book.xlsx.writeBuffer();
    const responses = await Promise.all([upload(data), upload(data), upload(data)]);
    assert.deepEqual(responses.map((response) => response.status).sort(), [202, 202, 429]);
    for (const response of responses.filter((item) => item.status === 202)) {
      const result = await terminal((await response.json())._id);
      assert.equal(result.status, "ready", result.error);
    }
  });

  await t.test("expired jobs show a retry message and their partial rows are cleaned up", async () => {
    const { models } = await import("../modules/smart-dashboard/models.mjs");
    const { recoverExpiredJobs } = await import("../modules/smart-dashboard/jobs.mjs");
    const { Workbook, DataRow } = models(analytics.connection);
    const dir = await mkdtemp(join(tmpdir(), "starlit-analytics-recovery-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const interrupted = await Workbook.create({ owner: String(ids[0]._id), status: "processing", deadline: new Date(0) });
    await DataRow.create({ workbook: interrupted._id, sheet: 0, rowNumber: 2, hash: "partial", values: { a: 1 } });
    await recoverExpiredJobs(Workbook, DataRow, dir);
    const status = await (await call("/" + interrupted._id)).json();
    assert.equal(status.status, "failed");
    assert.match(status.error, /upload the workbook again/i);
    assert.equal(await DataRow.countDocuments({ workbook: interrupted._id }), 0);
    assert.deepEqual(await readdir(dir), []);
  });

  if (process.env.SMART_DASHBOARD_BENCHMARK !== "true") return;
  await t.test("benchmark concurrent attendance, workbook parsing and exports", async () => {
    const fixture = await mkdtemp(join(tmpdir(), "starlit-xlsx-benchmark-"));
    t.after(() => rm(fixture, { recursive: true, force: true }));
    const path = join(fixture, "benchmark.xlsx");
    // Generate the fixture outside the measured API process.
    await promisify(execFile)(process.execPath, ["-e", `
      const ExcelJS = require("exceljs");
      const book = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: process.argv[1] });
      for (let sheetId = 0; sheetId < 2; sheetId++) {
        const sheet = book.addWorksheet("Production " + sheetId);
        sheet.addRow(Array.from({ length: 14 }, (_, i) => "Column " + i)).commit();
        for (let i = 0; i < 5000; i++) {
          sheet.addRow([i, "Region " + i % 16, "Shift " + i % 3, 0.1, ...Array.from({ length: 10 }, (_, col) => i * col / 7)]).commit();
        }
        sheet.commit();
      }
      book.commit().catch(error => { console.error(error); process.exitCode = 1; });
    `, path], { cwd: join(__dirname, "..") });
    const data = await readFile(path);
    const attendanceSamples = [];
    const attendance = async (samples) => {
      const started = performance.now();
      const response = await fetch(base + "/api/attendance?date=2026-01-01", {
        headers: { Authorization: "Bearer " + owner },
      });
      assert.equal(response.status, 200);
      await response.arrayBuffer();
      samples.push(performance.now() - started);
    };
    const baseline = [];
    await attendance([]);
    for (let i = 0; i < 20; i++) await attendance(baseline);
    await delay(500);
    metrics.length = 0;
    const begin = performance.now();
    const accepted = await upload(data, "benchmark.xlsx");
    assert.equal(accepted.status, 202);
    const { _id: id } = await accepted.json();
    let finished = false;
    const concurrent = (async () => {
      while (!finished) {
        await attendance(attendanceSamples);
        await delay(80);
      }
    })();
    const startRss = process.memoryUsage.rss();
    let peakRss = startRss;
    const sampler = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage.rss()); }, 30);
    try {
      const ready = await terminal(id);
      const ingestMs = performance.now() - begin;
      assert.equal(ready.status, "ready", ready.error);
      assert.equal(ready.processedRows, 10000);
      async function measureExport(route) {
        const start = performance.now();
        const result = await call(route);
        assert.equal(result.status, 200);
        const bytes = (await result.arrayBuffer()).byteLength;
        return { ms: Math.round(performance.now() - start), bytes };
      }
      const excel = await measureExport("/" + id + "/sheets/0/export.xlsx");
      const pdf = await measureExport("/" + id + "/export.pdf");
      const p95 = (samples) => Math.round(samples.toSorted((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]);
      console.log("SMART_DASHBOARD_BENCHMARK " + JSON.stringify({
        runtime: process.version, bytes: data.byteLength, rows: 10000, ingestMs: Math.round(ingestMs),
        parentStartMiB: Math.round(startRss / 1048576), parentPeakMiB: Math.round(peakRss / 1048576),
        worker: metrics.at(-1), excel, pdf, baselineP95Ms: p95(baseline),
        concurrentP95Ms: p95(attendanceSamples), attendanceSamples: attendanceSamples.length,
      }));
    } finally {
      finished = true;
      clearInterval(sampler);
      await concurrent;
    }
  });
});
