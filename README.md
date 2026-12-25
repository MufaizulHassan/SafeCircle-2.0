# 🚨 SafeCircle — Community Safety Web App


# 🛡️ SafeCircle 

> A community-powered emergency response platform for women's safety.

<p align="center">
  <a href="https://safecircle-frontend.onrender.com/" target="_blank">
    <img src="https://img.shields.io/badge/🚀-Live%20Demo-success?style=for-the-badge" alt="Live Demo"/>
  </a>
</p>

<p align="center">
  <a href="https://safecircle-frontend.onrender.com/">
    🌐 https://safecircle-frontend.onrender.com/
  </a>
</p>
---

## 🔥 Key Features

- 🆘 **One-Tap Emergency Alert**
- 📍 **Live GPS Location Tracking (Leaflet Map)**
- 🚗 **Real Road Routing (ORS / OSRM supported)**
- ⏱ **ETA Calculation per Volunteer**
- 🧍 **Different Movement Modes** (Walking / Bike / Car)
- 🎥 **Automatic Emergency Video Recording**
- 🔐 **Force-Stop Recording with Secret Password**
- 💾 **Tamper-Resistant Local Storage (IndexedDB)**
- 🤝 **Volunteer Registration with OTP Verification (Demo)**
- ⚡ **Real-Time Updates using Socket.IO**

---

## 🧠 How It Works

1. User taps the **Emergency Button**
2. Camera & mic recording starts instantly
3. User location is captured
4. Nearest volunteers are calculated
5. Volunteers move toward the user on **real routes**
6. ETA is calculated dynamically
7. Recording can only be stopped with a **secret password**
8. Video evidence is stored securely in browser storage

---

## 🛠 Tech Stack

- **Frontend:** HTML, CSS, JavaScript
- **Maps:** Leaflet.js
- **Routing:** OpenRouteService / OSRM
- **Backend:** Node.js, Express
- **Realtime:** Socket.IO
- **Storage:** IndexedDB (client-side)
- **OTP Email:** API-based (demo)

---

## 📁 Project Structure

# 🚨 SafeCircle — Community Safety Web App

SafeCircle is a **placement-oriented web project** focused on real-time safety assistance.  
With a single emergency tap, the system **starts live recording**, **shares location**, and **alerts nearby volunteers** with animated routing and ETA.

---

## 🔥 Key Features

- 🆘 **One-Tap Emergency Alert**
- 📍 **Live GPS Location Tracking (Leaflet Map)**
- 🚗 **Real Road Routing (ORS / OSRM supported)**
- ⏱ **ETA Calculation per Volunteer**
- 🧍 **Different Movement Modes** (Walking / Bike / Car)
- 🎥 **Automatic Emergency Video Recording**
- 🔐 **Force-Stop Recording with Secret Password**
- 💾 **Tamper-Resistant Local Storage (IndexedDB)**
- 🤝 **Volunteer Registration with OTP Verification (Demo)**
- ⚡ **Real-Time Updates using Socket.IO**

---

## 🧠 How It Works

1. User taps the **Emergency Button**
2. Camera & mic recording starts instantly
3. User location is captured
4. Nearest volunteers are calculated
5. Volunteers move toward the user on **real routes**
6. ETA is calculated dynamically
7. Recording can only be stopped with a **secret password**
8. Video evidence is stored securely in browser storage

---

## 🛠 Tech Stack

- **Frontend:** HTML, CSS, JavaScript
- **Maps:** Leaflet.js
- **Routing:** OpenRouteService / OSRM
- **Backend:** Node.js, Express
- **Realtime:** Socket.IO
- **Storage:** IndexedDB (client-side)
- **OTP Email:** API-based (demo)

---

## 📁 Project Structure

SafeCircle/
├── index.html
├── volunteer-register.html
├── js/
│ ├── app.js
│ ├── volunteersData.js
│ ├── nearestVolunteers.js
│ └── volunteer.js
├── css/
│ └── style.css
├── backend/
│ └── server.js
└── README.md


---

## 🎯 Purpose

This project is designed for:
- 📌 **Placements / Interviews**
- 📌 **Women Safety & Community Projects**
- 📌 **Real-time System Demonstration**

