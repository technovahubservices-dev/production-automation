const express = require("express");
const jwt = require("jsonwebtoken");
const { rateLimit } = require("express-rate-limit");
const TechnovaHubAdmin = require("../models/TechnovaHubAdmin");
const { technovaHubAdminAuth, authSecret } = require("../middleware/technovaHubAdminAuth");

const router = express.Router();
const passwordCharacterCount = value => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value)].length;
router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
const loginLimiter = rateLimit({
  windowMs: 15 * 60_000, limit: 8, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: "Too many sign-in attempts. Try again later." },
});

router.post("/login", loginLimiter, async (req, res, next) => {
  try {
    const { username, password } = req.body || {};
    if (typeof username !== "string" || typeof password !== "string" || !username.trim() || Buffer.byteLength(username.trim()) > 120 || passwordCharacterCount(password) < 6 || Buffer.byteLength(password) > 72)
      return res.status(400).json({ success: false, message: "Provide a username and a password with at least 6 characters and no more than 72 UTF-8 bytes." });
    const admin = await TechnovaHubAdmin.findOne({ username: username.trim().toLowerCase() }).select("+password name username active tokenVersion");
    if (!admin || !admin.active || !(await admin.comparePassword(password)))
      return res.status(401).json({ success: false, message: "Invalid username or password." });
    const secret = authSecret();
    const token = jwt.sign({ role: "technovahub_admin", ver: admin.tokenVersion }, secret, {
      subject: String(admin._id), issuer: "technovahub-admin", audience: "technovahub-control-panel", algorithm: "HS256", expiresIn: "8h",
    });
    res.set("Cache-Control", "no-store").json({ success: true, token, user: { name: admin.name, username: admin.username, role: "technovahub_admin" } });
  } catch (error) { next(error); }
});

router.get("/session", technovaHubAdminAuth, (req, res) => {
  res.set("Cache-Control", "no-store").json({ success: true, user: { name: req.technovaHubAdmin.name, username: req.technovaHubAdmin.username, role: "technovahub_admin" } });
});

router.post("/logout", technovaHubAdminAuth, async (req, res, next) => {
  try {
    await TechnovaHubAdmin.updateOne({ _id: req.technovaHubAdmin._id, tokenVersion: req.technovaHubTokenVersion }, { $inc: { tokenVersion: 1 } });
    res.set("Cache-Control", "no-store").json({ success: true });
  } catch (error) { next(error); }
});

router.use((error, _req, res, _next) => {
  console.error("TechnovaHub authentication request failed:", error.name);
  res.status(503).json({ success: false, message: "TechnovaHub authentication is temporarily unavailable." });
});

module.exports = router;
