const { verifyLoginToken } = require("../services/loginToken");
const User = require("../models/User");

// ======================================================
// VERIFY LOGIN TOKEN
// ======================================================

const protect = async (req, res, next) => {
  if (req.app?.locals.managedGateway) return req.app.locals.managedGateway.protect(req, res, next);
  try {
    const login = verifyLoginToken(req.headers.authorization, process.env.JWT_SECRET);
    if (!login) {
      return res.status(401).json({
        success: false,
        code: "AUTHENTICATION_REQUIRED",
        message: "Authentication required.",
      });
    }

    const user = await User.findById(login.claims.id).select(
      "-password"
    );

    if (!user) {
      return res.status(401).json({
        success: false,
        code: "AUTHENTICATION_REQUIRED",
        message: "User account not found.",
      });
    }

    if (!user.active) {
      return res.status(403).json({
        success: false,
        message: "This account is inactive.",
      });
    }

    req.user = user;

    next();
  } catch {
    return res.status(503).json({
      success: false,
      message: "Login verification is temporarily unavailable.",
    });
  }
};

// ======================================================
// SUPER ADMIN ONLY
// ======================================================

const superAdminOnly = (req, res, next) => {
  if (req.user?.role !== "superadmin") {
    return res.status(403).json({
      success: false,
      message: "Super Admin access required.",
    });
  }

  next();
};

module.exports = {
  protect,
  superAdminOnly,
};
