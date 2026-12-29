const express = require("express");
const { protect } = require("../middleware/authMiddleware");
const { getRequestClientAccess } = require("../middleware/clientAccessMiddleware");

const router = express.Router();
router.get("/status", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
}, protect, async (req, res) => {
  try {
    res.json({ success: true, data: await getRequestClientAccess(req) });
  } catch (error) {
    if (error.status === 401) return res.status(401).json({ success: false, code: "AUTHENTICATION_REQUIRED", message: error.message });
    if (error.status === 403) return res.status(403).json({ success: false, code: "CLIENT_ACCESS_RESTRICTED", message: error.message });
    res.status(503).json({ success: false, message: "Client access status is unavailable." });
  }
});
module.exports = router;
