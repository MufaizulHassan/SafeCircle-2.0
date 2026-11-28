// safecircle-react/src/socket.js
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

socket.on("disconnect", (reason) => {
  console.warn("⚠️ Socket disconnected:", reason);
});

socket.io.on("reconnect", (attempt) => {
  console.log(`🔄 Socket reconnected after ${attempt} attempt(s)`);
});

socket.io.on("reconnect_failed", () => {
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
store.subscribe(() => {
  const token = store.getState().auth.token;
  if (!token && socket.active) socket.disconnect();
});

export async function requestSocket(event, data = {}) {
  const token = store.getState().auth.token;
  if (!token) throw new Error("Sign in to connect.");
  connectSocket();
  if (!socket.connected) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.off("connect", onConnect);
        reject(new Error("Could not connect to the server."));
      }, 8000);
      function onConnect() {
        clearTimeout(timer);
        resolve();
      }
      socket.once("connect", onConnect);
    });
  }
  if (!socket.connected || store.getState().auth.token !== token) {
    throw new Error("The connection changed. Try again.");
  }
  return socket.timeout(8000).emitWithAck(event, data);
}

export default socket;
