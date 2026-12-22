import { fork } from "node:child_process";
import { readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { config, jobLifetime, MiB } from "./config.mjs";
import { requireDisk, scratchBudget } from "./scratch.mjs";

const remove = (path) => unlink(path).catch(() => {});
const inProgress = { $in: ["queued", "processing"] };
const suffixes = ["", ".ordered.xlsx", ".strings.sqlite", ".hashes.sqlite", ".summary.sqlite"];
const clearJobFiles = (path) => Promise.all(suffixes.map((suffix) => remove(path + suffix)));

async function cleanRows(Workbook, DataRow, id) {
  const filter = { _id: id, status: "failed", cleanupPending: true };
  if (!await Workbook.exists(filter)) return;
  await DataRow.deleteMany({ workbook: id });
  await Workbook.updateOne(filter, { $unset: { cleanupPending: 1 } });
}

export async function recoverExpiredJobs(Workbook, DataRow, uploads, activeIds = []) {
  const expired = { _id: { $nin: activeIds }, status: inProgress, deadline: { $lte: new Date() } };
  await Workbook.updateMany(expired, {
    $set: { status: "failed", cleanupPending: true, error: "Processing was interrupted. Upload the workbook again to retry." },
  });
  const abandoned = Workbook.find({ _id: { $nin: activeIds }, status: "failed", cleanupPending: true }).select("_id").lean().cursor();
  for await (const job of abandoned) await cleanRows(Workbook, DataRow, job._id);

  // Previous processes can still be draining during a rolling restart.
  const stale = jobLifetime + config.uploadTimeout + 60000;
  for (const name of await readdir(uploads)) {
    if (!/^[a-f0-9-]+\.xlsx(?:\.ordered\.xlsx|\.(?:strings|hashes|summary)\.sqlite)?$/.test(name) &&
        !/^query-[a-f0-9-]+\.sqlite$/.test(name)) continue;
    const path = join(uploads, name);
    const file = await stat(path).catch(() => null);
    if (file && Date.now() - file.mtimeMs > stale) await remove(path);
  }
}

export function createJobs({ Workbook, DataRow, uploads, mongoUri, onWorkerMetrics }) {
  const queue = [];
  let active;
  let reservations = 0;

  async function run() {
    if (active || queue.length === 0) return;
    const job = queue.shift();
    active = job;
    try {
      await runWorker(job, mongoUri, onWorkerMetrics);
      await Workbook.updateOne({ _id: job.id, status: inProgress }, {
        $set: {
          status: "failed", cleanupPending: true,
          error: job.timedOut ? "Processing exceeded the time limit. Try a smaller workbook." :
            "Processing stopped before the workbook was saved. Upload it again to retry.",
        },
      });
      await cleanRows(Workbook, DataRow, job.id);
    } catch (error) {
      console.error("Smart Dashboard job cleanup:", error.name);
    } finally {
      await clearJobFiles(job.path);
      active = undefined;
      void run();
    }
  }

  return {
    activeIds: () => [active, ...queue].filter(Boolean).map((job) => job.id),
    async reserveUpload(req, res, next) {
      if (queue.length + Number(Boolean(active)) + reservations >= config.maxQueue) {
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
      try {
        await requireDisk(uploads, config.maxQueue * config.uploadMB * MiB + 2 * scratchBudget());
        if (!res.destroyed) next();
      } catch (error) {
        if (!res.destroyed) next(error);
      }
    },
    enqueue(req, id, path) {
      req.releaseAnalyticsUpload?.();
      queue.push({ id, path });
      void run();
    },
    async cancel(id) {
      const changed = await Workbook.updateOne({ _id: id, status: inProgress }, {
        $set: { status: "failed", cleanupPending: true, error: "Processing cancelled. Upload the workbook again to retry." },
      });
      if (!changed.modifiedCount) return false;
      const index = queue.findIndex((job) => job.id === id);
      if (index >= 0) {
        const [job] = queue.splice(index, 1);
        try { await cleanRows(Workbook, DataRow, id); } finally { await clearJobFiles(job.path); }
      } else if (active?.id === id) {
        active.cancelled = true;
        active.child?.kill("SIGKILL");
      }
      return true;
    },
  };
}

function runWorker(job, mongoUri, onWorkerMetrics) {
  return new Promise((resolve) => {
    let child;
    try {
      child = fork(new URL("./worker.mjs", import.meta.url), [], {
        execArgv: ["--max-old-space-size=96", "--max-semi-space-size=4"],
        stdio: ["ignore", "inherit", "inherit", "ipc"],
        env: { ...process.env, UV_THREADPOOL_SIZE: "2", SMART_DASHBOARD_WORKER_METRICS: onWorkerMetrics ? "true" : "false" },
      });
    } catch (error) {
      console.error("Smart Dashboard worker launch:", error.name, error.code);
      resolve();
      return;
    }
    job.child = child;
    const timer = setTimeout(() => {
      job.timedOut = true;
      child.kill("SIGKILL");
    }, config.timeout);
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      if (code !== 0 && !job.timedOut && !job.cancelled) console.error("Smart Dashboard worker stopped:", code ?? signal);
      resolve();
    });
    if (onWorkerMetrics) child.on("message", onWorkerMetrics);
    child.on("error", (error) => {
      console.error("Smart Dashboard worker process:", error.name, error.code);
      child.kill();
    });
    child.send({ id: job.id, path: job.path, mongoUri }, (error) => {
      if (error) child.kill();
    });
  });
}
