# TankSync

TankSync is a real-time smart water tank monitoring and management platform. It shows live tank levels, pump status, and sensor health from your own ESP32 hardware via Firebase, with analytics, data-driven alerts, rule-based tank insights, and CSV reporting — all built on real data, with no fabricated readings.

## Features

- **Live dashboard** — actual node readings and calibrated tank volume; optional sensor fields are shown only when uploaded
- **Multiple tanks & properties** — filter and compare across locations
- **Analytics** — daily/weekly/monthly raw Level and Battery trends, recorded-value summaries, and node comparison
- **Sensor freshness indicators** — online, stale, offline, unavailable, or permission-error states derived from actual node timestamps; water-level alerts are withheld until measurement semantics are verified
- **Operational insights** — deterministic connectivity and configured-threshold alerts; no predictions or unsupported sensor diagnoses
- **Reports** — node-wise raw sensor history, IST date filters, CSV export, and a print-ready report
- **Device management** — live Node1–Node5 records with per-node history and tank assignment
- **Authentication** — Firebase Auth (Google, Microsoft, email/password)
- **Demo Mode** — optional, clearly-labeled simulated temperature, humidity, battery, and signal trends; never changes or enters water-level telemetry/history

## Architecture

```
ESP32 + Sensors
      │  writes JSON to Firebase Realtime Database
      ▼
Firebase Realtime Database  (or, optionally, a REST backend — see below)
      │
      ▼
Sensor Adapter  (src/lib/sensorAdapter.ts)
   — maps arbitrary field names (water_level, level, waterLevelPercent, ...)
     onto TankSync's internal model
      │
      ▼
Validation / Normalization  (src/lib/utils.ts: sanitizeTank, sanitizeTankHistory)
   — coerces types, clamps invalid values, fills safe defaults for missing fields
      │
      ▼
Zustand store  (src/store/useStore.ts)  — single source of truth for the UI
      │
      ▼
Dashboard · Tanks · Analytics · Alerts · AI Insights · Reports (CSV)
```

Realtime updates are pushed to the UI via a single Firebase listener per data type (see `src/hooks/useFirebaseTanks.ts` for the configured telemetry node and `src/hooks/useRealtime.ts` for notifications and the capped live history feed).

## Technology Stack

- React 18 + TypeScript + Vite
- Zustand (state), TanStack Query/Table
- Firebase (Realtime Database + Authentication)
- Tailwind CSS, Framer Motion
- Recharts (charts); CSV export is built in (no spreadsheet library)
- Zod (validation schemas)

## Folder Structure

```
src/
  components/     Reusable UI (TankVisualization, DeviceConnect, ConfigField, ...)
  constants/      firebasePaths.ts (Firebase path config), config.ts, routes.ts
  context/        AuthContext, FirebaseContext, ThemeContext
  hooks/          useFirebaseTanks, useRealtime, useDemoMode
  lib/            sensorAdapter.ts, apiAdapter.ts, alertsEngine.ts, tankCalibration.ts,
                  tankAnalytics.ts, dashboardTrend.ts, firebase.ts, utils.ts, validation.ts
  pages/          Dashboard, Tanks, Analytics, Reports, Devices, PumpControls,
                  AIInsights, Notifications, AuditLogs, Settings, Login
  store/          useStore.ts (Zustand)
  types/          Shared TypeScript types
database.rules.json   Recommended Firebase Realtime Database security rules
```

## Installation

```bash
npm install
cp .env.example .env
# fill in your Firebase config in .env (see below)
npm run dev
```

Available scripts (only these exist — nothing else is claimed):

```bash
npm run dev       # start the Vite dev server
npm run build     # tsc -b && vite build — type-checks then builds
npm run preview   # preview the production build locally
```

There is no `lint` or `test` script configured in this project.

## Environment Variables

Copy `.env.example` to `.env.local` and fill in the Firebase **Web App** settings from Firebase Console → Project Settings → General → Your apps. The supplied Realtime Database URL and project ID are prefilled. The API key, auth domain, app ID, and other web-app identifiers must match the `waterlevel-240da` Web App configuration. These are client configuration values, not service-account credentials; never put service-account private keys in the frontend.

