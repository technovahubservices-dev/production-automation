const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const TechnovaHubAdmin = require("../models/TechnovaHubAdmin");
const User = require("../models/User");
const { createApp } = require("../app");

test("TechnovaHub password schema accepts six simple characters and enforces the UTF-8 byte ceiling", async () => {
  const create = password => new TechnovaHubAdmin({ name: "Local Operator", username: "local-operator", password });
  await create("abcdef").validate();
  await assert.rejects(create("abcde").validate());
  await assert.rejects(create("é".repeat(37)).validate());
  await create("é".repeat(36)).validate();
});

test("TechnovaHub authentication is separate from Starlit admin and superadmin accounts", async t => {
  const previous = { ...process.env };
  process.env.TECHNOVAHUB_JWT_SECRET = crypto.randomBytes(40).toString("hex");
  process.env.JWT_SECRET = crypto.randomBytes(40).toString("hex");
  t.after(() => {
    for (const key of ["TECHNOVAHUB_JWT_SECRET", "JWT_SECRET"]) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
    t.mock.restoreAll();
  });

  const password = "abcdef";
  const admin = {
    _id: "661111111111111111111111", name: "Portal Operator", username: "portal-operator",
    active: true, tokenVersion: 0, password: await bcrypt.hash(password, 4),
    comparePassword(value) { return bcrypt.compare(value, this.password); },
  };
  t.mock.method(TechnovaHubAdmin, "findOne", filter => ({ select: async () => filter.username === admin.username ? admin : null }));
  t.mock.method(TechnovaHubAdmin, "findById", () => ({ select: () => ({ lean: async () => ({ ...admin }) }) }));
  t.mock.method(TechnovaHubAdmin, "updateOne", async (filter, update) => {
    if (filter.tokenVersion !== admin.tokenVersion) return { matchedCount: 0 };
    admin.tokenVersion += update.$inc.tokenVersion;
    return { matchedCount: 1 };
  });

  const app = createApp({ NODE_ENV: "test" });
  const server = await new Promise(resolve => { const instance = app.listen(0, "127.0.0.1", () => resolve(instance)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, { method = "GET", body, token } = {}) => {
    const response = await fetch(base + path, {
      method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };

  await t.test("dedicated login issues a separate scoped identity and rejects bad passwords", async () => {
    const denied = await request("/api/technovahub/auth/login", { method: "POST", body: { username: admin.username, password: "wrong-password" } });
    assert.equal(denied.status, 401);
    assert.equal((await request("/api/technovahub/auth/login", { method: "POST", body: { username: admin.username, password: "abcde" } })).status, 400);
    assert.equal((await request("/api/technovahub/auth/login", { method: "POST", body: { username: admin.username, password: "x".repeat(73) } })).status, 400);
    const result = await request("/api/technovahub/auth/login", { method: "POST", body: { username: admin.username, password } });
    assert.equal(result.status, 200);
    assert.equal(result.data.user.role, "technovahub_admin");
    assert.equal(jwt.verify(result.data.token, process.env.TECHNOVAHUB_JWT_SECRET, { issuer: "technovahub-admin", audience: "technovahub-control-panel" }).role, "technovahub_admin");
    assert.equal((await request("/api/technovahub/auth/session", { token: result.data.token })).status, 200);
  });

  await t.test("Starlit admin and superadmin credentials/tokens cannot enter TechnovaHub", async () => {
    assert.deepEqual(User.schema.path("role").enumValues, ["admin", "superadmin"]);
    for (const role of ["admin", "superadmin"]) {
      const starlitToken = jwt.sign({ id: "661111111111111111111111", role }, process.env.JWT_SECRET);
      assert.equal((await request("/api/technovahub/auth/session", { token: starlitToken })).status, 401);
      assert.equal((await request("/api/technovahub/auth/login", { method: "POST", body: { username: `starlit-${role}`, password } })).status, 401);
    }
    const forgedRole = jwt.sign({ role: "superadmin", ver: 0 }, process.env.TECHNOVAHUB_JWT_SECRET, {
      subject: admin._id, issuer: "technovahub-admin", audience: "technovahub-control-panel",
    });
    assert.equal((await request("/api/technovahub/auth/session", { token: forgedRole })).status, 401);
  });

  await t.test("logout revokes the dedicated JWT server-side", async () => {
    const login = await request("/api/technovahub/auth/login", { method: "POST", body: { username: admin.username, password } });
    assert.equal((await request("/api/technovahub/auth/logout", { method: "POST", token: login.data.token })).status, 200);
    assert.equal((await request("/api/technovahub/auth/session", { token: login.data.token })).status, 401);
  });

  await t.test("login rate limit blocks the ninth request from one client", async () => {
    // The prior subtests have made seven login attempts from this same test client.
    for (let i = 0; i < 1; i++) {
      assert.equal((await request("/api/technovahub/auth/login", { method: "POST", body: { username: admin.username, password: "incorrect" } })).status, 401);
    }
    assert.equal((await request("/api/technovahub/auth/login", { method: "POST", body: { username: admin.username, password: "incorrect" } })).status, 429);
  });
});
