// Pure Connect receiver helpers: identifiers, retry policy, descriptor checks,
// command ordering and the single progress writer policy.

import {
  CONNECT_ALL_ACTIONS,
  CONNECT_FORBIDDEN_HEADERS,
  CONNECT_MEDIA_KINDS,
  CONNECT_RETRY_DELAYS_MS,
  CONNECT_ROUTINE_SYNC_MS
} from "./constants.js";

export function secureRandomHex(length, cryptoImpl) {
  const count = Math.max(1, Math.ceil(length / 2));
  const bytes = new Uint8Array(count);
  const source =
    cryptoImpl ||
    (typeof globalThis !== "undefined" && globalThis.crypto) ||
    null;
  if (source && typeof source.getRandomValues === "function") {
    source.getRandomValues(bytes);
  } else {
    // Last-resort fallback for very old TV engines without Web Crypto. The
    // fallback is never used when getRandomValues exists.
    for (let i = 0; i < count; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = "";
  for (let i = 0; i < count; i += 1) {
    out += (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16);
  }
  return out.slice(0, length);
}

let fallbackCounter = 0;

export function createLanIdentifier() {
  const source = globalThis.crypto;
  if (!source || typeof source.getRandomValues !== "function") {
    throw new Error("Secure local identifiers are unavailable");
  }
  return secureRandomHex(32, source);
}

export function createId(prefix, length = 16, cryptoImpl) {
  const safePrefix = String(prefix || "id").replace(/[^A-Za-z0-9_.:-]/g, "") || "id";
  fallbackCounter += 1;
  const stamp = Date.now().toString(36);
  const random = secureRandomHex(length, cryptoImpl);
  return `${safePrefix}-${stamp}${fallbackCounter.toString(36)}-${random}`.slice(0, 96);
}

export function createRequestId(prefix = "rq", cryptoImpl) {
  return createId(prefix, 16, cryptoImpl);
}

export function createCommandId(prefix = "cmd", cryptoImpl) {
  return createId(prefix, 16, cryptoImpl);
}

export function groupPairCode(code) {
  const digits = String(code == null ? "" : code).replace(/\D/g, "").slice(0, 8);
  return digits.length > 4 ? [digits.slice(0, 4), digits.slice(4)] : [digits];
}

export function normalizePairCode(input) {
  return String(input == null ? "" : input).replace(/\D/g, "").slice(0, 8);
}

export function backoffDelayMs(attempt, options = {}) {
  const random = typeof options.random === "function" ? options.random : Math.random;
  const delays = options.delays || CONNECT_RETRY_DELAYS_MS;
  const index = Math.max(0, Math.min(Number(attempt) || 0, delays.length - 1));
  const base = delays[index];
  const jitter = 0.8 + random() * 0.4;
  let delay = Math.round(base * jitter);
  const retryAfterMs = Number(options.retryAfterMs);
  if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    delay = Math.max(delay, Math.min(60000, Math.ceil(retryAfterMs)));
  }
  return delay;
}

export function validateConnectDescriptor(descriptor, options = {}) {
  const guest = options.guest === true;
  if (!descriptor || typeof descriptor !== "object" || Array.isArray(descriptor)) {
    return { ok: false, reason: "Descriptor is missing." };
  }
  const kind = String(descriptor.kind || "").toLowerCase();
  if (!CONNECT_MEDIA_KINDS.includes(kind)) {
    return { ok: false, reason: "Unsupported media kind." };
  }
  const url = String(descriptor.url || "");
  if (!/^https:\/\//i.test(url)) {
    return { ok: false, reason: "Media must use HTTPS." };
  }
  // Reject embedded credentials (https://user:pass@host/path).
  let parsed;
  try {
    parsed = new URL(url);
  } catch (_) {
    return { ok: false, reason: "Media URL is not valid." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "Media URL contains credentials." };
  }
  const headers = descriptor.headers;
  if (headers !== undefined && headers !== null) {
    if (typeof headers !== "object" || Array.isArray(headers)) {
      return { ok: false, reason: "Media headers are not valid." };
    }
    for (const name of Object.keys(headers)) {
      const lower = String(name).toLowerCase();
      const value = String(headers[name] == null ? "" : headers[name]);
      if (!/^[a-z0-9-]+$/i.test(lower) || /[\r\n]/.test(value)) {
        return { ok: false, reason: "Media header is not safe." };
      }
      if (guest && CONNECT_FORBIDDEN_HEADERS.includes(lower)) {
        return { ok: false, reason: "Guest media must not carry credential headers." };
      }
    }
  }
  const expiresAtMs = Number(descriptor.expiresAtMs);
  if (Number.isFinite(expiresAtMs) && expiresAtMs > 0) {
    const now = Number(options.nowMs);
    if (Number.isFinite(now) && expiresAtMs <= now) {
      return { ok: false, reason: "Media descriptor expired." };
    }
  }
  return { ok: true, kind, url, headers: headers || null };
}

// Orders commands by generation and sequence, remembers receipts for
// commandId deduplication, and never skips a sequence gap silently.
export function createCommandLedger(options = {}) {
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const maxReceipts = options.maxReceipts || 64;
  let lastSeq = 0;
  let receipts = [];
  let byCommandId = new Map();
  let bySeq = new Map();

  function reset() {
    lastSeq = 0;
    receipts = [];
    byCommandId = new Map();
    bySeq = new Map();
  }

  function remember(command, receipt) {
    const stored = {
      commandId: command.commandId,
      seq: command.seq,
      action: command.action,
      receipt
    };
    byCommandId.set(command.commandId, stored);
    bySeq.set(command.seq, command.commandId);
    receipts.push(stored);
    while (receipts.length > maxReceipts) {
      const old = receipts.shift();
      if (old && byCommandId.get(old.commandId) === old) byCommandId.delete(old.commandId);
    }
    return receipt;
  }

  function evaluate(command, context = {}) {
    if (!command || typeof command !== "object") {
      return { action: "reject", receipt: failedReceipt("INVALID_REQUEST", "Invalid command.") };
    }
    const isSystemOpen = command.action === "openItem";
    if (!CONNECT_ALL_ACTIONS.includes(command.action) && !isSystemOpen) {
      return { action: "reject", receipt: rejectedReceipt("NOT_ALLOWED", "Unsupported action.") };
    }
    if (context.guestGate === true && context.memberSession === true) {
      // A guest handoff at the guest gate arrives as a guest-owned openItem.
      // The service already authorized it; opening it is what starts the guest
      // session, so it must pass the gate that blocks member playback.
      const guestOpen = isSystemOpen && command.args && command.args.ownerKind === "guest";
      if (!guestOpen) {
        return { action: "reject", receipt: rejectedReceipt("NOT_ALLOWED", "Choose a profile on the TV first.") };
      }
    }
    const seq = Number(command.seq);
    if (!Number.isSafeInteger(seq) || seq < 1) {
      return { action: "reject", receipt: failedReceipt("INVALID_REQUEST", "Invalid command sequence.") };
    }
    const existing = byCommandId.get(command.commandId);
    if (existing) {
      if (existing.seq !== seq || existing.action !== command.action) {
        return { action: "conflict", receipt: failedReceipt("ID_CONFLICT", "Command ID was reused.") };
      }
      return { action: "duplicate", receipt: existing.receipt, seq };
    }
    if (bySeq.has(seq)) {
      return { action: "conflict", receipt: failedReceipt("ID_CONFLICT", "Command sequence was reused.") };
    }
    if (seq > lastSeq + 1) {
      return { action: "gap", seq };
    }
    if (seq <= lastSeq) {
      // Older sequence without a known command ID: acknowledge as skipped,
      // never re-run it against a newer item.
      return { action: "expired", receipt: skippedReceipt("STALE_STATE", "Command sequence is stale."), seq };
    }
    const nowMs = typeof context.nowMs === "number" ? context.nowMs : now();
    if (Number.isFinite(command.expiresAtMs) && command.expiresAtMs <= nowMs) {
      return {
        action: "expired",
        receipt: skippedReceipt("EXPIRED", "The action expired before the TV received it."),
        seq
      };
    }
    const session = context.session || null;
    const needsItem = !isNavigation(command.action) && !isSystemOpen;
    const expectedSession = command.expectedSessionId || null;
    const expectedItem = command.expectedItemId || null;
    if (!isSystemOpen && (needsItem || expectedSession)) {
      if (!session || (expectedSession && session.sessionId !== expectedSession) ||
          (expectedItem && session.itemId !== expectedItem)) {
        return {
          action: "reject",
          receipt: rejectedReceipt("STALE_STATE", "The TV is on another item."),
          seq
        };
      }
    }
    if (isNavigation(command.action) && context.guest === true) {
      return {
        action: "reject",
        receipt: rejectedReceipt("NOT_ALLOWED", "A visitor can use playback controls only."),
        seq
      };
    }
    return { action: "execute", seq };
  }

  function complete(command, receipt) {
    lastSeq = Math.max(lastSeq, Number(command.seq) || 0);
    return remember(command, receipt || failedReceipt("UNAVAILABLE", "No result."));
  }

  function recordSkipped(command, receipt) {
    lastSeq = Math.max(lastSeq, Number(command.seq) || 0);
    return remember(command, receipt || skippedReceipt("EXPIRED", "Skipped."));
  }

  function getReceipt(commandId) {
    const entry = byCommandId.get(commandId);
    return entry ? entry.receipt : null;
  }

  function getLastSeq() {
    return lastSeq;
  }

  return { reset, evaluate, complete, recordSkipped, getReceipt, getLastSeq };
}

export function isNavigation(action) {
  return ["up", "down", "left", "right", "select", "back", "appHome"].includes(action);
}

export function appliedReceipt(result) {
  return { status: "applied", result: result == null ? null : result };
}

export function rejectedReceipt(code, message) {
  return { status: "rejected", error: { code, message: message || "The TV rejected the action." } };
}

export function failedReceipt(code, message) {
  return { status: "failed", error: { code: code || "UNAVAILABLE", message: message || "The TV could not do that." } };
}

export function skippedReceipt(code, message) {
  return { status: "skipped", error: { code: code || "EXPIRED", message: message || "The action was skipped." } };
}

// Single writer policy for watch history on the receiver. No history is emitted
// before first-frame confirmation, and routine samples are coalesced.
export function createProgressPolicy(options = {}) {
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const routineIntervalMs = options.routineIntervalMs || CONNECT_ROUTINE_SYNC_MS;
  let confirmed = false;
  let finished = false;
  let eventSeq = 0;
  let lastSyncAtMs = 0;
  let lastPositionMs = null;
  let lastState = null;

  function reset() {
    confirmed = false;
    finished = false;
    eventSeq = 0;
    lastSyncAtMs = 0;
    lastPositionMs = null;
    lastState = null;
  }

  function buildPayload(sample, event, kind) {
    eventSeq += 1;
    lastSyncAtMs = typeof sample.observedAtMs === "number" ? sample.observedAtMs : now();
    lastPositionMs = sample.positionMs;
    lastState = sample.state || null;
    const payload = {
      eventSeq,
      event,
      kind,
      state: sample.state || "playing",
      observedAtMs: typeof sample.observedAtMs === "number" ? sample.observedAtMs : now(),
      positionMs: Math.max(0, Number(sample.positionMs) || 0)
    };
    if (sample.durationMs !== undefined && sample.durationMs !== null) payload.durationMs = sample.durationMs;
    if (sample.seekable !== undefined) payload.seekable = sample.seekable === true;
    if (sample.trackRevision !== undefined) payload.trackRevision = sample.trackRevision;
    if (sample.audioTrackId !== undefined) payload.audioTrackId = sample.audioTrackId;
    if (sample.subtitleTrackId !== undefined) payload.subtitleTrackId = sample.subtitleTrackId;
    if (sample.appliedCommandId) payload.appliedCommandId = sample.appliedCommandId;
    if (sample.tracks && typeof sample.tracks === "object") {
      const mapList = (list) => (Array.isArray(list) ? list : []).slice(0, 32).map((track) => {
        const entry = { id: String(track.id || "").slice(0, 128) };
        if (track.label) entry.label = String(track.label).slice(0, 64);
        if (track.language) entry.language = String(track.language).slice(0, 64);
        if (track.selected !== undefined || track.active !== undefined) {
          entry.selected = Boolean(track.selected ?? track.active);
        }
        return entry;
      }).filter((track) => track.id);
      payload.tracks = {
        audio: mapList(sample.tracks.audio),
        subtitles: mapList(sample.tracks.subtitles)
      };
    }
    return payload;
  }

  // Returns a payload when the sample must be sent, or null when suppressed.
  function observe(sample) {
    if (!sample || finished) return null;
    if (!confirmed) {
      if (sample.event === "firstFrame" || (sample.state === "playing" && sample.confirmed === true)) {
        confirmed = true;
        return buildPayload(sample, "firstFrame", "start");
      }
      return null;
    }
    if (sample.event === "paused" || sample.state === "paused") {
      return buildPayload(sample, "paused", "boundary");
    }
    if (sample.event === "seekSettled") return buildPayload(sample, "seekSettled", "boundary");
    if (sample.event === "trackChanged") return buildPayload(sample, "trackChanged", "boundary");
    if (sample.event === "nextOffered" || sample.event === "nextDismissed") {
      return buildPayload(sample, sample.event, "boundary");
    }
    if (sample.event === "advance") return buildPayload(sample, "advance", "boundary");
    if (sample.event === "ended" || sample.state === "ended") {
      return buildPayload(sample, "ended", "final");
    }
    if (sample.event === "error") return buildPayload(sample, "error", "boundary");
    if (sample.event === "playing" || sample.state === "playing") {
      const observed = typeof sample.observedAtMs === "number" ? sample.observedAtMs : now();
      if (lastSyncAtMs === 0 || observed - lastSyncAtMs >= routineIntervalMs) {
        return buildPayload(sample, "playing", "routine");
      }
      return null;
    }
    return null;
  }

  function checkpoint(sample) {
    if (!confirmed || finished) return null;
    return buildPayload({ ...sample, state: sample.state || lastState || "playing" }, "playing", "checkpoint");
  }

  function finalize(sample) {
    if (!confirmed || finished) return null;
    finished = true;
    return buildPayload(
      { ...sample, state: sample.state || lastState || "ended" },
      "stopped",
      "final"
    );
  }

  function isConfirmed() {
    return confirmed;
  }

  return { reset, observe, checkpoint, finalize, isConfirmed };
}

export function formatTimeMs(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (n) => (n < 10 ? `0${n}` : `${n}`);
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}
