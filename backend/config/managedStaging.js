function stagingOrigin(value, name) {
  let url;
  try { url = new URL(value); } catch { throw new Error("Invalid staging configuration: " + name); }
  if (url.origin !== value || url.protocol !== "https:" || url.port ||
      !/^[a-z\d-]+(?:\.[a-z\d-]+)+$/i.test(url.hostname) ||
      !/(^|[.-])staging([.-]|$)/.test(url.hostname) || url.hostname.endsWith(".localhost")) {
    throw new Error("Invalid staging configuration: " + name);
  }
  return value;
}

function managedStagingConfig(env) {
  const invalid = name => { throw new Error("Invalid staging configuration: " + name); };
  if (env.NODE_ENV !== "production" || env.TECHNOVAHUB_DEPLOYMENT_ENV !== "staging" ||
      env.BIOMETRIC_MONGO_URI || env.BIOMETRIC_INTEGRATION_ENABLED === "true" ||
      env.SMART_DASHBOARD_ENABLED === "true" || env.SMART_DASHBOARD_LEGACY_MODULE ||
      env.NODE_TLS_REJECT_UNAUTHORIZED === "0") invalid("staging mode and legacy service settings");
  const port = Number(env.PORT);
  if (!/^\d{1,5}$/.test(env.PORT || "") || port < 1 || port > 65535) invalid("PORT");
  const browserOrigin = stagingOrigin(env.STARLIT_STAGING_ORIGIN, "STARLIT_STAGING_ORIGIN");
  const managedOrigin = stagingOrigin(env.TECHNOVAHUB_MANAGED_ORIGIN, "TECHNOVAHUB_MANAGED_ORIGIN");
  const issuerOrigin = stagingOrigin(env.TECHNOVAHUB_ISSUER_ORIGIN, "TECHNOVAHUB_ISSUER_ORIGIN");
  if (env.TECHNOVAHUB_API_BASE_URL !== managedOrigin + "/api/v1") invalid("TECHNOVAHUB_API_BASE_URL");
  if (env.TECHNOVAHUB_IDENTITY_BASE_URL !== issuerOrigin + "/api/technovahub/gateway") invalid("TECHNOVAHUB_IDENTITY_BASE_URL");
  if (env.TECHNOVAHUB_CLIENT_ID !== "starlit" ||
      !/^[a-f0-9]{64}$/.test(env.TECHNOVAHUB_STARLIT_GATEWAY_SECRET || "")) invalid("Starlit gateway identity");
  let mongo;
  try { mongo = new URL(env.MONGO_URI); } catch { invalid("MONGO_URI"); }
  if (!/^(?:technovahub-staging\.[a-z0-9]+|cluster0\.i8hhtia)\.mongodb\.net$/.test(env.STAGING_ATLAS_HOST || "") ||
      mongo.protocol !== "mongodb+srv:" || mongo.host !== env.STAGING_ATLAS_HOST ||
      mongo.pathname !== "/starlit_staging" || !mongo.username || !mongo.password || env.MONGO_URI.includes("#")) invalid("MONGO_URI");
  const allowedOptions = { authSource: "admin", tls: "true", retryWrites: "true", w: "majority" };
  const seen = new Set();
  for (const [key, value] of mongo.searchParams) {
    if (seen.has(key) || (key !== "appName" && (!Object.hasOwn(allowedOptions, key) || allowedOptions[key] !== value))) invalid("MONGO_URI");
    seen.add(key);
  }
  return { browserOrigin, port, mongoUri: env.MONGO_URI };
}

module.exports = { managedStagingConfig };
