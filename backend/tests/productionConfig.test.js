const test = require("node:test");
const assert = require("node:assert/strict");
const { productionConfig } = require("../config/production");

const starlitHost = "cluster0.jbvfpxd.mongodb.net";
const biometricHost = "cluster0.7r4bv7g.mongodb.net";
const uri = (host, database) => `mongodb+srv://demo-user:demo-password@${host}/${database}?retryWrites=true&w=majority`;
const demoEnvironment = () => ({
  NODE_ENV: "production",
  TECHNOVAHUB_DEPLOYMENT_ENV: "production",
  PORT: "10000",
  TECHNOVAHUB_WEBSITE_ACCESS_DEMO: "true",
  STARLIT_ATTENDANCE_MODE: "legacy",
  STARLIT_ANALYTICS_MODE: "legacy",
  STARLIT_POLICY_MODE: "managed",
  BIOMETRIC_INTEGRATION_ENABLED: "true",
  SMART_DASHBOARD_ENABLED: "true",
  BIOMETRIC_RP_ID: "frontend-seven-silk-lcv373ygdo.vercel.app",
  BIOMETRIC_ORIGINS: "https://frontend-seven-silk-lcv373ygdo.vercel.app",
  BIOMETRIC_SERVICE_SECRET: "b".repeat(64),
  PRODUCTION_ATLAS_HOST: starlitHost,
  PRODUCTION_STARLIT_DB: "test",
  PRODUCTION_BIOMETRIC_ATLAS_HOST: biometricHost,
  PRODUCTION_BIOMETRIC_DB: "biometric_verification",
  MONGO_URI: uri(starlitHost, "test"),
  BIOMETRIC_MONGO_URI: uri(biometricHost, "biometric_verification"),
  TECHNOVAHUB_MANAGED_ORIGIN: "https://technovahub-control-staging.onrender.com",
  TECHNOVAHUB_ISSUER_ORIGIN: "https://technovahub-control-staging.onrender.com",
  TECHNOVAHUB_API_BASE_URL: "https://technovahub-control-staging.onrender.com/api/v1",
  TECHNOVAHUB_IDENTITY_BASE_URL: "https://technovahub-control-staging.onrender.com/api/technovahub/gateway",
  TECHNOVAHUB_CLIENT_ID: "starlit",
  TECHNOVAHUB_WEBSITE_POLICY_DEMO_KEY: "a".repeat(64),
  TECHNOVAHUB_WEBSITE_POLICY_DEMO_AUTH: "c".repeat(64),
});

test("website access demo accepts separate Starlit and biometric Atlas hosts", () => {
  const env = demoEnvironment();
  env.PRODUCTION_BIOMETRIC_DB = "test";
  env.BIOMETRIC_MONGO_URI = uri(biometricHost, "test");
  const config = productionConfig(env);
  assert.equal(config.websiteAccessDemo, true);
  assert.equal(config.productionHost, starlitHost);
  assert.equal(config.biometricHost, biometricHost);
  assert.equal(config.starlitDatabase, "test");
  assert.equal(config.biometricDatabase, "test");
  assert.deepEqual(config.modes, { attendance: "legacy", analytics: "legacy" });
  assert.equal(config.policy, "managed");
});

test("complete production demo configuration accepts the supplied Atlas hosts and test databases", () => {
  const env = demoEnvironment();
  env.PRODUCTION_BIOMETRIC_DB = "test";
  env.BIOMETRIC_MONGO_URI = uri(biometricHost, "test");
  const config = productionConfig(env);
  assert.equal(config.productionHost, "cluster0.jbvfpxd.mongodb.net");
  assert.equal(config.starlitDatabase, "test");
  assert.equal(config.biometricHost, "cluster0.7r4bv7g.mongodb.net");
  assert.equal(config.biometricDatabase, "test");
  assert.deepEqual(config.modes, { attendance: "legacy", analytics: "legacy" });
  assert.equal(config.policy, "managed");
});

test("biometric host, database name, and URI path are independently allowlisted", () => {
  for (const [key, value] of [
    ["PRODUCTION_BIOMETRIC_ATLAS_HOST", "cluster0.staging.mongodb.net"],
    ["PRODUCTION_BIOMETRIC_DB", "starlit_test"],
    ["BIOMETRIC_MONGO_URI", uri(starlitHost, "biometric_verification")],
  ]) {
    const env = demoEnvironment();
    env[key] = value;
    assert.throws(() => productionConfig(env), /Invalid production configuration:/, key);
  }
});

test("identical Atlas host and database pairs are rejected", () => {
  const env = demoEnvironment();
  env.PRODUCTION_BIOMETRIC_ATLAS_HOST = starlitHost;
  env.PRODUCTION_BIOMETRIC_DB = "test";
  env.BIOMETRIC_MONGO_URI = uri(starlitHost, "test");
  assert.throws(() => productionConfig(env), /Invalid production configuration: biometric database allowlist/);
});

test("production requires the complete isolated biometric database configuration", () => {
  for (const key of ["PRODUCTION_BIOMETRIC_ATLAS_HOST", "PRODUCTION_BIOMETRIC_DB", "BIOMETRIC_MONGO_URI"]) {
    const env = demoEnvironment();
    delete env[key];
    assert.throws(() => productionConfig(env), /Invalid production configuration:/, key);
  }
});
