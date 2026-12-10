const mongoose = require("mongoose");

const snapshotSchema = new mongoose.Schema({
  status: { type: String, enum: ["active", "suspended"] },
  startsAt: String,
  expiresAt: String,
  modules: {
    attendance: Boolean,
    analytics: Boolean,
    workentry: Boolean,
  },
}, { _id: false });

const schema = new mongoose.Schema({
  clientName: { type: String, required: true, default: "Starlit" },
  changedById: { type: String, required: true },
  changedByName: { type: String, required: true },
  changedByUsername: { type: String, required: true },
  actions: [{ type: String, enum: ["ACTIVATED", "SUSPENDED", "RENEWED", "PERMISSIONS_UPDATED", "DATES_UPDATED"] }],
  previous: { type: snapshotSchema, default: null },
  updated: { type: snapshotSchema, required: true },
}, { timestamps: { createdAt: true, updatedAt: false } });

schema.index({ createdAt: -1 });
module.exports = mongoose.models.ClientAccessAudit || mongoose.model("ClientAccessAudit", schema);