```
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_DATABASE_URL=https://waterlevel-240da-default-rtdb.firebaseio.com
VITE_FIREBASE_PROJECT_ID=waterlevel-240da
VITE_FIREBASE_STORAGE_BUCKET=
VITE_FIREBASE_MESSAGING_SENDER_ID=
VITE_FIREBASE_APP_ID=
VITE_FIREBASE_MEASUREMENT_ID=
VITE_SENSOR_STALE_THRESHOLD_MS=900000
VITE_SENSOR_OFFLINE_THRESHOLD_MS=3600000

# Optional — only if you're using a REST backend instead of/alongside Firebase
VITE_API_BASE_URL=
```

`.env` and `.env.local` are git-ignored. Restart Vite after changing environment variables. Never commit a Firebase **service account** key; the browser application does not need one.

`VITE_FIREBASE_MEASUREMENT_ID` is optional and only enables Analytics — a missing or invalid value never blocks Authentication or the Realtime Database from initializing (Analytics is loaded lazily and fails silently if unsupported).

### Config precedence — how TankSync decides which Firebase config to use

There is exactly one place this is decided: `resolveFirebaseConfig()` in `src/lib/firebase.ts`. Both Authentication and the Realtime Database read from it — they can't disagree.

1. **A fully-populated `.env` always wins**, unconditionally — even if a config was previously saved through the in-app Settings page.
2. **A saved Settings config is never applied automatically.** If `.env` is incomplete, TankSync does *not* silently fall back to whatever's in the browser's local storage from an earlier session. It reports the app as "not configured" and shows exactly which `VITE_FIREBASE_*` variable names (never values) are missing. If a saved config does exist, Settings shows a "Use previously saved configuration" button — using it is always an explicit choice.
3. **No invalid/empty config is ever silently activated.** Missing configuration is reported, not papered over with a demo/mock state.

This exists specifically to prevent a real failure mode: setting up `.env` correctly but still seeing `auth/api-key-not-valid` because an earlier, different config saved via Settings was silently taking over. If you ever hit that, Settings → **Reset** clears the saved copy and re-checks `.env`.

## Firebase Setup

1. Use the existing Firebase project `waterlevel-240da` at console.firebase.google.com
2. Verify its Realtime Database URL is `https://waterlevel-240da-default-rtdb.firebaseio.com`
3. Enable **Authentication** → turn on the sign-in providers you want (Google, Microsoft, Email/Password)
4. Add a **Web app** to the project and copy its config into `.env.local`; the database URL is prefilled in `.env.example`
5. Inspect the deployed Realtime Database rules and confirm the signed-in user is authorized to read the node paths. Do not copy or deploy local rules as part of this setup; they currently do not grant Node1–Node5 access.
6. Restart the dev server (Vite reads environment variables at startup, not on hot-reload)
7. Open TankSync — with no data yet you'll see "Waiting for Sensor Data", not fake numbers

### Sensor node paths and confirmed record shape

The live monitoring service independently subscribes to the five known root paths `/Node1` through `/Node5`. Each may contain a direct sensor object or timestamp-keyed child records; a child is treated as a reading only when it contains a recognized `Level` or `Battery` field. The application does not assume all nodes have the same records, and it retains the untouched raw object for inspection and export.

```
Node1/
  2026-12-07_18-32-31-295/
    Battery: 3.445
    Level: 327
    TimestampIST: "07-12-2026 18:32:31.295"
Node1UploadTime
Node2/
Node3/
Node4/
Node5/
```

`Level` is displayed and analyzed as a raw sensor value. Its units and measurement semantics are not configured, so TankSync does not convert it to centimetres, water height, or percentage. `Battery` is likewise displayed as received without inventing a unit. The original `TimestampIST` string is retained; the `DD-MM-YYYY HH:mm:ss.SSS` format is parsed as India Standard Time only for ordering, date filters, and freshness calculations. If timestamp semantics are missing or invalid, the reading is not assigned a freshness status.

Temperature, humidity, pH, TDS, and flow values are displayed only when present and valid in a raw node record; otherwise the UI says “Sensor data unavailable.” Values without a verified unit are shown as source fields without unit conversion. No environmental readings or histories are generated. Staleness and offline thresholds are configurable in milliseconds with `VITE_SENSOR_STALE_THRESHOLD_MS` (default 15 minutes) and `VITE_SENSOR_OFFLINE_THRESHOLD_MS` (default 60 minutes).

