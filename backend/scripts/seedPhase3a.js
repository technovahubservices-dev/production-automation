const { randomBytes } = require("node:crypto");
const mongoose = require("mongoose");
const { phase3aDatabaseOptions } = require("../config/phase3aDatabase");
const User = require("../models/User");
const Worker = require("../models/Worker");

async function seed() {
  if (process.env.NODE_ENV === "production") throw new Error("Synthetic fixtures are local only.");
  const { uri, options } = phase3aDatabaseOptions(process.env);
  await mongoose.connect(uri, options);
  try {
    await Promise.all([User.init(), Worker.init()]);
    const fixtures = [
      { username: "phase3a-admin", name: "Synthetic Phase 3A Admin", role: "admin" },
      { username: "phase3a-superadmin", name: "Synthetic Phase 3A Super Admin", role: "superadmin" },
    ];
    const accounts = [];
    for (const fields of fixtures) {
      const existing = await User.findOne({ username: fields.username }).select("-password");
      if (existing && (existing.name !== fields.name || existing.role !== fields.role || !existing.active)) {
        throw new Error("An existing local fixture account has different attributes.");
      }
      const user = existing || await User.create({ ...fields, password: randomBytes(32).toString("hex") });
      accounts.push({ ...fields, legacyUserId: String(user._id) });
    }
    const employeeId = "PHASE3A-001";
    const name = "Synthetic Phase 3A Employee";
    const worker = await Worker.findOneAndUpdate({ employeeId }, { $setOnInsert: { employeeId, name, status: "Active" } },
      { upsert: true, returnDocument: "after", runValidators: true });
    if (worker.name !== name || worker.status !== "Active") throw new Error("The local fixture employee has different attributes.");
    console.log(JSON.stringify({ accounts, worker: { employeeId, workerId: String(worker._id) } }));
  } finally {
    await mongoose.disconnect();
  }
}

seed().catch(error => {
  console.error("Phase 3A fixture setup failed:", error.name);
  process.exitCode = 1;
});
