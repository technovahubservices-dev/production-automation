const { getClientAccess, MODULE_KEYS, SUPPORT_MESSAGE, WEBSITE_SUPPORT_MESSAGE } = require("../services/clientAccess");

function getRequestClientAccess(req) {
  return req.app?.locals.managedGateway ? req.app.locals.managedGateway.access(req) : getClientAccess();
}

function requireClientModule(moduleKey) {
  if (!MODULE_KEYS.includes(moduleKey)) throw new TypeError("Unknown client module.");
  return requireStarlitAccess(moduleKey);
}

function requireStarlitAccess(moduleKey) {
  return async function clientAccess(req, res, next) {
    if (!req.user) return res.status(401).json({ success: false, code: "AUTHENTICATION_REQUIRED", message: "Authentication required." });
    if (!['admin', 'superadmin'].includes(req.user.role))
      return res.status(403).json({ success: false, code: "FORBIDDEN", message: "This account cannot access Starlit modules." });
    try {
      const access = await getRequestClientAccess(req);
      if (access.effectiveStatus !== "active")
        return res.status(403).json({ success: false, code: "CLIENT_ACCESS_RESTRICTED", message: WEBSITE_SUPPORT_MESSAGE, accessStatus: access.effectiveStatus });
      if (moduleKey && !access.modules[moduleKey])
        return res.status(403).json({ success: false, code: "CLIENT_MODULE_RESTRICTED", message: SUPPORT_MESSAGE, module: moduleKey });
      next();
    } catch (error) {
      if (error.status === 401) return res.status(401).json({ success: false, code: "AUTHENTICATION_REQUIRED", message: error.message });
      res.status(503).json({ success: false, code: "CLIENT_ACCESS_UNAVAILABLE", message: "Client access could not be verified. Please retry." });
    }
  };
}

async function requireClientWebsiteAccess(req, res, next) {
  try {
    const access = await getRequestClientAccess(req);
    if (access.effectiveStatus !== "active")
      return res.status(403).json({ success: false, code: "CLIENT_ACCESS_RESTRICTED", message: WEBSITE_SUPPORT_MESSAGE, accessStatus: access.effectiveStatus });
    next();
  } catch {
    res.status(503).json({ success: false, code: "CLIENT_ACCESS_UNAVAILABLE", message: "Client access could not be verified. Please retry." });
  }
}

module.exports = { getRequestClientAccess, requireClientModule, requireClientWebsiteAccess, requireStarlitWebsiteAccess: requireStarlitAccess() };
