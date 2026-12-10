const express = require("express");
const mongoose = require("mongoose");
const { rateLimit } = require("express-rate-limit");
const ClientAccess = require("../models/ClientAccess");
const ClientAccessAudit = require("../models/ClientAccessAudit");
const { technovaHubAdminAuth } = require("../middleware/technovaHubAdminAuth");
const { getClientAccess, MODULE_KEYS } = require("../services/clientAccess");

const router = express.Router();
router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); }, technovaHubAdminAuth);
router.put("/", rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false }), async (req, res) => {
  const { status, startsAt, expiresAt, modules } = req.body || {};
  const validDate = value => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  if (!['active', 'suspended'].includes(status) || !validDate(startsAt) || !validDate(expiresAt) || expiresAt < startsAt ||
      !modules || MODULE_KEYS.some(key => typeof modules[key] !== "boolean") ||
      (modules.workentry !== undefined && typeof modules.workentry !== "boolean") ||
      Object.keys(modules).some(key => key !== "workentry" && !MODULE_KEYS.includes(key)))
    return res.status(400).json({ success: false, message: "Provide a valid website status, date range, and all module permissions." });

  const nextSnapshot = { status, startsAt, expiresAt, modules: Object.fromEntries(MODULE_KEYS.map(key => [key, modules[key]])) };
  const session = await mongoose.startSession();
  try {
    let unchanged = false;
    await session.withTransaction(async () => {
      const prior = await ClientAccess.findOne({ clientId: "starlit" }).session(session).lean();
      const previous = prior && { status: prior.status, startsAt: prior.startsAt, expiresAt: prior.expiresAt,
        modules: Object.fromEntries(MODULE_KEYS.map(key => [key, prior.modules?.[key] === true])) };
      unchanged = Boolean(previous && JSON.stringify(previous) === JSON.stringify(nextSnapshot));
      if (unchanged) return;

      const actions = [];
      if (!previous || previous.status !== status) actions.push(status === "active" ? "ACTIVATED" : "SUSPENDED");
      if (previous && previous.expiresAt !== expiresAt && expiresAt > previous.expiresAt) actions.push("RENEWED");
      if (previous && MODULE_KEYS.some(key => previous.modules[key] !== modules[key])) actions.push("PERMISSIONS_UPDATED");
      if (previous && (previous.startsAt !== startsAt || previous.expiresAt !== expiresAt) && !actions.includes("RENEWED")) actions.push("DATES_UPDATED");
      if (!actions.length) actions.push("DATES_UPDATED");

      await ClientAccess.findOneAndUpdate({ clientId: "starlit" }, {
        $set: { status, startsAt, expiresAt, "modules.attendance": modules.attendance, "modules.analytics": modules.analytics,
          clientName: "Starlit", updatedById: req.technovaHubAdmin._id,
          updatedByName: req.technovaHubAdmin.name, updatedByUsername: req.technovaHubAdmin.username },
        $setOnInsert: { clientId: "starlit" },
      }, { upsert: true, new: true, runValidators: true, session });
      await ClientAccessAudit.create([{
        clientName: "Starlit", changedById: String(req.technovaHubAdmin._id), changedByName: req.technovaHubAdmin.name,
        changedByUsername: req.technovaHubAdmin.username, actions, previous: previous || null, updated: nextSnapshot,
      }], { session });
    });
    res.json({ success: true, unchanged, data: await getClientAccess() });
  } catch (error) {
    console.error("Client access update failed:", error.name);
    res.status(503).json({ success: false, message: "Client access could not be saved. Please retry." });
  } finally { await session.endSession(); }
});

router.get("/", async (_req, res) => {
  try { res.json({ success: true, data: await getClientAccess() }); }
  catch { res.status(503).json({ success: false, message: "Client access is unavailable." }); }
});

router.get("/audit", async (req, res) => {
  try {
    const raw = Number(req.query.limit || 20);
    const limit = Number.isInteger(raw) ? Math.max(1, Math.min(raw, 100)) : 20;
    const rows = await ClientAccessAudit.find({ clientName: "Starlit" }).sort({ createdAt: -1 }).limit(limit).lean();
    res.json({ success: true, data: rows });
  } catch { res.status(503).json({ success: false, message: "Client access audit history is unavailable." }); }
});

module.exports = router;