---

## ⚠️ Disclaimer

This is a **demo / prototype**.  
Production version would require:
- Secure cloud storage
- Real police APIs
- Strong authentication
- Encrypted evidence handling

---

## Admin setup and integration tests

For the first admin, register the account normally and verify its ownership through your deployment process. From the `server` directory, run `npm run admin:grant -- <account-email>` with the intended database configured, then sign in again. Existing admins can still assign roles in the dashboard.

Run `npm test` from the `server` directory with `TEST_MONGO_URI` pointing to a disposable local MongoDB instance. The tests use a temporary database and clean it up.

## Evidence and multi-instance deployment

- The browser saves recording chunks to IndexedDB as they arrive. The Evidence Vault can recover a draft after interruption, retry an upload, and download the device copy. Keep the same browser profile and account to recover it. The upload limit is 200 MiB per recording. Staged upload parts expire after seven days. A retry can start again from the device copy when staging has expired.
- Server recordings use private GridFS storage. Playback links are valid for ten minutes and cover one recording. Views, downloads, and completed deletions are audited. Avoid logging playback query strings at the proxy. Authorized deletion from the server and removal of a device copy are separate actions.
- `EVIDENCE_RETENTION_DAYS` defaults to `0`, which keeps server recordings until an authorized user deletes them. Set a positive number to opt into automatic deletion of recordings older than that many days. Configure backup retention separately.
- Before running two or more backends, set `SOCKET_ADAPTER=mongo` on each backend and point them to the same MongoDB replica set or sharded cluster. Use the same session signing secret and configure load-balancer affinity for Socket.IO HTTP polling. The default `memory` adapter is for a single backend. Volunteer presence, SOS delivery retries, and mission assignment are persisted in MongoDB.
- Use `/readyz` to route traffic to backends that can reach MongoDB and `/healthz` for a process liveness probe. Run the integration suite with a local MongoDB replica set to include the two-backend test.

### Render staging

1. Create a separate Atlas project with a Free cluster. Create a database user with `readWrite` on `safecircle_staging`. Allow the Render staging services' outbound IP ranges in the Atlas project's network settings.
2. In a separate Render workspace, create a Blueprint for this repo using branch `staging` and path `render.staging.yaml`. The preview should list two Free API services and one static site. Put the staging Atlas connection string in the `STAGING_MONGO_URI` prompt with `/safecircle_staging` before the query string. Both APIs share this connection and a Render-generated signing secret.
3. Wait for both API services' `/readyz` endpoints to return `200` with the staging and Mongo-adapter headers and the same revision. Open the static site's home page and sign in using a staging-only account. It uses API A. The load script connects directly to both APIs.

For a synthetic load test, set `STAGING_MONGO_URI` and `STAGING_JWT_SECRET` in the current terminal through a private prompt or secret manager. The terminal's IP must be allowed in the Atlas staging project. From the repo root, run:

```sh
node server/scripts/load-staging.js https://safecircle-staging-api-a.onrender.com https://safecircle-staging-api-b.onrender.com 5
```

This creates five temporary SOS/volunteer pairs, measures receipt, acceptance, and a 64 KiB evidence upload for each, then removes the fixtures. The script verifies staging readiness before creating data. Render runs are limited to ten pairs. Local two-node runs against a disposable replica set accept up to 100 pairs.

### Staging registration and identity review

The auth release requires verified email and mobile ownership for new accounts. Existing users keep their passwords, sessions, roles, and SOS access. Verified mobile numbers use a new partial unique index, so existing duplicate or differently formatted numbers remain intact. An existing user who cannot verify a shared legacy number needs an account review before it can be reassigned.

