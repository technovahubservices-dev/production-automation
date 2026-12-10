const mongoose = require("mongoose");
const TechnovaHubAdmin = require("../models/TechnovaHubAdmin");
const { readLocalDatabaseEnv } = require("../config/localDatabase");

async function main() {
  const { MONGO_URI } = readLocalDatabaseEnv();
  const { TECHNOVAHUB_ADMIN_NAME, TECHNOVAHUB_ADMIN_USERNAME, TECHNOVAHUB_ADMIN_PASSWORD } = process.env;
  const passwordCharacters = TECHNOVAHUB_ADMIN_PASSWORD ? [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(TECHNOVAHUB_ADMIN_PASSWORD)].length : 0;
  if (!TECHNOVAHUB_ADMIN_NAME?.trim() || !TECHNOVAHUB_ADMIN_USERNAME?.trim() || !TECHNOVAHUB_ADMIN_PASSWORD || passwordCharacters < 6 || Buffer.byteLength(TECHNOVAHUB_ADMIN_PASSWORD) > 72)
    throw new Error("Set the administrator name and username, and a password with at least 6 characters and at most 72 UTF-8 bytes.");
  await mongoose.connect(MONGO_URI);
  const existing = await TechnovaHubAdmin.countDocuments();
  if (existing) throw new Error("A TechnovaHub administrator already exists. This one-time initializer will not add or reset accounts.");
  await TechnovaHubAdmin.create({ name: TECHNOVAHUB_ADMIN_NAME.trim(), username: TECHNOVAHUB_ADMIN_USERNAME.trim().toLowerCase(), password: TECHNOVAHUB_ADMIN_PASSWORD });
  console.log("Initial TechnovaHub administrator created. Remove the setup credentials from the process environment.");
}

main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => { await mongoose.disconnect(); });
