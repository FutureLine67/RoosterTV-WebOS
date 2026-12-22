// Bounded receiver storage for webOS / Tizen.
// Stores only an opaque installation proof, receiver session tokens and a
// neutral guest-gate flag. Never stores media URLs, headers, PINs or titles.

import { secureRandomHex } from "./protocol.js";

const INSTALLATION_KEY = "nuvio.connect.installation.v1";
const SESSION_KEY = "nuvio.connect.session.v1";
const GUEST_GATE_KEY = "nuvio.connect.guestGate.v1";
const ACCOUNT_TOKEN_KEY = "nuvio.connect.account.v1";
const ACCOUNT_SESSION_KEY = "nuvio.connect.accountSession.v1";
const ACCOUNT_PROFILES_KEY = "nuvio.connect.accountProfiles.v1";
const ACTIVE_PROFILE_KEY = "nuvio.connect.activeProfile.v1";

export function createMemoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    }
  };
}

function readJson(store, key) {
  try {
    const raw = store.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function writeJson(store, key, value) {
  try {
    if (value === null || value === undefined) store.removeItem(key);
    else store.setItem(key, JSON.stringify(value));
  } catch (_) {
    // Storage can be full or disabled; callers keep an in-memory fallback.
  }
}

export function createConnectStorage(win, options = {}) {
  const cryptoImpl = options.crypto;
  let backing = null;
  try {
    backing = win && win.localStorage ? win.localStorage : null;
  } catch (_) {
    backing = null;
  }
  if (!backing) backing = createMemoryStorage();
  const store = backing;
  let memoryInstallation = null;

  function getOrCreateInstallation() {
    const stored = readJson(store, INSTALLATION_KEY);
    if (stored && typeof stored.installationId === "string" &&
        typeof stored.installationSecret === "string" &&
        stored.installationId.length >= 16 && stored.installationSecret.length >= 32) {
      return { installationId: stored.installationId, installationSecret: stored.installationSecret };
    }
    const installation = {
      installationId: `install-${secureRandomHex(24, cryptoImpl)}`,
      installationSecret: `secret-${secureRandomHex(32, cryptoImpl)}`
    };
    writeJson(store, INSTALLATION_KEY, installation);
    memoryInstallation = installation;
    return { ...installation };
  }

  function getSession() {
    const session = readJson(store, SESSION_KEY);
    if (!session || typeof session.receiverId !== "string" ||
        typeof session.receiverToken !== "string" || typeof session.generation !== "string") {
      return null;
    }
    if (Number.isFinite(session.receiverTokenExpiresAtMs) && session.receiverTokenExpiresAtMs <= Date.now()) {
      return null;
    }
    return session;
  }

  function saveSession(session) {
    writeJson(store, SESSION_KEY, session);
  }

  function clearSession() {
    writeJson(store, SESSION_KEY, null);
  }

  function getGuestGate() {
    return store.getItem(GUEST_GATE_KEY) === "1";
  }

  function setGuestGate(active) {
    try {
      if (active) store.setItem(GUEST_GATE_KEY, "1");
      else store.removeItem(GUEST_GATE_KEY);
    } catch (_) {}
  }

  function getAccountToken() {
    const session = getAccountSession();
    if (session && session.accessToken) return session.accessToken;
    const raw = store.getItem(ACCOUNT_TOKEN_KEY);
    if (raw) return raw;
    const envToken = win && typeof win.__NUVIO_CONNECT_ACCOUNT_TOKEN__ === "string"
      ? win.__NUVIO_CONNECT_ACCOUNT_TOKEN__ : "";
    return envToken || null;
  }

  function setAccountToken(token) {
    if (token) store.setItem(ACCOUNT_TOKEN_KEY, String(token));
    else store.removeItem(ACCOUNT_TOKEN_KEY);
  }

  // Account session for TV sign-in. Tokens live only in this receiver store,
  // never in URLs, logs, UI state snapshots or titles.
  function getAccountSession() {
    const session = readJson(store, ACCOUNT_SESSION_KEY);
    if (!session || typeof session !== "object") return null;
    if (typeof session.accessToken !== "string" && typeof session.refreshToken !== "string") return null;
    return { ...session };
  }

  function saveAccountSession(session) {
    if (!session || typeof session !== "object") {
      writeJson(store, ACCOUNT_SESSION_KEY, null);
      return;
    }
    writeJson(store, ACCOUNT_SESSION_KEY, {
      accessToken: typeof session.accessToken === "string" ? session.accessToken : null,
      refreshToken: typeof session.refreshToken === "string" ? session.refreshToken : null,
      expiresAtMs: Number.isFinite(session.expiresAtMs) ? session.expiresAtMs : null,
      userId: typeof session.userId === "string" ? session.userId : "",
      label: typeof session.label === "string" ? session.label.slice(0, 64) : ""
    });
  }

  function clearAccountSession() {
    writeJson(store, ACCOUNT_SESSION_KEY, null);
    writeJson(store, ACCOUNT_PROFILES_KEY, null);
    writeJson(store, ACTIVE_PROFILE_KEY, null);
  }

  function getAccountProfiles() {
    const profiles = readJson(store, ACCOUNT_PROFILES_KEY);
    if (!Array.isArray(profiles)) return [];
    return profiles
      .filter((profile) => profile && Number.isFinite(Number(profile.profileId)))
      .map((profile) => ({
        profileId: Math.trunc(Number(profile.profileId)),
        name: String(profile.name || "Profile").slice(0, 64),
        pinEnabled: profile.pinEnabled === true
      }))
      .slice(0, 8);
  }

  function saveAccountProfiles(profiles) {
    if (!Array.isArray(profiles)) {
      writeJson(store, ACCOUNT_PROFILES_KEY, null);
      return;
    }
    writeJson(store, ACCOUNT_PROFILES_KEY, profiles.map((profile) => ({
      profileId: Math.trunc(Number(profile.profileId)),
      name: String(profile.name || "Profile").slice(0, 64),
      pinEnabled: profile.pinEnabled === true
    })));
  }

  function getActiveProfile() {
    const profile = readJson(store, ACTIVE_PROFILE_KEY);
    if (!profile || !Number.isFinite(Number(profile.profileId))) return null;
    return {
      profileId: Math.trunc(Number(profile.profileId)),
      name: String(profile.name || "").slice(0, 64),
      userId: String(profile.userId || "")
    };
  }

  function saveActiveProfile(profile) {
    if (!profile || !Number.isFinite(Number(profile.profileId))) {
      writeJson(store, ACTIVE_PROFILE_KEY, null);
      return;
    }
    writeJson(store, ACTIVE_PROFILE_KEY, {
      profileId: Math.trunc(Number(profile.profileId)),
      name: String(profile.name || "").slice(0, 64),
      userId: String(profile.userId || "")
    });
  }

  function clearActiveProfile() {
    writeJson(store, ACTIVE_PROFILE_KEY, null);
  }

  return {
    getOrCreateInstallation,
    getSession,
    saveSession,
    clearSession,
    getGuestGate,
    setGuestGate,
    getAccountToken,
    setAccountToken,
    getAccountSession,
    saveAccountSession,
    clearAccountSession,
    getAccountProfiles,
    saveAccountProfiles,
    getActiveProfile,
    saveActiveProfile,
    clearActiveProfile,
    getUnusedInstallationFallback: () => memoryInstallation
  };
}