TankSync reads measurements from `/Node1`–`/Node5` and keeps tank configuration separately under `/tanks/{tankId}/configuration`; existing tank records are not overwritten. Current volume is withheld unless the assigned node is online, the reading is newer than the saved calibration, and the operator has confirmed the geometry, units, Level meaning, and empty/full references. Saving configuration requires an ID-token `role` claim of `admin` or `engineer` and matching deployed Realtime Database authorization. This client-side check is not a substitute for Firebase rules. The checked-in `database.rules.json` is not proof of deployed rules and currently does not grant reads under `Node1`–`Node5`; TankSync does not change rules or bypass permission errors.

### Tank dimensions and Level calibration

Use **Tanks → Configure a tank** to assign one node to each tank, select rectangular, vertical-cylinder, or horizontal-cylinder geometry, enter internal dimensions and units, identify the verified meaning/unit of `Level`, and enter raw readings measured at known empty and full conditions. Calibration must be explicitly confirmed before a current volume or percentage is calculated. Historical raw Level values remain unchanged; stale, offline, errored, unverified, out-of-reference, or pre-calibration readings are not displayed as current volume. Configuration deletion removes only `/tanks/{tankId}/configuration`, preserving other existing tank data.

Rectangular and vertical-cylinder volume use the configured filled height; horizontal-cylinder volume uses the circular-segment geometry. Derived litre values are based solely on operator-entered dimensions and calibration, and are not shown as measured sensor values. Water percentage is only a ratio of calculated volume to configured capacity. Optional low/high water thresholds apply only to calibrated online readings. Battery warnings require a configured Battery unit and threshold; otherwise the source value is shown without inferred units.

For TTS bridge uploads, the decoder recognizes the same sensor aliases, and future history entries contain only temperature/humidity readings actually present in that uplink. No ESP32 source is included in this repository; firmware must send the desired fields (and a Unix-seconds or Unix-milliseconds timestamp) before those cards or corresponding graphs can show values.

## How to Connect Your ESP32

1. The Devices page subscribes to `/Node1`–`/Node5` independently. Assign a node to a tank through the Tanks configuration form.
2. No ESP32 firmware source is included, so the writer implementation cannot be inspected here. It must write actual readings and preserve the original timestamp. The confirmed fields are `Battery`, `Level`, and `TimestampIST`; do not infer units for Level.
3. Historical child keys can follow `YYYY-MM-DD_HH-mm-ss-SSS`. Each record should contain an actual `TimestampIST` if the UI is to calculate freshness and date ranges. Entries without interpretable timestamps remain visible as raw records but are not used in time-based charts or online status.
4. Confirmed record shape:
   ```json
   {
     "Battery": 3.445,
     "Level": 327,
     "TimestampIST": "07-12-2026 18:32:31.295"
   }
   ```
5. The current checked-in rules do not grant reads under `Node1`–`Node5`. Do not deploy or loosen rules to make the dashboard work. Verify the deployed rules and request the appropriate authenticated access from the Firebase project owner.
6. TankSync does not write sample sensor data. A successful frontend build does not prove live sensor access.

### Firebase authentication and security checklist

- Open `/firebase-diagnostics` (also linked from Settings) for a temporary read-only check of the signed-in email/UID, the ID token's `role` claim, and access to known database paths. It checks only whether a limited read succeeds and whether a record exists; it never displays sensor values or tokens.
- Enable the sign-in provider used by the TankSync frontend and sign in before reading protected telemetry.
- Check the deployed Realtime Database Rules tab; local `database.rules.json` changes do not deploy themselves.
- The checked-in rules grant signed-in read/write access under `/tanks`. This is broader than per-device authorization and does not enforce the UI's admin/engineer claim check. Configure deployed rules to enforce intended roles before production.
- For firmware writes, prefer a trusted server/bridge that verifies the device before using Firebase Admin credentials held only on the server. If direct device writes are required, use a device-specific identity/claim and a narrowly scoped rule; never embed service-account keys or unrestricted database secrets in ESP32 code.
- If Firebase reports `permission_denied`, check the signed-in user, exact configured path, and deployed rules independently. Do not make the database public to mask the error.

### Optional: REST API instead of Firebase

If you'd rather have ESP32 → your own backend → TankSync, `src/lib/apiAdapter.ts` documents the exact endpoints a backend would need (`GET /api/tanks`, `/api/tanks/:id`, `/api/devices`, `/api/readings`, `/api/alerts`) and includes a ready client that normalizes responses through the same sensor adapter. **This is not wired into the running app** — no such backend exists yet, and TankSync does not pretend otherwise. Set `VITE_API_BASE_URL` and wire it into `useStore` once you have a real backend to point it at.

