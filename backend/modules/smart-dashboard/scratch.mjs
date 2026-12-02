import { DatabaseSync } from "node:sqlite";
import { statfs } from "node:fs/promises";
import { config, MiB } from "./config.mjs";

export async function requireDisk(directory, bytes) {
  const volume = await statfs(directory);
  if (volume.bavail * volume.bsize < bytes + 64 * MiB) {
    throw Object.assign(Error("Smart Dashboard is short on temporary disk space. Try again later or use a smaller workbook."), { status: 507 });
  }
}

export function scratchBudget(rows = config.maxRows, expandedBytes = config.expandedMB * MiB) {
  return Math.max(16 * MiB, expandedBytes * 2, rows * 2048);
}

export function openScratch(path, budget = scratchBudget()) {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-2048; PRAGMA temp_store=FILE");
    const { page_size: pageSize } = db.prepare("PRAGMA page_size").get();
    db.exec("PRAGMA max_page_count=" + Math.ceil(budget / pageSize));
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
