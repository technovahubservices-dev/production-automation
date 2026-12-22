import mongoose from "mongoose";
const { Schema } = mongoose;
const workbookSchema = new Schema(
  {
    owner: { type: String, required: true },
    name: String,
    size: Number,
    status: {
      type: String,
      enum: ["queued", "processing", "ready", "failed"],
      default: "queued",
    },
    progress: { type: Number, default: 0 },
    phase: String,
    activeWorksheet: String,
    worksheetCount: Number,
    worksheetsProcessed: Number,
    processedCells: Number,
    storedBytes: Number,
    cleanupPending: Boolean,
    summaries: Schema.Types.Mixed,
    processedRows: { type: Number, default: 0 },
    error: String,
    deadline: Date,
    sheets: { type: [Schema.Types.Mixed], default: [] },
    relationships: { type: [Schema.Types.Mixed], default: [] },
  },
  { timestamps: true },
);
workbookSchema.index({ owner: 1, createdAt: -1 });
workbookSchema.index({ status: 1, deadline: 1 });
const rowSchema = new Schema(
  {
    workbook: { type: Schema.Types.ObjectId, required: true },
    sheet: { type: Number, required: true },
    rowNumber: Number,
    hash: String,
    values: { type: Schema.Types.Mixed, required: true },
  },
  { minimize: false },
);
rowSchema.index({ workbook: 1, sheet: 1, rowNumber: 1 }, { unique: true });
rowSchema.index({ workbook: 1, sheet: 1, hash: 1 });
export function models(connection) {
  return {
    Workbook: connection.model("AnalyticsWorkbook", workbookSchema, "analytics_workbooks"),
    DataRow: connection.model("AnalyticsRow", rowSchema, "analytics_rows"),
  };
}
