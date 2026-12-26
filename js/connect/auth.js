// Isolated account sign-in and profile metadata client for the Connect
// receiver. Uses the same hosted auth endpoints as the full app, but has no
// imports outside js/connect so the Connect-only bundle stays standalone.
// Tokens are sent only in headers and are never logged or put in URLs.

import { secureRandomHex } from "./protocol.js";

const AUTH_TIMEOUT_MS = 15000;
const PROFILE_PULL_TIMEOUT_MS = 12000;

export class ConnectAuthError extends Error {
  constructor(code, message, options = {}) {
    super(message || "Sign-in failed.");
    this.name = "ConnectAuthError";
    this.code = code || "AUTH_REQUIRED";
    this.status = options.status || 0;
    this.retryable = options.retryable === true;
  }
}

function trimBase(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

export function resolveAuthConfig(win) {
  const env = (win && win.__NUVIO_ENV__) ||
    (typeof globalThis !== "undefined" && globalThis.__NUVIO_ENV__) || {};
  const baseUrl = trimBase(
    env.NUVIO_SUPABASE_URL ||
    (win && win.__NUVIO_SUPABASE_URL__) ||
    "https://api.roostertv.app"
  );
  const anonKey = String(
    env.NUVIO_SUPABASE_ANON_KEY ||
    (win && win.__NUVIO_SUPABASE_ANON_KEY__) ||
    (win && win.__NUVIO_CONNECT_SUPABASE_ANON_KEY__) ||
    ""
  ).trim();
  const redirectBaseUrl = String(
    env.DEVICE_LOGIN_WEB_BASE_URL ||
    env.TV_LOGIN_WEB_BASE_URL ||
    "https://roostertv.app/link"
  ).trim();
  return { baseUrl, anonKey, redirectBaseUrl };
}

function decodeJwtPayload(token, win) {
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 3) return null;
    let normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    while (normalized.length % 4) normalized += "=";
    const decode = (win && typeof win.atob === "function")
      ? win.atob.bind(win)
      : (typeof atob === "function" ? atob : null);
    if (!decode) return null;
    return JSON.parse(decode(normalized));
  } catch (_) {
    return null;
  }
}

export function jwtExpiresAtMs(token, win) {
  const payload = decodeJwtPayload(token, win);
  const exp = Number(payload && payload.exp);
  if (Number.isFinite(exp) && exp > 0) return exp * 1000;
  return null;
}

function isJwtExpired(token, win, leewayMs = 30000, nowMs = Date.now()) {
  const expMs = jwtExpiresAtMs(token, win);
  if (expMs === null) {
    // Opaque tokens cannot be inspected; treat them as usable until the
    // server rejects them.
    return false;
  }
  return expMs <= nowMs + leewayMs;
}

function sessionExpiresAtMs(payload, now) {
  const raw = payload && (payload.expires_at_millis ?? payload.expiresAtMillis ?? payload.expires_at);
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw > 10_000_000_000 ? raw : raw * 1000;
  }
  const expiresIn = Number(payload && payload.expires_in);
  if (Number.isFinite(expiresIn) && expiresIn > 0) return now + expiresIn * 1000;
  return null;
}

function extractTokens(payload) {
  if (!payload || typeof payload !== "object") return null;
  const source = payload.session && typeof payload.session === "object" ? payload.session : payload;
  const accessToken = source.access_token || source.accessToken || null;
  const refreshToken = source.refresh_token || source.refreshToken || null;
  if (!accessToken) return null;
  return { accessToken, refreshToken };
}

function parseBody(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch (_) { return null; }
}

function extractMessage(payload, fallback) {
  if (!payload || typeof payload !== "object") return fallback;
  const message = payload.msg || payload.message || payload.error_description || payload.error || payload.hint;
  return typeof message === "string" && message.trim() ? message.trim().slice(0, 200) : fallback;
}

