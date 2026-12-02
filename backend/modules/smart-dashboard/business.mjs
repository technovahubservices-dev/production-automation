import DecimalBase from "decimal.js";
import { businessKey, createBusinessStats } from "./business-stats.mjs";
import {
  dateRoles, detectColumns, meaningfulColumns, normalizeValue,
  numericValue, parseBusinessDate, statusFor,
} from "../../../shared/smart-dashboard-semantics.mjs";

const Decimal = DecimalBase.clone({ precision: 700 });
const countFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const count = (value) => countFormat.format(value);
const openStatuses = new Set(["In progress", "Pending", "Blocked", "Overdue", "Delayed"]);
const dayMs = 86400000;
const businessDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
const displayValue = (value) => value == null ? "" : String(value).normalize("NFKC").trim();
const groupingRoles = ["team", "manager", "department", "leader", "category", "product"];
const trackingRoles = ["project", "projectCode", "manager", "team", "person", "status", "commitment", "deadline", "revision", "progress", "department", "leader"];

export function businessContext(sheet) {
  const meaningful = meaningfulColumns(sheet.columns);
  const { roles, columns, kind } = detectColumns({ columns: meaningful });
  const metricOrder = {
    Projects: ["expense", "sales"], Sales: ["sales", "quantity", "expense", "metric"],
    Inventory: ["stock", "quantity", "expense", "metric"], Production: ["production", "quantity", "expense", "metric"],
    Expenses: ["expense", "metric", "quantity"], Employees: ["metric", "expense"], General: ["metric", "quantity"],
  }[kind];
  const metrics = metricOrder.flatMap((role) => Object.entries(columns)
    .filter(([, value]) => value === role).map(([key]) => meaningful.find((c) => c.key === key)));
  const deadline = roles.commitment || roles.deadline || roles.internalCommitment;
  const trendDate = (kind === "Projects" && roles.start) || roles.date || roles.start || roles.end;
  const groups = (kind === "Projects" ? ["team", "manager", "department", "leader"] : ["category", "department", "team", "product"])
    .filter((role) => roles[role]);
  const dates = meaningful.filter((column) => dateRoles.has(columns[column.key]));
  const keys = [...new Set([...Object.values(roles), ...dates, ...metrics].map((column) => column.key))];
  return { sheet, meaningful, roles, columns, kind, metrics, deadline, trendDate, groups, dates, keys };
}

const groupLabel = (value) => String(value).trim().replace(/\s+/g, " ");
const belongs = (values, key) => Object.hasOwn(values, key) && normalizeValue(values[key]) !== "";
const isLow = (get) => {
  const stock = numericValue(get("stock"));
  const threshold = numericValue(get("threshold"));
  return stock !== null && threshold !== null && decimal(get("stock")).lt(decimal(get("threshold")));
};
function statusLabel(value) {
  const status = statusFor(value);
  return status === "Other statuses" ? groupLabel(value) : status;
}
function dateBucket(day, scale) {
  if (scale === "month") return day.slice(0, 7);
  if (scale === "week") {
    const date = new Date(day + "T00:00:00Z");
    date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    return date.toISOString().slice(0, 10);
  }
  return day;
}
function decimal(value) {
  return new Decimal(typeof value === "string" ? value.trim().replace(/,/g, "") : String(value));
}

