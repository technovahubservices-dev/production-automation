const mongoose = require("mongoose");
const TechnovaHubAdmin = require("../models/TechnovaHubAdmin");
const { readLocalDatabaseEnv } = require("../config/localDatabase");

class PasswordOperationError extends Error {}

async function readCredentials() {
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) input += chunk;
  return JSON.parse(input);
}

async function verifyPortal(api, username, password) {
  const login = await fetch(`${api}/api/technovahub/auth/login`, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json", Origin: "http://localhost:5173" },
    body: JSON.stringify({ username, password }),
  });
  if (!login.ok) throw new PasswordOperationError(`Local login failed (HTTP ${login.status}).`);
  const { token, user } = await login.json();
  if (!token || user?.username !== username || user.role !== "technovahub_admin") {
    throw new PasswordOperationError("Local login returned an unexpected account.");
  }
  console.log("Local login succeeded.");

  const headers = { Authorization: `Bearer ${token}`, Origin: "http://localhost:5173" };
  for (const route of ["auth/session", "client-access"]) {
    const response = await fetch(`${api}/api/technovahub/${route}`, { headers, redirect: "error" });
    if (!response.ok || !(await response.json()).success) {
      throw new PasswordOperationError(`Protected TechnovaHub request failed (HTTP ${response.status}).`);
    }
  }
  const dashboard = await fetch("http://localhost:5173/technovahub/dashboard", { method: "HEAD" });
  if (!dashboard.ok) throw new PasswordOperationError(`Dashboard route failed (HTTP ${dashboard.status}).`);
  console.log("Protected session and client access verified. The frontend dashboard route responded.");
}

async function main() {
  const { MONGO_URI, PORT = "5000" } = readLocalDatabaseEnv();
  if (!/^\d{1,5}$/.test(PORT) || Number(PORT) < 1 || Number(PORT) > 65535) {
    throw new PasswordOperationError("Set a valid local PORT in backend/.env.local.");
  }
  const api = `http://127.0.0.1:${PORT}`;
  const { username: inputUsername, password, confirmation } = await readCredentials();
  const username = inputUsername?.trim().toLowerCase();
  const reset = process.argv.includes("--reset");
  if (!username || typeof password !== "string" || !password) {
    throw new PasswordOperationError("Enter the existing administrator username and password.");
  }
  if (reset && password !== confirmation) throw new PasswordOperationError("The new passwords did not match.");

  const health = await fetch(api, { redirect: "error" });
  if (!health.ok || health.headers.get("X-Starlit-Local-Database") !== "starlit_local") {
    throw new PasswordOperationError("Start the local backend connected to starlit_local before continuing.");
  }
  await mongoose.connect(MONGO_URI, { autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 5000 });
  const admin = await TechnovaHubAdmin.findOne({ username }).select("+password");
  if (!admin) throw new PasswordOperationError("That TechnovaHub administrator does not exist in starlit_local.");
  if (!admin.active) throw new PasswordOperationError("That TechnovaHub administrator is inactive.");

  if (reset) {
    // Match the old hash so a concurrent password change cannot be overwritten.
    admin.$where = { active: true, password: admin.password };
    admin.password = password;
    admin.markModified("password");
    admin.$inc("tokenVersion", 1);
    await admin.save();
    console.log("Password updated and previous TechnovaHub sessions revoked.");
  }
  if (!(await admin.comparePassword(password))) {
    throw new PasswordOperationError("The password does not match the local bcrypt hash. Use -Reset to choose a new password.");
  }
  console.log("Password verified against the local bcrypt hash.");
  await verifyPortal(api, username, password);
}

main().catch(error => {
  if (error instanceof mongoose.Error.ValidationError) {
    console.error("Password must contain at least 6 characters and no more than 72 UTF-8 bytes.");
  } else if (error instanceof mongoose.Error.DocumentNotFoundError) {
    console.error("The administrator changed during the reset. Retry the operation.");
  } else if (error instanceof PasswordOperationError) {
    console.error(error.message);
  } else {
    console.error(`TechnovaHub verification failed (${error.name}). Check backend/.env.local and confirm the local services are running.`);
  }
  process.exitCode = 1;
}).finally(() => mongoose.disconnect());
