import { fork } from "node:child_process";
import { readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { config } from "./config.mjs";

const remove = (path) => unlink(path).catch(() => {});

export async function recoverExpiredJobs(Workbook, DataRow, uploads) {
  const expired = { status: { $in: ["queued", "processing"] }, deadline: { $lte: new Date() } };
  const ids = await Workbook.find(expired).distinct("_id");
  if (ids.length) {
    await DataRow.deleteMany({ workbook: { $in: ids } });
    await Workbook.updateMany({ ...expired, _id: { $in: ids } }, {
      $set: { status: "failed", error: "Processing was interrupted. Upload the workbook again to retry." },
    });
  }
  // Keep files belonging to another process during a rolling restart.
  for (const name of await readdir(uploads)) {
    if (!/^[a-f0-9-]+\.xlsx(?:\.ordered\.xlsx)?$/.test(name)) continue;
    const path = join(uploads, name);
    const file = await stat(path).catch(() => null);
    if (file && Date.now() - file.mtimeMs > 300000) await remove(path);
  }
}

export function createJobs({ Workbook, DataRow, mongoUri, onWorkerMetrics }) {
  const queue = [];
  let active = false;
  let reservations = 0;

  async function run() {
    if (active || queue.length === 0) return;
    active = true;
    const job = queue.shift();
    try {
      await runWorker(job, mongoUri, onWorkerMetrics);
      const pending = { _id: job.id, status: { $in: ["queued", "processing"] } };
      const failed = await Workbook.updateOne(pending, {
        $set: { status: "failed", error: "Processing stopped or exceeded its limits. Upload again to retry." },
      });
      if (failed.modifiedCount) await DataRow.deleteMany({ workbook: job.id });
    } catch (error) {
      console.error("Smart Dashboard job cleanup:", error.name);
    } finally {
      await Promise.all([remove(job.path), remove(job.path + ".ordered.xlsx")]);
      active = false;
      void run();
    }
  }

  return {
    reserveUpload(req, res, next) {
      if (queue.length + Number(active) + reservations >= config.maxQueue) {
        return res.status(429).json({ error: "The processing queue is full. Try again shortly." });
      }
      reservations++;
      const timer = setTimeout(() => req.destroy(), config.uploadTimeout);
      const release = () => {
        clearTimeout(timer);
        if (!req.releaseAnalyticsUpload) return;
        delete req.releaseAnalyticsUpload;
        reservations--;
      };
      req.releaseAnalyticsUpload = release;
      res.once("finish", release);
      res.once("close", release);
      next();
    },
    enqueue(req, id, path) {
      req.releaseAnalyticsUpload?.();
      queue.push({ id, path });
      void run();
    },
  };
}

function runWorker(job, mongoUri, onWorkerMetrics) {
  return new Promise((resolve) => {
    let child;
    try {
      child = fork(new URL("./worker.mjs", import.meta.url), [], {
        execArgv: ["--max-old-space-size=128"],
        stdio: ["ignore", "inherit", "inherit", "ipc"],
      });
    } catch {
      resolve();
      return;
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), config.timeout);
    child.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
    if (onWorkerMetrics) child.on("message", onWorkerMetrics);
    child.on("error", () => child.kill());
    child.send({ ...job, mongoUri }, (error) => {
      if (error) child.kill();
    });
  });
}
