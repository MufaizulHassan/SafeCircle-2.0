import { apiFetch } from "../api/fetch";
import { store } from "../redux/store";

export const accountId = (user) => user?._id || user?.id;

export function evidenceRequest(ownerId) {
  return async (path, options = {}) => {
    const { user, token } = store.getState().auth;
    if (accountId(user) !== ownerId || !token) throw new Error("Sign in to the recording account to sync evidence.");
    const response = await apiFetch(path, {
      ...options,
      signal: options.signal || AbortSignal.timeout(120_000),
      headers: { ...options.headers, Authorization: `Bearer ${token}` },
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(result.message || `Evidence request failed (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return result;
  };
}
