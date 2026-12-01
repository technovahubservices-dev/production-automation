# Phase 2A retirement

The experimental local camera transport pilot has been retired. Starlit uses the Super Admin-operated passkey and face recognition workflow described in [Native biometric attendance](NATIVE_ATTENDANCE.md).

When switching from local pilot settings, remove `BIOMETRIC_PILOT_*` and `VITE_BIOMETRIC_PILOT_ENABLED` from your local environment and use the standard local Worker and biometric database URIs from the guide before restarting. Any isolated pilot data already in MongoDB is left in place. The application no longer opens the pilot database connection.