function parseTimeMs(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value > 10_000_000_000 ? value : value * 1000;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

function mapProfileRows(rows, lockRows) {
  if (!Array.isArray(rows)) return [];
  const locks = {};
  if (Array.isArray(lockRows)) {
    for (const row of lockRows) {
      const index = Number(row && (row.profile_index ?? row.profileIndex ?? row.id));
      if (Number.isFinite(index) && index > 0) {
        locks[String(Math.trunc(index))] = Boolean(row.pin_enabled ?? row.pinEnabled);
      }
    }
  }
  const seen = new Set();
  const profiles = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const rawIndex = row.profile_index ?? row.profileIndex ?? row.id;
    const profileId = Math.trunc(Number(rawIndex));
    if (!Number.isFinite(profileId) || profileId < 1 || seen.has(profileId)) continue;
    seen.add(profileId);
    const rawName = typeof row.name === "string" ? row.name.trim() : "";
    const pinEnabled = Object.prototype.hasOwnProperty.call(locks, String(profileId))
      ? locks[String(profileId)]
      : Boolean(row.pin_enabled ?? row.pinEnabled);
    profiles.push({
      profileId,
      name: (rawName || `Profile ${profileId}`).slice(0, 64),
      pinEnabled
    });
  }
  profiles.sort((a, b) => a.profileId - b.profileId);
  return profiles.slice(0, 8);
}

