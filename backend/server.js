const mongoose = require("mongoose");
const { localMongoUri, readLocalDatabaseEnv } = require("./config/localDatabase");

async function start() {
  const staging = process.argv.includes("--managed-staging");
  if (process.env.TECHNOVAHUB_DEPLOYMENT_ENV === "staging" && !staging) throw new Error("Use --managed-staging for the staging deployment.");
  const phase3b = process.argv.includes("--phase3b");
  const phase3a = phase3b || process.argv.includes("--phase3a");
  const managedProduction = process.env.NODE_ENV === "production" && process.env.TECHNOVAHUB_DEPLOYMENT_ENV === "production" &&
    Boolean(process.env.STARLIT_ATTENDANCE_MODE || process.env.STARLIT_ANALYTICS_MODE || process.env.STARLIT_POLICY_MODE);
  const productionConfig = managedProduction ? require("./config/production").productionConfig(process.env) : null;
  if (staging && (phase3a || process.argv.includes("--local"))) throw new Error("Select only one Starlit startup mode.");
  if (staging) {
    const { managedStagingConfig } = require("./config/managedStaging");
    const config = managedStagingConfig(process.env);
    const { createApp } = require("./app");
    const { createManagedGateway } = require("./services/managedAttendanceGateway");
    await mongoose.connect(config.mongoUri, { tls: true, serverSelectionTimeoutMS: 5000 });
    const app = createApp(process.env, null, null, createManagedGateway(process.env));
    const server = await new Promise((ready, reject) => {
      const listener = app.listen(config.port, "0.0.0.0", () => ready(listener));
      listener.once("error", reject);
    });
    const stop = () => {
      process.off("SIGTERM", stop);
      process.off("SIGINT", stop);
      const deadline = setTimeout(() => server.closeAllConnections(), 10_000);
      deadline.unref();
      server.close(() => {
        clearTimeout(deadline);
        void mongoose.disconnect().catch(error => { console.error("Starlit shutdown failed:", error.name); process.exitCode = 1; });
      });
    };
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    console.log("Starlit staging gateway listening.");
    return;
  }
  if (phase3a && process.env.NODE_ENV === "production") throw new Error("Phase 3A is local only.");
  const local = process.env.NODE_ENV !== "production" || process.argv.includes("--local");
  const phase3aDb = phase3a ? require("./config/phase3aDatabase").phase3aDatabaseOptions(process.env) : null;
  if (phase3a) {
    Object.assign(process.env, {
      NODE_ENV: "development",
      PORT: "5000",
      MONGO_URI: phase3aDb.uri,
      BIOMETRIC_INTEGRATION_ENABLED: "false",
      SMART_DASHBOARD_ENABLED: "false",
      TECHNOVAHUB_PHASE3B: String(phase3b),
    });
  } else if (local) {
    const env = readLocalDatabaseEnv();
    Object.assign(process.env, env, {
      NODE_ENV: "development",
      PORT: env.PORT || "5000",
      BIOMETRIC_INTEGRATION_ENABLED: env.BIOMETRIC_INTEGRATION_ENABLED || "false",
      SMART_DASHBOARD_ENABLED: env.SMART_DASHBOARD_ENABLED || "false",
    });
    if (process.env.BIOMETRIC_INTEGRATION_ENABLED === "true") {
      process.env.BIOMETRIC_MONGO_URI = localMongoUri(env.BIOMETRIC_MONGO_URI, "biometric_verification_local");
    }
  }

  const { createApp } = require('./app');
  const { startAttendanceBiometrics } = require('./services/startAttendanceBiometrics');
  // Register the Starlit models before initializing their indexes.
  if (!phase3a) require('./routes/attendanceRoutes');

  const PORT = process.env.PORT || 5000;
  const managedGateway = phase3a || managedProduction ? require("./services/managedAttendanceGateway").createManagedGateway(process.env) : null;
  await mongoose.connect(process.env.MONGO_URI, phase3aDb?.options);

  if (process.env.BIOMETRIC_INTEGRATION_ENABLED === 'true') {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    if (!hello.setName && hello.msg !== 'isdbgrid') throw new Error('Attendance requires a MongoDB replica set.');
    await Promise.all(['AttendanceSession', 'AttendanceEvent', 'AttendanceCursor'].map(name => mongoose.model(name).init()));
  }
  const biometrics = managedProduction && productionConfig.modes.attendance === "managed" ? null : await startAttendanceBiometrics();
  let analytics;
  let analyticsConnection;
  let analyticsStartup;
  let stopping = false;
  const legacyAnalyticsSelected = !phase3a && (!managedProduction || productionConfig.modes.analytics === "legacy");
  let analyticsState = legacyAnalyticsSelected
    ? process.env.SMART_DASHBOARD_ENABLED !== "true" ? "disabled" : "loading"
    : "not_using_legacy_module";
  if (legacyAnalyticsSelected && process.env.SMART_DASHBOARD_ENABLED === "true") {
    analyticsStartup = import("./modules/smart-dashboard/index.mjs")
      .then(({ startSmartDashboard }) => {
        if (typeof startSmartDashboard !== "function") throw new TypeError("Smart Dashboard entry point is unavailable.");
        return startSmartDashboard(process.env.MONGO_URI);
      })
      .then(async ({ router, connection }) => {
        if (typeof router !== "function" || typeof connection?.close !== "function") {
          await connection?.close();
          throw new TypeError("Smart Dashboard did not return a router and connection.");
        }
        if (stopping) {
          await connection.close();
          return;
        }
        analytics = router;
        analyticsConnection = connection;
        analyticsState = "ready";
        console.info("smart_dashboard_startup", JSON.stringify({ state: analyticsState }));
      })
      .catch((error) => {
        analyticsState = "module_start_failed";
        console.error("smart_dashboard_startup", JSON.stringify({ state: analyticsState, errorName: error?.name || "Error" }));
      });
  }
  const app = createApp(process.env, biometrics?.router, (req, res, next) => {
    if (analytics) return analytics(req, res, next);
    console.warn("smart_dashboard_unavailable", JSON.stringify({ method: req.method, route: req.path, state: analyticsState }));
    res.status(503).json({ error: "Smart Dashboard is unavailable." });
  }, managedGateway);
  if (local) app.locals.localDatabase = mongoose.connection.name;
  console.log(`MongoDB connected to ${mongoose.connection.name}${local ? " (local)" : ""}`);

  const server = app.listen(PORT, ...(phase3a ? ["127.0.0.1"] : []), () => {
    console.log(`Server running on port ${PORT}`);
  });
  let shutdownPromise;
  const stop = () => {
    if (shutdownPromise) return shutdownPromise;
    stopping = true;
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    const deadline = setTimeout(() => server.closeAllConnections(), 10_000);
    deadline.unref();
    let serverCloseError;
    shutdownPromise = new Promise(resolve => {
      server.close(error => { serverCloseError = error; resolve(); });
    }).then(async () => {
      clearTimeout(deadline);
      await analyticsStartup;
      const cleanup = await Promise.allSettled([
        analyticsConnection?.close(),
        biometrics?.close(),
        mongoose.disconnect(),
      ]);
      const failure = serverCloseError || cleanup.find(result => result.status === "rejected")?.reason;
      if (failure) throw failure;
    }).catch(error => {
      clearTimeout(deadline);
      console.error("Starlit shutdown failed:", error.name);
      process.exitCode = 1;
    });
    return shutdownPromise;
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

start().catch(async (error) => {
  const staging = process.argv.includes("--managed-staging");
  const configError = /^Invalid staging configuration: [A-Za-z0-9_ ]+$/.test(error.message);
  console.error("Backend startup failed:", staging && !configError ? error.name : error.message);
  await mongoose.disconnect();
  process.exitCode = 1;
});
