const express = require("express");
const { protect } = require("../middleware/authMiddleware");
const { getRequestClientAccess } = require("../middleware/clientAccessMiddleware");

const router = express.Router();
router.get("/status", protect, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try { res.json({ success: true, data: await getRequestClientAccess(req) }); }
  catch (error) { if (error.status === 401) return res.status(401).json({ success: false, code: "AUTHENTICATION_REQUIRED", message: error.message }); res.status(503).json({ success: false, message: "Client access status is unavailable." }); }
});
module.exports = router;
