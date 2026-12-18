const express = require("express");
const cors = require("cors");
const { corsOptions } = require('./config/cors');

// Keep the HTTP stack testable without loading .env or connecting to MongoDB.
function createApp(env = process.env, attendanceBiometrics = null, smartDashboard = null, managedGateway = null) {
  const app = express();

  if (managedGateway?.stagingOrigin) app.set("trust proxy", 1);
  app.use(cors(corsOptions(env, Boolean(managedGateway), managedGateway?.stagingOrigin)));
  app.use((error, _req, res, next) => {
    if (error.status === 403) return res.status(403).json({ success: false, message: 'Origin is not permitted.' });
    next(error);
  });

  if (managedGateway) {
    app.use(express.json({ limit: "100kb", verify: (req, _res, buffer) => { req.rawBody = buffer.toString("utf8"); } }));
    app.use((error, _req, res, next) => {
      if ([400, 413, 415].includes(error.status)) return res.status(error.status).json({ success: false, message: "Invalid request body." });
      return next(error);
    });
    if (env.NODE_ENV === "production" && !managedGateway.stagingOrigin && !managedGateway.production) throw new Error("Managed gateway requires a validated deployment configuration.");
    app.locals.managedGateway = managedGateway;
    if (managedGateway.production) {
      app.use('/api/attendance', managedGateway.secureVerifyRouter);
      if (managedGateway.modes.attendance === "managed") app.use('/api/attendance', managedGateway.attendanceRouter);
      else {
        if (attendanceBiometrics) app.use('/api/attendance/verification', attendanceBiometrics);
        app.use('/api/attendance', require('./routes/attendanceRoutes'));
      }
    } else app.use('/api/attendance', managedGateway.attendanceRouter);
  } else {
    app.use(express.json({ verify: (req, _res, buffer) => { req.rawBody = buffer.toString('utf8'); } }));
    if (attendanceBiometrics) app.use('/api/attendance/verification', attendanceBiometrics);
    app.use('/api/attendance', require('./routes/attendanceRoutes'));
  }
  app.use('/api/client-access', require('./routes/clientAccessStatusRoutes'));

  app.get("/", (req, res) => {
    if (app.locals.localDatabase) res.set("X-Starlit-Local-Database", app.locals.localDatabase);
    res.status(200).json({
      success: true,
      message: "Starlit Production Automation API is running",
    });
  });
  if (managedGateway?.stagingOrigin) {
    app.get("/health", async (_req, res) => {
      const ready = await require("mongoose").connection.db.command({ ping: 1 }).then(() => true, () => false);
      res.set("Cache-Control", "no-store").status(ready ? 200 : 503).json({ success: ready, service: "starlit-staging" });
    });
  }

  app.use(
    "/api/work-entries",
    require("./routes/workEntryRoutes")
  );
  app.use(
    "/api/workers",
    require("./routes/workerRoutes")
  );
  app.use("/api/settings", require("./routes/settingsRoutes"));
  app.use("/api/auth", managedGateway && !managedGateway.production ? managedGateway.authRouter : require("./routes/authRoutes"));
  if (!managedGateway) {
    app.use("/api/technovahub/auth", require("./routes/technovaHubAuthRoutes"));
    app.use("/api/technovahub/client-access", require("./routes/technovaHubClientAccessRoutes"));
  }

  const { protect, superAdminOnly } = require("./middleware/authMiddleware");
  const { requireClientModule } = require("./middleware/clientAccessMiddleware");
  if (managedGateway?.production && managedGateway.modes.analytics !== "managed") {
    app.use("/api/smart-dashboard", protect, superAdminOnly, requireClientModule("analytics"), smartDashboard || ((_req, res) => {
      res.status(503).json({ error: "Smart Dashboard is unavailable." });
    }));
  } else if (managedGateway?.analyticsRouter) {
    app.use("/api/smart-dashboard", managedGateway.analyticsRouter);
  } else {
    app.use("/api/smart-dashboard", protect, superAdminOnly, requireClientModule("analytics"), smartDashboard || ((_req, res) => {
      res.status(503).json({ error: "Smart Dashboard is unavailable." });
    }));
  }

  return app;
}

module.exports = { createApp };
