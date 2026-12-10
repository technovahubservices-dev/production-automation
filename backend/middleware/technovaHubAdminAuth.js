const jwt = require("jsonwebtoken");
const TechnovaHubAdmin = require("../models/TechnovaHubAdmin");

function authSecret() {
  const secret = process.env.TECHNOVAHUB_JWT_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) throw new Error("TechnovaHub authentication is not configured.");
  return secret;
}

async function technovaHubAdminAuth(req, res, next) {
  try {
    const header = req.get("Authorization") || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) return res.status(401).json({ success: false, message: "TechnovaHub sign-in required." });
    const claims = jwt.verify(token, authSecret(), { algorithms: ["HS256"], issuer: "technovahub-admin", audience: "technovahub-control-panel" });
    if (claims.role !== "technovahub_admin" || typeof claims.sub !== "string" || !Number.isInteger(claims.ver))
      return res.status(401).json({ success: false, message: "Invalid TechnovaHub session." });
    const admin = await TechnovaHubAdmin.findById(claims.sub).select("name username active tokenVersion").lean();
    if (!admin || !admin.active || admin.tokenVersion !== claims.ver)
      return res.status(401).json({ success: false, message: "TechnovaHub session expired. Sign in again." });
    req.technovaHubAdmin = admin;
    req.technovaHubTokenVersion = claims.ver;
    next();
  } catch (error) {
    if (error.name === "JsonWebTokenError" || error.name === "TokenExpiredError" || error.name === "NotBeforeError")
      return res.status(401).json({ success: false, message: "Invalid or expired TechnovaHub session." });
    if (error.message === "TechnovaHub authentication is not configured.")
      return res.status(503).json({ success: false, message: error.message });
    return next(error);
  }
}

module.exports = { technovaHubAdminAuth, authSecret };
