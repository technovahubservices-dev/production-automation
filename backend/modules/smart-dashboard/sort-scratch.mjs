import { workerData } from "node:worker_threads";
import { openScratch } from "./scratch.mjs";

const { path, budget, descending, dates } = workerData;
const direction = descending ? "DESC" : "ASC";
const db = openScratch(path, budget);
try {
  db.exec("CREATE INDEX selected_order ON selected (kind " + (dates ? "ASC" : direction) +
    ", value " + direction + ", rowNumber ASC)");
} finally {
  db.close();
}
