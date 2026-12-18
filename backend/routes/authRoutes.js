const express = require("express");
const router = express.Router();

const { login } = require("../controllers/authController");
const { protect, superAdminOnly } = require("../middleware/authMiddleware");
const { listAccounts, resetPassword } = require("../controllers/passwordController");
const jwt = require("jsonwebtoken");
const { createHash } = require("node:crypto");
const mongoose = require("mongoose");

// Login
router.post("/login", login);
router.get("/session", protect, (_req, res) => {
  res.set("Cache-Control", "no-store").json({ success: true });
});
router.post("/logout", async (req, res) => {
  if (!req.app.locals.managedGateway?.production) return res.json({ success: true });
  const token = /^Bearer (.+)$/.exec(req.get("Authorization") || "")?.[1];
  if (!token) return res.status(401).json({ success: false });
  try {
    const claims = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] });
    const sid = createHash("sha256").update(token).digest("hex");
    const collection = mongoose.connection.db.collection("starlitrevocations");
    await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await collection.updateOne({ _id: sid }, { $setOnInsert: { expiresAt: new Date(claims.exp * 1000), revokedAt: new Date() } }, { upsert: true });
    res.set("Cache-Control", "no-store").json({ success: true });
  } catch { res.status(401).json({ success: false }); }
});
router.get("/users", protect, superAdminOnly, listAccounts);
router.patch("/users/:userId/password", protect, superAdminOnly, resetPassword);

module.exports = router;