1. Set up a Cloudflare Turnstile widget for the staging frontend hostname and API hostname if using legacy pages. Put `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, and the comma-separated hostnames in `TURNSTILE_HOSTNAMES` on both staging backends. Use a widget whose action is verified by the server as `safecircle_verify`.
2. Enable the Gmail API in a staging Google Cloud project. Authorize a dedicated staging Gmail sender with a [desktop OAuth client and offline access](https://developers.google.com/identity/protocols/oauth2/native-app). Request only the [send-only Gmail scope](https://developers.google.com/workspace/gmail/api/auth/scopes), `https://www.googleapis.com/auth/gmail.send`. Set `GMAIL_OAUTH_CLIENT_ID`, `GMAIL_OAUTH_CLIENT_SECRET`, `GMAIL_OAUTH_REFRESH_TOKEN`, and `GMAIL_OTP_FROM` (the authorized mailbox address) on both staging APIs. Gmail uses HTTPS on Render Free. A refresh token issued to an external OAuth app in Testing [expires after seven days](https://developers.google.com/identity/protocols/oauth2#expiration). Confirm live delivery and check Google's publishing requirements before using a sender in production.
3. For SMS, a Twilio Verify staging trial can send only to recipients approved by the trial. Set `TWILIO_VERIFY_SERVICE_SID`, `TWILIO_VERIFY_API_KEY`, and `TWILIO_VERIFY_API_SECRET` on both staging APIs if a trial is available. Configure the Verify service to issue six-digit codes. Confirm delivery to a consenting Indian test number before approving a real rollout.
4. Keep secrets in Render. The public verification config exposes the Turnstile site key only. New registrations fail closed when a delivery service is missing. Existing users can still sign in and use SOS.
5. For volunteer review, arrange an in-person meeting. The reviewer compares the applicant's name and appearance with their original photo ID, then records the review in Manage Users with their administrator password. The app records who reviewed the application and when. Keep ID numbers, copies, and photos out of the app and application notes. Administrators can grant new volunteer access only after both verified contact channels and a recorded review.

To test without sending messages, set the same private random `AUTH_STAGING_TEST_SECRET` on both staging backends. It enables signed synthetic fixtures only when the staging flag and isolated staging database are both active. Run `node server/scripts/verify-staging-auth.js` with the staging Mongo URI, JWT secret, and fixture secret privately supplied. The script targets only the existing staging services and cleans up its own fixture accounts. Production needs live provider keys and explicit approval before this release can be deployed.

## ✨ Author

Built with ❤️ as a **real-world safety system** project.

> _“Technology should protect people when they need it the most.”_

### Production severity release

The safety policy runs when `SEVERITY_SAFETY_FLOOR=true`. It saves the highest severity for an open incident and falls back to context rules and keywords during model outages. The production backend accepts the existing emotion worker when a dedicated head is unconfigured.

To activate the dedicated MiniLM severity model on the existing production backend:

1. Record the current live Render deploy IDs and verify the frontend and backend are healthy. Keep the original model and its worker available for rollback.
2. Use the verified MiniLM artifacts on the laptop. Set `SAFECIRCLE_SEVERITY_ARTIFACT_DIR` to the directory containing `minilm-context-head.json` and its Python loaders. Set `NLP_SEVERITY_HEAD_SHA256` to the verified file SHA-256 on both the laptop and the Render backend. The validated head SHA-256 is `3b65130e66f16127b3fb71a577007536e0c27cb0d6a6b04fe3c9b7e441f6a3b0`.
3. Start `nlp-service/staging_minilm.py` with the laptop's existing model Python environment and a distinct production-only `NLP_SECRET`. The production profile binds to `127.0.0.1:8127`. Staging uses `8126`. Verify the authenticated `/health` response and confirm the reported model revision.
4. On the production Render backend, enable `SEVERITY_SAFETY_FLOOR=true`, keep `NLP_MODE=relay`, and use the existing production `NLP_RELAY_SECRET`. Deploy the tested backend and frontend release. Run `node --use-system-ca server/scripts/laptop-inference-worker.js https://safecircle-backend-p5tj.onrender.com` from the laptop with the production relay key and model key supplied securely to that process. Use a Node version that supports `--use-system-ca`. The worker's authenticated synthetic probe reports `inferenceProbe: "passed"` with the pinned model revision when the relay and safety policy are available.
5. Check the frontend and backend readiness, and confirm the model-backed severity score with the signed-off smoke test. Confirm the staging services still report their own model readiness.

For rollback, restore the prior backend and frontend deploys and the prior severity settings, then reconnect the original production worker. On the new release, removing only the dedicated head setting restores compatibility with the original model while keeping the optional safety policy available.