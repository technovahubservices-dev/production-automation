const jwt = require("jsonwebtoken");
const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");
const { effectiveStatus } = require("./clientAccess");

function controlPolicy({ collection, now = Date.now, issuer, key, pull }) {
  if (!collection || !/^https:\/\//.test(issuer || "") || !/^[a-f0-9]{64}$/.test(key || "") || typeof pull !== "function") {
    throw new TypeError("A policy store, HTTPS issuer, exchange key and pull function are required.");
  }
  let activePull;
  async function refresh() {
    const nonce = randomBytes(16).toString("hex");
    const reply = await pull(nonce);
    let claims;
    try {
      claims = jwt.verify(reply?.token, key, { algorithms: ["HS256"], issuer, audience: "starlit-production", clockTimestamp: Math.floor(now() / 1000), maxAge: 30 });
    } catch { throw new Error("Signed website policy is invalid or expired."); }
    const actual = createHash("sha256").update(String(claims.nonce || "")).digest();
    const expected = createHash("sha256").update(nonce).digest();
    if (!timingSafeEqual(actual, expected) || !Number.isSafeInteger(claims.policy?.revision) || claims.policy.revision < 1) throw new Error("Signed website policy is invalid.");
    const policy = claims.policy;
    if (!policy.modules || typeof policy.modules.attendance !== "boolean" || typeof policy.modules.analytics !== "boolean" ||
        !["active", "suspended"].includes(policy.status) || !/^\d{4}-\d\d-\d\d$/.test(policy.startsAt) || !/^\d{4}-\d\d-\d\d$/.test(policy.expiresAt)) throw new Error("Signed website policy is incomplete.");
    const previous = await collection.findOne({ _id: "starlit" });
    if (previous?.revision > policy.revision) return previous;
    if (previous?.status === "suspended" && policy.status === "active" && policy.revision <= previous.revision) throw new Error("A stale policy cannot reactivate access.");
    const document = { _id: "starlit", ...policy, token: reply.token, iat: claims.iat, signedAt: new Date(now()), validUntil: new Date(claims.exp * 1000) };
    await collection.replaceOne({ _id: "starlit" }, document, { upsert: true });
    return document;
  }
  return async function access() {
    let record = await collection.findOne({ _id: "starlit" });
    const time = now();
    let authenticated = false;
    if (record?.token) {
      try {
        const claims = jwt.verify(record.token, key, { algorithms: ["HS256"], issuer, audience: "starlit-production", clockTimestamp: Math.floor(time / 1000) });
        authenticated = claims.policy?.revision === record.revision && claims.policy?.status === record.status;
      } catch { authenticated = false; }
    }
    const age = record?.signedAt ? time - new Date(record.signedAt).getTime() : Infinity;
    if (!record || !authenticated || !record.validUntil || record.iat === 0 || age >= 10_000 || new Date(record.validUntil).getTime() <= time) {
      try {
        activePull ??= refresh().finally(() => { activePull = undefined; });
        record = await activePull;
      } catch (error) {
        const unexpired = authenticated && new Date(record?.validUntil || 0).getTime() > time;
        if (!(unexpired && age < 30_000)) throw new Error("Signed website policy expired or could not be refreshed: " + error.message);
      }
    }
    if (!record.token || new Date(record.validUntil).getTime() <= now()) throw new Error("Signed website policy expired.");
    return { ...record, configured: true, effectiveStatus: effectiveStatus(record, new Date(now())) };
  };
}
module.exports = { controlPolicy };
