const jwt = require("jsonwebtoken");
const { createHash, randomBytes, randomUUID, timingSafeEqual } = require("node:crypto");
const { effectiveStatus } = require("./clientAccess");

function controlPolicy({ collection, now = Date.now, issuer, key, audience = "starlit-production", pull }) {
  if (!collection || !/^https:\/\//.test(issuer || "") || !/^[a-f0-9]{64}$/.test(key || "") || typeof pull !== "function") {
    throw new TypeError("A policy store, HTTPS issuer, exchange key and pull function are required.");
  }
  let activePull;
  function diagnose(requestId, stage, status, error) {
    const log = status === 200 ? console.info : console.warn;
    log("website_policy_refresh", JSON.stringify({
      requestId, stage, status,
      ...(error?.name === "MongoClientClosedError" && { errorName: "MongoClientClosedError" }),
    }));
  }

  function verify(token, time) {
    const claims = jwt.verify(token, key, {
      algorithms: ["HS256"], issuer, audience, clockTimestamp: Math.floor(time / 1000), maxAge: 30,
    });
    if (!Number.isSafeInteger(claims.iat) || claims.iat > Math.floor(time / 1000) + 2 ||
        claims.exp !== claims.iat + 30) throw new Error("Invalid policy lifetime.");
    return claims;
  }

  async function read(requestId) {
    try { return await collection.findOne({ _id: "starlit" }); }
    catch (error) { diagnose(requestId, "policy_cache_read", 503, error); throw error; }
  }

  async function refresh(requestId) {
    const reject = stage => {
      diagnose(requestId, stage, 503);
      throw new Error("Signed website policy is invalid or expired.");
    };
    const nonce = randomBytes(16).toString("hex");
    let reply;
    try { reply = await pull(nonce, requestId); }
    catch (error) {
      diagnose(requestId, error.policyStage || "control_request", 503, error);
      throw error;
    }
    let claims;
    try { claims = verify(reply?.token, now()); }
    catch (error) {
      const message = error.message || "";
      reject(error.name === "TokenExpiredError" || /lifetime/.test(message) ? "token_expiry" :
        /audience/i.test(message) ? "audience_validation" : /issuer/i.test(message) ? "issuer_validation" :
        /signature/i.test(message) ? "signature_validation" : "token_validation");
    }
    const actual = createHash("sha256").update(String(claims.nonce || "")).digest();
    const expected = createHash("sha256").update(nonce).digest();
    if (typeof claims.nonce !== "string" || !timingSafeEqual(actual, expected)) reject("nonce_validation");
    const policy = claims.policy;
    if (!Number.isSafeInteger(policy?.revision) || policy.revision < 1) reject("policy_revision_validation");
    if (!policy.modules || typeof policy.modules.attendance !== "boolean" || typeof policy.modules.analytics !== "boolean" ||
        !["active", "suspended"].includes(policy.status) || !/^\d{4}-\d\d-\d\d$/.test(policy.startsAt) ||
        !/^\d{4}-\d\d-\d\d$/.test(policy.expiresAt)) reject("policy_shape_validation");
    const previous = await read(requestId);
    if (previous?.revision > policy.revision || (previous?.status === "suspended" &&
        policy.status === "active" && policy.revision <= previous.revision)) reject("revision_monotonicity");
    const document = { ...policy, _id: "starlit", token: reply.token, iat: claims.iat,
      signedAt: new Date(now()), validUntil: new Date(claims.exp * 1000) };
    try {
      // A concurrent refresh must not overwrite a newer decision.
      const filter = previous ? { _id: "starlit", token: previous.token, revision: previous.revision } : { _id: "starlit", token: { $exists: false } };
      const result = await collection.replaceOne(filter, document, { upsert: !previous });
      if (previous && result.matchedCount === 0) throw new Error("Concurrent policy change.");
    } catch (error) { diagnose(requestId, "policy_cache_write", 503, error); throw error; }
    diagnose(requestId, "policy_cached", 200);
    return document;
  }

  return async function access(requestId = randomUUID()) {
    let record = await read(requestId);
    const time = now();
    let authenticated = false;
    if (record?.token) {
      try {
        const claims = verify(record.token, time);
        const policy = claims.policy;
        authenticated = Number.isSafeInteger(policy.revision) && policy.revision >= 1 &&
          policy.revision === record.revision && policy.status === record.status &&
          policy.startsAt === record.startsAt && policy.expiresAt === record.expiresAt &&
          policy.modules.attendance === record.modules.attendance && policy.modules.analytics === record.modules.analytics &&
          claims.exp * 1000 === new Date(record.validUntil).getTime();
      } catch { authenticated = false; }
    }
    const age = record?.signedAt ? time - new Date(record.signedAt).getTime() : Infinity;
    if (!authenticated || record.iat === 0 || !(age >= 0 && age < 10_000)) {
      try {
        activePull ??= refresh(requestId).finally(() => { activePull = undefined; });
        record = await activePull;
      } catch {
        // A long cold start can outlast the signed fallback.
        if (!authenticated || !(age >= 0 && age < 30_000) || new Date(record.validUntil).getTime() <= now()) {
          throw new Error("Signed website policy expired or could not be refreshed.");
        }
        const latest = await read(requestId);
        if (latest?.token !== record.token) throw new Error("Policy changed during refresh.");
      }
    }
    if (new Date(record.validUntil).getTime() <= now()) {
      diagnose(requestId, "policy_cache_expired", 503);
      throw new Error("Signed website policy expired.");
    }
    const { revision, status, startsAt, expiresAt, modules } = record;
    return { revision, status, startsAt, expiresAt, modules, configured: true, effectiveStatus: effectiveStatus(record, new Date(now())) };
  };
}
module.exports = { controlPolicy };
