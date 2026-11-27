// safecircle-react/src/api/axios.js
// Phase 3: Added 401 response interceptor — when a JWT expires mid-session,
// the user is automatically logged out and redirected to /login instead of
// getting silent failures or a blank screen.

import axios from "axios";
import { store } from "../redux/store";
import { logout } from "../redux/slices/authSlice";

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL
    ? `${import.meta.env.VITE_API_URL}/api`
    : "/api",
});

// Attach JWT token to every request
api.interceptors.request.use((config) => {
  const token = store.getState().auth.token;
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Auto-logout on expired/invalid token
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      const currentToken = store.getState().auth.token;
      if (currentToken) {
        store.dispatch(logout());
        // Small delay so Redux state clears before the redirect
        setTimeout(() => {
          window.location.href = "/login";
        }, 100);
      }
    }
    return Promise.reject(error);
  }
);

export default api;
