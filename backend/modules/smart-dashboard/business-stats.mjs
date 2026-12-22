import { createHash } from "node:crypto";
import { openScratch, scratchBudget } from "./scratch.mjs";

export function businessKey(value) {
  if (value.length > 256) return "#" + createHash("sha256").update(value).digest("hex");
  return value.startsWith("#") ? "#" + value : value;
}

export function createBusinessStats(path, rowCount) {
  const db = openScratch(path, scratchBudget(rowCount));
  try {
    db.exec(
      "CREATE TABLE identifiers (role TEXT, key TEXT, PRIMARY KEY (role, key)) WITHOUT ROWID;" +
      "CREATE TABLE groups (role TEXT, key TEXT, label TEXT, tone TEXT, n INTEGER, PRIMARY KEY (role, key)) WITHOUT ROWID;" +
      "CREATE TABLE segments (key TEXT, status TEXT, n INTEGER, PRIMARY KEY (key, status)) WITHOUT ROWID;" +
      "CREATE TABLE days (day TEXT PRIMARY KEY, n INTEGER, total TEXT, has_value INTEGER) WITHOUT ROWID; BEGIN",
    );
    const identify = db.prepare("INSERT OR IGNORE INTO identifiers VALUES (?, ?)");
    const identifiers = db.prepare("SELECT role, count(*) AS n FROM identifiers GROUP BY role");
    const group = db.prepare("INSERT INTO groups VALUES (?, ?, ?, ?, 1) ON CONFLICT(role,key) DO UPDATE SET n = n + 1");
    const segment = db.prepare("INSERT INTO segments VALUES (?, ?, 1) ON CONFLICT(key,status) DO UPDATE SET n = n + 1");
    const segments = db.prepare("SELECT status, n FROM segments WHERE key = ?");
    const sizes = db.prepare("SELECT role, count(*) AS n FROM groups GROUP BY role");
    const top = db.prepare("SELECT key, label, n AS count, tone AS toneStatus FROM groups WHERE role = ? ORDER BY n DESC, label COLLATE NOCASE, key LIMIT 7");
    const tied = db.prepare("SELECT count(*) AS n FROM groups WHERE role = ? AND n = ?");
    const readDay = db.prepare("SELECT total FROM days WHERE day = ?");
    const dayRecord = db.prepare(
      "INSERT INTO days VALUES (?, 1, ?, ?) ON CONFLICT(day) DO UPDATE SET n = n + 1," +
      " total = coalesce(excluded.total, total), has_value = max(has_value, excluded.has_value)",
    );
    const dateRange = db.prepare("SELECT min(day) AS start, max(day) AS end, max(has_value) AS hasValue FROM days");
    const byDay = db.prepare("SELECT day, n, total, has_value FROM days ORDER BY day");
    return {
      identify: (role, value) => identify.run(role, businessKey(value)),
      group(role, value, label, tone) {
        const key = businessKey(value);
        group.run(role, key, label.slice(0, 160), tone);
        if (role === "manager" && tone) segment.run(key, tone);
      },
      day(key, updateTotal) {
        const total = updateTotal ? updateTotal(readDay.get(key)?.total ?? "0") : null;
        dayRecord.run(key, total, Number(total !== null));
      },
      counts: () => Object.fromEntries(identifiers.all().map(({ role, n }) => [role, n])),
      sizes: () => Object.fromEntries(sizes.all().map(({ role, n }) => [role, n])),
      top: (role) => top.all(role).map((item) => ({
        ...item,
        ...(role === "manager" ? { statuses: Object.fromEntries(segments.all(item.key).map(({ status, n }) => [status, n])) } : {}),
      })),
      tied: (role, total) => tied.get(role, total).n,
      dateRange: () => dateRange.get(),
      byDay: () => byDay.iterate(),
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
