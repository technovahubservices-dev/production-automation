const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const ExcelJS = require("exceljs");

const engine = async () => ({
  ...await import("../modules/smart-dashboard/business.mjs"),
  ...await import("../modules/smart-dashboard/analysis.mjs"),
  ...await import("../../shared/smart-dashboard-semantics.mjs"),
});

async function readFixture(t, path) {
  const { analyze, businessContext, summarizeBusiness } = await engine();
  const folder = await mkdtemp(join(tmpdir(), "starlit-business-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  if (typeof path !== "string") {
    const book = new ExcelJS.Workbook();
    if (path.date1904) book.properties.date1904 = true;
    for (const [name, rows] of Object.entries(path.sheets)) {
      const sheet = book.addWorksheet(name);
      sheet.addRows(rows);
      if (name === "Dates") sheet.getColumn(2).numFmt = "yyyy-mm-dd";
    }
    path = join(folder, "data.xlsx");
    await book.xlsx.writeFile(path);
  } else {
    const { copyFile } = require("node:fs/promises");
    const copy = join(folder, "sample.xlsx");
    await copyFile(path, copy);
    path = copy;
  }
  const records = [];
  const workbook = await analyze(path, {
    writeBatch: async (rows) => {
      records.push(...rows);
      await delay(20);
    },
  });
  return Promise.all(workbook.sheets.map(async (sheet) => {
    const context = businessContext(sheet);
    const rows = records.filter((row) => row.sheet === sheet.id);
    return { sheet, rows, context, summary: await summarizeBusiness(context, rows) };
  }));
}
const card = (summary, label) => summary.cards.find((item) => item.label === label)?.value;

test("normalizes Excel headers, detects roles and rejects impossible dates", async () => {
  const { normalizeHeader, parseBusinessDate, detectColumns, statusFor } = await engine();
  assert.equal(normalizeHeader("  Current   Staus  "), "current status");
  assert.equal(normalizeHeader("ProjectManager"), "project manager");
  const headers = ["Email Status", "Current Staus", "ProjectCode", "Allocated_Departement", "PM", "TL",
    "Assigned to", "Net Sales (INR)", "Progress %", "S.No", "Stage", "Stock Qty", "Production Qty"];
  const layout = detectColumns({ columns: headers.map((label, i) => ({ key: "c" + i, label, type: "text" })) });
  assert.equal(layout.kind, "Projects");
  assert.equal(layout.roles.status.key, "c1");
  assert.equal(layout.roles.projectCode.key, "c2");
  assert.equal(layout.roles.department.key, "c3");
  assert.equal(layout.roles.manager.key, "c4");
  assert.equal(layout.roles.leader.key, "c5");
  assert.equal(layout.roles.person.key, "c6");
  assert.equal(layout.roles.sales.key, "c7");
  assert.equal(layout.roles.progress.key, "c8");
  assert.equal(layout.columns.c9, undefined);
  assert.equal(layout.columns.c10, "category");
  assert.equal(layout.roles.stock.key, "c11");
  assert.equal(layout.roles.production.key, "c12");
  assert.equal(statusFor(" In-Progress "), "In progress");
  assert.equal(parseBusinessDate(new Date("2026-09-05T16:10:00Z")), "2026-09-05");
  assert.equal(parseBusinessDate("01.09.2025"), "2025-09-01");
  assert.equal(parseBusinessDate("29/02/2024"), "2024-02-29");
  for (const invalid of ["31.09.2026", "2026-02-29", "2026-13-31", "2026-09-05T24:00:00Z", "2026-09-05T16:60:00Z", "junk", 60]) {
    assert.equal(parseBusinessDate(invalid), null, String(invalid));
  }
  assert.equal(parseBusinessDate(1), "1900-01-01");
  assert.equal(parseBusinessDate(59), "1900-02-28");
  assert.equal(parseBusinessDate(61), "1900-03-01");
  assert.equal(parseBusinessDate(0, true), "1904-01-01");
});

test("summarizes distinct sales, inventory, production, people, expense and general workbooks", async (t) => {
  const { drillPredicate } = await engine();
  const results = await readFixture(t, { sheets: {
    Sales: [["Order ID", "Order Date", "Net Revenue", "Region", "S.No"], ["a", "2026-09-01", 0.1, "East", 900],
      ["a", "2026-09-03", 0.2, "West", 901], ["b", "2026-09-04", 0.3, "West", 902]],
    Inventory: [["SKU", "Stock Qty", "Reorder Point", "Product"], ["x", 2, 3, "Bolts"], ["y", 8, 5, "Nuts"], ["z", 10, null, "Nuts"]],
    Production: [["Production Quantity", "Production Date", "Line"], [12, new Date("2026-06-01"), "1"],
      [5, new Date("2026-06-02"), "1"]],
    Employees: [["Employee ID", "Employee", "Department", "Hours Worked"], ["e1", "A", "Ops", 8], ["e1", "A", "Ops", 9],
      ["e2", "B", "QC", 4]],
    Expenses: [["Expense Amount", "Expense Date", "Expense Category"], ["1,000.10", "2026-09-04", "Travel"],
      ["1,23,456.20", "2026-10-07", "Utilities"], ["3,000.70", "2026-12-06", "Travel"]],
    General: [["ID", "Stage", "Name"], [100, 2, "A"], [200, 2, "B"]],
    Projects: [["Project", "Project Code", "Current Staus", "Start Date", "Client Commitment Date", "Revision"],
      [" River ", "P01", "Processing", "2026-09-02", "31.09.2026", 3],
      ["river", "P02", "Completed", "2026-09-03", "2026-09-01", 0]],
  } });
  const [sales, inventory, production, employees, expenses, general, projects] = results.map((r) => r.summary);
  assert.equal(sales.kind, "Sales");
  assert.equal(card(sales, "Total net revenue"), "0.6");
  assert.equal(card(sales, "Orders"), 2);
  assert.equal(card(sales, "Average order value"), "0.3");
  const trend = sales.charts.find((c) => c.kind === "trend");
  assert.equal(trend.title, "Net Revenue by day");
  assert.deepEqual(trend.points.map((p) => p.value), ["0.1", "0.2", "0.3"]);
  assert.deepEqual(results[0].rows.filter(drillPredicate(results[0].context, JSON.stringify(trend.points[1].drill)))
    .map((r) => r.rowNumber), [3]);
  assert.equal(inventory.kind, "Inventory");
  assert.equal(card(inventory, "Total stock qty"), "20");
  assert.equal(card(inventory, "Products"), 3);
  assert.equal(card(inventory, "Low-stock items"), 1);
  assert.deepEqual(results[1].rows.filter(drillPredicate(results[1].context, '{"kind":"lowStock"}'))
    .map((r) => r.rowNumber), [2]);
  assert.equal(production.kind, "Production");
  assert.equal(card(production, "Total production quantity"), "17");
  assert.equal(production.charts.length, 1);
  assert.equal(card(employees, "Employees"), 2);
  assert.equal(card(employees, "Total hours worked"), "21");
  assert.equal(card(expenses, "Total expense amount"), "127457");
  assert.equal(expenses.charts.at(-1).title, "Expense Amount by week");
  assert.deepEqual(general.cards.map((item) => item.label), ["Records"]);
  assert.equal(general.charts.length, 0);
  assert.equal(projects.projectNames, 1);
  assert.equal(projects.projectCodes, 2);
  assert.equal(projects.quality.invalid, 1);
  assert.equal(projects.quality.sequences, 1);
  assert.equal(projects.deadlines.length, 0);
  assert.equal(card(projects, "Completion rate"), "50%");
  assert.throws(() => drillPredicate(results[0].context, '{"kind":"group","key":"c4","value":"900"}'), /invalid dashboard/i);
});

test("keeps invalid styled Excel serial values and honors the 1904 epoch", async (t) => {
  const [old] = await readFixture(t, { sheets: { Dates: [["Project", "Client Commitment Date"], ["a", 60], ["b", 59]] } });
  assert.equal(old.summary.quality.invalid, 1);
  assert.equal(old.rows[0].values.c1, 60);
  assert.equal(old.summary.deadlines[0].date, "1900-02-28");
  const [modern] = await readFixture(t, { date1904: true, sheets: { Dates: [["Project", "Client Commitment Date"], ["a", 0], ["b", 1]] } });
  assert.equal(modern.sheet.date1904, true);
  assert.deepEqual(modern.summary.deadlines.map((item) => item.date), ["1904-01-01", "1904-01-02"]);
});

test("preserves numeric, text and styled date formula caches", async (t) => {
  const [fixture] = await readFixture(t, { sheets: { Dates: [
    ["Order ID", "Order Date", "Revenue", "Region"],
    ["A", { formula: "DATE(2026,9,1)", result: 46266 }, { formula: "1/10", result: 0.1 }, { formula: '"West"', result: "West" }],
    ["B", "2026-09-02", 0.2, "East"],
  ] } });
  assert.equal(fixture.rows[0].values.c1, "2026-09-01T00:00:00.000Z");
  assert.equal(fixture.rows[0].values.c2, 0.1);
  assert.equal(fixture.rows[0].values.c3, "West");
  assert.equal(card(fixture.summary, "Total revenue"), "0.3");
});

const sample = process.env.STARLIT_METIS_XLSX;
test("validates the supplied Metis project workbook", { skip: sample ? false : "Set STARLIT_METIS_XLSX to the local sample workbook" }, async (t) => {
  const results = await readFixture(t, sample);
  assert.deepEqual(results.filter((r) => r.sheet.rowCount).map((r) => r.sheet.name), ["RCC"]);
  const { summary, sheet } = results.find((r) => r.sheet.name === "RCC");
  assert.equal(sheet.columnCount, 33);
  assert.equal(summary.rowCount, 5);
  assert.equal(summary.projectNames, 4);
  assert.equal(summary.projectCodes, 5);
  assert.equal(card(summary, "In-progress records"), 4);
  assert.equal(card(summary, "Completed records"), 1);
  assert.equal(card(summary, "Completion rate"), "20%");
  assert.equal(card(summary, "Active teams"), 3);
  const counts = (title) => Object.fromEntries(summary.charts.find((c) => c.title === title).points.map((p) => [p.label, p.count]));
  assert.deepEqual(counts("Team workload"), { Vertex: 2, Dynamic: 2, Infinity: 1 });
  assert.deepEqual(counts("Project manager workload"), { Mani: 3, Kani: 2 });
  assert.equal(summary.quality.invalid, 1);
  assert.ok(summary.quality.examples.some((item) => item.value === "31.09.2026"));
  assert.equal(summary.quality.meaningful, 21);
  assert.equal(summary.quality.excluded, 12);
});
