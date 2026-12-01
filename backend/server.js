const mongoose = require("mongoose");
const dotenv = require("dotenv");
const { createApp } = require('./app');
const { startAttendanceBiometrics } = require('./services/startAttendanceBiometrics');

dotenv.config();

// Register the Starlit models before initializing their indexes.
require('./routes/attendanceRoutes');

const PORT = process.env.PORT || 5000;

mongoose
  .connect(process.env.MONGO_URI)
  .then(async () => {
    if (process.env.BIOMETRIC_INTEGRATION_ENABLED === 'true') {
      const hello = await mongoose.connection.db.admin().command({ hello: 1 });
      if (!hello.setName && hello.msg !== 'isdbgrid') throw new Error('Attendance requires a MongoDB replica set.');
      await Promise.all(['AttendanceSession', 'AttendanceEvent', 'AttendanceCursor'].map(name => mongoose.model(name).init()));
    }
    const biometrics = await startAttendanceBiometrics();
    let analytics;
    if (process.env.SMART_DASHBOARD_ENABLED === "true") {
      void import("./modules/smart-dashboard/index.mjs")
        .then(({ startSmartDashboard }) => startSmartDashboard(process.env.MONGO_URI))
        .then(({ router }) => { analytics = router; })
        .catch((error) => console.error("Smart Dashboard could not start:", error.name));
    }
    const app = createApp(process.env, biometrics?.router, (req, res, next) => {
      if (analytics) return analytics(req, res, next);
      res.status(503).json({ error: "Smart Dashboard is unavailable." });
    });
    console.log("MongoDB connected successfully");

    app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
    });
  })
  .catch(async (error) => {
    console.log(
      "MongoDB connection failed:",
      error.message
    );
    await mongoose.disconnect();
    process.exitCode = 1;
  });
