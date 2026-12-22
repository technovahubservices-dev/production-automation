const { test } = require("node:test");
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { readFile, mkdtemp, rm, readdir, writeFile, utimes } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { execFile } = require("node:child_process");
const { request: httpRequest } = require("node:http");
const { Readable } = require("node:stream");
const { ZipFile } = require("yazl");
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
  await require("./fixtures/activeClientPolicy").seedActiveClientPolicy();
  const { startSmartDashboard } = await import("../modules/smart-dashboard/index.mjs");
  const metrics = [];
  const uploads = await mkdtemp(join(tmpdir(), "starlit-dashboard-upload-test-"));
  t.after(() => rm(uploads, { recursive: true, force: true }));
  const analytics = await startSmartDashboard(mongo.getUri("smart_dashboard_test"), {
    uploads,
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
  const terminal = async (id, session = owner) => {
    for (let i = 0; i < 360; i++) {
      const response = await call("/" + id, session);
      assert.equal(response.status, 200);
      const workbook = await response.json();
      if (["failed", "ready"].includes(workbook.status)) return workbook;
      await delay(400);
    }
    throw Error("Workbook did not finish");
  };

  const { config, MiB } = await import("../modules/smart-dashboard/config.mjs");

  await t.test("requires an active Super Admin and returns 403 before handling an Admin upload", async () => {
    assert.equal((await call("", null)).status, 401);
    assert.equal((await call("", token(ids[0], -1))).status, 401);
    assert.equal((await call("", inactive)).status, 403);
    assert.equal((await call("", admin)).status, 403);
    assert.equal((await call("/000000000000000000000000/export.pdf", admin)).status, 403);
    assert.equal((await upload("data", "bad.xls", admin)).status, 403);
    assert.equal((await call()).status, 200);
    const limitsUrl = base + "/api/smart-dashboard/limits";
    assert.equal((await fetch(limitsUrl, { headers: { Authorization: "Bearer " + admin } })).status, 403);
    const response = await fetch(limitsUrl, { headers: { Authorization: "Bearer " + owner } });
    assert.equal(response.status, 200);
    const limits = await response.json();
    assert.equal(limits.maxUploadBytes, config.uploadMB * MiB);
    assert.equal(limits.maxRows, config.maxRows);
    assert.equal(limits.batchSize, config.batchSize);
  });

  await t.test("rejects unsupported, oversized and corrupted workbooks", async () => {
    assert.equal((await upload("data", "bad.xls")).status, 415);
    assert.equal((await upload("text only")).status, 415);
    assert.equal((await upload(Buffer.alloc(config.uploadMB * MiB + 1))).status, 413);
    const corrupt = await upload(Buffer.from([0x50, 0x4b, 3, 4, 0]));
    assert.equal(corrupt.status, 202);
    const failed = await terminal((await corrupt.json())._id);
    assert.equal(failed.status, "failed");
    assert.match(failed.error, /invalid xlsx/i);
  });

  await t.test("retains values and quality across two sheets, reports and account boundaries", async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet("Production").addRows([
      ["ID", "Amount", "Region", "When", "Flag"],
      ["A", 0.1, "East", new Date("2026-01-01"), true],
      ["B", 0.2, "West", new Date("2026-02-01"), false],
      ["B", 0.2, "West", new Date("2026-02-01"), false],
      ["C", null, "East", null, true],
      ["D", { formula: "0.1+0.2", result: 0.3 }, "West", null, true],
    ]);
    book.getWorksheet("Production").getColumn(4).numFmt = "yyyy-mm-dd";
    book.addWorksheet("Reference").addRows([["ID", "Label"], ["A", "Alpha"], ["B", "Beta"]]);
    const accepted = await upload(await book.xlsx.writeBuffer());
    assert.equal(accepted.status, 202);
    const { _id: id } = await accepted.json();
    const ready = await terminal(id);
    assert.equal(ready.status, "ready", ready.error);
    assert.equal(ready.processedRows, 7);
    assert.equal(ready.progress, 100);
    assert.equal(ready.worksheetCount, 2);
    assert.equal(ready.worksheetsProcessed, 2);
    assert.ok(ready.processedCells >= 24);
    assert.ok(ready.storedBytes > 0);
    assert.equal(ready.summaries, undefined);
    assert.equal((await call("/" + id + "/cancel", owner, { method: "POST" })).status, 409);
    assert.equal(ready.sheets[0].columns[1].sum, "0.8");
    assert.equal(ready.sheets[0].columns[1].average, "0.2");
    assert.equal(ready.sheets[0].columns[3].type, "date");
    assert.equal(ready.sheets[0].duplicateRows, 1);
    assert.equal(ready.sheets[0].missingCells, 3);
    assert.equal(ready.sheets[1].name, "Reference");

    const history = await (await call()).json();
    assert.ok(history.items.some((workbook) => workbook._id === id));
    assert.deepEqual((await (await call("", other)).json()).items, []);
    for (const path of ["", "/sheets/0/rows", "/sheets/0/business", "/sheets/0/chart", "/export.pdf", "/sheets/0/export.xlsx"]) {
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
    const numericMatches = await (await call(scope + "/rows?search=0.2")).json();
    const booleanMatches = await (await call(scope + "/rows?search=FALSE")).json();
    assert.equal(numericMatches.total, 2);
    assert.equal(booleanMatches.total, 2);
    const chart = await (await call(scope + "/chart?" + query + "&column=" + region.key)).json();
    assert.deepEqual(chart.data, [{ label: "West", count: 3 }]);
    const numericChart = await (await call(scope + "/chart?column=" + amount.key)).json();
    assert.equal(numericChart.data.reduce((n, bucket) => n + bucket.count, 0), 4);
    const cachedOverview = await (await call(scope + "/business")).json();
    assert.equal(cachedOverview.rowCount, 5);
    const businessResponse = await call(scope + "/business?" + query);
    assert.equal(businessResponse.status, 200);
    const summary = await businessResponse.json();
    assert.equal(summary.rowCount, 3);
    assert.equal(summary.cards.find((card) => card.label === "Total amount").value, "0.7");
    assert.deepEqual(summary.charts, []);
    const drill = new URLSearchParams({ drill: JSON.stringify({ kind: "group", key: region.key, value: "east" }) });
    const drilledRows = await (await call(scope + "/rows?" + drill)).json();
    assert.deepEqual(drilledRows.rows.map((row) => row.values[region.key]), ["East", "East"]);
    const drilledXlsx = await call(scope + "/export.xlsx?" + drill);
    const drilledExport = new ExcelJS.Workbook();
    await drilledExport.xlsx.load(await drilledXlsx.arrayBuffer());
    assert.deepEqual(drilledExport.worksheets[0].getRows(2, 2).map((row) => row.getCell(3).value), ["East", "East"]);
    assert.equal((await call(scope + "/rows?drill=invalid")).status, 400);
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

  await t.test("an expanded archive over the limit is rejected and cleaned up", async () => {
    const zip = new ZipFile();
    zip.addBuffer(Buffer.from("<workbook/>"), "xl/workbook.xml");
    const chunk = Buffer.alloc(MiB);
    zip.addReadStream(Readable.from((function* () {
      for (let index = 0; index <= config.expandedMB; index++) yield chunk;
    })()), "xl/worksheets/sheet1.xml");
    zip.end();
    const archive = [];
    for await (const part of zip.outputStream) archive.push(part);
    const accepted = await upload(Buffer.concat(archive));
    assert.equal(accepted.status, 202);
    const workbook = await terminal((await accepted.json())._id);
    assert.equal(workbook.status, "failed");
    assert.match(workbook.error, /expanded archive limits/i);
  });

  await t.test("disconnecting an upload releases its temporary file and reservation", async () => {
    async function waitForFiles(present) {
      for (let index = 0; index < 100; index++) {
        if (Boolean((await readdir(uploads)).length) === present) return;
        await delay(45);
      }
      assert.fail("Unexpected temporary upload state");
    }
    await waitForFiles(false);
    const request = httpRequest(base + root, { method: "POST", headers: {
      Authorization: "Bearer " + owner,
      "Content-Type": "multipart/form-data; boundary=starlit-abort-fixture",
    } });
    request.on("error", () => {});
    request.write("--starlit-abort-fixture\r\nContent-Disposition: form-data; name=\"file\"; filename=\"abort.xlsx\"\r\n" +
      "Content-Type: application/octet-stream\r\n\r\n");
    request.write(Buffer.alloc(32768));
    try {
      await waitForFiles(true);
    } finally {
      request.destroy();
    }
    await waitForFiles(false);
  });

  await t.test("one active job and one waiting job bound the queue, and accepted jobs can be cancelled", async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet("Queue").addRows([["Amount"], [1]]);
    const data = await book.xlsx.writeBuffer();
    const responses = await Promise.all([upload(data), upload(data), upload(data)]);
    assert.deepEqual(responses.map((response) => response.status).sort(), [202, 202, 429]);
    const accepted = await Promise.all(responses.filter((item) => item.status === 202).map((item) => item.json()));
    const [, cancelled] = accepted;
    assert.equal((await call("/" + cancelled._id + "/cancel", other, { method: "POST" })).status, 404);
    const abort = await call("/" + cancelled._id + "/cancel", owner, { method: "POST" });
    assert.equal(abort.status, 202);
    assert.equal((await terminal(accepted[0]._id)).status, "ready");
    assert.match((await terminal(cancelled._id)).error, /cancelled/i);
    for (let index = 0; index < 100 && (await readdir(uploads)).length; index++) await delay(45);
    assert.deepEqual(await readdir(uploads), []);
    const { DataRow } = (await import("../modules/smart-dashboard/models.mjs")).models(analytics.connection);
    assert.equal(await DataRow.countDocuments({ workbook: cancelled._id }), 0);
  });

  await t.test("expired jobs show a retry message and their partial rows are cleaned up", async () => {
    const { models } = await import("../modules/smart-dashboard/models.mjs");
    const { recoverExpiredJobs } = await import("../modules/smart-dashboard/jobs.mjs");
    const { Workbook, DataRow } = models(analytics.connection);
    const dir = await mkdtemp(join(tmpdir(), "starlit-analytics-recovery-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const interrupted = await Workbook.create({ owner: String(ids[0]._id), status: "processing", deadline: new Date(0) });
    await DataRow.create({ workbook: interrupted._id, sheet: 0, rowNumber: 2, hash: "partial", values: { a: 1 } });
    const orphan = join(dir, "a1111111-aaaa-1111-aaaa-111111111111.xlsx.summary.sqlite");
    await writeFile(orphan, "temporary");
    await utimes(orphan, new Date(0), new Date(0));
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
      const sheet = book.addWorksheet("Production");
      sheet.addRow(["Serial No", "Region", "Shift", "Production Quantity", ...Array.from({ length: 10 }, (_, i) => "Other " + i)]).commit();
      for (let i = 0; i < 10000; i++) {
        sheet.addRow([i, "Region " + i % 16, "Shift " + i % 3, 0.1, ...Array.from({ length: 10 }, (_, col) => i * col / 7)]).commit();
      }
      sheet.commit();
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
    const accepted = await upload(data, "benchmark.xlsx", other);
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
      const ready = await terminal(id, other);
      const ingestMs = performance.now() - begin;
      assert.equal(ready.status, "ready", ready.error);
      assert.equal(ready.processedRows, 10000);
      async function measureExport(route) {
        const start = performance.now();
        const result = await call(route, other);
        assert.equal(result.status, 200);
        const bytes = (await result.arrayBuffer()).byteLength;
        return { ms: Math.round(performance.now() - start), bytes };
      }
      const started = performance.now();
      const summaryResult = await call("/" + id + "/sheets/0/business", other);
      assert.equal(summaryResult.status, 200);
      const summary = await summaryResult.json();
      const business = { ms: Math.round(performance.now() - started) };
      assert.equal(summary.rowCount, 10000);
      assert.equal(summary.cards.find((card) => card.label === "Total production quantity").value, "1000");
      const excel = await measureExport("/" + id + "/sheets/0/export.xlsx");
      const pdf = await measureExport("/" + id + "/export.pdf");
      const p95 = (samples) => Math.round(samples.toSorted((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]);
      console.log("SMART_DASHBOARD_BENCHMARK " + JSON.stringify({
        runtime: process.version, bytes: data.byteLength, rows: 10000, ingestMs: Math.round(ingestMs),
        parentStartMiB: Math.round(startRss / 1048576), parentPeakMiB: Math.round(peakRss / 1048576),
        worker: metrics.at(-1), business, excel, pdf, baselineP95Ms: p95(baseline),
        concurrentP95Ms: p95(attendanceSamples), attendanceSamples: attendanceSamples.length,
      }));
    } finally {
      finished = true;
      clearInterval(sampler);
      await concurrent;
    }
  });
});
