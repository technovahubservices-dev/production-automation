import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer } from "../frontend/node_modules/vite/dist/node/index.js";
import React from "../frontend/node_modules/react/index.js";
import { renderToStaticMarkup } from "../frontend/node_modules/react-dom/server.node.js";

const require = createRequire(import.meta.url);
const defaults = require("../shared/departments.json");
const entries = [
  { _id: "history-cnc", employeeId: "EMP007", employeeName: "Fixture Employee", department: "CNC", cuttingWeight: 77,
    hours: 30, project: "Project Alpha", remarks: "Keep this remark", shift: "Day", date: "2026-09-30", inTime: "08:00", outTime: "12:00" },
  { _id: "history-welding", employeeId: "EMP007", employeeName: "Fixture Employee", department: "WELDING", rmt: 232, hours: 5 },
];
const original = structuredClone(entries);
const settings = {
  companyName: "Fixture Steel",
  plantName: "Fixture Plant",
  departments: defaults.map(department => ({ ...department, active: department.name !== "CNC" })),
  shifts: [{ name: "Custom", startTime: "07:00", endTime: "19:00" }],
  reportPreferences: { reportTitle: "Daily Factory Production Summary", showEmployeeId: true, showProject: true, showRemarks: true },
};

globalThis.settingsIntegrationFixture = { settings, entries };
const vite = await createServer({
  root: fileURLToPath(new URL("../frontend", import.meta.url)),
  configLoader: "native",
  server: { middlewareMode: true, watch: null },
  appType: "custom",
  plugins: [{
    name: "settings-integration-fixtures",
    enforce: "pre",
    transform(source, id) {
      if (id.endsWith("/context/SettingsContext.jsx")) {
        return source.replace("useState(null)", "useState(globalThis.settingsIntegrationFixture.settings)").replace("useState(true)", "useState(false)");
      }
      if (id.endsWith("/pages/Reports.jsx")) {
        return source.replace("const [storedEntries, setEntries] = useState([])", "const [storedEntries, setEntries] = useState(globalThis.settingsIntegrationFixture.entries)")
          .replace("const [loading, setLoading] = useState(true)", "const [loading, setLoading] = useState(false)");
      }
    },
  }],
});
try {
  const { SettingsProvider } = await vite.ssrLoadModule("/src/context/SettingsContext.jsx");
  const render = async name => {
    const { default: Page } = await vite.ssrLoadModule("/src/pages/" + name + ".jsx");
    return renderToStaticMarkup(React.createElement(SettingsProvider, null, React.createElement(Page, { user: { role: "superadmin" } })));
  };
  let html = await render("Reports");
  for (const text of ["Fixture Steel", "Fixture Plant", "DAILY FACTORY PRODUCTION SUMMARY", "EMP007",
    "Project Alpha", "Keep this remark", "0.077 TON", "232 RMT"]) assert.ok(html.includes(text), text);
  Object.assign(settings.reportPreferences, { showEmployeeId: false, showProject: false, showRemarks: false });
  html = await render("Reports");
  for (const text of ["EMP007", "Project Alpha", "Keep this remark"]) assert.ok(!html.includes(text), text);
  assert.match(html, /Fixture Employee/);
  assert.match(html, /0\.077 TON/);

  html = await render("WorkEntry");
  assert.ok(!html.includes(">CNC</strong>"));
  assert.ok(html.includes(">Custom</option>"));
  settings.departments.forEach(department => { department.active = false; });
  html = await render("WorkEntry");
  assert.match(html, /No active departments are currently available\./);
  assert.match(html, /saveActivityButton[^>]*disabled/);
  assert.match(await render("Reports"), /0\.077 TON/);
} finally {
  await vite.close();
  delete globalThis.settingsIntegrationFixture;
}

assert.deepEqual(entries, original);
const WorkEntry = require("../backend/models/WorkEntry");
const SystemSettings = require("../backend/models/SystemSettings");
const eligibility = require("../backend/services/attendanceEligibility");
const controller = require("../backend/controllers/workEntryController");
SystemSettings.findOne = async () => settings;
eligibility.getCheckedInWorkers = async ({ employeeId }) => [{ employeeId, name: "Fixture Employee" }];
let created = 0;
WorkEntry.create = async data => { created++; return { _id: "new", ...data }; };
WorkEntry.findById = async () => ({ ...entries[0], editHistory: [], save: async () => {} });
const response = () => ({ status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });
for (const department of ["CNC", "UNKNOWN"]) {
  const res = response();
  await controller.createWorkEntry({ body: { ...entries[0], department, shift: "Custom" } }, res);
  assert.equal(res.code, 400);
}
assert.equal(created, 0);
settings.departments.find(department => department.name === "CNC").active = true;
const saved = response();
await controller.createWorkEntry({ body: { ...entries[0], shift: "Custom" } }, saved);
assert.equal(saved.code, 201);
assert.equal(saved.body.data.hours, 4);
settings.departments.find(department => department.name === "CNC").active = false;
const historical = response();
await controller.updateWorkEntry({ params: { id: "history-cnc" }, body: { hours: 40, remarks: "Corrected fixture remark", editReason: "Fixture correction" },
  user: { _id: "fixture-admin", name: "Fixture Admin", role: "superadmin" } }, historical);
assert.equal(historical.code, 200);
assert.equal(historical.body.data.hours, 30);
assert.equal(historical.body.data.remarks, "Corrected fixture remark");
assert.equal(historical.body.data.editHistory[0].reason, "Fixture correction");
SystemSettings.findOne = async () => null;
const unavailable = response();
await controller.createWorkEntry({ body: entries[0] }, unavailable);
assert.equal(unavailable.code, 503);
console.log("PASS: report preferences, historical output, department availability, biometric eligibility fixture, server-derived hours and historical edits.");
