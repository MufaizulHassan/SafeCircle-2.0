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

## ✨ Author

Built with ❤️ as a **real-world safety system** project.

> _“Technology should protect people when they need it the most.”_
