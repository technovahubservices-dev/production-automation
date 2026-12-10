# TechnovaHub Control Panel — Phase 1

Phase 1 adds a separately authenticated, private administration portal. It does not expose attendance/analytics/work-entry API endpoints and does not issue API tokens. The listed data, request totals, token counts and API service health are intentionally marked unavailable rather than presented as live statistics.

## Authentication boundary

TechnovaHub administrators are stored in the separate `TechnovaHubAdmin` MongoDB collection. Starlit `User` records and the existing `admin` / `superadmin` roles are unchanged. TechnovaHub login accepts only a record from the dedicated collection, issues a separate 8-hour JWT using `TECHNOVAHUB_JWT_SECRET`, and checks the account's `tokenVersion` on every protected request. Logout increments that version and revokes existing sessions. Login is rate limited to 8 attempts per 15 minutes per client IP.

The portal uses a separate `sessionStorage` key and does not consume the Starlit token. Frontend route checks are for navigation only; backend `/session` and `/logout` require the distinct JWT and load the account from `TechnovaHubAdmin`.

## Required runtime configuration

- `MONGO_URI`: the existing server-side MongoDB URI; keep it private.
- `JWT_SECRET`: unchanged Starlit signing secret.
- `TECHNOVAHUB_JWT_SECRET`: a separate randomly generated secret with at least 32 bytes of entropy. Do not reuse `JWT_SECRET`, the biometric service secret, or any browser `VITE_*` value.
- `TECHNOVAHUB_ADMIN_NAME`, `TECHNOVAHUB_ADMIN_USERNAME`, `TECHNOVAHUB_ADMIN_PASSWORD`: temporary process environment values used only for initial setup. Password must contain at least 6 characters and no more than 72 UTF-8 bytes. No uppercase, lowercase, digit, or symbol rule applies. Do not add credentials to source control or a browser environment.

## Local server

Local backend startup reads `backend/.env.local` and requires a loopback URI for `starlit_local`. Copy `backend/.env.example` to `backend/.env.local` if needed and generate separate local signing secrets. Set `BIOMETRIC_INTEGRATION_ENABLED=false` and `SMART_DASHBOARD_ENABLED=false` to run the portal with only the Starlit database connection.

From the repository root, start the existing local database with `node backend/scripts/startLocalMongo.js`, then start the backend with `npm --prefix backend run dev` and the frontend with `npm --prefix frontend run dev` in separate terminals. The backend startup log identifies the connected database.

## Verify or reset an existing local password

With both local apps running, use the first command to verify the current password. Use the second command if bcrypt reports a mismatch and you want to set a new password. Both commands prompt for the existing username and hide password input.

```powershell
.\backend\scripts\resetTechnovaHubAdmin.ps1
.\backend\scripts\resetTechnovaHubAdmin.ps1 -Reset
```

Reset updates the existing active TechnovaHub administrator and revokes that account's previous sessions. A new password needs at least six characters and can use any character mix up to 72 UTF-8 bytes. The helper verifies bcrypt, login and protected API access. Open [the local sign-in page](http://localhost:5173/technovahub/login) and sign in to confirm the browser opens the dashboard.

## Initial administrator setup

For local setup, use the PowerShell helper from the backend directory. It requires `backend/.env.local` to resolve to the loopback `starlit_local` database and prompts for the administrator details, with password input hidden:

```powershell
./scripts/createTechnovaHubAdmin.ps1
```

The initializer creates an account only if the TechnovaHub admin collection is empty. It refuses to reset or add accounts once one exists. It hashes the password with bcrypt cost 12. The PowerShell helper clears temporary credential variables and zeroes its secure-string buffer after use. There is deliberately no Starlit UI or API to assign the TechnovaHub role or create additional accounts.

For local development, use a disposable local database and generated local secrets. Never run the initializer against an unintended or production database. Production deployment is outside this phase.

## Routes

- `/technovahub/login`
- `/technovahub/dashboard`
- `/technovahub/api-management`
- `/technovahub/api-logs`
- `/technovahub/api-documentation`
- `/technovahub/account-settings` (sidebar destination)

Backend authentication endpoints are mounted under `/api/technovahub/auth`: `POST /login`, `GET /session`, and `POST /logout`. There are no Phase 1 token-management or external read API endpoints.
