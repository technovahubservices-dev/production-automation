const jwt = require("jsonwebtoken");

function verifyLoginToken(header, secret) {
  const raw = /^Bearer (\S+)$/i.exec(header || "")?.[1];
  if (!raw) return null;
  if (!secret) throw new Error("Login verification is unavailable.");
  try {
    const claims = jwt.verify(raw, secret, { algorithms: ["HS256"] });
    if (typeof claims?.id !== "string" || !/^[a-f\d]{24}$/i.test(claims.id)) return null;
    return { raw, claims };
  } catch (error) {
    // Includes TokenExpiredError and NotBeforeError. Keep infrastructure errors separate.
    if (error instanceof jwt.JsonWebTokenError || error instanceof SyntaxError) return null;
    throw error;
  }
}

module.exports = { verifyLoginToken };
