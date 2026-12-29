import test from "node:test";
import assert from "node:assert/strict";
import { monitorAccess } from "../src/config/session.js";

const api = "https://backend.test";
const settle = () => new Promise(resolve => setImmediate(resolve));

function start(t, ...statuses) {
  const storage = new Map([["token", "old"], ["user", "{}"], ["theme", "dark"]]);
  const browser = {
    location: { href: "https://starlit.test/" },
    localStorage: { getItem: key => storage.get(key), removeItem: key => storage.delete(key) },
    fetch: async () => {
      const status = statuses.shift();
      return status === 200 ? Response.json({ success: true, data: { effectiveStatus: "active", modules: { analytics: true } } })
        : new Response(null, { status });
    },
    setTimeout(callback) { this.pending = callback; },
    clearTimeout() { this.pending = null; },
  };
  const expired = t.mock.fn();
  const states = [];
  const stop = monitorAccess(browser, api, "old", state => states.push(state), expired);
  t.after(stop);
  const tick = async () => {
    const load = browser.pending;
    browser.pending = null;
    await load();
  };
  return { storage, browser, expired, states, tick };
}

test("401 without JSON clears only Starlit credentials and returns to login once", async t => {
  const { storage, browser, expired, states } = start(t, 401);
  await settle();
  assert.deepEqual([...storage], [["theme", "dark"]]);
  assert.equal(expired.mock.callCount(), 1);
  assert.equal(states.length, 0);
  assert.ok(!browser.pending);
});

test("403 shows restricted access without logout or retries", async t => {
  const { storage, browser, states } = start(t, 403);
  await settle();
  assert.deepEqual(states, [{ websiteActive: false, modules: {} }]);
  assert.equal(storage.get("token"), "old");
  assert.ok(!browser.pending);
});

test("503 retries are bounded and preserve login", async t => {
  const { storage, browser, states, tick } = start(t, 503, 503, 503, 503);
  await settle();
  for (let i = 0; i < 3; i++) await tick();
  assert.deepEqual(states.map(state => state.retrying), [true, true, true, false]);
  assert.ok(!browser.pending);
  assert.equal(storage.get("token"), "old");
});

test("recovery restores policy checks and subsequent expiry stops them", async t => {
  const { browser, states, tick, expired } = start(t, 503, 200, 401);
  await settle();
  await tick();
  assert.deepEqual(states.at(-1), { websiteActive: true, modules: { analytics: true } });
  await tick();
  assert.equal(expired.mock.callCount(), 1);
  assert.ok(!browser.pending);
});

test("a late 401 cannot clear a replacement session", async t => {
  const { storage, expired } = start(t, 401);
  storage.set("token", "new");
  await settle();
  assert.equal(storage.get("token"), "new");
  assert.equal(expired.mock.callCount(), 0);
});

test("only a matching Starlit API bearer 401 expires the session", async t => {
  const { browser, expired } = start(t, 200, 401, 401, 401);
  await settle();
  const headers = { Authorization: "Bearer old" };
  await browser.fetch("https://other.test/api/data", { headers });
  await browser.fetch(api + "/api/data", { headers: { Authorization: "Bearer other" } });
  assert.equal(expired.mock.callCount(), 0);
  await browser.fetch(api + "/api/data", { headers });
  assert.equal(expired.mock.callCount(), 1);
  assert.ok(!browser.pending);
});
