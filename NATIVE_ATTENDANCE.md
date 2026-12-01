# Native biometric attendance

Starlit runs SecureVerify face enrollment, WebAuthn, face matching, and the durable attendance outbox inside the Starlit API. The Attendance page calls that API using the existing Starlit login. Face recognition uses the same `face-api.js` descriptor format, model weights, and 0.48 server-side match threshold as SecureVerify. The outbox calls Starlit's existing transactional attendance service directly.

## Environment

Set these in Starlit's `backend/.env` for localhost or in the Starlit backend service environment for deployment.

| Variable | Local development | Production |
| --- | --- | --- |
| `MONGO_URI` | `mongodb://127.0.0.1:27018/starlit_local?replicaSet=starlit-local` | Existing Starlit replica-set database URI |
| `JWT_SECRET` | Dedicated local login secret | Existing Starlit login secret |
| `BIOMETRIC_INTEGRATION_ENABLED` | `true` | `true` |
| `BIOMETRIC_MONGO_URI` | `mongodb://127.0.0.1:27018/biometric_verification_local?replicaSet=starlit-local` | Existing SecureVerify replica-set database URI to retain enrollments, passkeys, and outbox sequence |
| `BIOMETRIC_RP_ID` | `localhost` | `technovahub.in` |
| `BIOMETRIC_ORIGINS` | `http://localhost:5173` | `https://technovahub.in,https://www.technovahub.in` |
| `BIOMETRIC_RP_NAME` | Optional, defaults to `SecureVerify` | Optional, defaults to `SecureVerify` |

Keep `VITE_API_URL=http://localhost:5000` in Starlit `frontend/.env` for local development. Deploy with the existing production `VITE_API_URL`. WebAuthn uses the **frontend** origin, including its scheme and port. Use `localhost` consistently. In production, use HTTPS on a configured domain under `BIOMETRIC_RP_ID` and keep the same RP ID as the old enrollment to retain passkey compatibility. The legacy HMAC attendance endpoint uses `BIOMETRIC_SERVICE_SECRET` if still serving the separate SecureVerify deployment. Native Attendance requires no enrollment key or shared service secret.

Keep the biometric database paired with the Starlit attendance database that already holds its delivery cursors. If migrating the biometric database, preserve worker mappings, sequence numbers, and outbox records. For clean testing, use the two dedicated local databases above with newly created local workers.

## Run locally

Use Node.js 22.12 or later. Before starting the local API, check that both database variables point to the dedicated loopback replica set above. If your existing `.env` is configured for another environment, preserve a private copy and use local credentials for this test. From the Starlit repository root, install with `npm --prefix backend ci` and `npm --prefix frontend ci`. Then run each of these commands in its own terminal as indicated.

1. Start the dedicated loopback replica set with `node backend/scripts/startLocalMongo.js` and keep it running. It persists under `backend/.local-mongo`.
2. Run `node backend/scripts/createLocalAdmin.js` once using the local-only `MONGO_URI` and a `LOCAL_ADMIN_PASSWORD` in `backend/.env`. The helper preserves an existing local account.
3. Start the Starlit API with `npm --prefix backend run dev` and the frontend with `npm --prefix frontend run dev`.
4. Open `http://localhost:5173`. Sign in and create an active test employee in **Workers**.

Both `npm run dev` and `npm run build` in `frontend` prepare all seven face model assets. Preparation checks the exact SHA-256 hashes from SecureVerify, uses a valid local SecureVerify model copy when available, or downloads from the version-pinned model source. The browser serves the assets from Starlit's `/attendance-models/` path. A production build can run from a Starlit-only checkout with access to the pinned model source.

## Test the workflow

1. Open **Attendance**, enter the active employee ID, and choose **Enroll Face**. Start the camera, allow access, and save the enrollment with exactly one face in view. Register an employee-controlled, non-shared passkey on the device they will use for attendance.
2. Return to attendance mode. Start the camera, choose **Check In**, and complete the passkey prompt. Verify the saved row appears in the selected daily report automatically.
3. Restart the camera and repeat **Check In**. Confirm Starlit reports **Already checked in** and shows a single open session.
4. Restart the camera and complete **Check Out**. Confirm the same row closes and the report shows completed hours. As superadmin, select the current month and verify the session appears there. Repeat a check in or check out with the monthly report selected to check its automatic refresh. Export both CSVs.
5. Try canceling the passkey prompt, presenting a different face after valid passkey authentication, denying camera permission, and using an inactive employee. Confirm no new attendance records. Navigate away and verify the camera indicator turns off.

Automated checks use their own disposable loopback databases and never load production dotenv settings.

```powershell
Set-Location backend
node --test tests/attendanceIntegration.test.js tests/attendanceRules.test.js tests/checkedInWorkers.test.js
Set-Location ../frontend
node tests/attendance.mjs
npm run build
```

The cross-project regression test also covers the original SecureVerify service and expects the sibling checkout and its backend dependencies. Native production only requires the Starlit application and its configured database connections. Build with `npm --prefix frontend run build` or `scripts/build-production.ps1`. Publish `frontend/dist` with `/attendance-models/` served as static files and deploy Starlit's backend with the production variables above. Once the native workflow has been verified, retire the old public enrollment and attendance entry points if they are still served.

## Verification limits

Passkeys require WebAuthn user verification. The browser captures the actual camera image and computes a face descriptor, and the server compares it with the enrollment. SecureVerify's existing browser-generated descriptors can be forged by a modified client and the face matcher has no robust liveness or anti-spoofing check. A successful match cannot independently establish physical presence. Existing face templates remain in the biometric database in SecureVerify's format.

## Changed files

| Area | Files |
| --- | --- |
| Attendance UI | `frontend/src/pages/Attendance.jsx`, `AttendanceBiometrics.jsx`, `Attendance.css`, `frontend/src/utils/attendanceCamera.js` |
| Verification and storage | `backend/routes/attendanceBiometricRoutes.js`, `backend/services/attendanceBiometricConfig.js`, `attendanceBiometricModels.js`, `attendanceBiometricDelivery.js`, `startAttendanceBiometrics.js`, `backend/app.js`, `backend/server.js` |
| Models and packaging | `frontend/scripts/attendance-models.mjs`, `attendance-models.lock.json`, `frontend/public/attendance-models/LICENSE.face-api.txt`, `.gitignore`, both `package.json` and `package-lock.json` pairs |
| Deployment and setup | `backend/.env.example`, `render.yaml`, `scripts/build-production.ps1`, `NATIVE_ATTENDANCE.md`, `LOCAL_ATTENDANCE.md` |
| Regression checks | `backend/tests/attendanceIntegration.test.js`, `frontend/tests/attendance.mjs` |
