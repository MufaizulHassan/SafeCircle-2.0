// safecircle-react/src/socket.js
// Phase 3: Added reconnection strategy for Render free tier which drops
// WebSocket connections after spin-down. On reconnect the socket re-identifies
// itself so the server can restore the user's room membership.

import { io } from "socket.io-client";
import { store } from "./redux/store";

const BACKEND_URL = import.meta.env.VITE_API_URL || "";

export const socket = io(BACKEND_URL, {
  autoConnect: false,
  // Reconnection settings — critical for Render free tier cold-start drops
  reconnection: true,
  reconnectionAttempts: 10,       // try up to 10 times
  reconnectionDelay: 1000,        // start at 1s
  reconnectionDelayMax: 8000,     // cap at 8s
  randomizationFactor: 0.3,
});

// Re-identify and optionally resume an active emergency after reconnect
socket.on("connect", () => {
  const state = store.getState();
  const user = state.auth?.user;
  const token = state.auth?.token;

  // Re-send auth token so the server can re-attach socket to JWT middleware
  if (token) {
    socket.auth = { token };
  }

  // Re-join user's private room
  if (user?.id) {
    socket.emit("identify", user.id);
  }

  console.log("🔗 Socket connected:", socket.id);
});

socket.on("disconnect", (reason) => {
  console.warn("⚠️ Socket disconnected:", reason);
});

socket.on("reconnect", (attempt) => {
  console.log(`🔄 Socket reconnected after ${attempt} attempt(s)`);
});

socket.on("reconnect_failed", () => {
  console.error("❌ Socket reconnection failed after all attempts");
});

// Connect with JWT auth token
export function connectSocket() {
  const token = store.getState().auth.token;
  if (!token) return;
  socket.auth = { token };
  if (!socket.connected) socket.connect();
}

// Disconnect cleanly
export function disconnectSocket() {
  socket.disconnect();
}

// Call this after reconnect when a victim has an active emergency
// to re-join the emergency room on the server side
export function resumeEmergency(emergencyId) {
  if (!emergencyId) return;
  socket.emit("resume-emergency", { emergencyId });
}

export default socket;
