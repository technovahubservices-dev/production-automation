const aliases = {
  project: /^(project(?: name| title)?|job name)$/,
  projectCode: /^(project|job) (code|id|number|no|reference)$/,
  status: /^(?:(?:current|project|order|employee|work|task|production|payment|delivery) )?status$|^state$/,
  progress: /^(?:percent complete|percentage complete|completion percent|completion percentage|(?:project |completion |current )?progress(?: percent| percentage| pct)?)$/,
  commitment: /^(?:client |customer |external )commitment(?: date)?$|^(?:client|customer) deadline$/,
  internalCommitment: /^internal commitment/,
  deadline: /^(?:(?:project |delivery )?deadline|due(?: date)?|target date|delivery due date)$/,
  start: /^(?:project |task )?(?:start|lead|kickoff)(?: date)?$/,
  end: /^(?:(?:actual |project |task )?(?:end|finish|completion|completed|close) date)$/,
  date: /^(?:date|(?:order|sale|sales|invoice|transaction|production|expense|record|created|posting|received|reporting|work|activity|attendance|hire|joining|delivery|shipment|event|email) date|created at|day|when)$/,
  team: /^(?:allocated |assigned |project )?team(?: name)?$/,
  department: /^(?:allocated |assigned )?(?:department(?: name)?|division|dept)$/,
  manager: /^(?:project manager(?: name)?|pm|manager(?: name)?)$/,
  leader: /^(?:team lead(?:er)?(?: name)?|tl)$/,
  person: /^(?:responsible person|person responsible|assigned to|assignee|owner|staff name|employee(?: name)?|worker(?: name)?)$/,
  employeeId: /^(?:employee|staff|worker) (?:id|code|number|no)$/,
  order: /^(?:sales order|order|invoice|transaction) (?:id|number|no|code|reference)$/,
  productId: /^(?:sku(?: id| code)?|(?:product|item|material) (?:id|code|number))$/,
  product: /^(?:product|item|material)(?: name)?$/,
  sales: /^(?:(?:total |net |gross )?(?:revenue|sales)(?: amount| value| total)?|order (?:value|amount|total)|invoice (?:value|amount|total))$/,
  expense: /^(?:total |net )?(?:costs?|expenses?|spend|expenditure)(?: amount| value| total)?$/,
  stock: /^(?:(?:current |available |closing |on hand )?stock(?: qty| quantity| level| on hand)?|(?:inventory|on hand) (?:quantity|qty|level)|quantity on hand|on hand)$/,
  threshold: /^(?:reorder(?: point| level| threshold)|low stock(?: threshold| level)|(?:minimum|min|safety) stock(?: qty| quantity| level)?)$/,
  production: /^(?:(?:total )?production(?: qty| quantity| volume| output)|produced (?:qty|quantity)|(?:units|pieces|pairs) produced|(?:good|rejected) (?:units|pieces|pairs)|(?:good|reject(?:ed)?) output(?: units| pieces| pairs)?)$/,
  quantity: /^(?:(?:total |order |sold )?(?:quantity|qty)|units sold|quantity sold|unit count|units)$/,
  revision: /^(?:revisions?|revision (?:count|number|no)|(?:number|no) of revisions)$/,
  category: /^(?:(?:product|item|expense|cost) category|category(?: name)?|region|territory|location|shift|line|station|channel|segment|type|machine|reason|stage|phase|.* type|.* category)$/,
  metric: /^(?:amount|total amount|weight|volume|hours(?: worked)?|(?:actual|worked|labor|labour) hours|duration|distance|capacity|headcount|defect count|count|score)$/,
};

const corrections = {
  staus: "status", statsu: "status", projet: "project", porject: "project",
  departement: "department", deparment: "department", employe: "employee",
  mananger: "manager", committment: "commitment", qunatity: "quantity",
  quanity: "quantity", reveune: "revenue", prodution: "production",
  responsable: "responsible", expence: "expense", inventry: "inventory",
};
export function normalizeHeader(label) {
  return String(label).normalize("NFKC").replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase().replace(/%/g, " percent ").replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim().split(/\s+/).map((word) => Object.hasOwn(corrections, word) ? corrections[word] : word).join(" ");
}

export const normalizeValue = (value) => value == null ? "" :
  String(value).normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

export const dateRoles = new Set(["date", "start", "end", "commitment", "internalCommitment", "deadline"]);
export const metricRoles = new Set(["sales", "expense", "stock", "production", "quantity", "metric"]);