export function drillPredicate(context, input) {
  if (typeof input !== "string" || input.length > 1000) throw invalidDrill();
  let drill;
  try { drill = JSON.parse(input); } catch { throw invalidDrill(); }
  if (!drill || typeof drill !== "object" || Array.isArray(drill)) throw invalidDrill();
  const { kind, key, value, scale } = drill;
  const { roles, deadline, trendDate, sheet, metrics, columns } = context;
  const date = (raw) => parseBusinessDate(raw, sheet.date1904);
  const column = context.meaningful.find((c) => c.key === key);
  if (kind === "status" && roles.status && typeof value === "string") {
    return (row) => {
      const raw = row.values[roles.status.key];
      return businessKey(normalizeValue(statusLabel(raw))) === value;
    };
  }
  if (kind === "group" && column && groupingRoles.includes(columns[key]) && typeof value === "string") {
    return (row) => businessKey(normalizeValue(row.values[key])) === value;
  }
  if (kind === "present" && column) return (row) => belongs(row.values, key);
  if (kind === "numeric" && metrics.some((c) => c.key === key)) return (row) => numericValue(row.values[key]) !== null;
  if (kind === "lowStock" && roles.stock && roles.threshold) return (row) => isLow((role) => row.values[roles[role].key]);
  if (kind === "commitment" && deadline && roles.status) return (row) =>
    openStatuses.has(statusFor(row.values[roles.status.key])) && date(row.values[deadline.key]) !== null;
  if (kind === "date" && trendDate && ["day", "week", "month"].includes(scale) && typeof value === "string") {
    return (row) => {
      const day = date(row.values[trendDate.key]);
      return day && dateBucket(day, scale) === value;
    };
  }
  if (kind === "row" && Number.isInteger(value) && value > 0) return (row) => row.rowNumber === value;
  throw invalidDrill();
}
function invalidDrill() {
  return Object.assign(Error("Invalid dashboard selection."), { status: 400 });
}

export async function summarizeBusiness(context, rows, scratchPath = ":memory:") {
  const stats = createBusinessStats(scratchPath, context.sheet.rowCount);
  try {
    return await summarize(context, rows, stats);
  } finally {
    stats.close();
  }
}

export function refreshDeadlines(summary) {
  const today = businessDay.format(new Date());
  for (const item of summary.deadlines) {
    item.overdue = openStatuses.has(item.status) && item.date < today;
  }
  return summary;
}

