// The site password. It is kept in this browser's localStorage after the first correct
// entry, so a device unlocks once. Every request to the Worker carries it
// automatically (see installWorkerAuth), and a 401 from the Worker locks the site again.
import { WORKER_URL } from "@/src/config";

const STORAGE_KEY = "myjournal_site_password";
const listeners = new Set();

export function getPassword() {
  try { return localStorage.getItem(STORAGE_KEY) || ""; } catch { return ""; }
}

export function setPassword(value) {
  try {
    if (value) localStorage.setItem(STORAGE_KEY, value);
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* storage unavailable */ }
  listeners.forEach((listener) => listener());
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const bearer = (password) => "Bearer " + encodeURIComponent(password);

// Resolves "ok", "wrong", "blocked" (too many attempts) or "offline".
export async function checkPassword(candidate) {
  try {
    const response = await fetch(WORKER_URL + "session", {
      cache: "no-store",
      headers: { Authorization: bearer(candidate) },
    });
    if (response.ok) return "ok";
    return response.status === 429 ? "blocked" : "wrong";
  } catch {
    return "offline";
  }
}

// Wraps window.fetch once: requests to the Worker get the stored password, and a 401
// on one of those requests clears it so the lock screen comes back.
export function installWorkerAuth() {
  const original = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!target.startsWith(WORKER_URL)) return original(input, init);

    const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
    const password = getPassword();
    const injected = !headers.has("Authorization") && !!password;
    if (injected) headers.set("Authorization", bearer(password));

    const response = await original(input, { ...init, headers });
    if (response.status === 401 && injected) setPassword("");
    return response;
  };
}
