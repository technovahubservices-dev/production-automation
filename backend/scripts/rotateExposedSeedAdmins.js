const mongoose = require("mongoose");
const User = require("../models/User");

const expectedHost = "cluster0.jbvfpxd.mongodb.net";
const expectedDatabase = "test";

function validate(env) {
  if (env.NODE_ENV !== "production" || env.TECHNOVAHUB_DEPLOYMENT_ENV !== "production" ||
      env.TECHNOVAHUB_WEBSITE_ACCESS_DEMO !== "true" || env.STARLIT_POLICY_MODE !== "managed" ||
      env.STARLIT_ATTENDANCE_MODE !== "legacy" || env.STARLIT_ANALYTICS_MODE !== "legacy" ||
      !/^[a-f0-9]{64}$/.test(env.TECHNOVAHUB_WEBSITE_POLICY_DEMO_KEY || "") ||
      !/^[a-f0-9]{64}$/.test(env.TECHNOVAHUB_WEBSITE_POLICY_DEMO_AUTH || "")) {
    throw new Error("The explicitly configured temporary website-access demo is required.");
  }
  let uri;
  try { uri = new URL(env.MONGO_URI); } catch { throw new Error("Invalid Starlit MongoDB URI."); }
  if (uri.protocol !== "mongodb+srv:" || uri.host !== expectedHost || uri.pathname !== "/" + expectedDatabase ||
      !uri.username || !uri.password || uri.hash || uri.searchParams.get("tls") === "false") {
    throw new Error("Starlit administrator rotation is restricted to the confirmed Atlas test database.");
  }
  for (const key of ["STARLIT_ADMIN_PASSWORD", "STARLIT_SUPERADMIN_PASSWORD"]) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(env[key] || "")) throw new Error("Generated replacement passwords are required.");
  }
  return { uri: uri.href, accounts: [
    { username: "admin", role: "admin", password: env.STARLIT_ADMIN_PASSWORD },
    { username: "superadmin", role: "superadmin", password: env.STARLIT_SUPERADMIN_PASSWORD },
  ] };
}

async function rotate(env = process.env) {
  let phase = "validate the temporary website-access demo target";
  let session;
  try {
    const config = validate(env);
    phase = "connect to the confirmed Starlit database";
    await mongoose.connect(config.uri, { tls: true, serverSelectionTimeoutMS: 5000, autoIndex: false, autoCreate: false });
    session = await mongoose.startSession();
    const rotated = [];
    phase = "rotate only existing legacy administrator passwords";
    await session.withTransaction(async () => {
      for (const account of config.accounts) {
        const user = await User.findOne({ username: account.username }).session(session);
        if (!user) continue;
        if (user.role !== account.role || !user.active) throw new Error("An administrator account did not match the expected active role.");
        user.password = account.password;
        await user.save({ session });
        rotated.push(account.username);
      }
    });
    console.log(rotated.length ? "Rotated existing legacy administrator accounts: " + rotated.join(", ") : "No legacy seed administrator accounts were present.");
  } catch (error) {
    const code = Number.isSafeInteger(error?.code) ? " (MongoDB code " + error.code + ")" : "";
    console.error("Legacy administrator password rotation failed while attempting to " + phase + ": " + error.name + code);
    process.exitCode = 1;
  } finally {
    await session?.endSession().catch(() => {});
    await mongoose.disconnect().catch(() => {});
    for (const key of ["MONGO_URI", "STARLIT_ADMIN_PASSWORD", "STARLIT_SUPERADMIN_PASSWORD"]) if (env[key]) env[key] = "";
  }
}

if (require.main === module) void rotate();
module.exports = { validate, rotate };
