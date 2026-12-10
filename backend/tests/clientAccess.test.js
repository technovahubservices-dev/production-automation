const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const ClientAccess = require("../models/ClientAccess");
const { MODULE_KEYS, SUPPORT_MESSAGE, WEBSITE_SUPPORT_MESSAGE } = require("../services/clientAccess");
const { requireClientModule, requireClientWebsiteAccess, requireStarlitWebsiteAccess } = require("../middleware/clientAccessMiddleware");

test("client access middleware enforces every module combination and existing session changes", async t => {
  let record;
  t.mock.method(ClientAccess, "findOne", () => ({ lean: async () => record }));
  const app = express();
  app.get("/module/:key", (req, _res, next) => { req.user = { role: "superadmin" }; next(); }, (req, res, next) => {
    try { requireClientModule(req.params.key)(req, res, next); } catch (error) { next(error); }
  }, (req, res) => res.json({ allowed: true }));
  app.get("/internal", requireClientWebsiteAccess, (_req, res) => res.json({ allowed: true }));
  app.get("/work", (req, _res, next) => { req.user = { role: "admin" }; next(); }, requireStarlitWebsiteAccess, (_req, res) => res.json({ allowed: true }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async path => { const response = await fetch(base + path); return { status: response.status, body: await response.json() }; };

  for (let mask = 0; mask < (1 << MODULE_KEYS.length); mask++) {
    const modules = Object.fromEntries(MODULE_KEYS.map((key, index) => [key, Boolean(mask & (1 << index))]));
    record = { status: "active", startsAt: "2020-01-01", expiresAt: "2099-12-31", modules };
    for (const key of MODULE_KEYS) {
      const result = await call(`/module/${key}`);
      assert.equal(result.status, modules[key] ? 200 : 403, `mask ${mask}, ${key}`);
      if (!modules[key]) assert.equal(result.body.message, SUPPORT_MESSAGE);
    }
    assert.equal((await call("/internal")).status, 200, "internal attendance integration follows website status only");
    assert.equal((await call("/work")).status, 200);
  }

  record = { status: "suspended", startsAt: "2020-01-01", expiresAt: "2099-12-31", modules: { attendance: true, analytics: true, workentry: true } };
  assert.equal((await call("/work")).body.message, WEBSITE_SUPPORT_MESSAGE);
  assert.equal((await call("/internal")).status, 403);
  record = { status: "active", startsAt: "2099-01-01", expiresAt: "2099-12-31", modules: { attendance: true, analytics: true, workentry: true } };
  assert.equal((await call("/module/attendance")).status, 403, "future starts are denied");
  record = { status: "active", startsAt: "2020-01-01", expiresAt: "2020-01-02", modules: { attendance: true, analytics: true, workentry: true } };
  assert.equal((await call("/module/attendance")).status, 403, "expired access is denied");

  // Same connected client session immediately sees a permission update on the next request.
  record = { status: "active", startsAt: "2020-01-01", expiresAt: "2099-12-31", modules: { attendance: true, analytics: true, workentry: false } };
  record.modules.analytics = false;
  assert.equal((await call("/module/analytics")).status, 403);
  record.modules.analytics = true;
  assert.equal((await call("/module/analytics")).status, 200);
});

test("client module checks reject unauthenticated and non-Starlit roles", async t => {
  let record = { status: "active", startsAt: "2020-01-01", expiresAt: "2099-12-31", modules: { attendance: true, analytics: true, workentry: true } };
  t.mock.method(ClientAccess, "findOne", () => ({ lean: async () => record }));
  const app = express();
  app.get("/module", (req, _res, next) => { if (req.query.role) req.user = { role: req.query.role }; next(); }, requireClientModule("attendance"), (_req, res) => res.sendStatus(204));
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/module`;
  assert.equal((await fetch(base)).status, 401);
  for (const role of ["technovahub_admin", "operator"]) assert.equal((await fetch(`${base}?role=${role}`)).status, 403);
  for (const role of ["admin", "superadmin"]) assert.equal((await fetch(`${base}?role=${role}`)).status, 204);
});
