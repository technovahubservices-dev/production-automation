const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const express = require("express");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const jwt = require("jsonwebtoken");
const { verifyLoginToken } = require("./loginToken");
const { rateLimit } = require("express-rate-limit");
const User = require("../models/User");
const Worker = require("../models/Worker");
const { SUPPORT_MESSAGE, WEBSITE_SUPPORT_MESSAGE } = require("./clientAccess");

const routePaths = {
  GET: new Set(["/", "/employees", "/checked-in-workers", "/verification/status", "/verification/enrollment"]),
  POST: new Set(["/verification/enroll", "/verification/face/session", "/verification/face/verify"]),
};
const hash = value => createHash("sha256").update(value).digest("hex");
const unavailable = () => Object.assign(new Error("TechnovaHub is temporarily unavailable. Please retry."), { status: 503 });
const authenticationRequired = res => res.status(401).json({
  success: false, code: "AUTHENTICATION_REQUIRED", message: "Sign in again to continue.",
});

function createManagedGateway(env, fetchRequest = fetch) {
  const { TECHNOVAHUB_API_BASE_URL: base, TECHNOVAHUB_CLIENT_ID: clientId,
    TECHNOVAHUB_STARLIT_GATEWAY_SECRET: gatewaySecret } = env;
  const production = env.TECHNOVAHUB_DEPLOYMENT_ENV === "production" ? require("../config/production").productionConfig(env) : null;
  const staging = env.NODE_ENV === "production" && !production ? require("../config/managedStaging").managedStagingConfig(env) : null;
  if (!staging && !production && (base !== "http://127.0.0.1:5003/api/v1" ||
      clientId !== "starlit" || !/^[a-f0-9]{64}$/.test(gatewaySecret || ""))) {
    throw new Error("Configure the local Phase 3A Managed API URL, Starlit client ID and gateway secret.");
  }
  const issuer = staging || production ? env.TECHNOVAHUB_IDENTITY_BASE_URL : "http://127.0.0.1:5002/api/technovahub/identity";
  const exchange = production ? { key: production.policySigningKey,
    audience: production.issuerOrigin + "/api/technovahub/gateway/starlit/exchange" } : null;
  const sessions = new Map();
  let workload;
  let renewal;
  let resolveManagedPolicy;

  async function request(url, options, { signal, timeout = 7000, diagnostic } = {}) {
    try {
      return await fetchRequest(url, { ...options, redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout) });
    } catch (error) {
      if (diagnostic) throw Object.assign(unavailable(), {
        policyStage: error.name === "TimeoutError" ? "control_timeout" : "control_transport",
      });
      throw unavailable();
    }
  }

  const json = (body, token) => ({
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify(body),
  });

  async function credential() {
    if (workload?.expiresAt > Date.now() + 30_000) return workload.secret;
    renewal ??= (async () => {
      const reply = await request(issuer + "/starlit/workload", json({}, gatewaySecret));
      if (!reply.ok) throw unavailable();
      const { secret, expiresAt } = await reply.json();
      if (!/^tnh_[A-Za-z0-9_.-]+$/.test(secret || "") || Date.parse(expiresAt) <= Date.now() || !Number.isFinite(Date.parse(expiresAt))) throw unavailable();
      workload = { secret, expiresAt: Date.parse(expiresAt) };
      return secret;
    })().finally(() => { renewal = undefined; });
    return renewal;
  }

  async function managedRequest(req, path, options, transport) {
    const token = await credential();
    options.headers.Authorization = "Bearer " + token;
    if (production) {
      const legacy = req.legacyClaims;
      const proof = jwt.sign({ sub: String(req.user._id), sid: hash(req.legacyToken), jti: randomUUID().replaceAll("-", ""),
        role: req.user.role, localIat: legacy.iat, localExp: legacy.exp, version: req.user.sessionVersion ?? 0 }, exchange.key,
      { issuer: "starlit-production", audience: exchange.audience, algorithm: "HS256", expiresIn: 20 });
      const exchanged = await request(issuer + "/starlit/exchange", json({ proof }, gatewaySecret));
      if (!exchanged.ok) throw Object.assign(new Error("The linked Starlit account is not authorized."), { status: exchanged.status });
      options.headers["X-User-Authorization"] = "Bearer " + (await exchanged.json()).token;
    } else options.headers["X-User-Authorization"] = "Bearer " + req.managedSession.assertion;
    let reply;
    try { reply = await request(base + path, options, transport); }
    catch (error) {
      if (options.method && options.method !== "GET") throw error;
      reply = await request(base + path, options, transport);
    }
    if (reply.status === 401 && workload?.secret === token) {
      const failure = await reply.clone().json().catch(() => ({}));
      if (["expired_credentials", "revoked_credentials", "invalid_credentials", "credential_no_longer_active"].includes(failure?.code)) {
        workload = undefined;
        throw unavailable();
      }
    }
    return reply;
  }

  const managed = (req, path, body) => managedRequest(req, path, body === undefined ? { headers: {} } : json(body));

  const handle = handler => async (req, res) => {
    try { return await handler(req, res); }
    catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      if (error.status === 403) return res.status(403).json({ success: false, code: "CLIENT_ACCESS_RESTRICTED", message: "The linked account is not authorized for this client." });
      if (error.status === 401) return authenticationRequired(res);
      return res.status(503).json({ success: false, message: unavailable().message, error: unavailable().message });
    }
  };

  const login = handle(async (req, res) => {
    const { username, password } = req.body || {};
    if (typeof username !== "string" || typeof password !== "string" || !username.trim() || Buffer.byteLength(password) > 72) {
      return res.status(400).json({ success: false, message: "Enter a valid username and password." });
    }
    const reply = await request(issuer + "/starlit/login", json({ username, password }, gatewaySecret));
    if ([400, 401, 403].includes(reply.status)) return res.status(401).json({ success: false, message: "Invalid credentials or account linking is incomplete." });
    if (reply.status === 429) return res.status(429).json({ success: false, message: "Too many sign-in attempts. Try again later." });
    if (!reply.ok) throw unavailable();
    const identity = await reply.json();
    const linked = identity.user;
    const user = linked?.clientId === clientId && /^[a-f0-9]{24}$/i.test(linked.legacyUserId || "") &&
      await User.findOne({ _id: linked.legacyUserId, active: true, role: linked.role }).select("-password").lean();
    const employee = !linked?.employeeId || await Worker.exists({ employeeId: linked.employeeId, status: "Active" });
    const expiresAt = Date.parse(identity.expiresAt);
    if (!user || !employee || typeof identity.token !== "string" || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      if (typeof identity.token === "string") await request(issuer + "/logout", json({}, identity.token));
      return res.status(403).json({ success: false, message: "This account needs a verified Starlit link. Contact your administrator." });
    }
    for (const [key, session] of sessions) if (session.expiresAt <= Date.now()) sessions.delete(key);
    if (sessions.size >= 2048) {
      await request(issuer + "/logout", json({}, identity.token));
      throw unavailable();
    }
    const token = "st3a_" + randomBytes(32).toString("base64url");
    sessions.set(hash(token), { userId: user._id, role: linked.role, assertion: identity.token, expiresAt });
    return res.set("Cache-Control", "no-store").json({ success: true, token, user: {
      id: user._id, username: user.username, name: user.name, role: user.role, managedIdentity: true,
    } });
  });

  const sessionKey = req => {
    const token = /^Bearer (st3a_[A-Za-z0-9_-]{43})$/.exec(req.get("Authorization") || "")?.[1];
    return token && hash(token);
  };

  async function protect(req, res, next) {
    try {
      if (production) {
        const login = verifyLoginToken(req.get("Authorization"), env.JWT_SECRET);
        if (!login || !Number.isFinite(login.claims.exp)) return authenticationRequired(res);
        const { raw, claims } = login;
        const user = await User.findById(claims.id).select("-password");
        if (!user || !user.active || user.role !== claims.role || (claims.version ?? 0) !== (user.sessionVersion ?? 0)) return authenticationRequired(res);
        const revoked = await User.db.db.collection("starlitrevocations").findOne({ _id: hash(raw), expiresAt: { $gt: new Date() } });
        if (revoked) return authenticationRequired(res);
        req.user = user;
        req.legacyToken = raw;
        req.legacyClaims = claims;
        return next();
      }
      const key = sessionKey(req);
      const session = sessions.get(key);
      if (!session || session.expiresAt <= Date.now()) {
        sessions.delete(key);
        return authenticationRequired(res);
      }
      const user = await User.findOne({ _id: session.userId, active: true, role: session.role }).select("-password");
      if (!user) return authenticationRequired(res);
      req.user = user;
      req.managedSession = session;
      return next();
    } catch {
      return res.status(503).json({ success: false, message: unavailable().message });
    }
  }

  const logout = handle(async (req, res) => {
    const key = sessionKey(req);
    const session = sessions.get(key);
    sessions.delete(key);
    if (session && session.expiresAt > Date.now()) {
      const reply = await request(issuer + "/logout", json({}, session.assertion));
      if (!reply.ok && reply.status !== 401) throw unavailable();
    }
    return res.set("Cache-Control", "no-store").json({ success: true });
  });

  async function access(req) {
    if (production?.policy === "managed") {
      const { controlPolicy } = require("./controlPolicy");
      const requestId = randomUUID();
      if (req?.res && !req.res.headersSent) req.res.set("X-Policy-Request-ID", requestId);
      if (!User.db.db) {
        console.warn("website_policy_refresh", JSON.stringify({ requestId, stage: "policy_cache_connection", status: 503 }));
        throw unavailable();
      }
      resolveManagedPolicy ??= controlPolicy({ collection: User.db.db.collection("controlpolicies"), issuer: issuer + "/starlit/policy",
        key: production.policySigningKey, audience: production.websiteAccessDemo ? "starlit-website-access-demo" : "starlit-production",
        async pull(nonce, requestId) {
          const token = production.websiteAccessDemo ? production.policyRequestSecret : gatewaySecret;
          const endpoint = issuer + "/starlit/policy";
          const requestOptions = json({ nonce }, token);
          requestOptions.headers["X-Request-ID"] = requestId;
          const timeout = production.websiteAccessDemo ? 75_000 : 7000;
          console.info("website_policy_refresh", JSON.stringify({
            requestId, stage: "control_request", method: "POST", endpoint: new URL(endpoint).pathname, timeoutMs: timeout,
          }));
          const reply = await request(endpoint, requestOptions, { timeout, diagnostic: true });
          if (!reply.ok) {
            console.warn("website_policy_refresh", JSON.stringify({ requestId, stage: "control_response", status: reply.status }));
            throw Object.assign(unavailable(), { policyStage: "control_http", status: reply.status });
          }
          console.info("website_policy_refresh", JSON.stringify({ requestId, stage: "control_response", status: reply.status }));
          try { return await reply.json(); }
          catch (error) {
            throw Object.assign(unavailable(), { policyStage: error.name === "TimeoutError" ? "control_timeout" : "response_json" });
          }
        } });
      return resolveManagedPolicy(requestId);
    }
    if (production) return require("./clientAccess").getClientAccess();
    const reply = await managed(req, "/starlit/access");
    if (reply.status === 401) throw Object.assign(new Error("Sign in again to continue."), { status: 401 });
    if (reply.status === 403) throw Object.assign(new Error(WEBSITE_SUPPORT_MESSAGE), { status: 403 });
    if (!reply.ok) throw unavailable();
    return (await reply.json()).data;
  }

  async function checkedInWorkers(req, employeeId) {
    const query = employeeId ? "?" + new URLSearchParams({ employeeId }) : "";
    const reply = await managed(req, "/attendance/checked-in-workers" + query);
    if (!reply.ok) throw unavailable();
    return (await reply.json()).data;
  }

  const forwardAttendance = handle(async (req, res) => {
    const receipt = req.method === "GET" && /^\/verification\/receipt\/[A-Za-z0-9_-]{43}$/.test(req.path);
    if (!receipt && !routePaths[req.method]?.has(req.path)) {
      return res.status(404).json({ success: false, message: "Attendance endpoint not found." });
    }
    if (req.method === "POST" && !req.is("application/json")) {
      return res.status(415).json({ ok: false, message: "A JSON request is required." });
    }
    const query = req.originalUrl.indexOf("?");
    const path = "/attendance" + (req.path === "/" ? "" : req.path) + (query < 0 ? "" : req.originalUrl.slice(query));
    const reply = await managed(req, path, req.method === "POST" ? req.body ?? {} : undefined);
    res.set("Cache-Control", "no-store");
    for (const name of ["X-Request-ID", "Content-Type", "Content-Disposition"]) {
      const value = reply.headers.get(name);
      if (value) res.set(name, value);
    }
    if (reply.ok && reply.headers.get("content-type")?.startsWith("text/csv")) {
      return res.status(reply.status).send(Buffer.from(await reply.arrayBuffer()));
    }
    const payload = await reply.json();
    if (reply.status === 401 && payload.code !== "ATTENDANCE_SESSION_EXPIRED" && payload.success === false) return authenticationRequired(res);
    if (payload.code === "module_disabled") {
      return res.status(403).json({ success: false, code: "CLIENT_MODULE_RESTRICTED", message: SUPPORT_MESSAGE });
    }
    if (payload.code === "client_inactive") {
      return res.status(403).json({ success: false, code: "CLIENT_ACCESS_RESTRICTED", message: WEBSITE_SUPPORT_MESSAGE });
    }
    if (!reply.ok && !payload.message) payload.message = reply.status === 403 ? "You do not have permission for this attendance operation." : "Attendance could not complete the request.";
    return res.status(reply.status).json(payload);
  });


  const analyticsAllowed = (method, path) => {
    if (method === "GET") {
      return path === "/limits" || path === "/workbooks" ||
        /^\/workbooks\/[A-Za-z0-9_-]{1,80}(?:\/export\.pdf|\/sheets\/[A-Za-z0-9_-]{1,80}\/(?:business|rows|chart|export\.xlsx))?$/.test(path);
    }
    return method === "POST" && (path === "/workbooks" || /^\/workbooks\/[A-Za-z0-9_-]{1,80}\/cancel$/.test(path));
  };

  const forwardAnalytics = handle(async (req, res) => {
    if (!analyticsAllowed(req.method, req.path)) {
      return res.status(404).json({ error: "Analytics endpoint not found." });
    }
    const upload = req.method === "POST" && req.path === "/workbooks";
    const headers = { "Accept-Encoding": "identity" };
    if (upload) {
      if (!req.is("multipart/form-data")) return res.status(415).json({ error: "Choose an XLSX workbook to upload." });
      headers["Content-Type"] = req.get("Content-Type");
      if (req.get("Content-Length")) headers["Content-Length"] = req.get("Content-Length");
      if (req.get("Idempotency-Key")) headers["Idempotency-Key"] = req.get("Idempotency-Key");
    }
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    res.once("close", disconnect);
    try {
      const query = req.originalUrl.indexOf("?");
      const path = "/analytics" + req.path + (query < 0 ? "" : req.originalUrl.slice(query));
      const reply = await managedRequest(req, path, {
        method: req.method, headers, ...(upload && { body: req, duplex: "half" }),
      }, { signal: controller.signal, timeout: 300_000 });
      res.set("Cache-Control", "no-store");
      for (const name of ["X-Request-ID", "Content-Type", "Content-Disposition", "Retry-After",
        "RateLimit-Limit", "RateLimit-Remaining", "RateLimit-Reset", "RateLimit-Policy"]) {
        const value = reply.headers.get(name);
        if (value) res.set(name, value);
      }
      if (!reply.ok && reply.headers.get("content-type")?.includes("application/json")) {
        const body = await reply.json();
        if (reply.status === 401) return authenticationRequired(res);
        if (body.code === "module_disabled") return res.status(403).json({ code: "CLIENT_MODULE_RESTRICTED", error: SUPPORT_MESSAGE });
        if (body.code === "client_inactive") return res.status(403).json({ code: "CLIENT_ACCESS_RESTRICTED", error: WEBSITE_SUPPORT_MESSAGE });
        return res.status(reply.status).json({ ...body, error: body.error || "Production Analytics could not complete the request." });
      }
      res.status(reply.status);
      if (!reply.body) return res.end();
      // Keep upstream backpressure and cancel the read if the browser leaves.
      await pipeline(Readable.fromWeb(reply.body), res, { signal: controller.signal });
    } finally {
      res.off("close", disconnect);
    }
  });

  const analyticsRouter = staging || production?.modes.analytics === "managed" || env.TECHNOVAHUB_PHASE3B === "true" ? express.Router() : null;
  analyticsRouter?.use(protect, forwardAnalytics);
  const attendanceRouter = express.Router();
  const secureVerifyRouter = express.Router();
  if (production) {
    const Worker = require("../models/Worker");
    const { biometricServiceAuth } = require("../middleware/biometricServiceAuth");
    const { requireClientWebsiteAccess } = require("../middleware/clientAccessMiddleware");
    secureVerifyRouter.get("/employees/:employeeId", biometricServiceAuth, requireClientWebsiteAccess, async (req, res) => {
      try {
        const employeeId = req.params.employeeId.trim().toUpperCase();
        const worker = await Worker.findOne({ employeeId, status: "Active" }).select("employeeId name status").lean();
        if (!worker) return res.status(404).json({ success: false, message: "Active Starlit employee not found." });
        res.set("Cache-Control", "no-store").json({ success: true, data: { workerId: String(worker._id), employeeId: worker.employeeId, name: worker.name, status: worker.status } });
      } catch { res.status(503).json({ success: false, message: "Employee lookup failed." }); }
    });
    if (production.modes.attendance === "managed") secureVerifyRouter.post("/biometric", biometricServiceAuth, requireClientWebsiteAccess, async (req, res) => {
      try {
        const proof = jwt.sign({ event: req.body, jti: randomUUID().replaceAll("-", "") }, exchange.key,
          { issuer: "starlit-production", audience: exchange.audience.replace(/exchange$/, "delivery"), algorithm: "HS256", expiresIn: 20 });
        const reply = await request(issuer + "/starlit/delivery", json({ proof }, gatewaySecret));
        if (reply.status === 409) return res.status(409).json({ success: false, code: "DELIVERY_REPLAY", message: "This signed request was already delivered." });
        if (!reply.ok) return res.status(reply.status === 403 ? 403 : 503).json({ success: false, message: "Attendance delivery is unavailable. Retry this event." });
        const result = await reply.json();
        res.json({ success: true, data: result.data });
      } catch { res.status(503).json({ success: false, message: "Attendance delivery is unavailable. Retry this event." }); }
    });
  }
  attendanceRouter.use(protect, forwardAttendance);
  const authRouter = express.Router();
  authRouter.post("/login", rateLimit({ windowMs: 15 * 60_000, limit: 10 }), login);
  authRouter.post("/logout", logout);
  authRouter.get("/session", protect, async (req, res) => {
    try {
      await access(req);
      return res.set("Cache-Control", "no-store").json({ success: true });
    } catch (error) {
      if (error.status === 401) return authenticationRequired(res);
      return res.status(503).json({ success: false, message: unavailable().message });
    }
  });
  return { attendanceRouter, secureVerifyRouter, analyticsRouter, authRouter, protect, access, checkedInWorkers,
    production, modes: production?.modes, replayCollection: production ? () => User.db.db.collection("biometricservicereplays") : null,
    stagingOrigin: staging?.browserOrigin };
}

module.exports = { createManagedGateway };
