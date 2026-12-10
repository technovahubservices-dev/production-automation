const mongoose = require("mongoose");

const modulesSchema = new mongoose.Schema({
  attendance: { type: Boolean, required: true, default: false },
  analytics: { type: Boolean, required: true, default: false },
  workentry: Boolean, // Retain old records for compatibility.
}, { _id: false });

const schema = new mongoose.Schema({
  clientId: { type: String, required: true, unique: true, immutable: true, default: "starlit" },
  clientName: { type: String, required: true, immutable: true, default: "Starlit" },
  status: { type: String, enum: ["active", "suspended"], required: true, default: "suspended" },
  startsAt: { type: String, required: true },
  expiresAt: { type: String, required: true },
  modules: { type: modulesSchema, required: true, default: () => ({}) },
  updatedById: { type: String, required: true },
  updatedByName: { type: String, required: true },
  updatedByUsername: { type: String, required: true },
}, { timestamps: true });

module.exports = mongoose.models.ClientAccess || mongoose.model("ClientAccess", schema);
