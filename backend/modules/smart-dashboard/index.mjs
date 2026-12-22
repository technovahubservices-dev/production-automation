import mongoose from "mongoose";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { databaseName } from "./config.mjs";
import { models } from "./models.mjs";
import { createJobs, recoverExpiredJobs } from "./jobs.mjs";
import { createRouter } from "./router.mjs";

export async function startSmartDashboard(mongoUri, {
  onWorkerMetrics, uploads = join(tmpdir(), "starlit-analytics-uploads"),
} = {}) {
  const connection = mongoose.createConnection(mongoUri, {
    dbName: databaseName, maxPoolSize: 4, serverSelectionTimeoutMS: 5000,
  });
  try {
    await connection.asPromise();
    await mkdir(uploads, { recursive: true });
    const { Workbook, DataRow } = models(connection);
    await Promise.all([Workbook.init(), DataRow.init()]);
    const jobs = createJobs({ Workbook, DataRow, uploads, mongoUri, onWorkerMetrics });
    const recover = () => recoverExpiredJobs(Workbook, DataRow, uploads, jobs.activeIds());
    await recover();
    let recovering = false;
    const cleanup = setInterval(async () => {
      if (recovering) return;
      recovering = true;
      try { await recover(); } catch (error) {
        console.error("Smart Dashboard recovery:", error.name);
      } finally { recovering = false; }
    }, 30000);
    cleanup.unref();
    connection.once("close", () => clearInterval(cleanup));
    return { router: createRouter({ uploads, Workbook, DataRow, jobs }), connection };
  } catch (error) {
    await connection.close().catch(() => {});
    throw error;
  }
}