## Optional: The Things Stack (LoRaWAN) → Firebase Bridge

If your ESP32 talks LoRaWAN through **The Things Stack (TTS)** rather than writing to Firebase directly, `server/` contains a small, real, tested bridge:

```
ESP32 --LoRaWAN--> The Things Stack --webhook--> server/ bridge --Admin SDK--> Firebase --> this frontend
```

- The bridge is a separate Node/TypeScript project (`server/`), not part of the Vite frontend bundle — it never ships to the browser, and it's the only place that ever holds a Firebase **service account** (Admin) credential.
- It decodes the real, documented TTS webhook envelope; the device-specific `decoded_payload` field names are isolated in one file (`server/src/ttsDecoder.ts`, `PAYLOAD_FIELD_ALIASES`) — that's the one place to edit once you know your device's real payload shape.
- It validates every value (range checks, NaN/Infinity rejection, timestamp normalization) and rejects bad readings instead of inventing replacements.
- Device → tank mapping is server-side config (`DEVICE_TANK_MAP`) — a webhook payload can never write to an arbitrary tank.
- It writes into TankSync's existing schema (`tanks/{id}` partial update + a `history/` entry), so nothing in the frontend needs to change to consume it.
- Authentication on the webhook endpoint is a **shared-secret header** you configure identically in both the bridge's `.env` and the TTS console's webhook integration settings. This is not cryptographic signature verification — TTS does not sign webhook payloads by default — and this bridge does not claim otherwise.

**Status: implemented and tested locally against a realistic sample payload (see `server/scripts/sample-tts-payload.json` and `npm run test:local`). It has not been verified against a live TTS account, real ESP32, or production Firebase project** — that requires your real TTS webhook pointed at a publicly reachable instance of this bridge, which is outside what a local development environment can do on its own (e.g. deploy `server/` to any small Node host, or tunnel it locally with a tool like ngrok for testing).

Full setup instructions: see `server/README.md`.

## Data Validation

Legacy tank-management values pass through `sanitizeTank` / `sanitizeTankHistory` (`src/lib/utils.ts`). Node1–Node5 records use the separate `src/lib/sensorNodes.ts` normalizer, which retains the raw payload and original values; it does not turn a missing Level into zero or a percentage.

## Reports

From **Reports**, select a node and optional date bounds, then export raw Node1–Node5 records as UTF-8 CSV or print the filtered table. The export includes original timestamps, record keys, Level/Battery values, raw record JSON, and calculated volume only where a confirmed configuration applies. Unavailable derived values remain blank.

## Analytics

Daily/weekly/monthly views use timestamped records read directly under Node1–Node5. Level and Battery remain raw; calibrated volume is a separate series and appears only for a configured, confirmed tank. The date-range selector provides 24-hour, 7-day, and 30-day windows. Sensor comparison uses each node's latest timestamped record.

> **Status (Dec 2026):** `analyticsEngine.ts`, `structuredInsights.ts`, `dataQuality.ts` and `evaporationInsights.ts` are **not used by any page** and have no tests in this repository. They operate on the legacy `/tanks` `Tank`/`TankHistory` model. The Analytics, Reports, Tank Insights and Dashboard pages use `src/lib/tankAnalytics.ts` and `src/lib/tankCalibration.ts` (tested). The description below is kept for reference.

`src/lib/analyticsEngine.ts` is a separate statistics module (kept deliberately out of React components) covering: refill-aware consumption (a rising level is treated as a refill and excluded from consumption totals, never counted as usage), peak usage hour/day, trend direction with % change, statistical anomaly detection (z-score + IQR — explainable, not ML), exponential-smoothing forecasts for remaining-water estimates, water quality (pH/temperature) stats, pump runtime analytics, tank utilization (time spent low/normal/high, refill interval, estimated days remaining), tank-relative refill classification (partial/normal/large), behavior change-point detection (recent vs. historical baseline), and both Pearson and Spearman correlation between two series. Every function returns an explicit "insufficient data" result (or a `READY`/`LIMITED`/`INSUFFICIENT` tri-state) rather than a guessed number when there isn't enough history — named thresholds are in the module itself.

`src/lib/dataQuality.ts` classifies every reading as `VALID` / `INVALID` / `SUSPECT` / `MISSING` *before* any of the above runs — flags negative/out-of-range values, duplicate timestamps, large timestamp gaps, sudden implausible jumps, and long runs of identical readings (a possible stuck sensor). Flagged readings aren't silently deleted; invalid ones are excluded from calculations, suspect ones are kept with a stated reason.

