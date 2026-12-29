const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const { createManagedGateway } = require("../services/managedAttendanceGateway");
const statusRoutes = require("../routes/clientAccessStatusRoutes");

const secret = "isolated-test-key";
const account = { id: "0123456789abcdef01234567", role: "admin" };
const sign = (claims = account, options = { expiresIn: 60 }) => jwt.sign(claims, secret, options);

async function setup(t) {
  const app = express();
  t.mock.method(require("../config/production"), "productionConfig", () => ({
    modes: { attendance: "legacy", analytics: "legacy" }, policy: "managed",
  }));
  const gateway = createManagedGateway({ TECHNOVAHUB_DEPLOYMENT_ENV: "production", JWT_SECRET: secret });
  app.locals.managedGateway = gateway;
  const access = t.mock.method(gateway, "access", async () => ({ effectiveStatus: "active", modules: {} }));
  const lookup = t.mock.method(User, "findById", () => ({ select: async () => ({ ...account, active: true }) }));
  const revoked = t.mock.fn(async () => null);
  const db = User.db.db;
  User.db.db = { collection: () => ({ findOne: revoked }) };
  t.after(() => { User.db.db = db; });
  app.use("/api/client-access", statusRoutes);
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = token => fetch("http://127.0.0.1:" + server.address().port + "/api/client-access/status", {
    headers: token ? { Authorization: "Bearer " + token } : {},
  });
  return { app, request, access, lookup, revoked };
}

test("production rejects invalid sessions before user lookup or TechnovaHub access", async t => {
  const { request, lookup, access } = await setup(t);
  const malformedPayload = sign().split(".")[0] + ".YmFk.x";
  for (const token of [undefined, "bad.jwt", "a.b.c", malformedPayload, sign() + " extra", sign(account, { expiresIn: -5 }),
    sign(account, { notBefore: 60, expiresIn: 120 }), sign(account, {}), jwt.sign(account, "wrong-key"),
    sign({ id: "bad" }), sign({ id: {} }), sign({ role: "admin" })]) {
    const response = await request(token);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal((await response.json()).code, "AUTHENTICATION_REQUIRED");
  }
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(access.mock.callCount(), 0);
});

test("production checks role, session version, revocation and policy", async t => {
  const { request, access, revoked, lookup } = await setup(t);
  assert.equal((await request(sign({ ...account, role: "superadmin" }))).status, 401);
  assert.equal((await request(sign({ ...account, version: 4 }))).status, 401);
  revoked.mock.mockImplementationOnce(async () => ({}));
  assert.equal((await request(sign())).status, 401);
  assert.equal(access.mock.callCount(), 0);
  assert.equal((await request(sign())).status, 200);
  assert.equal(access.mock.callCount(), 1);
  for (const status of [401, 403, 503]) {
    access.mock.mockImplementationOnce(async () => { throw Object.assign(new Error(), { status }); });
    assert.equal((await request(sign())).status, status);
  }
  lookup.mock.mockImplementation(() => { throw new Error("database offline"); });
  assert.equal((await request(sign())).status, 503);
});

test("standalone middleware separates JWT failures from database failures", async t => {
  const { app, request, lookup } = await setup(t);
  delete app.locals.managedGateway;
  const original = process.env.JWT_SECRET;
  t.after(() => {
    if (original === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = original;
  });
  process.env.JWT_SECRET = secret;
  assert.equal((await request(sign(account, { expiresIn: -1 }))).status, 401);
  assert.equal((await request("malformed")).status, 401);
  lookup.mock.mockImplementation(() => { throw new Error("database offline"); });
  assert.equal((await request(sign())).status, 503);
});