async function summarize(context, rows, stats) {
  const { sheet, roles, columns, meaningful, kind, metrics, deadline, trendDate, dates } = context;
  const uniqueRoles = ["project", "projectCode", "order", "productId", "product", "employeeId", "person"]
    .filter((role) => roles[role]);
  const moneyOrUnits = metrics.map((column) => ({ column, sum: new Decimal(0), count: 0 }));
  const quality = { invalid: 0, sequences: 0, examples: [] };
  const deadlines = [];
  let rowsCount = 0, completed = 0, processing = 0, pending = 0, lowStock = 0, comparableStock = 0;
  let revisionMax = 0, revisedRows = 0, orderRows = 0, validCommitments = 0;
  const mainMetric = metrics[0];
  const firstDeadline = (a, b) => a.date.localeCompare(b.date) || a.rowNumber - b.rowNumber;
  const issue = (type, row, column, value) => {
    quality[type]++;
    if (quality.examples.length < 8) quality.examples.push({ type, row: row.rowNumber, column, value: String(value).slice(0, 160) });
  };

  for await (const row of rows) {
    rowsCount++;
    const get = (role) => row.values[roles[role]?.key];
    const status = roles.status ? statusFor(get("status")) : null;
    const label = roles.status ? statusLabel(get("status")) : "";
    if (status) {
      stats.group("status", normalizeValue(label), label, status);
      completed += Number(status === "Completed");
      processing += Number(status === "In progress");
    }
    for (const role of uniqueRoles) {
      const value = get(role);
      const key = ["projectCode", "order", "productId", "employeeId"].includes(role) ? displayValue(value) : normalizeValue(value);
      if (key) stats.identify(role, key);
    }
    if (normalizeValue(get("order"))) orderRows++;
    for (const role of context.groups) {
      const raw = get(role);
      const key = normalizeValue(raw);
      if (key) stats.group(role, key, groupLabel(raw), status);
    }
    for (const item of moneyOrUnits) {
      const raw = row.values[item.column.key];
      if (numericValue(raw) === null) continue;
      item.sum = item.sum.plus(decimal(raw));
      item.count++;
    }
    if (roles.stock && roles.threshold && numericValue(get("stock")) !== null && numericValue(get("threshold")) !== null) {
      comparableStock++;
      if (isLow(get)) lowStock++;
    }
    const revision = numericValue(get("revision"));
    if (Number.isInteger(revision) && revision > 0) {
      revisedRows++;
      revisionMax = Math.max(revisionMax, revision);
    }
    const parsed = {};
    for (const column of dates) {
      const raw = row.values[column.key];
      if (raw == null || raw === "") continue;
      const date = parseBusinessDate(raw, sheet.date1904);
      if (date) parsed[column.key] = date;
      else issue("invalid", row, column.label, raw);
    }
    const checkOrder = (before, after) => {
      if (parsed[before?.key] && parsed[after?.key] && parsed[before.key] > parsed[after.key]) {
        issue("sequences", row, before.label + " / " + after.label, parsed[before.key] + " > " + parsed[after.key]);
      }
    };
    checkOrder(roles.start, roles.end);
    checkOrder(roles.start, roles.commitment || roles.deadline);
    checkOrder(roles.internalCommitment, roles.commitment);
    const day = parsed[trendDate?.key];
    if (day) {
      const raw = row.values[mainMetric?.key];
      stats.day(day, numericValue(raw) === null ? null : (previous) => new Decimal(previous).plus(decimal(raw)).toString());
    }
    const due = parsed[deadline?.key];
    if (due) {
      const active = openStatuses.has(status);
      if (active) pending++;
      if (active || status === "Completed") validCommitments++;
      if (kind === "Projects" && (active || (!roles.status || status === "Unspecified" || status === "Other statuses"))) {
        deadlines.push({
          date: due, rowNumber: row.rowNumber,
          label: groupLabel(get("project") ?? get("projectCode") ?? "Excel row " + row.rowNumber).slice(0, 160),
          manager: String(get("manager") ?? "").slice(0, 160), status: label.slice(0, 160),
        });
        deadlines.sort(firstDeadline);
        if (deadlines.length > 5) deadlines.pop();
      }
    }
  }

  const distinct = stats.counts();
  const groupSizes = stats.sizes();
  const occupied = (role) => distinct[role] || 0;
  const makeCard = (label, value, tone = "blue", note = "", drill) => ({ label, value, tone, note, drill });
  const drillColumn = (role) => ({ kind: "present", key: roles[role].key });
  const statusDrill = (value) => ({ kind: "status", value: normalizeValue(value) });
  const rate = rowsCount ? 100 * completed / rowsCount : 0;
  const activeTeams = groupSizes.team;
  const cards = [];
  if (kind === "Projects") {
    cards.push(makeCard("Project records", rowsCount));
    if (occupied("projectCode")) cards.push(makeCard("Unique project codes", occupied("projectCode"), "blue",
      occupied("project") ? count(occupied("project")) + " distinct project names" : "", drillColumn("projectCode")));
  }
  if (roles.status && kind === "Projects" && rowsCount) {
    cards.push(makeCard("Completed records", completed, "green", "", statusDrill("Completed")));
    cards.push(makeCard("In-progress records", processing, "amber", "", statusDrill("In progress")));
    cards.push(makeCard("Completion rate", count(rate) + "%", "green", "Share of all project records", statusDrill("Completed")));
  }
  if (kind === "Projects" && activeTeams) cards.push(makeCard("Active teams", activeTeams, "violet", "", drillColumn("team")));
  if (kind === "Projects" && validCommitments) {
    cards.push(makeCard("Pending commitments", pending, "amber", "Open records with a valid deadline", { kind: "commitment" }));
  }
  if (kind === "Projects" && groupSizes.manager) cards.push(makeCard("Project managers", groupSizes.manager, "violet", "", drillColumn("manager")));

  const metricCards = moneyOrUnits.filter((item) => item.count).slice(0, kind === "Projects" ? 1 : 3);
  for (const item of metricCards) {
    const role = columns[item.column.key];
    cards.push(makeCard("Total " + item.column.label.toLowerCase().replace(/^total\s+/i, ""), item.sum.toString(), "blue",
      item.count < rowsCount ? count(item.count) + " rows with values" : "", { kind: "numeric", key: item.column.key }));
    if (kind === "Sales" && role === "sales" && occupied("order") && orderRows === rowsCount && item.count === rowsCount &&
      !cards.some((card) => card.label === "Average order value")) {
      cards.push(makeCard("Orders", occupied("order"), "blue", "Distinct order references", drillColumn("order")));
      cards.push(makeCard("Average order value", item.sum.div(occupied("order")).toString(), "blue", item.column.label));
    }
  }
  if (kind === "Sales" && occupied("order") && !cards.some((card) => card.label === "Orders")) {
    cards.push(makeCard("Orders", occupied("order"), "blue", "Distinct order references", drillColumn("order")));
  }
  if (kind === "Inventory") {
    const role = occupied("productId") ? "productId" : "product";
    if (occupied(role)) cards.push(makeCard("Products", occupied(role), "blue", "Distinct " + roles[role].label.toLowerCase(), drillColumn(role)));
    if (comparableStock) cards.push(makeCard("Low-stock items", lowStock, lowStock ? "red" : "green", "Rows below their stock threshold", { kind: "lowStock" }));
  }
  if (kind === "Employees") {
    const role = occupied("employeeId") ? "employeeId" : "person";
    if (occupied(role)) cards.unshift(makeCard("Employees", occupied(role), "violet", "", drillColumn(role)));
  }
  if (kind !== "Projects" && !(kind === "Sales" && rowsCount && occupied("order") === rowsCount)) cards.push(makeCard("Records", rowsCount));
  const statuses = stats.top("status").map(({ key, ...item }) => ({ ...item, drill: { kind: "status", value: key } }));
  const charts = [];
  const insights = [];
  if (kind === "Projects" && rowsCount && roles.status) {
    if (processing) insights.push({ text: count(processing) + " of " + count(rowsCount) + " project records are in progress.", drill: statusDrill("In progress") });
    insights.push({ text: "The completion rate is " + count(rate) + "% across all project records.", drill: statusDrill("Completed") });
  }
  for (const role of context.groups) {
    const key = roles[role].key;
    const ranked = stats.top(role).map(({ key: value, toneStatus, ...item }) => ({ ...item, drill: { kind: "group", key, value } }));
    if (!ranked.length) continue;
    const title = ({ team: "Team workload", manager: "Project manager workload", department: "Department workload", leader: "Team leader workload" })[role]
      || "Records by " + roles[role].label.toLowerCase();
    const [first, second] = ranked;
    if (second && charts.length < 3 && !(kind === "Projects" && role === "department" && groupSizes.team > 1) &&
      !(kind === "Projects" && role === "leader" && groupSizes.manager > 1)) {
      charts.push({ kind: "rank", tone: role === "category" || role === "product" ? "blue" : "violet",
        stacked: role === "manager" && statuses.some((point) => point.toneStatus !== "Unspecified"), title,
        points: ranked.slice(0, 7), more: Math.max(0, groupSizes[role] - 7) });
    }
    if (role === "team" && second) {
      const leaders = ranked.filter((item) => item.count === first.count);
      const leaderCount = stats.tied(role, first.count);
      const names = leaders.slice(0, 3).map((item) => item.label);
      const text = names.length === 1 ? names[0] + " has the most allocated records" :
        new Intl.ListFormat("en").format(names) + (leaderCount > 3 ? " and " + (leaderCount - 3) + " other teams" : "") + " share the highest allocation";
      insights.push({ text: text + " (" + count(first.count) + (leaderCount > 1 ? " each)." : ")."), drill: leaderCount === 1 ? first.drill : undefined });
    }
    if (role === "manager" && (!second || first.count > second.count)) {
      insights.push({ text: first.label + " manages " + count(100 * first.count / rowsCount) + "% of project records.", drill: first.drill });
    }
    if (role === "category" && second && first.count > second.count) {
      insights.push({ text: first.label + " has the most records (" + count(first.count) + ").", drill: first.drill });
    }
  }
  if (revisedRows && kind === "Projects") insights.push({ text: count(revisedRows) + (revisedRows === 1 ? " record has" : " records have") +
    " revisions. The highest revision count is " + count(revisionMax) + "." });
  if (comparableStock && lowStock) insights.push({ text: count(lowStock) + " of " + count(comparableStock) + " stock records are below their recorded threshold.", drill: { kind: "lowStock" } });
  if (pending && kind === "Projects") insights.push({ text: count(pending) + " open project records have a valid commitment date.", drill: { kind: "commitment" } });

  const { start, end, hasValue } = stats.dateRange();
  if (start && end !== start) {
    const span = (Date.parse(end) - Date.parse(start)) / dayMs;
    const scale = span <= 45 ? "day" : span <= 180 ? "week" : "month";
    const measure = mainMetric && hasValue ? mainMetric.label : "Records";
    let current;
    let totalPeriods = 0;
    let peak;
    let peakTied = false;
    const points = [];
    const finishPeriod = () => {
      if (!current) return;
      totalPeriods++;
      if (!peak || current.total.gt(peak.total)) {
        peak = current;
        peakTied = false;
      } else if (current.total.eq(peak.total)) peakTied = true;
      points.push({ label: current.label, value: current.total.toString(), drill: { kind: "date", scale, value: current.label } });
      if (points.length > 36) points.shift();
    };
    for (const day of stats.byDay()) {
      if (measure !== "Records" && !day.has_value) continue;
      const label = dateBucket(day.day, scale);
      if (current?.label !== label) {
        finishPeriod();
        current = { label, total: new Decimal(0) };
      }
      current.total = current.total.plus(measure === "Records" ? day.n : day.total);
    }
    finishPeriod();
    if (totalPeriods > 1) {
      if (measure !== "Records" && !peakTied) {
        const period = scale === "week" ? " in the week of " : scale === "month" ? " in " : " on ";
        insights.push({
          text: "The highest recorded " + measure.toLowerCase() + " was " + count(peak.total.toString()) + period + peak.label + ".",
          drill: { kind: "date", scale, value: peak.label },
        });
      }
      charts.push({ kind: "trend", title: measure + " by " + scale, measure, dateLabel: trendDate.label,
        more: totalPeriods - points.length, points });
    }
  }
  if (!insights.length && rowsCount) {
    const top = statuses[0];
    const metric = metricCards[0];
    if (top && top.toneStatus !== "Unspecified") insights.push({ text: count(top.count) + " of " + count(rowsCount) + " records have status " + top.label + ".", drill: top.drill });
    else if (metric) insights.push({ text: metric.column.label + " has values in " + count(metric.count) + " of " + count(rowsCount) + " records." });
  }
  const tracked = trackingRoles.map((role) => roles[role]?.key).filter(Boolean);
  const defaults = kind === "Projects" ? tracked.slice(0, 8) : meaningful.slice(0, 7).map((c) => c.key);
  const deadlineColumn = kind === "Projects" ? deadline?.label : undefined;
  return refreshDeadlines({
    kind, rowCount: rowsCount, cards, insights: insights.slice(0, 6), charts, statuses,
    statusRemainder: roles.status ? rowsCount - statuses.reduce((total, item) => total + item.count, 0) : 0,
    completionRate: kind === "Projects" && roles.status && rowsCount ? rate : null,
    projectNames: occupied("project"), projectCodes: occupied("projectCode"),
    deadlineColumn, deadlines: kind === "Projects" ? deadlines : [],
    columns, defaults: defaults.length ? defaults : meaningful.slice(0, 7).map((c) => c.key),
    quality: { ...quality, meaningful: meaningful.length, excluded: sheet.columns.length - meaningful.length,
      missing: meaningful.reduce((n, c) => n + c.missing, 0), duplicates: sheet.duplicateRows,
      cells: sheet.rowCount * meaningful.length },
  });
}