export function detectColumns(sheet) {
  const roles = {};
  const columns = {};
  for (const column of sheet.columns) {
    if (column.type === "empty") continue;
    const name = normalizeHeader(column.label);
    const withoutUnit = name.replace(/ (?:inr|usd|eur|gbp|aed|rs|kg|tonnes)$/u, "");
    const role = Object.keys(aliases).find((key) => aliases[key].test(
      metricRoles.has(key) ? withoutUnit : name,
    )) || (column.type === "date" ? "date" : /\bdate$/.test(name) ? "date" : undefined);
    if (!role) continue;
    columns[column.key] = role;
    const priority = role === "status" && name === "current status" ? 2 :
      role === "date" && /^(order|sale|sales|production|transaction|expense|invoice) date$/.test(name) ? 2 : 1;
    if (!roles[role] || priority > roles[role].priority) roles[role] = { ...column, priority };
  }
  const kind = roles.project || roles.projectCode ? "Projects" :
    roles.stock || (roles.threshold && (roles.product || roles.productId)) ? "Inventory" :
    roles.sales || roles.order ? "Sales" :
    roles.production ? "Production" :
    roles.expense ? "Expenses" :
    roles.employeeId || Object.values(roles).some((c) => /^(employee|staff|worker)\b/.test(normalizeHeader(c.label))) ? "Employees" :
    "General";
  if (kind === "Inventory" && !roles.stock && roles.quantity &&
    /^(?:quantity|qty|units)$/.test(normalizeHeader(roles.quantity.label))) {
    roles.stock = roles.quantity;
    columns[roles.stock.key] = "stock";
  }
  return { roles, columns, kind };
}

export function meaningfulColumns(columns) {
  let end = columns.length;
  while (end && columns[end - 1].type === "empty" &&
    (columns[end - 1].placeholder ?? columns[end - 1].label === "Column " + end)) end--;
  return columns.slice(0, end);
}

export function statusFor(value) {
  const text = normalizeValue(value).replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (!text) return "Unspecified";
  if (/^(completed?|done|closed|finished|delivered|resolved)$/.test(text)) return "Completed";
  if (/^(processing|in progress|in process|ongoing|under way|underway|working|started|in review|wip)$/.test(text)) return "In progress";
  if (/^(pending|open|new|not started|waiting|queued|to do|todo|scheduled|planned|on hold)$/.test(text)) return "Pending";
  if (/^(blocked|overdue|delayed|failed)$/.test(text)) return text.charAt(0).toUpperCase() + text.slice(1);
  if (/^cancell?ed$/.test(text)) return "Cancelled";
  return "Other statuses";
}

const dayMs = 86400000;
export function parseBusinessDate(value, date1904 = false) {
  if (value instanceof Date) return Number.isFinite(+value) ? value.toISOString().slice(0, 10) : null;
  if (typeof value === "number") {
    const days = Math.floor(value);
    if (!Number.isFinite(value) || days < (date1904 ? 0 : 1) || (!date1904 && days === 60)) return null;
    const date = new Date(Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 31) +
      (days - (!date1904 && days > 60 ? 1 : 0)) * dayMs);
    return Number.isFinite(+date) && date.getUTCFullYear() <= 9999 ? date.toISOString().slice(0, 10) : null;
  }
  if (typeof value !== "string") return null;
  const text = value.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/.exec(text);
  const dmy = /^(\d{1,2})([./-])(\d{1,2})\2(\d{4})$/.exec(text);
  if (!iso && !dmy) return null;
  if (iso && (+iso[4] > 23 || +iso[5] > 59 || +iso[6] > 59)) return null;
  const day = iso ? iso[3] : dmy[1].padStart(2, "0");
  const month = iso ? iso[2] : dmy[3].padStart(2, "0");
  const year = iso ? iso[1] : dmy[4];
  const key = year + "-" + month + "-" + day;
  const date = new Date(key + "T00:00:00Z");
  return +year && Number.isFinite(+date) && date.toISOString().slice(0, 10) === key ? key : null;
}

export function numericValue(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!/^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3}|\d+)(?:\.\d+)?|\.\d+)$/.test(text)) return null;
  const number = Number(text.replace(/,/g, ""));
  return Number.isFinite(number) ? number : null;
}

export function statusTone(status) {
  if (status === "Completed") return "green";
  if (["In progress", "Pending"].includes(status)) return "amber";
  if (["Blocked", "Overdue", "Delayed", "Failed"].includes(status)) return "red";
  return "neutral";
}
