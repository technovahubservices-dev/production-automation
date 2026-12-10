const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const schema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  username: { type: String, required: true, unique: true, trim: true, lowercase: true, maxlength: 120 },
  password: {
    type: String, required: true, select: false,
    validate: {
      validator(value) { return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value)].length >= 6 && Buffer.byteLength(value, "utf8") <= 72; },
      message: "Password must contain at least 6 characters and no more than 72 UTF-8 bytes.",
    },
  },
  active: { type: Boolean, default: true },
  tokenVersion: { type: Number, default: 0 },
}, { timestamps: true });

schema.pre("save", async function () {
  if (this.isModified("password")) this.password = await bcrypt.hash(this.password, 12);
});
schema.methods.comparePassword = function (password) { return bcrypt.compare(password, this.password); };

module.exports = mongoose.models.TechnovaHubAdmin || mongoose.model("TechnovaHubAdmin", schema);
