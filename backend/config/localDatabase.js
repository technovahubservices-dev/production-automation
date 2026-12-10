const { readFileSync } = require("node:fs");
const path = require("node:path");
const dotenv = require("dotenv");

function localMongoUri(uri, database = "starlit_local") {
  let target;
  try { target = new URL(uri); } catch { /* Report a configuration error without the URI. */ }
  if (target?.protocol !== "mongodb:" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname) ||
      target.pathname !== `/${database}`) {
    throw new Error(`backend/.env.local must configure a loopback MongoDB URI for ${database}.`);
  }
  target.searchParams.set("directConnection", "true");
  return target.href;
}

function readLocalDatabaseEnv() {
  const localPath = path.resolve(__dirname, "../.env.local");
  let env;
  try { env = dotenv.parse(readFileSync(localPath)); } catch {
    throw new Error("Could not read backend/.env.local.");
  }
  env.MONGO_URI = localMongoUri(env.MONGO_URI);
  return env;
}

module.exports = { localMongoUri, readLocalDatabaseEnv };
