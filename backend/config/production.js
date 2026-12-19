const modes = Object.freeze(["legacy", "managed"]);

function productionConfig(env = process.env) {
  const invalid = name => { throw new Error("Invalid production configuration: " + name); };
  if (env.NODE_ENV !== "production" || env.TECHNOVAHUB_DEPLOYMENT_ENV !== "production" ||
      env.TECHNOVAHUB_PHASE3A || env.TECHNOVAHUB_PHASE3B || env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
      env.STAGING_ATLAS_HOST || env.TECHNOVAHUB_DEPLOYMENT_ENV === "staging" || env.TECHNOVAHUB_DUMMY_WEBSITE_POLICY_RELEASE !== undefined) invalid("production isolation");
  if (!/^\d{1,5}$/.test(env.PORT || "") || Number(env.PORT) < 1 || Number(env.PORT) > 65535) invalid("PORT");
  const websiteAccessDemo = env.TECHNOVAHUB_WEBSITE_ACCESS_DEMO === "true";
  if ((env.TECHNOVAHUB_WEBSITE_ACCESS_DEMO !== undefined && !websiteAccessDemo) ||
      (!websiteAccessDemo && (env.TECHNOVAHUB_WEBSITE_POLICY_DEMO_KEY !== undefined || env.TECHNOVAHUB_WEBSITE_POLICY_DEMO_AUTH !== undefined))) invalid("TECHNOVAHUB_WEBSITE_ACCESS_DEMO");
  const attendance = env.STARLIT_ATTENDANCE_MODE ?? "legacy";
  const analytics = env.STARLIT_ANALYTICS_MODE ?? "legacy";
  if (![attendance, analytics].every(value => modes.includes(value))) invalid("module routing");
  const rpID = "frontend-seven-silk-lcv373ygdo.vercel.app";
  const controlBackend = "https://technovahub-control-staging.onrender.com";
  const origins = "https://" + rpID;
  if (env.BIOMETRIC_INTEGRATION_ENABLED !== "true" || env.SMART_DASHBOARD_ENABLED !== "true" ||
      env.BIOMETRIC_RP_ID !== rpID || env.BIOMETRIC_ORIGINS !== origins ||
      env.BIOMETRIC_MONGO_URI === undefined || !env.BIOMETRIC_SERVICE_SECRET || env.BIOMETRIC_SERVICE_SECRET.length < 32) invalid("legacy biometric compatibility");
  const host = env.PRODUCTION_ATLAS_HOST;
  const database = env.PRODUCTION_STARLIT_DB;
  const biometricHost = env.PRODUCTION_BIOMETRIC_ATLAS_HOST;
  const biometricDatabase = env.PRODUCTION_BIOMETRIC_DB;
  if (!/^[a-z0-9-]+\.[a-z0-9]+\.mongodb\.net$/i.test(host || "") || /staging|cluster0\.i8hhtia/i.test(host) ||
      !/^[A-Za-z0-9_-]{1,63}$/.test(database || "") || /staging|^technovahub_/i.test(database)) invalid("Starlit database allowlist");
  if (!/^[a-z0-9-]+\.[a-z0-9]+\.mongodb\.net$/i.test(biometricHost || "") || /staging|cluster0\.i8hhtia/i.test(biometricHost) ||
      !/^[A-Za-z0-9_-]{1,63}$/.test(biometricDatabase || "") || /staging|^technovahub_/i.test(biometricDatabase) ||
      (biometricHost === host && biometricDatabase === database)) invalid("biometric database allowlist");
  const mongoKeys = websiteAccessDemo ? ["MONGO_URI", "BIOMETRIC_MONGO_URI"] : ["MONGO_URI", "STARLIT_LINK_MONGO_URI", "BIOMETRIC_MONGO_URI"];
  for (const key of mongoKeys) {
    let uri;
    try { uri = new URL(env[key]); } catch { invalid(key); }
    const biometric = key === "BIOMETRIC_MONGO_URI";
    if (uri.protocol !== "mongodb+srv:" || uri.host !== (biometric ? biometricHost : host) || !uri.username || !uri.password || uri.hash ||
        uri.pathname !== "/" + (biometric ? biometricDatabase : database)) invalid(key);
  }
  const managedOrigin = env.TECHNOVAHUB_MANAGED_ORIGIN ?? env.TECHNOVAHUB_IDENTITY_ISSUER;
  const issuerOrigin = env.TECHNOVAHUB_ISSUER_ORIGIN ?? env.TECHNOVAHUB_IDENTITY_ISSUER;
  for (const [value, name] of [[managedOrigin, "TECHNOVAHUB_MANAGED_ORIGIN"], [issuerOrigin, "TECHNOVAHUB_ISSUER_ORIGIN"]]) {
    let url;
    try { url = new URL(value); } catch { invalid(name); }
    if (url.protocol !== "https:" || url.origin !== value || url.port || value !== controlBackend) invalid(name);
  }
  if (env.TECHNOVAHUB_API_BASE_URL !== managedOrigin + "/api/v1" ||
      env.TECHNOVAHUB_IDENTITY_BASE_URL !== issuerOrigin + "/api/technovahub/gateway" ||
      env.TECHNOVAHUB_CLIENT_ID !== "starlit" ||
      (!websiteAccessDemo && !/^[a-f0-9]{64}$/.test(env.TECHNOVAHUB_STARLIT_GATEWAY_SECRET || ""))) invalid("managed gateway identity");
  let policySigningKey;
  let policyRequestSecret;
  if (websiteAccessDemo) {
    policySigningKey = env.TECHNOVAHUB_WEBSITE_POLICY_DEMO_KEY;
    policyRequestSecret = env.TECHNOVAHUB_WEBSITE_POLICY_DEMO_AUTH;
    if (host !== "cluster0.jbvfpxd.mongodb.net" || database !== "test" ||
        attendance !== "legacy" || analytics !== "legacy" || env.STARLIT_POLICY_MODE !== "managed" ||
        !/^[a-f0-9]{64}$/.test(policySigningKey || "") || policySigningKey === env.TECHNOVAHUB_STARLIT_GATEWAY_SECRET ||
        !/^[a-f0-9]{64}$/.test(policyRequestSecret || "") || policyRequestSecret === policySigningKey ||
        policyRequestSecret === env.TECHNOVAHUB_STARLIT_GATEWAY_SECRET || env.STARLIT_EXCHANGE_KEY !== undefined ||
        env.STARLIT_LINK_MONGO_URI !== undefined) invalid("website access demo isolation");
  } else if (!/^[a-f0-9]{64}$/.test(env.STARLIT_EXCHANGE_KEY || "") || env.TECHNOVAHUB_STARLIT_GATEWAY_SECRET === env.STARLIT_EXCHANGE_KEY) {
    invalid("managed gateway identity");
  }
  const policy = env.STARLIT_POLICY_MODE ?? (attendance === "managed" || analytics === "managed" ? "managed" : "local");
  if (!['local', 'managed'].includes(policy)) invalid("STARLIT_POLICY_MODE");
  if (!websiteAccessDemo) policySigningKey = env.STARLIT_EXCHANGE_KEY;
  return { managed: attendance === "managed" || analytics === "managed", policy, websiteAccessDemo, policySigningKey, policyRequestSecret,
    modes: { attendance, analytics }, rpID, origins: [origins], managedOrigin, issuerOrigin,
    port: Number(env.PORT), productionHost: host, starlitDatabase: database,
    biometricHost, biometricDatabase };
}

module.exports = { productionConfig };
