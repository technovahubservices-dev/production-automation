import mongoose from "mongoose";
import { config, databaseName } from "./config.mjs";
import { models } from "./models.mjs";
import { analyze } from "./analysis.mjs";
process.once("message", async ({ id, path, mongoUri }) => {
  const connection = mongoose.createConnection(mongoUri, { dbName: databaseName, maxPoolSize: 2, serverSelectionTimeoutMS: 5000 });
  const { Workbook, DataRow } = models(connection);
  try {
    await connection.asPromise();
    const workbook = await Workbook.findById(id);
    if (!workbook) throw Error("Upload no longer exists.");
    workbook.status = "processing";
    await workbook.save();
    const result = await analyze(path, {
      writeBatch: (rows) =>
        DataRow.insertMany(rows.map((r) => ({ ...r, workbook: id }))),
      onProgress: async (rows) => {
        await Workbook.updateOne(
          { _id: id },
          {
            $set: {
              processedRows: rows,
              progress: Math.min(
                90,
                5 + Math.floor((rows / config.maxRows) * 85),
              ),
            },
          },
        );
      },
    });
    for (const sheet of result.sheets) {
      const [duplicates] = await DataRow.aggregate([
        { $match: { workbook: workbook._id, sheet: sheet.id } },
        { $group: { _id: "$hash", count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        {
          $group: { _id: null, count: { $sum: { $subtract: ["$count", 1] } } },
        },
      ]).option({ maxTimeMS: config.queryTimeout, allowDiskUse: false });
      sheet.duplicateRows = duplicates?.count || 0;
      for (const column of sheet.columns) {
        const [stats] = await DataRow.aggregate([
          {
            $match: {
              workbook: workbook._id,
              sheet: sheet.id,
              [`values.${column.key}`]: { $ne: null },
            },
          },
          { $group: { _id: `$values.${column.key}`, n: { $sum: 1 } } },
          {
            $group: {
              _id: null,
              distinct: { $sum: 1 },
              duplicates: { $sum: { $subtract: ["$n", 1] } },
            },
          },
        ]).option({ maxTimeMS: config.queryTimeout, allowDiskUse: false });
        column.distinct = stats?.distinct || 0;
        column.duplicateValues = stats?.duplicates || 0;
      }
    }
    await Workbook.updateOne(
      { _id: id },
      {
        $set: {
          status: "ready",
          progress: 100,
          processedRows: result.totalRows,
          sheets: result.sheets,
          relationships: result.relationships,
        },
      },
    );
  } catch (error) {
    try {
      await DataRow.deleteMany({ workbook: id });
      await Workbook.updateOne(
        { _id: id },
        {
          $set: {
            status: "failed",
            error: error.name === "MongoServerError" || error.name === "MongooseServerSelectionError"
              ? "The workbook could not be saved. Upload again to retry."
              : String(error.message).slice(0, 300),
          },
        },
      );
    } catch (cleanupError) {
      console.error("Smart Dashboard worker cleanup:", cleanupError.name);
    }
  } finally {
    await connection.close();
    const { maxRSS, userCPUTime, systemCPUTime } = process.resourceUsage();
    process.send({ peakMiB: Math.round(maxRSS / 1024), cpuMs: Math.round((userCPUTime + systemCPUTime) / 1000) }, () => process.disconnect());
  }
});

// Stop orphaned workers when the API process closes unexpectedly.
process.once("disconnect", () => process.exit(0));