**On machine learning**: deliberately not included. There's no accumulated real production dataset yet (no hardware connected), and every pattern-discovery use case here is already covered by the explainable statistical methods above. Adding an ML dependency now would mean training on synthetic data, which is exactly what this project avoids — see the doc-comment at the top of `analyticsEngine.ts` for the full reasoning. Revisit once real historical data exists and a concrete gap emerges.

## Alerts & Notifications

The dashboard and notifications page report stale/offline/read-permission errors separately. Low/high water alerts require a confirmed tank calibration and operator-set thresholds. Low battery alerts require the Battery unit and threshold to be configured. Current alert acknowledgment lasts only while the Notifications page remains mounted; persistent notification history remains separate.

## AI Insights

The current page contains deterministic connectivity, threshold, and calibrated-volume trend findings. It does not generate language-model results, water-quality diagnoses, consumption labels, equipment failure claims, or forecasts from the currently confirmed `Battery`, `Level`, and `TimestampIST` fields. Insufficient data is reported explicitly.

## Pump Control

Pump commands are disabled because no verified command path, firmware acknowledgement field, or deployed write authorization is established by the current sensor records. The page shows a pump state only if a raw node record actually contains `PumpStatus` or `pumpStatus`; application command logs are not treated as proof of physical operation.

## Security

- Firebase web config in `.env` is a public client identifier, not a secret — real access control is enforced by `database.rules.json` (auth-gated reads/writes; `history`/`auditLogs`/`pumpLogs` are append-only — once written, an entry can't be edited or deleted).
- No service-account keys or admin SDK credentials are used or needed by this frontend.
- `.env` is git-ignored; `.env.example` contains placeholders only.
- Audit log exports mask API-key values (`****last4`) rather than exposing them in full.
- Client-side hiding is not security — the database rules are what actually protect the data. Deploy `database.rules.json` before going to production.

## Demo Mode

Settings → toggle Demo Mode to display deterministic illustrative metrics in legacy demo-enabled views. Every simulated value is marked **DEMO DATA — SIMULATED** and kept separate from Firebase readings and history. Node-based Dashboard, Live Monitoring, Analytics, and Reports do not include demo metrics.

Demo Mode is an explicit switch and stops Firebase listeners while active; it does not activate automatically after a Firebase error. Existing raw sensor values are not changed, randomized, or smoothed. Node charts use only timestamped records actually stored under the node roots. A Firebase/authentication error remains visible rather than being replaced with demo data.

## Deployment

The project includes a `vercel.json` and builds to a standard static `dist/` (via `npm run build`) that can be deployed to Vercel, Netlify, Firebase Hosting, or any static host. Set the same environment variables in your host's dashboard that you set in `.env` locally.

## Troubleshooting

- **"Firebase Not Configured"** — check that all `VITE_FIREBASE_*` variables are set and you've restarted the dev server (Vite only reads `.env` at startup). Check the browser console — it names exactly which variable(s) are still unset.
- **`auth/api-key-not-valid-please-pass-a-valid-api-key` even after setting `.env` correctly** — this almost always means one required variable besides `apiKey` is still blank (most commonly `VITE_FIREBASE_DATABASE_URL`, since it isn't in Firebase's default config snippet). While any required variable is missing, TankSync won't use your `.env` at all, and if a config was ever saved through Settings in this browser before, that state is now visible and explicit (Settings shows a "Use previously saved configuration" button) rather than silently active — check whether that banner is showing. Fix the missing variable, restart the dev server, and if Settings still shows a saved-config banner you don't want, click **Reset**.
- **"Waiting for Sensor Data"** — Firebase is connected but the `tanks` path is empty; this is expected before your first ESP32 write.
- **Dashboard not updating live** — confirm your ESP32 is writing to the same path shown in Devices → Connect Device → Test Connection, and that the Telemetry Path in Settings matches.

## Future Hardware Integration Notes

- When your ESP32 is ready, you should not need to touch the frontend at all — just point it at the Firebase path shown in Devices → Connect Device.
- If your firmware's field names don't match the aliases already listed, the only file to touch is `src/lib/sensorAdapter.ts`.
- For pump acknowledgement (confirmed physical state, not just a command), extend the `tanks/{id}` schema with an `actualPumpStatus` field written by the ESP32, and surface it alongside the requested `pumpStatus` in `PumpControls.tsx`.
