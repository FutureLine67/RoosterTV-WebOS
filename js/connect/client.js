// Connect v1 API client for the TV receiver.
// Only receiver-scoped calls are exposed. No media relay or arbitrary fetch.

import { CONNECT_PROTOCOL_VERSION } from "./constants.js";
import { createRequestId } from "./protocol.js";

export class ConnectApiError extends Error {
  constructor(code, message, options = {}) {
    super(message || "Connect request failed.");
    this.name = "ConnectApiError";
    this.code = code || "UNAVAILABLE";
    this.status = options.status || 0;
    this.retryable = options.retryable === true;
    this.retryAfterMs = Number.isFinite(options.retryAfterMs) ? options.retryAfterMs : null;
    this.operationId = options.operationId || null;
  }
}

export function createConnectClient(options = {}) {
  const transport = options.transport;
  const baseUrl = String(options.baseUrl || "").replace(/\/+$/, "");
  const storage = options.storage || null;
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const cryptoImpl = options.crypto;
  const platformInfo = {
    platform: options.platform || "webos",
    product: options.product || "connect",
    edition: options.edition || "connect",
    buildId: options.buildId || "webos-connect-1",
    name: options.name || "Rooster TV",
    capabilities: {
      actions: [
        "setPlaying", "seekTo", "goLive", "setAudioTrack", "setSubtitleTrack",
        "showInfo", "dismissInfo", "cancelNext", "stop"
      ],
      navigation: ["up", "down", "left", "right", "select", "back", "appHome"]
    }
  };
  let session = storage ? storage.getSession() : null;

  function getSession() {
    return session;
  }

  function setSession(next) {
    session = next;
    if (storage) {
      if (next) storage.saveSession(next);
      else storage.clearSession();
    }
  }

  async function call(options = {}) {
    const method = options.method || "POST";
    const headers = { Accept: "application/json" };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    let response;
    try {
      const requestPromise = transport.request({
        method,
        url: `${baseUrl}/${String(options.path || "").replace(/^\/+/, "")}`,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        timeoutMs: options.timeoutMs
      });
      if (typeof options.registerAbort === "function" && requestPromise && typeof requestPromise.abort === "function") {
        options.registerAbort(() => requestPromise.abort());
      }
      response = await requestPromise;
    } catch (error) {
      throw new ConnectApiError("UNAVAILABLE", "The Connect service could not be reached.", {
        status: 0, retryable: true, retryAfterMs: 2000
      });
    }
    let payload = null;
    if (response.text) {
      try { payload = JSON.parse(response.text); } catch (_) { payload = null; }
    }
    if (response.status < 200 || response.status >= 300 || !payload || payload.ok !== true) {
      const raw = payload && payload.error ? payload.error : {};
      const code = typeof raw.code === "string" ? raw.code : "UNAVAILABLE";
      throw new ConnectApiError(code, raw.message || "Connect request failed.", {
        status: response.status,
        retryable: raw.retryable === true,
        retryAfterMs: raw.retryAfterMs,
        operationId: raw.operationId || (payload && payload.requestId) || null
      });
    }
    return payload.result;
  }

  function receiverToken() {
    return session ? session.receiverToken : null;
  }

  async function openReceiver(overrides = {}) {
    const installation = storage
      ? storage.getOrCreateInstallation()
      : overrides.installation;
    const accountToken = overrides.accountToken !== undefined
      ? overrides.accountToken
      : (storage ? storage.getAccountToken() : null);
    const requestId = overrides.requestId || createRequestId("open", cryptoImpl);
    const body = {
      v: CONNECT_PROTOCOL_VERSION,
      requestId,
      installationId: installation.installationId,
      installationSecret: installation.installationSecret,
      buildId: platformInfo.buildId,
      platform: platformInfo.platform,
      product: platformInfo.product,
      edition: platformInfo.edition,
      name: overrides.name || platformInfo.name,
      capabilities: platformInfo.capabilities,
      foreground: overrides.foreground !== false
    };
    const result = await call({
      path: "receivers/open",
      body,
      token: accountToken || undefined,
      timeoutMs: overrides.timeoutMs || 15000
    });
    const next = {
      receiverId: result.receiverId,
      generation: result.generation,
      receiverToken: result.receiverToken,
      receiverTokenExpiresAtMs: result.receiverTokenExpiresAtMs || null,
      guestGate: result.guestGate === true,
      openedAtMs: now(),
      accountSignedIn: Boolean(accountToken)
    };
    setSession(next);
    return { ...result, guestGate: result.guestGate === true, requestId };
  }

  function requireSession() {
    if (!session) {
      throw new ConnectApiError("AUTH_REQUIRED", "The TV is not registered yet.", { status: 401 });
    }
    return session;
  }

  async function heartbeat(options = {}) {
    const current = requireSession();
    return call({
      path: "receivers/heartbeat",
      token: current.receiverToken,
      timeoutMs: options.timeoutMs || 10000,
      body: {
        v: CONNECT_PROTOCOL_VERSION,
        requestId: options.requestId || createRequestId("hb", cryptoImpl),
        receiverId: current.receiverId,
        generation: current.generation,
        foreground: options.foreground !== false
      }
    });
  }

  async function closeReceiver() {
    const current = requireSession();
    return call({
      path: "receivers/close",
      token: current.receiverToken,
      body: {
        v: CONNECT_PROTOCOL_VERSION,
        requestId: createRequestId("close", cryptoImpl),
        receiverId: current.receiverId,
        generation: current.generation
      }
    });
  }

  async function issueChallenge() {
    const current = requireSession();
    return call({
      path: "challenges",
      token: current.receiverToken,
      timeoutMs: 10000,
      body: {
        v: CONNECT_PROTOCOL_VERSION,
        requestId: createRequestId("ch", cryptoImpl),
        receiverId: current.receiverId,
        generation: current.generation
      }
    });
  }

  async function cancelChallenge() {
    const current = requireSession();
    return call({
      path: "challenges/cancel",
      token: current.receiverToken,
      timeoutMs: 10000,
      body: {
        v: CONNECT_PROTOCOL_VERSION,
        requestId: createRequestId("chc", cryptoImpl),
        receiverId: current.receiverId,
        generation: current.generation
      }
    });
  }

  async function inboxWait(options = {}) {
    const current = requireSession();
    const waitMs = options.waitMs === undefined ? 20000 : options.waitMs;
    const requestId = options.requestId || createRequestId("wait", cryptoImpl);
    return call({
      path: "inbox/wait",
      token: current.receiverToken,
      timeoutMs: waitMs + 20000,
      registerAbort: options.registerAbort,
      body: {
        v: CONNECT_PROTOCOL_VERSION,
        requestId,
        receiverId: current.receiverId,
        generation: current.generation,
        cursor: options.cursor || 0,
        waitMs
      }
    });
  }

  async function inboxAck(cursor, results) {
    const current = requireSession();
    return call({
      path: "inbox/ack",
      token: current.receiverToken,
      timeoutMs: 10000,
      body: {
        v: CONNECT_PROTOCOL_VERSION,
        requestId: createRequestId("ack", cryptoImpl),
        receiverId: current.receiverId,
        generation: current.generation,
        cursor,
        results: results || []
      }
    });
  }

  async function sendEvent(eventBody) {
    const current = requireSession();
    return call({
      path: "events",
      token: current.receiverToken,
      timeoutMs: 10000,
      body: {
        v: CONNECT_PROTOCOL_VERSION,
        requestId: eventBody.requestId || createRequestId("ev", cryptoImpl),
        receiverId: current.receiverId,
        generation: current.generation,
        sessionId: eventBody.sessionId,
        itemId: eventBody.itemId,
        eventSeq: eventBody.eventSeq,
        appliedCommandId: eventBody.appliedCommandId,
        state: eventBody.state,
        event: eventBody.event,
        observedAtMs: eventBody.observedAtMs,
        positionMs: eventBody.positionMs,
        durationMs: eventBody.durationMs,
        seekable: eventBody.seekable,
        trackRevision: eventBody.trackRevision,
        audioTrackId: eventBody.audioTrackId,
        subtitleTrackId: eventBody.subtitleTrackId,
        ...(eventBody.tracks ? { tracks: eventBody.tracks } : {}),
        ...(Number.isFinite(Number(eventBody.profileId)) && Number(eventBody.profileId) >= 1
          ? { profileId: Math.trunc(Number(eventBody.profileId)) } : {})
      }
    });
  }

  async function redeemMedia(sessionId, itemId, transferRef) {
    const current = requireSession();
    return call({
      path: "media/redeem",
      token: current.receiverToken,
      timeoutMs: 15000,
      body: {
        v: CONNECT_PROTOCOL_VERSION,
        requestId: createRequestId("redeem", cryptoImpl),
        receiverId: current.receiverId,
        generation: current.generation,
        sessionId,
        itemId,
        transferRef
      }
    });
  }

  async function refreshMedia(sessionId, itemId, mediaAccessId) {
    const current = requireSession();
    return call({
      path: "media/refresh",
      token: current.receiverToken,
      timeoutMs: 15000,
      body: {
        v: CONNECT_PROTOCOL_VERSION,
        requestId: createRequestId("refresh", cryptoImpl),
        receiverId: current.receiverId,
        generation: current.generation,
        sessionId,
        itemId,
        mediaAccessId
      }
    });
  }

  async function decide(pendingId, purpose, decision, occupancyRevision, promptNonce) {
    const current = requireSession();
    return call({
      path: "decisions",
      token: current.receiverToken,
      timeoutMs: 10000,
      body: {
        v: CONNECT_PROTOCOL_VERSION,
        requestId: createRequestId("dec", cryptoImpl),
        receiverId: current.receiverId,
        generation: current.generation,
        pendingId,
        purpose,
        decision,
        occupancyRevision,
        promptNonce
      }
    });
  }

  async function endSession(payload = {}) {
    const current = requireSession();
    const body = {
      v: CONNECT_PROTOCOL_VERSION,
      requestId: createRequestId("end", cryptoImpl),
      receiverId: current.receiverId,
      generation: current.generation,
      reason: payload.reason || "stopped"
    };
    if (payload.sessionId) body.sessionId = payload.sessionId;
    if (payload.itemId) body.itemId = payload.itemId;
    if (payload.final) body.final = payload.final;
    return call({ path: "sessions/end", token: current.receiverToken, timeoutMs: 10000, body });
  }

  async function advanceSession(payload) {
    const current = requireSession();
    return call({
      path: "sessions/advance",
      token: current.receiverToken,
      timeoutMs: 15000,
      body: {
        v: CONNECT_PROTOCOL_VERSION,
        requestId: createRequestId("adv", cryptoImpl),
        receiverId: current.receiverId,
        generation: current.generation,
        sessionId: payload.sessionId,
        itemId: payload.itemId,
        nextRef: payload.nextRef,
        successor: payload.successor,
        ...(payload.intentId ? { intentId: payload.intentId } : {}),
        localConsent: payload.localConsent === true
      }
    });
  }

  async function createAdvanceIntent(payload) {
    const current = requireSession();
    return call({ path: "sessions/advance-intent", token: current.receiverToken, timeoutMs: 5000,
      body: { v: CONNECT_PROTOCOL_VERSION, requestId: createRequestId("intent", cryptoImpl), receiverId: current.receiverId, generation: current.generation, ...payload } });
  }

  async function revokeAccess(scope, options = {}) {
    const current = requireSession();
    const body = {
      v: CONNECT_PROTOCOL_VERSION,
      requestId: createRequestId("rev", cryptoImpl),
      receiverId: current.receiverId,
      generation: current.generation,
      scope
    };
    if (options.targetControllerId) body.targetControllerId = options.targetControllerId;
    if (options.controllerId) body.controllerId = options.controllerId;
    return call({ path: "access/revoke", token: current.receiverToken, timeoutMs: 10000, body });
  }

  async function waitState(lastRevision = 0, options = {}) {
    const current = requireSession();
    const waitMs = options.waitMs === undefined ? 0 : options.waitMs;
    return call({
      path: "state/wait",
      token: current.receiverToken,
      timeoutMs: waitMs + 20000,
      registerAbort: options.registerAbort,
      body: {
        v: CONNECT_PROTOCOL_VERSION,
        requestId: createRequestId("state", cryptoImpl),
        receiverId: current.receiverId,
        lastRevision: lastRevision || 0,
        waitMs
      }
    });
  }

  return {
    getSession,
    setSession,
    openReceiver,
    heartbeat,
    closeReceiver,
    issueChallenge,
    cancelChallenge,
    inboxWait,
    inboxAck,
    sendEvent,
    redeemMedia,
    refreshMedia,
    decide,
    endSession,
    advanceSession,
    createAdvanceIntent,
    revokeAccess,
    waitState
  };
}
