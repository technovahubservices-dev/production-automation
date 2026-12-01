import mongoose from "mongoose";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { databaseName } from "./config.mjs";
import { models } from "./models.mjs";
import { createJobs, recoverExpiredJobs } from "./jobs.mjs";
import { createRouter } from "./router.mjs";

export async function startSmartDashboard(mongoUri, { onWorkerMetrics } = {}) {
  const connection = mongoose.createConnection(mongoUri, {
    dbName: databaseName, maxPoolSize: 4, serverSelectionTimeoutMS: 5000,
  });
  const uploads = join(tmpdir(), "starlit-analytics-uploads");
  try {
    await connection.asPromise();
    await mkdir(uploads, { recursive: true });
    const { Workbook, DataRow } = models(connection);
    await Promise.all([Workbook.init(), DataRow.init()]);
    const recover = () => recoverExpiredJobs(Workbook, DataRow, uploads);
    await recover();
    const cleanup = setInterval(() => {
      void recover().catch((error) => console.error("Smart Dashboard recovery:", error.name));
    }, 30000);
    cleanup.unref();
    connection.once("close", () => clearInterval(cleanup));
    const jobs = createJobs({ Workbook, DataRow, mongoUri, onWorkerMetrics });
    return { router: createRouter({ uploads, Workbook, DataRow, jobs }), connection };
  } catch (error) {
    await connection.close().catch(() => {});
    throw error;
  }
}
