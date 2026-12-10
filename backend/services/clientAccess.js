const ClientAccess = require("../models/ClientAccess");

const MODULE_KEYS = Object.freeze(["attendance", "analytics"]);
const SUPPORT_MESSAGE = "Access to this module is restricted. Please contact TechnovaHub support.";
const WEBSITE_SUPPORT_MESSAGE = "Access to this website is restricted. Please contact TechnovaHub support.";

function indiaDate(value = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
}

function effectiveStatus(record, now = new Date()) {
  if (!record) return "unconfigured";
  if (record.status === "suspended") return "suspended";
  const today = indiaDate(now);
  if (record.startsAt > today) return "scheduled";
  if (record.expiresAt < today) return "expired";
  return "active";
}

async function getClientAccess(now = new Date()) {
  const record = await ClientAccess.findOne({ clientId: "starlit" }).lean();
  return {
    configured: Boolean(record),
    clientName: "Starlit",
    websiteStatus: record?.status || "suspended",
    effectiveStatus: effectiveStatus(record, now),
    startsAt: record?.startsAt || "",
    expiresAt: record?.expiresAt || "",
    updatedAt: record?.updatedAt || null,
    modules: Object.fromEntries(MODULE_KEYS.map(key => [key, record?.modules?.[key] === true])),
  };
}

module.exports = { MODULE_KEYS, SUPPORT_MESSAGE, WEBSITE_SUPPORT_MESSAGE, indiaDate, effectiveStatus, getClientAccess };