export function createConnectAuth(options = {}) {
  const transport = options.transport;
  const win = options.win || null;
  const storage = options.storage || null;
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const cryptoImpl = options.crypto;
  const platform = options.platform || "webos";
  const deviceName = String(options.deviceName || "Rooster TV").slice(0, 64);
  const config = options.authConfig || resolveAuthConfig(win);

  let callerToken = null;
  let callerTokenExpiresAtMs = 0;
  let refreshInFlight = null;
  let profilePullInFlight = null;

  function assertConfig() {
    if (!config.baseUrl) {
      throw new ConnectAuthError("AUTH_REQUIRED", "Sign-in is not configured on this TV.");
    }
  }

  async function requestJson(path, init = {}) {
    assertConfig();
    const headers = { Accept: "application/json" };
    if (config.anonKey) headers.apikey = config.anonKey;
    if (init.headers) {
      for (const name of Object.keys(init.headers)) headers[name] = init.headers[name];
    }
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    let response;
    try {
      response = await transport.request({
        method: init.method || "POST",
        url: `${config.baseUrl}${path}`,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        timeoutMs: init.timeoutMs || AUTH_TIMEOUT_MS
      });
    } catch (_) {
      throw new ConnectAuthError("UNAVAILABLE", "The sign-in service could not be reached.", {
        retryable: true
      });
    }
    const payload = parseBody(response.text);
    if (response.status < 200 || response.status >= 300) {
      return {
        ok: false,
        status: response.status,
        payload,
        message: extractMessage(payload, response.text ? String(response.text).slice(0, 200) : "Request failed")
      };
    }
    return { ok: true, status: response.status, payload };
  }

  function getSession() {
    if (!storage || typeof storage.getAccountSession !== "function") return null;
    return storage.getAccountSession();
  }

  function persistSession(tokens, payload) {
    if (!tokens || !tokens.accessToken) return null;
    const claims = decodeJwtPayload(tokens.accessToken, win);
    const previous = getSession();
    const userId = String((claims && claims.sub) || (previous && previous.userId) || "");
    const label = String(
      (claims && (claims.email || claims.user_metadata && claims.user_metadata.name)) ||
      (previous && previous.label) || ""
    ).slice(0, 64);
    const expiresAtMs = sessionExpiresAtMs(payload, now()) ||
      jwtExpiresAtMs(tokens.accessToken, win) || null;
    const session = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken || (previous && previous.refreshToken) || null,
      expiresAtMs,
      userId,
      label
    };
    if (storage && typeof storage.saveAccountSession === "function") {
      storage.saveAccountSession(session);
    }
    if (storage && typeof storage.getActiveProfile === "function") {
      const active = storage.getActiveProfile();
      if (active && active.userId && userId && active.userId !== userId) {
        storage.clearActiveProfile();
      }
    }
    return session;
  }

  function clearLocalSession() {
    callerToken = null;
    callerTokenExpiresAtMs = 0;
    if (storage && typeof storage.setAccountToken === "function") {
      storage.setAccountToken(null);
    }
    if (storage && typeof storage.clearAccountSession === "function") {
      storage.clearAccountSession();
    }
  }

  async function refreshAccountSession() {
    if (refreshInFlight) return refreshInFlight;
    const current = getSession();
    if (!current || !current.refreshToken) {
      throw new ConnectAuthError("AUTH_REQUIRED", "Sign in on this TV to continue.");
    }
    refreshInFlight = (async () => {
      const result = await requestJson("/auth/v1/token?grant_type=refresh_token", {
        headers: { "Content-Type": "application/json" },
        body: { refresh_token: current.refreshToken }
      });
      if (!result.ok) {
        if ([400, 401, 403].includes(result.status)) {
          clearLocalSession();
          throw new ConnectAuthError("AUTH_REQUIRED", "Your session ended. Sign in again.");
        }
        throw new ConnectAuthError("UNAVAILABLE", "Could not refresh the sign-in. Trying again is safe.", {
          retryable: true
        });
      }
      const tokens = extractTokens(result.payload);
      if (!tokens) {
        throw new ConnectAuthError("UNAVAILABLE", "Could not refresh the sign-in.", { retryable: true });
      }
      return persistSession(tokens, result.payload);
    })();
    try {
      return await refreshInFlight;
    } finally {
      refreshInFlight = null;
    }
  }

  async function getAccessToken(options = {}) {
    const current = getSession();
    if (current) {
      const jwtExpired = current.accessToken
        ? isJwtExpired(current.accessToken, win, 30000, now())
        : true;
      const storedExpired = Number.isFinite(current.expiresAtMs) &&
        current.expiresAtMs <= now() + 30000;
      const valid = current.accessToken && !jwtExpired && !storedExpired;
      if (valid && options.forceRefresh !== true) return current.accessToken;
      if (current.refreshToken) {
        const refreshed = await refreshAccountSession();
        if (refreshed && refreshed.accessToken) return refreshed.accessToken;
      } else if (valid) {
        return current.accessToken;
      }
      clearLocalSession();
      throw new ConnectAuthError("AUTH_REQUIRED", "Sign in on this TV to continue.");
    }
    const legacy = storage && typeof storage.getAccountToken === "function"
      ? storage.getAccountToken() : null;
    if (legacy) return legacy;
    return null;
  }

  async function requiresAccountToken() {
    const token = await getAccessToken();
    if (!token) throw new ConnectAuthError("AUTH_REQUIRED", "Sign in on this TV to continue.");
    return token;
  }

  async function ensureCallerToken(forceNew = false) {
    assertConfig();
    if (!forceNew && callerToken && callerTokenExpiresAtMs > now() + 10000) {
      return callerToken;
    }
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.anonKey}`
    };
    const signup = await requestJson("/auth/v1/signup", {
      headers,
      body: { data: { tv_client: `connect-${platform}` } }
    });
    let tokens = signup.ok ? extractTokens(signup.payload) : null;
    let payload = signup.ok ? signup.payload : null;
    if (!tokens) {
      const anonymous = await requestJson("/auth/v1/token?grant_type=anonymous", {
        headers,
        body: {}
      });
      tokens = anonymous.ok ? extractTokens(anonymous.payload) : null;
      payload = anonymous.ok ? anonymous.payload : null;
    }
    if (!tokens || !tokens.accessToken) {
      throw new ConnectAuthError("AUTH_REQUIRED", "Could not start TV sign-in right now.");
    }
    callerToken = tokens.accessToken;
    callerTokenExpiresAtMs = sessionExpiresAtMs(payload, now()) ||
      jwtExpiresAtMs(callerToken, win) || now() + 300000;
    return callerToken;
  }

  async function callerRpc(functionName, params, options = {}) {
    let token = await ensureCallerToken(Boolean(options.forceNew));
    let result = await requestJson(`/rest/v1/rpc/${functionName}`, {
      headers: { Authorization: `Bearer ${token}` },
      body: params
    });
    if (result.status === 401 && !options.retried) {
      token = await ensureCallerToken(true);
      result = await requestJson(`/rest/v1/rpc/${functionName}`, {
        headers: { Authorization: `Bearer ${token}` },
        body: params
      });
    }
    return result;
  }

  function deviceNonce() {
    return `tv-${secureRandomHex(24, cryptoImpl)}`;
  }

  async function startDeviceLogin() {
    const nonce = deviceNonce();
    const redirect = config.redirectBaseUrl;
    if (!redirect) throw new ConnectAuthError("AUTH_REQUIRED", "Sign-in is not configured on this TV.");
    let result = await callerRpc("start_device_login_session", {
      p_device_nonce: nonce,
      p_redirect_base_url: redirect,
      p_device_type: "tv",
      p_device_name: deviceName
    });
    let legacy = false;
    if (!result.ok) {
      const missing = result.status === 404 ||
        /could not find the function|PGRST202/i.test(String(result.payload && result.payload.code) + " " + result.message);
      if (!missing) {
        throw new ConnectAuthError("AUTH_REQUIRED", result.message || "Could not start TV sign-in.");
      }
      legacy = true;
      result = await callerRpc("start_tv_login_session", {
        p_device_nonce: nonce,
        p_redirect_base_url: redirect,
        p_device_name: deviceName
      });
      if (!result.ok && /could not find the function.*p_device_name|could not find the function.*start_tv_login_session/i.test(result.message || "")) {
        result = await callerRpc("start_tv_login_session", {
          p_device_nonce: nonce,
          p_redirect_base_url: redirect
        });
      }
    }
    if (!result.ok) {
      throw new ConnectAuthError("AUTH_REQUIRED", result.message || "Could not start TV sign-in.");
    }
    const raw = Array.isArray(result.payload) ? result.payload[0] : result.payload;
    const row = raw && typeof raw === "object" ? raw : {};
    const code = String(row.device_code ?? row.deviceCode ?? row.code ?? "").trim();
    const userCode = String(row.user_code ?? row.userCode ?? "").trim();
    const verificationUri = String(row.verification_uri ?? row.verificationUri ?? "").trim();
    let loginUrl = String(
      row.verification_uri_complete ?? row.verificationUriComplete ??
      row.qr_content ?? row.web_url ?? ""
    ).trim();
    if (!loginUrl && verificationUri) {
      loginUrl = verificationUri;
    }
    if (!loginUrl) loginUrl = redirect;
    if (!code || !userCode) {
      throw new ConnectAuthError("AUTH_REQUIRED", "Could not start TV sign-in.");
    }
    const expiresAtMs = parseTimeMs(row.expires_at ?? row.expiresAt) || now() + 300000;
    const pollIntervalSeconds = Math.max(1, Number(row.poll_interval_seconds ?? row.pollIntervalSeconds ?? 3) || 3);
    return {
      deviceNonce: nonce,
      code,
      userCode,
      verificationUri,
      loginUrl,
      expiresAtMs,
      pollIntervalSeconds,
      legacy
    };
  }

  async function pollDeviceLogin(login) {
    if (!login || !login.code || !login.deviceNonce) {
      throw new ConnectAuthError("INVALID_REQUEST", "There is no sign-in request.");
    }
    const result = await callerRpc("poll_tv_login_session", {
      p_code: login.code,
      p_device_nonce: login.deviceNonce
    });
    if (!result.ok) {
      if (result.status === 404) {
        return { status: "pending", expiresAtMs: login.expiresAtMs, pollIntervalSeconds: login.pollIntervalSeconds };
      }
      throw new ConnectAuthError("UNAVAILABLE", "Could not check the sign-in.", { retryable: true });
    }
    const raw = Array.isArray(result.payload) ? result.payload[0] : result.payload;
    const row = raw && typeof raw === "object" ? raw : {};
    const status = String(row.status || row.state || "pending").trim().toLowerCase();
    const expiresAtMs = parseTimeMs(row.expires_at ?? row.expiresAt) || login.expiresAtMs;
    const pollInterval = Number(row.poll_interval_seconds ?? row.pollIntervalSeconds);
    return {
      status,
      expiresAtMs,
      pollIntervalSeconds: Number.isFinite(pollInterval) && pollInterval > 0
        ? pollInterval : login.pollIntervalSeconds
    };
  }

  async function exchangeDeviceLogin(login) {
    if (!login || !login.code || !login.deviceNonce) {
      throw new ConnectAuthError("INVALID_REQUEST", "There is no sign-in request.");
    }
    const token = await ensureCallerToken();
    let result = await requestJson("/functions/v1/tv-logins-exchange", {
      headers: { Authorization: `Bearer ${token}` },
      body: { code: login.code, device_nonce: login.deviceNonce }
    });
    if (result.status === 401) {
      const fresh = await ensureCallerToken(true);
      result = await requestJson("/functions/v1/tv-logins-exchange", {
        headers: { Authorization: `Bearer ${fresh}` },
        body: { code: login.code, device_nonce: login.deviceNonce }
      });
    }
    if (!result.ok) {
      throw new ConnectAuthError("AUTH_REQUIRED", "Sign-in was not completed. Make a new code and try again.");
    }
    const tokens = extractTokens(result.payload);
    if (!tokens || !tokens.accessToken || !tokens.refreshToken) {
      throw new ConnectAuthError("AUTH_REQUIRED", "Sign-in did not return a session. Try again.");
    }
    const session = persistSession(tokens, result.payload);
    // Caller token is no longer needed once the account session exists.
    callerToken = null;
    callerTokenExpiresAtMs = 0;
    return session;
  }

  async function authRpc(functionName, params, options = {}) {
    let token = await requiresAccountToken();
    let result = await requestJson(`/rest/v1/rpc/${functionName}`, {
      headers: { Authorization: `Bearer ${token}` },
      body: params,
      timeoutMs: options.timeoutMs || PROFILE_PULL_TIMEOUT_MS
    });
    if (result.status === 401 && !options.retried) {
      token = await requiresAccountToken({ forceRefresh: true });
      result = await requestJson(`/rest/v1/rpc/${functionName}`, {
        headers: { Authorization: `Bearer ${token}` },
        body: params,
        timeoutMs: options.timeoutMs || PROFILE_PULL_TIMEOUT_MS
      });
    }
    return { result, token };
  }

  async function fetchAccountProfiles(options = {}) {
    if (!getSession()) {
      const legacy = storage && typeof storage.getAccountToken === "function"
        ? storage.getAccountToken() : null;
      if (!legacy) throw new ConnectAuthError("AUTH_REQUIRED", "Sign in on this TV to continue.");
    }
    if (profilePullInFlight) return profilePullInFlight;
    profilePullInFlight = (async () => {
      const profilesRpc = await authRpc("sync_pull_profiles", {});
      let rows = null;
      if (profilesRpc.result.ok) {
        rows = Array.isArray(profilesRpc.result.payload) ? profilesRpc.result.payload : null;
      } else {
        const token = await requiresAccountToken();
        const claims = decodeJwtPayload(token, win);
        const ownerId = String((claims && claims.sub) || "");
        if (!ownerId) {
          throw new ConnectAuthError("AUTH_REQUIRED", "Sign in on this TV to load profiles.");
        }
        const select = await requestJson(
          `/rest/v1/profiles?user_id=eq.${encodeURIComponent(ownerId)}&select=*&order=profile_index.asc`,
          {
            method: "GET",
            headers: { Authorization: `Bearer ${token}` },
            timeoutMs: PROFILE_PULL_TIMEOUT_MS
          }
        );
        if (select.ok && Array.isArray(select.payload)) rows = select.payload;
      }
      if (!rows) {
        throw new ConnectAuthError("UNAVAILABLE", "Could not load profiles. Try again.", { retryable: true });
      }
      let lockRows = [];
      try {
        const locks = await authRpc("sync_pull_profile_locks", {});
        if (locks.result.ok && Array.isArray(locks.result.payload)) lockRows = locks.result.payload;
      } catch (_) {
        lockRows = [];
      }
      const profiles = mapProfileRows(rows, lockRows);
      if (storage && typeof storage.saveAccountProfiles === "function") {
        storage.saveAccountProfiles(profiles);
      }
      return profiles;
    })();
    try {
      return await profilePullInFlight;
    } finally {
      profilePullInFlight = null;
    }
  }

  async function verifyProfilePin(profileId, pin) {
    const normalizedProfileId = Math.trunc(Number(profileId));
    const normalizedPin = String(pin ?? "").trim();
    if (!Number.isFinite(normalizedProfileId) || normalizedProfileId < 1 ||
        !/^[0-9]{1,12}$/.test(normalizedPin)) {
      return { unlocked: false, retryAfterSeconds: 0 };
    }
    try {
      const { result } = await authRpc("verify_profile_pin", {
        p_profile_id: normalizedProfileId,
        p_pin: normalizedPin
      });
      if (!result.ok) {
        if (result.status === 429) {
          const retry = Number(result.payload && (result.payload.retry_after_seconds ?? result.payload.retryAfterSeconds)) || 0;
          return { unlocked: false, retryAfterSeconds: Math.max(0, retry) };
        }
        return { unlocked: false, unavailable: true };
      }
      const raw = Array.isArray(result.payload) ? result.payload[0] : result.payload;
      const row = raw && typeof raw === "object" ? raw : {};
      return {
        unlocked: row.unlocked === true,
        retryAfterSeconds: Math.max(0, Number(row.retry_after_seconds ?? row.retryAfterSeconds ?? 0) || 0)
      };
    } catch (_) {
      return { unlocked: false, unavailable: true };
    }
  }

  async function signOut() {
    const current = getSession();
    if (current && current.accessToken) {
      try {
        // scope=local ends only this TV session. The default global scope
        // would sign the same account out on every phone and TV.
        await requestJson("/auth/v1/logout?scope=local", {
          headers: { Authorization: `Bearer ${current.accessToken}` },
          body: {}
        });
      } catch (_) {
        // Local sign-out must still complete when the network is unavailable.
      }
    }
    clearLocalSession();
    return { signedOut: true };
  }

  function getAccountSummary() {
    const session = getSession();
    const profiles = storage && typeof storage.getAccountProfiles === "function"
      ? storage.getAccountProfiles() : [];
    const active = storage && typeof storage.getActiveProfile === "function"
      ? storage.getActiveProfile() : null;
    return {
      signedIn: Boolean(session && (session.accessToken || session.refreshToken)),
      label: session && session.label ? session.label : "",
      userId: session && session.userId ? session.userId : "",
      profiles,
      activeProfileId: active && active.profileId ? active.profileId : null
    };
  }

  return {
    getSession,
    getAccountSummary,
    getAccessToken,
    isSignedIn: () => Boolean(getSession()),
    startDeviceLogin,
    pollDeviceLogin,
    exchangeDeviceLogin,
    fetchAccountProfiles,
    verifyProfilePin,
    refreshAccountSession,
    signOut,
    clearLocalSession,
    config
  };
}
