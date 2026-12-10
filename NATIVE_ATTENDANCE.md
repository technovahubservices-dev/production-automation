# Native biometric attendance

Starlit runs SecureVerify face enrollment, WebAuthn, face matching, and the durable attendance outbox inside the Starlit API. The Attendance page calls that API using the existing Starlit login. Face recognition uses the same `face-api.js` descriptor format, model weights, and 0.48 server-side match threshold as SecureVerify. The outbox calls Starlit's existing transactional attendance service directly.

## Environment

Set these in Starlit's `backend/.env.local` for localhost or in the Starlit backend service environment for deployment.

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

1. Sign in as **Super Admin** and open **Attendance**. Enter an active Employee ID. Confirm the name and enrollment status. For a new enrollment, choose **Enroll Face**, start the camera, allow access, and save with one face in view. For an existing enrollment, **Replace face** requires confirmation. If the employee has no passkey, choose **Register employee passkey** and complete the authenticator prompt. Use its fingerprint option if available and configured.
2. Return to attendance mode. Start the camera, choose **Check In**, and complete the existing employee passkey prompt with that employee in front of the camera. Confirm the report refreshes automatically and the selection clears after the write completes.
3. Restart the camera and repeat **Check In**. Confirm Starlit reports **Already checked in** and shows a single open session.
4. Restart the camera and complete **Check Out**. Confirm the same row closes and the report shows completed hours. As superadmin, select the current month and verify the session appears there. Repeat a check in or check out with the monthly report selected to check its automatic refresh. Export both CSVs.
5. Try canceling the passkey prompt, presenting a different face after valid passkey authentication, denying camera permission, and using an inactive employee. Confirm no new attendance records. Navigate away and verify the camera indicator turns off.

Automated checks use their own disposable loopback databases and never load production dotenv settings.

```powershell
npm --prefix backend test
node frontend/tests/attendance.mjs
npm --prefix frontend run build
```

The cross-project regression test also covers the original SecureVerify service and expects the sibling checkout and its backend dependencies. Native production only requires the Starlit application and its configured database connections. Build with `npm --prefix frontend run build` or `scripts/build-production.ps1`. Publish `frontend/dist` with `/attendance-models/` served as static files and deploy Starlit's backend with the production variables above. Release the API and UI together. Finish in-progress requests first. Old verification challenges must be restarted after the update.

## Shared tablet and MongoDB

Biometric operations require an active Super Admin account. The attendance session expires after 15 minutes without attendance activity, including the initial window from sign-in. Receipt polling does not extend it. Account login and report permissions continue to use the existing authentication.

| Collection | Stored data |
| --- | --- |
| Existing Workers and Attendance collections | Canonical employee identity, attendance events, sessions and delivery cursors |
| `employees` | Existing face descriptor, passkeys, Worker and Employee IDs, and attendance sequence. Native writes add an enrollment revision. |
| `verificationsessions` | Single-use challenges bound to account, bearer session, Worker, Employee ID and action. Completed records carry delivery receipts. |
| `auditlogs` | Operator, employee and outcome for native enrollment, replacement and face match or mismatch. Enrollment and its audit record commit together. |
| `attendanceoperators` | Bearer-token hash, last activity, and a TTL aligned to the JWT expiry. No raw tokens or biometrics. |

Enrollment status returns a boolean without exposing biometrics. Current enrollment stores browser-generated descriptors in the compatible legacy format and retains no raw camera images. These descriptors do not have Starlit field-level encryption. No new environment settings or dependencies are required for the shared-tablet changes.

## WebAuthn and face verification limits

Check In and Check Out both require a fresh, user-verified WebAuthn assertion followed by a matching face descriptor. The operating system or passkey authenticator can use a fingerprint when supported and configured, or another supported method such as a device PIN. Starlit checks the signed user-verification result. Fingerprint data stays on the authenticator. [WebAuthn user verification](https://www.w3.org/TR/webauthn-3/#user-verification)

The browser computes the descriptor from the camera feed and the server compares it with the enrolled descriptor. A modified client can forge a descriptor or substitute camera footage. The matcher has no robust liveness or presentation-attack detection, including for printed photos, screens, and recorded video. Supervision can help spot physical spoofs, while verification of the physical camera source remains outside this workflow. The passkey requirement remains an independent server-enforced control.

The Phase 2A transport API and UI have been retired. Old pilot flags have no effect. Any isolated pilot data already in MongoDB is left in place. See [the Phase 2A retirement note](PHASE_2A_BIOMETRIC_PILOT.md) if switching a local environment back to the standard database names.

## Face model licensing

Starlit pins the `face-api.js` 0.22.2 Tiny Face Detector, 68-point landmark model, and face-recognition shards by SHA-256. The upstream maintainer says the repository model files are MIT-licensed and identifies dlib as the recognizer's source. The dlib author released the recognition weights into the public domain and lists Oxford VGG Face, FaceScrub, and scraped images in the training data. Oxford publishes noncommercial terms for its dataset. The dlib author does not give assurances about third-party dataset claims. Commercial clearance for the exact recognition checkpoint remains unverified. [Pinned artifacts](frontend/scripts/attendance-models.lock.json), [face-api.js maintainer statement](https://github.com/justadudewhohacks/face-api.js/issues/315), [dlib model provenance](https://github.com/davisking/dlib-models#dlib_face_recognition_resnet_model_v1datbz2), [author clarification](https://blog.dlib.net/2017/02/high-quality-face-recognition-with-deep.html?commentPage=3), and [Oxford dataset terms](https://www.robots.ox.ac.uk/~vgg/data/vgg_face/licence.txt).

## Changed files

| Area | Files |
| --- | --- |
| Attendance UI | `frontend/src/pages/Attendance.jsx`, `AttendanceBiometrics.jsx`, `Attendance.css`, `frontend/src/utils/attendanceCamera.js` |
| Verification and storage | `backend/routes/attendanceBiometricRoutes.js`, `backend/services/attendanceBiometricConfig.js`, `attendanceBiometricModels.js`, `attendanceBiometricDelivery.js`, `startAttendanceBiometrics.js`, `backend/app.js`, `backend/server.js` |
| Models and packaging | `frontend/scripts/attendance-models.mjs`, `attendance-models.lock.json`, `frontend/public/attendance-models/LICENSE.face-api.txt`, `.gitignore`, both `package.json` and `package-lock.json` pairs |
| Deployment and setup | `backend/.env.example`, `render.yaml`, `scripts/build-production.ps1`, `NATIVE_ATTENDANCE.md`, `LOCAL_ATTENDANCE.md` |
| Regression checks | `backend/tests/attendanceIntegration.test.js`, `frontend/tests/attendance.mjs` |
