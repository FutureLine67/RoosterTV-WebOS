// Connect receiver orchestration for lightweight TV builds.
// Owns the single long poll, pairing code, local-only approvals, guest gate,
// command ordering, one-item media boundary and the single watch writer.

import {
  CONNECT_LONG_POLL_MS,
  CONNECT_HEARTBEAT_INTERVAL_MS,
  CONNECT_UP_NEXT_PROMPT_MS,
  CONNECT_PRODUCT_FULL
} from "./constants.js";
import {
  backoffDelayMs,
  createCommandLedger,
  createProgressPolicy,
  createRequestId,
  appliedReceipt,
  rejectedReceipt,
  failedReceipt,
  skippedReceipt,
  validateConnectDescriptor
} from "./protocol.js";
import { resolveExactTvItem } from "./media.js";

// sessions/end accepts only these states for the final playback sample.
const CONNECT_FINAL_STATES = new Set(["playing", "paused", "buffering", "ended", "recovering"]);

export function createConnectReceiver(options = {}) {
  const client = options.client;
  const storage = options.storage;
  const media = options.media;
  const auth = options.auth || null;
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const random = typeof options.random === "function" ? options.random : Math.random;
  const cryptoImpl = options.crypto;
  const win = options.win || null;
  const timers = options.timers || win || globalThis;
  const sleep = typeof options.sleep === "function" ? options.sleep : (ms) => new Promise((resolve) => timers.setTimeout(resolve, ms));
  const onChange = typeof options.onChange === "function" ? options.onChange : () => {};
  const onTick = typeof options.onTick === "function" ? options.onTick : () => {};
  const onNavigate = typeof options.onNavigate === "function" ? options.onNavigate : () => false;
  const onNeedFullApp = typeof options.onNeedFullApp === "function" ? options.onNeedFullApp : () => false;
  const autoAdvanceNext = options.autoAdvanceNext !== false;
  const tvName = options.tvName || "Rooster TV";
  const product = options.product || "connect";
  const fullAvailable = product === CONNECT_PRODUCT_FULL;
  const ledger = createCommandLedger({ now });
  const progress = createProgressPolicy({ now });

  let running = false;
  let started = false;
  let starting = false;
  let recoverInFlight = null;
  let loopPromise = null;
  let failureCount = 0;
  let heartbeatTimer = 0;
  let pairingTimer = 0;
  let refreshTimer = 0;
  let upNextTimer = 0;
  let activeAborts = new Set();
  let eventQueue = Promise.resolve();
  let startPromise = null;
  let pendingAppliedCommandId = null;
  let openAttempt = 0;
  let reconcileInFlight = false;
  let loginSession = null;
  let loginPollTimer = 0;
  let accountBusy = false;
  let accountError = null;
  let profilesLoading = false;
  let autoPairingSuppressed = false;

  const state = {
    screen: "idle",
    phase: "starting",
    connection: "connecting",
    product,
    fullAvailable,
    tvName,
    receiverId: null,
    generation: null,
    accountSignedIn: false,
    guestGate: storage ? storage.getGuestGate() === true : false,
    pairing: null,
    prompts: [],
    notice: null,
    error: null,
    session: null,
    media: null,
    infoVisible: false,
    info: null,
    upNext: null,
    tracks: { audio: [], subtitles: [], revision: 0, audioTrackId: null, subtitleTrackId: null },
    lastCursor: 0,
    lastRevision: 0,
    lastSeenStateRevision: 0,
    remoteSnapshot: null,
    pendingCount: 0,
    guestOwned: false,
    account: {
      signedIn: false,
      label: "",
      profiles: storage && typeof storage.getAccountProfiles === "function" ? storage.getAccountProfiles() : [],
      activeProfileId: null,
      signIn: null,
      busy: false,
      profilesLoading: false,
      error: null
    }
  };

  function buildAccountView() {
    const summary = auth && typeof auth.getAccountSummary === "function"
      ? auth.getAccountSummary()
      : { signedIn: false, label: "", profiles: [], activeProfileId: null };
    const profiles = summary.profiles && summary.profiles.length
      ? summary.profiles
      : (storage && typeof storage.getAccountProfiles === "function" ? storage.getAccountProfiles() : []);
    return {
      signedIn: state.accountSignedIn === true,
      label: summary.label || "",
      profiles,
      activeProfileId: summary.activeProfileId || null,
      signIn: loginSession ? {
        userCode: loginSession.userCode,
        loginUrl: loginSession.loginUrl,
        verificationUri: loginSession.verificationUri,
        expiresAtMs: loginSession.expiresAtMs,
        pollIntervalSeconds: loginSession.pollIntervalSeconds
      } : null,
      busy: accountBusy,
      profilesLoading,
      error: accountError
    };
  }

  function updateGuestGate(value) {
    state.guestGate = value === true;
    if (storage) {
      storage.setGuestGate(state.guestGate);
      if (state.guestGate && typeof storage.clearActiveProfile === "function") {
        storage.clearActiveProfile();
      }
    }
  }

  function snapshotState() {
    return {
      ...state,
      account: buildAccountView(),
      pairing: state.pairing ? { ...state.pairing } : null,
      prompts: state.prompts.map((prompt) => ({ ...prompt })),
      session: state.session ? { ...state.session } : null,
      media: state.media ? { ...state.media } : null,
      upNext: state.upNext ? { ...state.upNext } : null,
      tracks: { ...state.tracks },
      remoteSnapshot: state.remoteSnapshot ? { ...state.remoteSnapshot } : null
    };
  }

  function emit() {
    onChange(snapshotState());
  }

  function setScreenForCurrentState() {
    if (state.screen === "pairing" && state.pairing && !state.session) return;
    if (state.screen === "removed") return;
    if (state.screen === "offline") {
      if (state.connection !== "online") return;
      state.screen = "idle";
    }
    if ((state.screen === "sign_in" || state.screen === "profiles") && !state.session) return;
    if (state.prompts.length > 0 && state.session) {
      state.screen = "player";
      return;
    }
    if (state.guestGate && !state.session) {
      state.screen = "guest_gate";
      state.phase = "guest_gate";
      return;
    }
    if (state.session) {
      state.screen = "player";
      return;
    }
    state.screen = "ready";
    state.phase = state.connection === "offline" ? "offline" : "ready";
    maybeAutoPair();
  }

  // When the TV is ready and nobody is connected, show a fresh 8-digit code on screen so a
  // phone or remote that connects for the first time can read it on the TV.
  function maybeAutoPair() {
    if (autoPairingSuppressed) return;
    // A TV signed in to the account connects directly; no code is needed.
    if (state.accountSignedIn === true) return;
    if (state.connection !== "online" || state.phase !== "ready") return;
    if (state.session || state.pairing || state.guestGate) return;
    if (state.screen !== "ready") return;
    if (state.prompts && state.prompts.length > 0) return;
    // Silent: keep the Ready screen, but show the fresh code on it.
    startPairing({ silent: true });
  }

  function abortActiveRequests() {
    for (const abort of [...activeAborts]) {
      try { abort(); } catch (_) {}
    }
    activeAborts.clear();
  }

  function clearTimer(id) {
    if (id) timers.clearTimeout(id);
    return 0;
  }

  function clearSessionTimers() {
    refreshTimer = clearTimer(refreshTimer);
    upNextTimer = clearTimer(upNextTimer);
  }

  async function openReceiver(overrides = {}) {
    let accountToken;
    if (Object.prototype.hasOwnProperty.call(overrides, "accountToken")) {
      accountToken = overrides.accountToken;
    } else if (auth && typeof auth.getAccessToken === "function") {
      try {
        accountToken = await auth.getAccessToken();
      } catch (error) {
        if (error && error.code === "AUTH_REQUIRED") accountToken = null;
        else throw error;
      }
    } else {
      accountToken = storage ? storage.getAccountToken() : null;
    }
    const result = await client.openReceiver({
      name: tvName,
      ...overrides,
      accountToken
    });
    const session = client.getSession();
    state.receiverId = session.receiverId;
    state.generation = session.generation;
    state.accountSignedIn = session.accountSignedIn === true;
    updateGuestGate(result.guestGate === true);
    state.connection = "online";
    state.error = null;
    // A successful retry must leave the offline screen, never stay on it.
    if (state.screen === "offline") state.screen = "idle";
    ledger.reset();
    state.lastCursor = 0;
    state.lastRevision = 0;
    state.lastSeenStateRevision = 0;
    state.prompts = [];
    state.pairing = null;
    failureCount = 0;
    setScreenForCurrentState();
    return result;
  }

  function ensurePollLoop() {
    if (options.autoPoll === false || !running || loopPromise) return;
    loopPromise = pollLoop().catch(() => {}).finally(() => { loopPromise = null; });
  }

  async function start() {
    if (started) return startPromise;
    started = true;
    starting = true;
    startPromise = (async () => {
      try {
        await openReceiver();
      } catch (error) {
        state.connection = "offline";
        state.phase = "offline";
        state.screen = "offline";
        state.error = { code: error.code || "UNAVAILABLE", message: "Cannot reach Rooster TV Connect. Check the network and retry." };
        emit();
        return;
      } finally {
        starting = false;
      }
      running = true;
      emit();
      startHeartbeat();
      ensurePollLoop();
    })();
    return startPromise;
  }

  function startHeartbeat() {
    if (heartbeatTimer) return;
    const tick = async () => {
      if (!running) return;
      try {
        await client.heartbeat({ foreground: true });
      } catch (error) {
        if (error && (error.code === "AUTH_REQUIRED" || error.code === "STALE_STATE")) {
          await recoverAuth();
        }
      }
    };
    heartbeatTimer = timers.setInterval(tick, CONNECT_HEARTBEAT_INTERVAL_MS);
  }

  async function recoverAuth() {
    if (recoverInFlight) return recoverInFlight;
    recoverInFlight = (async () => {
      clearSessionTimers();
      media.release();
      state.session = null;
      state.media = null;
      state.upNext = null;
      progress.reset();
      let recovered = false;
      try {
        await openReceiver();
        state.notice = { kind: "info", message: "Reconnected to the TV service." };
        recovered = true;
      } catch (_) {
        state.connection = "offline";
        state.error = { code: "AUTH_REQUIRED", message: "The TV session ended. Trying again." };
      }
      setScreenForCurrentState();
      emit();
      return recovered;
    })();
    try {
      return await recoverInFlight;
    } finally {
      recoverInFlight = null;
    }
  }

  async function stop(options = {}) {
    running = false;
    clearTimer(heartbeatTimer);
    heartbeatTimer = 0;
    clearTimer(pairingTimer);
    pairingTimer = 0;
    clearSessionTimers();
    abortActiveRequests();
    if (options.close === true) {
      try { await client.closeReceiver(); } catch (_) {}
      state.connection = "offline";
      state.screen = "offline";
      state.phase = "offline";
      emit();
    }
  }

  async function suspend() {
    running = false;
    clearTimer(heartbeatTimer);
    heartbeatTimer = 0;
    const current = state.session && state.media ? media.snapshot() : null;
    if (current && progress.isConfirmed()) {
      const payload = progress.checkpoint(current);
      if (payload) queueProgressEvent(payload);
    }
    // Tell the service the TV app is hidden so phones see it as unavailable.
    if (client.getSession()) {
      try {
        await client.heartbeat({ foreground: false, timeoutMs: 4000 });
      } catch (_) {}
    }
    abortActiveRequests();
    emit();
  }

  async function resume() {
    // pageshow fires during the initial load while start() is still opening
    // the receiver. Reuse that start instead of opening a second generation.
    if (starting) return startPromise;
    // A failed start must not resume an old stored session from the offline
    // screen. Retry the start instead.
    if (state.screen === "offline") return retryStart();
    if (!client.getSession()) {
      started = false;
      startPromise = null;
      return start();
    }
    running = true;
    state.connection = "online";
    try {
      await client.heartbeat({ foreground: true });
    } catch (error) {
      if (error && (error.code === "AUTH_REQUIRED" || error.code === "STALE_STATE")) await recoverAuth();
    }
    await reconcileState();
    startHeartbeat();
    ensurePollLoop();
    emit();
  }

  function activeLocalProfileIndex() {
    if (!state.accountSignedIn) return null;
    let raw = null;
    if (storage && typeof storage.getActiveProfile === "function") {
      const active = storage.getActiveProfile();
      if (active) raw = active.profileId;
    }
    if (raw === null || raw === undefined) {
      const summary = auth && typeof auth.getAccountSummary === "function"
        ? auth.getAccountSummary() : null;
      if (summary && summary.activeProfileId) raw = summary.activeProfileId;
    }
    const id = Math.trunc(Number(raw));
    return Number.isFinite(id) && id >= 1 ? id : null;
  }

  // Member Play using TV runs under the TV's deliberately selected profile.
  // Send that profile index so the service binds watch history to the right
  // account profile. Handoff already carries its profile from prepare, and
  // guest or anonymous sessions must never send a host profile id.
  function localMemberProfileBinding(session) {
    if (!session || session.guestOwned === true) return null;
    if (!(session.mode === "local" || session.sourceMode === "tv" || session.sourceMode === "local")) return null;
    return activeLocalProfileIndex();
  }

  function queueProgressEvent(payload, options = {}) {
    const session = state.session;
    if (!session) return Promise.resolve(false);
    const itemId = session.itemId;
    const body = {
      ...payload,
      sessionId: session.sessionId,
      itemId,
      requestId: options.requestId || createRequestId("ev", cryptoImpl)
    };
    const profileId = localMemberProfileBinding(session);
    if (profileId !== null) body.profileId = profileId;
    const run = async () => {
      let attempts = 0;
      for (;;) {
        try {
          await client.sendEvent(body);
          return true;
        } catch (error) {
          if (error && error.code === "STALE_STATE") return false;
          if (error && error.code === "AUTH_REQUIRED") {
            await recoverAuth();
            return false;
          }
          const retryable = !error || error.retryable !== false;
          if (!retryable || attempts >= 2) return false;
          attempts += 1;
          await sleep(backoffDelayMs(attempts - 1, { random, retryAfterMs: error.retryAfterMs }));
          if (!running && !options.flushOnStop) return false;
        }
      }
    };
    eventQueue = eventQueue.then(run, run);
    return eventQueue;
  }

  function takeAppliedCommandId() {
    const id = pendingAppliedCommandId;
    pendingAppliedCommandId = null;
    return id;
  }

  function sampleForProgress(mediaSample, extra = {}) {
    const pending = takeAppliedCommandId();
    return {
      ...mediaSample,
      ...extra,
      appliedCommandId: pending || undefined
    };
  }

  function updateTracksFromMedia(sample) {
    if (!sample || !sample.tracks) return;
    state.tracks = {
      audio: sample.tracks.audio || [],
      subtitles: sample.tracks.subtitles || [],
      revision: sample.trackRevision || state.tracks.revision,
      audioTrackId: sample.audioTrackId || null,
      subtitleTrackId: sample.subtitleTrackId || null
    };
  }

  function handleMediaEvent(event) {
    if (!event || !state.session) return;
    const session = state.session;
    if (event.sessionId !== session.sessionId || event.itemId !== session.itemId) return;
    const latest = media.snapshot();
    if (latest) {
      state.media = latest;
      updateTracksFromMedia(latest);
    }
    switch (event.type) {
      case "ready": {
        state.phase = event.state || "opening";
        state.error = null;
        if (state.screen !== "pairing") state.screen = "player";
        if (latest) updateTracksFromMedia(latest);
        emit();
        break;
      }
      case "playing": {
        state.phase = "playing";
        const payload = progress.observe(sampleForProgress(latest, { event: "playing", state: "playing" }));
        if (payload) queueProgressEvent(payload);
        emit();
        break;
      }
      case "buffering": {
        state.phase = "buffering";
        emit();
        break;
      }
      case "paused": {
        state.phase = "paused";
        const payload = progress.observe(sampleForProgress(latest, { event: "paused", state: "paused" }));
        if (payload) queueProgressEvent(payload);
        emit();
        break;
      }
      case "firstFrame": {
        state.phase = "playing";
        if (session.stagedProfile && storage && typeof storage.saveActiveProfile === "function") {
          storage.saveActiveProfile(session.stagedProfile);
          state.session = { ...session, stagedProfile: null, tvProfileCommitted: true };
        }
        const payload = progress.observe(sampleForProgress(latest, { event: "firstFrame", state: "playing" }));
        if (payload) queueProgressEvent(payload);
        emit();
        break;
      }
      case "seekSettled": {
        const payload = progress.observe(sampleForProgress(latest, { event: "seekSettled" }));
        if (payload) queueProgressEvent(payload);
        hideUpNextOnSeek(latest);
        emit();
        break;
      }
      case "trackChanged": {
        updateTracksFromMedia(latest);
        const payload = progress.observe(sampleForProgress(latest, { event: "trackChanged" }));
        if (payload) queueProgressEvent(payload);
        emit();
        break;
      }
      case "tick": {
        const payload = progress.observe(sampleForProgress(latest, {
          event: "playing",
          state: state.phase === "playing" ? "playing" : state.phase
        }));
        if (payload) queueProgressEvent(payload);
        evaluateUpNext(latest);
        onTick(snapshotState());
        break;
      }
      case "ended": {
        onMediaEnded(latest);
        break;
      }
      case "error": {
        state.phase = "error";
        state.error = {
          code: event.code || "UNSUPPORTED_MEDIA",
          message: "This stream cannot play on this TV. Choose another stream or play on the phone."
        };
        emit();
        void finalizeSession("error", latest, { reason: "error" });
        break;
      }
      default:
        break;
    }
  }

  function requiresLocalNextConfirmation(session) {
    return Boolean(session && session.sourceMode === "host");
  }

  function reportNextEvent(eventName, sample) {
    const snapshot = sample || state.media || (media && typeof media.snapshot === "function" ? media.snapshot() : null);
    if (!snapshot) return;
    const payload = progress.observe(sampleForProgress(snapshot, { event: eventName }));
    if (payload) queueProgressEvent(payload);
  }

  function hideUpNextOnSeek(sample) {
    if (!state.upNext || !sample) return;
    if (sample.positionMs < (state.upNext.thresholdMs || 0)) {
      clearTimer(upNextTimer);
      upNextTimer = 0;
      state.upNext = null;
      reportNextEvent("nextDismissed", sample);
      emit();
    }
  }

  function evaluateUpNext(sample) {
    const session = state.session;
    if (!session || !session.next || session.nextDismissed === true || !sample || state.upNext) return;
    const durationMs = sample.durationMs;
    if (!Number.isFinite(durationMs) || durationMs <= 0) return;
    const contentKind = session.next.content && session.next.content.kind;
    if (contentKind === "live") return;
    const thresholdMs = Math.max(0, durationMs - 60000);
    if (sample.positionMs < thresholdMs) return;
    const localConfirmation = requiresLocalNextConfirmation(session);
    state.upNext = {
      nextRef: session.next.ref,
      title: (session.next.preview && session.next.preview.title) || "Next episode",
      subtitle: (session.next.preview && session.next.preview.subtitle) || "",
      deadlineMs: 0,
      thresholdMs,
      autoAdvance: false,
      requiresConfirmation: localConfirmation
    };
    const payload = progress.observe(sampleForProgress(sample, { event: "nextOffered" }));
    if (payload) queueProgressEvent(payload);
    upNextTimer = clearTimer(upNextTimer);
    emit();
  }

  async function onMediaEnded(sample) {
    const session = state.session;
    if (!session) return;
    const endedEvent = progress.observe(sampleForProgress(sample, { event: "ended", state: "ended" }));
    if (endedEvent) queueProgressEvent(endedEvent);
    await eventQueue;
    if (state.session !== session) return;
    const next = session.nextDismissed === true ? null : session.next;
    if (next) {
      state.phase = "ended";
      const localConfirmation = requiresLocalNextConfirmation(session);
      const canAutoAdvance = autoAdvanceNext && !localConfirmation && !session.autoplaySuspended;
      state.upNext = {
        nextRef: next.ref,
        title: (next.preview && next.preview.title) || "Next episode",
        subtitle: (next.preview && next.preview.subtitle) || "",
        deadlineMs: now() + CONNECT_UP_NEXT_PROMPT_MS,
        thresholdMs: Number.MAX_SAFE_INTEGER,
        autoAdvance: canAutoAdvance,
        requiresConfirmation: localConfirmation,
        ended: true
      };
      upNextTimer = clearTimer(upNextTimer);
      upNextTimer = timers.setTimeout(() => {
        if (!state.upNext) return;
        if (canAutoAdvance) void playNext({ localInput: false });
        else {
          finalizeSession("ended", sample);
        }
      }, CONNECT_UP_NEXT_PROMPT_MS);
      emit();
      return;
    }
    await finalizeSession("ended", sample);
  }

  async function finalizeSession(reason, finalSample, options = {}) {
    const session = state.session;
    if (!session) return;
    clearSessionTimers();
    const snapshot = finalSample || (state.media ? media.snapshot() : null);
    const stopped = media.stop(session.sessionId, session.itemId);
    const sample = snapshot || (stopped && stopped.sample) || null;
    const guestSession = state.guestOwned || session.guestOwned === true;
    const endReason = options.reason || (reason === "ended" ? "ended" : (guestSession ? "guestExited" : "stopped"));
    const payload = { sessionId: session.sessionId, itemId: session.itemId, reason: endReason };
    if (sample) {
      const rawState = String(sample.state || "ended");
      const observed = Math.round(Number(sample.observedAtMs) || Number(now()) || 1);
      const final = {
        positionMs: Math.max(0, Math.round(Number(sample.positionMs) || 0)),
        observedAtMs: observed > 0 ? observed : 1,
        state: CONNECT_FINAL_STATES.has(rawState) ? rawState : "ended"
      };
      if (sample.durationMs !== undefined && sample.durationMs !== null) {
        final.durationMs = Math.max(0, Math.round(Number(sample.durationMs) || 0));
      }
      payload.final = final;
    }
    state.session = null;
    state.media = null;
    state.upNext = null;
    state.infoVisible = false;
    state.info = null;
    state.tracks = { audio: [], subtitles: [], revision: 0, audioTrackId: null, subtitleTrackId: null };
    if (guestSession) {
      state.guestGate = true;
      state.guestOwned = false;
      updateGuestGate(true);
    }
    progress.reset();
    let result = null;
    let endError = null;
    for (let attempt = 0; attempt <= 2; attempt += 1) {
      try {
        result = await client.endSession(payload);
        endError = null;
        break;
      } catch (error) {
        endError = error;
        if (error && (error.code === "STALE_STATE" || error.code === "AUTH_REQUIRED" || error.code === "EXPIRED")) break;
        const retryable = !error || error.retryable !== false;
        if (!retryable || attempt >= 2) break;
        await sleep(backoffDelayMs(attempt, { random, retryAfterMs: error.retryAfterMs }));
      }
    }
    if (endError && !(endError.code === "STALE_STATE" || endError.code === "AUTH_REQUIRED" || endError.code === "EXPIRED")) {
      state.notice = { kind: "error", message: "Could not save the final playback state." };
    }
    if (result && typeof result.guestGate === "boolean") {
      updateGuestGate(result.guestGate);
    }
    await eventQueue;
    setScreenForCurrentState();
    emit();
    reconcileState();
    // Full-product playback ran in the Nuvio player: close it now that the
    // session is final on the service, so the TV returns to Connect UI.
    if (typeof media.onSessionFinalized === "function") {
      try {
        media.onSessionFinalized(session.sessionId, session.itemId);
      } catch (_) {}
    }
  }

  async function stopPlayback() {
    const session = state.session;
    if (!session) return appliedReceipt({ stopped: true, alreadyStopped: true });
    const sample = state.media ? media.snapshot() : null;
    await finalizeSession("stopped", sample);
    return appliedReceipt({ stopped: true, sessionId: session.sessionId, itemId: session.itemId });
  }

  async function playNext(options = {}) {
    const session = state.session;
    const upNext = state.upNext;
    if (!session || !upNext || !session.next || session.nextDismissed === true) {
      return rejectedReceipt("STALE_STATE", "No next item is ready.");
    }
    if (requiresLocalNextConfirmation(session) && options.localInput === false) {
      return rejectedReceipt("LOCAL_DECISION_REQUIRED", "Confirm Play next on the TV.");
    }
    clearTimer(upNextTimer);
    upNextTimer = 0;
    const next = session.next;
    const sample = state.media ? media.snapshot() : null;
    try {
      let intentId = null;
      if (options.localInput === false) {
        if (session.autoplaySuspended || typeof client.createAdvanceIntent !== "function") {
          return rejectedReceipt("LOCAL_DECISION_REQUIRED", "Autoplay paused. Choose Play next on the TV.");
        }
        const intent = await client.createAdvanceIntent({ sessionId: session.sessionId, itemId: session.itemId, nextRef: next.ref });
        for (let attempt = 0; attempt < 16; attempt += 1) {
          const result = await client.waitState(0, { waitMs: 0 });
          const current = result.snapshot?.current;
          if (state.session !== session || current?.autoplaySuspended || current?.itemId !== session.itemId) break;
          if (current.advanceIntent?.intentId === intent.intentId && current.advanceIntent.confirmed) {
            intentId = intent.intentId;
            break;
          }
          await sleep(250);
        }
        if (!intentId) {
          session.autoplaySuspended = true;
          return rejectedReceipt("LOCAL_DECISION_REQUIRED", "Phone unavailable. Choose Play next on the TV.");
        }
      }
      const advanced = await client.advanceSession({
        sessionId: session.sessionId,
        itemId: session.itemId,
        nextRef: next.ref,
        successor: {
          content: next.content,
          positionMs: 0,
          ...(next.preview ? { preview: next.preview } : {})
        },
        localConsent: options.localInput !== false,
        ...(intentId ? { intentId } : {})
      });
      state.upNext = null;
      const oldStop = media.stop(session.sessionId, session.itemId);
      progress.reset();
      const newItem = {
        sessionId: session.sessionId,
        itemId: advanced.itemId,
        mode: session.mode,
        sourceMode: session.sourceMode,
        content: next.content,
        preview: next.preview || null,
        next: next.next || null,
        guestOwned: session.guestOwned
      };
      const opened = await openItemForSession(newItem, {
        transferRef: advanced.transferRef,
        next: next.next || null
      });
      if (!opened.ok) {
        state.notice = { kind: "error", message: "The next episode could not start." };
        await endCommittedOpenFailure(session.sessionId, advanced.itemId, 0);
        if (state.session && state.session.sessionId === session.sessionId) {
          state.session = null;
          state.media = null;
          state.upNext = null;
          progress.reset();
          setScreenForCurrentState();
        }
        emit();
        return opened.receipt;
      }
      const returned = appliedReceipt({ advancing: false, sessionId: session.sessionId, itemId: advanced.itemId });
      emit();
      return returned;
    } catch (error) {
      state.notice = { kind: "error", message: "The next episode is not available." };
      emit();
      return failedReceipt(error.code || "NO_EXACT_MATCH", "The next episode is not available.");
    }
  }

  function cancelUpNext() {
    const session = state.session;
    if (!state.upNext && !(session && session.next)) return appliedReceipt({ cancelled: true });
    clearTimer(upNextTimer);
    upNextTimer = 0;
    state.upNext = null;
    if (session) state.session = { ...session, next: null, nextDismissed: true };
    reportNextEvent("nextDismissed");
    emit();
    return appliedReceipt({ cancelled: true });
  }

  function dismissUpNext() {
    const session = state.session;
    if (!state.upNext) return;
    clearTimer(upNextTimer);
    upNextTimer = 0;
    state.upNext = null;
    if (session) state.session = { ...session, nextDismissed: true };
    reportNextEvent("nextDismissed");
    emit();
  }

  async function openItemForSession(item, extra = {}) {
    const guest = item.guestOwned === true;
    let descriptor = null;
    let mediaAccessId = null;
    let expiresAtMs = null;
    let refreshAfterMs = null;
    let preview = item.preview || null;
    if (item.mode === "handoff") {
      if (!extra.transferRef) {
        return { ok: false, receipt: failedReceipt("EXPIRED", "The media link is missing.") };
      }
      let redeemed;
      try {
        redeemed = await client.redeemMedia(item.sessionId, item.itemId, extra.transferRef);
      } catch (error) {
        return { ok: false, receipt: failedReceipt(error.code || "EXPIRED", "The stream link expired.") };
      }
      descriptor = redeemed.descriptor;
      mediaAccessId = redeemed.mediaAccessId;
      expiresAtMs = redeemed.expiresAtMs;
      refreshAfterMs = redeemed.refreshAfterMs;
      const valid = validateConnectDescriptor(descriptor, { guest, nowMs: now() });
      if (!valid.ok) {
        return { ok: false, receipt: failedReceipt("UNSUPPORTED_MEDIA", valid.reason) };
      }
    } else {
      // Play using TV: one exact lookup only, never a playlist or catalog read.
      const lookup = await resolveExactTvItem(win, item.content, {
        resolver: options.exactResolver || null,
        mappings: options.exactMappings || null,
        guest,
        nowMs: now()
      });
      if (!lookup.ok) {
        return { ok: false, receipt: failedReceipt(lookup.code || "NO_EXACT_MATCH", "No exact TV source match.") };
      }
      descriptor = lookup.descriptor;
      preview = preview || lookup.preview || null;
    }
    const sessionBefore = state.session;
    if (sessionBefore && (sessionBefore.sessionId !== item.sessionId || sessionBefore.itemId !== item.itemId)) {
      media.stop(sessionBefore.sessionId, sessionBefore.itemId);
    }
    const playWhenReady = item.playWhenReady !== false;
    let result;
    try {
      result = await media.open({
        sessionId: item.sessionId,
        itemId: item.itemId,
        mode: item.mode,
        sourceMode: item.sourceMode || null,
        ownerKind: guest ? "guest" : "member",
        content: item.content,
        preview,
        descriptor,
        mediaAccessId,
        expiresAtMs,
        positionMs: extra.positionMs !== undefined ? extra.positionMs : (item.positionMs || 0),
        playWhenReady
      });
    } catch (error) {
      return { ok: false, receipt: failedReceipt(error.code || "UNSUPPORTED_MEDIA", "This stream cannot play on this TV.") };
    }
    if (result && result.status && result.status !== "applied") {
      const failure = result.error || {};
      return { ok: false, receipt: failedReceipt(failure.code || "UNSUPPORTED_MEDIA", failure.message || "This stream cannot play on this TV.") };
    }
    const openedSession = {
      sessionId: item.sessionId,
      itemId: item.itemId,
      mode: item.mode,
      sourceMode: item.sourceMode || null,
      content: item.content,
      preview,
      next: extra.next || item.next || null,
      guestOwned: guest,
      stagedProfile: item.stagedProfile || null,
      tvProfileCommitted: false,
      positionMs: extra.positionMs !== undefined ? extra.positionMs : (item.positionMs || 0),
      playWhenReady
    };
    state.session = openedSession;
    state.media = media.snapshot();
    if (state.pairing) {
      clearTimer(pairingTimer);
      pairingTimer = 0;
      state.pairing = null;
    }
    const openedResult = result && result.result ? result.result : result;
    state.phase = openedResult && openedResult.state ? openedResult.state : (playWhenReady ? "opening" : "paused");
    state.guestOwned = guest;
    state.error = null;
    state.infoVisible = false;
    state.info = null;
    state.upNext = null;
    progress.reset();
    updateTracksFromMedia(state.media);
    scheduleMediaRefresh(openedSession, mediaAccessId, refreshAfterMs);
    setScreenForCurrentState();
    emit();
    return { ok: true, receipt: appliedReceipt({ sessionId: item.sessionId, itemId: item.itemId, state: state.phase, ready: true }), descriptor };
  }

  function scheduleMediaRefresh(session, mediaAccessId, refreshAfterMs) {
    refreshTimer = clearTimer(refreshTimer);
    if (!mediaAccessId || !Number.isFinite(refreshAfterMs)) return;
    const delay = Math.max(5000, Math.min(60000, refreshAfterMs));
    refreshTimer = timers.setTimeout(() => {
      refreshMediaAccess(session.sessionId, session.itemId, mediaAccessId);
    }, delay);
  }

  async function refreshMediaAccess(sessionId, itemId, mediaAccessId) {
    if (!state.session || state.session.sessionId !== sessionId || state.session.itemId !== itemId) return;
    try {
      const refreshed = await client.refreshMedia(sessionId, itemId, mediaAccessId);
      if (!state.session || state.session.sessionId !== sessionId || state.session.itemId !== itemId) return;
      const valid = validateConnectDescriptor(refreshed.descriptor, {
        guest: state.guestOwned === true,
        nowMs: now()
      });
      if (!valid.ok) {
        const unsafe = new Error(valid.reason);
        unsafe.code = "UNSUPPORTED_MEDIA";
        throw unsafe;
      }
      await media.refreshDescriptor(refreshed.descriptor);
      if (mediaAccessId === refreshed.mediaAccessId) {
        scheduleMediaRefresh(state.session, mediaAccessId, refreshed.refreshAfterMs);
      }
      if (state.media) state.media.mediaExpiresAtMs = refreshed.expiresAtMs;
    } catch (error) {
      if (error && error.code === "EXPIRED") {
        state.error = { code: "EXPIRED", message: "The stream link expired. Stop and try again." };
        state.phase = "error";
        emit();
      } else if (error && error.code === "AUTH_REQUIRED") {
        await recoverAuth();
      } else {
        refreshTimer = timers.setTimeout(() => {
          refreshMediaAccess(sessionId, itemId, mediaAccessId);
        }, 8000);
      }
    }
  }

  async function dispatchCommand(command) {
    const session = state.session;
    const action = command.action;
    const args = command.args || {};
    if (action === "setPlaying") {
      if (!session) return rejectedReceipt("STALE_STATE", "Nothing is playing on the TV.");
      const want = args.playing === true;
      try {
        const result = await media.setPlaying(session.sessionId, session.itemId, want);
        pendingAppliedCommandId = command.commandId;
        if (!want) {
          state.phase = "paused";
          if (state.media) state.media = media.snapshot() || state.media;
          emit();
        }
        return result;
      } catch (error) {
        return rejectedReceipt(error.code || "STALE_STATE", "The TV is on another item.");
      }
    }
    if (action === "seekTo") {
      if (!session) return rejectedReceipt("STALE_STATE", "Nothing is playing on the TV.");
      try {
        const result = await media.seekTo(session.sessionId, session.itemId, args.positionMs);
        if (result.status === "applied") pendingAppliedCommandId = command.commandId;
        return result;
      } catch (error) {
        return rejectedReceipt(error.code || "STALE_STATE", "The TV is on another item.");
      }
    }
    if (action === "goLive") {
      if (!session) return rejectedReceipt("STALE_STATE", "Nothing is playing on the TV.");
      try {
        const result = media.goLive(session.sessionId, session.itemId);
        if (result.status === "applied") pendingAppliedCommandId = command.commandId;
        return result;
      } catch (error) {
        return rejectedReceipt(error.code || "STALE_STATE", "The TV is on another item.");
      }
    }
    if (action === "setAudioTrack") {
      if (!session) return rejectedReceipt("STALE_STATE", "Nothing is playing on the TV.");
      try {
        const trackId = args.trackId !== undefined ? args.trackId : args.audioTrackId;
        const result = media.setAudioTrack(session.sessionId, session.itemId, trackId);
        if (result.status === "applied") pendingAppliedCommandId = command.commandId;
        return result;
      } catch (error) {
        return rejectedReceipt(error.code || "STALE_STATE", "The TV is on another item.");
      }
    }
    if (action === "setSubtitleTrack") {
      if (!session) return rejectedReceipt("STALE_STATE", "Nothing is playing on the TV.");
      try {
        const trackId = args.trackId !== undefined ? args.trackId : (args.subtitleTrackId !== undefined ? args.subtitleTrackId : null);
        const result = media.setSubtitleTrack(session.sessionId, session.itemId, trackId);
        if (result.status === "applied") pendingAppliedCommandId = command.commandId;
        return result;
      } catch (error) {
        return rejectedReceipt(error.code || "STALE_STATE", "The TV is on another item.");
      }
    }
    if (action === "showInfo") {
      const result = media.showInfo();
      if (result.status === "applied") {
        state.infoVisible = true;
        state.info = result.result ? result.result.info : null;
        emit();
      }
      return result;
    }
    if (action === "dismissInfo") {
      media.dismissInfo();
      state.infoVisible = false;
      state.info = null;
      emit();
      return appliedReceipt({ info: null });
    }
    if (action === "cancelNext") {
      if (session && (session.next || state.upNext)) {
        pendingAppliedCommandId = command.commandId;
        return cancelUpNext();
      }
      return appliedReceipt({ cancelled: true });
    }
    if (action === "stop") {
      if (!session) return appliedReceipt({ stopped: true, alreadyStopped: true });
      if (command.expectedSessionId && command.expectedSessionId !== session.sessionId) {
        return rejectedReceipt("STALE_STATE", "The TV is on another item.");
      }
      return stopPlayback();
    }
    if (["up", "down", "left", "right", "select", "back", "appHome"].includes(action)) {
      const handled = onNavigate(action, snapshotState());
      return handled ? appliedReceipt({ navigated: action }) : rejectedReceipt("NOT_ALLOWED", "That control is not available here.");
    }
    if (action === "setQuality" || action === "setRate") {
      return skippedReceipt("NOT_ALLOWED", "This TV player does not support that control.");
    }
    return rejectedReceipt("NOT_ALLOWED", "This TV does not support that action.");
  }

  async function endCommittedOpenFailure(sessionId, itemId, positionMs) {
    try {
      await client.endSession({
        sessionId,
        itemId,
        reason: "error",
        final: {
          positionMs: Math.max(0, Math.round(Number(positionMs) || 0)),
          observedAtMs: now(),
          state: "ended"
        }
      });
    } catch (_) {}
  }

  async function handleOpenItemCommand(command) {
    const args = command.args || {};
    const content = args.content || {};
    const sessionId = args.sessionId || command.expectedSessionId;
    const itemId = args.itemId || command.expectedItemId;
    if (!sessionId || !itemId) return failedReceipt("INVALID_REQUEST", "The item is missing.");
    // The service sends ownerKind for every committed session. Older
    // messages fall back to the local approval marker.
    const ownerKind = args.ownerKind === "guest" || args.ownerKind === "member"
      ? args.ownerKind : null;
    const guestOwned = ownerKind
      ? ownerKind === "guest"
      : (state.nextOpenGuest === true || (state.guestOwned === true && !state.session));
    state.nextOpenGuest = undefined;
    const startPosition = Number.isFinite(Number(args.positionMs))
      ? Math.max(0, Math.round(Number(args.positionMs))) : 0;
    const attempt = ++openAttempt;
    const generationAtOpen = state.generation;
    // Stage a same-account handoff profile; it becomes active only after the
    // first confirmed frame. Guest sessions never choose a host profile.
    let stagedProfile = null;
    if (!guestOwned && state.accountSignedIn && Number.isFinite(Number(args.profileId)) &&
        Math.trunc(Number(args.profileId)) >= 1) {
      const profileId = Math.trunc(Number(args.profileId));
      const cached = (storage.getAccountProfiles ? storage.getAccountProfiles() : [])
        .find((entry) => entry.profileId === profileId);
      const summary = auth && auth.getAccountSummary ? auth.getAccountSummary() : {};
      stagedProfile = {
        profileId,
        name: cached ? cached.name : `Profile ${profileId}`,
        userId: summary.userId || ""
      };
    }
    const item = {
      sessionId,
      itemId,
      mode: args.mode || "handoff",
      sourceMode: args.sourceMode || null,
      content,
      preview: args.preview || null,
      next: args.next || null,
      guestOwned,
      stagedProfile,
      positionMs: startPosition
    };
    const result = await openItemForSession(item, {
      transferRef: args.transferRef,
      next: args.next || null,
      positionMs: startPosition
    });
    if (!result.ok && attempt === openAttempt && state.generation === generationAtOpen) {
      await endCommittedOpenFailure(sessionId, itemId, startPosition);
    }
    return result.receipt;
  }

  async function handleInboxPayload(payload) {
    const rawPrompts = Array.isArray(payload.prompts) ? payload.prompts : [];
    const currentMs = now();
    const seen = new Set();
    const prompts = [];
    for (const prompt of rawPrompts) {
      if (!prompt || seen.has(prompt.promptId)) continue;
      if (Number.isFinite(prompt.expiresAtMs) && prompt.expiresAtMs <= currentMs) continue;
      seen.add(prompt.promptId);
      prompts.push({ ...prompt });
    }
    const promptsChanged = prompts.length !== state.prompts.length ||
      prompts.some((prompt, index) => !state.prompts[index] || state.prompts[index].promptId !== prompt.promptId);
    state.prompts = prompts;
    if (promptsChanged) emit();

    const commands = Array.isArray(payload.commands) ? payload.commands : [];
    const results = [];
    let ackCursor = state.lastCursor;
    let needReconcile = false;
    for (const command of commands) {
      const evaluation = ledger.evaluate(command, {
        nowMs: now(),
        session: state.session ? { sessionId: state.session.sessionId, itemId: state.session.itemId } : null,
        guest: false,
        guestGate: state.guestGate,
        memberSession: state.guestOwned !== true
      });
      if (evaluation.action === "gap") {
        needReconcile = true;
        break;
      }
      if (evaluation.action === "duplicate" || evaluation.action === "expired" || evaluation.action === "reject") {
        if (evaluation.action !== "duplicate") ledger.recordSkipped(command, evaluation.receipt);
        results.push({ commandId: command.commandId, ...evaluation.receipt });
        ackCursor = Math.max(ackCursor, Number(command.seq) || ackCursor);
        continue;
      }
      if (evaluation.action === "conflict") {
        results.push({ commandId: command.commandId, ...evaluation.receipt });
        ackCursor = Math.max(ackCursor, Number(command.seq) || ackCursor);
        continue;
      }
      let receipt;
      if (state.prompts.length > 0 && command.action !== "stop") {
        // A remote command never confirms a local prompt.
        receipt = rejectedReceipt("NOT_ALLOWED", "The TV screen has a prompt that needs a local choice.");
      } else if (command.action === "openItem" || command.action === "open") {
        receipt = await handleOpenItemCommand(command);
      } else {
        receipt = await dispatchCommand(command);
      }
      ledger.complete(command, receipt);
      results.push({ commandId: command.commandId, ...receipt });
      ackCursor = Math.max(ackCursor, Number(command.seq) || ackCursor);
    }
    if (results.length > 0 && ackCursor > state.lastCursor) {
      const acknowledged = await client.inboxAck(ackCursor, results);
      state.lastCursor = acknowledged.cursor;
      if (acknowledged.stateRevision) state.lastRevision = Math.max(state.lastRevision, acknowledged.stateRevision);
    }
    if (needReconcile) {
      await reconcileState();
    }
    if (payload.stateRevision && payload.stateRevision !== state.lastSeenStateRevision) {
      state.lastSeenStateRevision = payload.stateRevision;
      if (state.session || state.guestGate || payload.prompts && payload.prompts.length) {
        await reconcileState({ keepLocalSessionOnUnknown: true });
      }
    }
    return { results };
  }

  function pollOnce() {
    return new Promise((resolve) => {
      const registerAbort = (abort) => {
        activeAborts.add(abort);
        if (!running) {
          try { abort(); } catch (_) {}
        }
      };
      client.inboxWait({
        cursor: state.lastCursor,
        waitMs: CONNECT_LONG_POLL_MS,
        registerAbort
      })      .then(async (payload) => {
        failureCount = 0;
        state.connection = "online";
        if (!state.session && (state.phase === "reconnecting" || state.screen === "offline")) {
          setScreenForCurrentState();
          emit();
        }
        await handleInboxPayload(payload);
        if (Array.isArray(payload.prompts) && payload.prompts.length > 0 &&
            (!Array.isArray(payload.commands) || payload.commands.length === 0)) {
          // The service returns active prompts immediately on every wait.
          // Poll at a calm interval while the local prompt is open.
          await sleep(800);
        }
        resolve({ ok: true });
      }).catch(async (error) => {
        state.connection = "offline";
        const code = error && error.code;
        if (code === "AUTH_REQUIRED" || code === "STALE_STATE") {
          const recovered = await recoverAuth();
          if (recovered) {
            failureCount = 0;
            resolve({ ok: true, recovered: true });
            return;
          }
        }
        if (code === "OCCUPIED") {
          await sleep(1500);
          resolve({ ok: true });
          return;
        }
        const delay = backoffDelayMs(failureCount, { random, retryAfterMs: error && error.retryAfterMs });
        failureCount += 1;
        if (state.phase !== "playing" && state.phase !== "buffering" && state.phase !== "paused") {
          state.phase = state.connection === "offline" ? "reconnecting" : state.phase;
        }
        emit();
        await sleep(delay);
        resolve({ ok: false, delay });
      });
    });
  }

  async function retryStart() {
    if (running && state.screen !== "offline") return resume();
    if (running) {
      running = false;
      clearTimer(heartbeatTimer);
      heartbeatTimer = 0;
      abortActiveRequests();
    }
    started = false;
    startPromise = null;
    return start();
  }

  function showNotice(message) {
    state.notice = { kind: "info", message: String(message || "").slice(0, 200) };
    emit();
  }

  async function pollLoop() {
    while (running) {
      const result = await pollOnce();
      if (!running) break;
      if (!result.ok && failureCount > 0) {
        // Backoff already awaited inside pollOnce.
      }
    }
  }

  async function reconcileState(options = {}) {
    if (reconcileInFlight || !client.getSession()) return null;
    reconcileInFlight = true;
    try {
      const payload = await client.waitState(state.lastRevision, { waitMs: 0 });
      const snapshot = payload && payload.snapshot ? payload.snapshot : null;
      if (snapshot && Number.isFinite(snapshot.revision) && snapshot.revision < state.lastRevision) {
        // A delayed snapshot from an older revision must never close a newer
        // local playback session or clear the guest gate.
        return payload;
      }
      state.remoteSnapshot = snapshot;
      if (snapshot) {
        if (Number.isFinite(snapshot.revision)) state.lastRevision = snapshot.revision;
        if (snapshot.guestGate !== undefined) updateGuestGate(snapshot.guestGate === true);
        if (snapshot.pendingCount !== undefined) state.pendingCount = snapshot.pendingCount;
        const remote = snapshot.current;
        if (remote?.next && state.session && remote.itemId === state.session.itemId && !state.session.nextDismissed) {
          state.session.next = remote.next;
        }
        if (remote && remote.autoplaySuspended && state.session && remote.itemId === state.session.itemId) {
          state.session.autoplaySuspended = true;
          clearTimer(upNextTimer);
          upNextTimer = 0;
          if (state.upNext) state.upNext = { ...state.upNext, autoAdvance: false, deadlineMs: 0 };
        }
        if (remote && snapshot.guestGate === true) {
          // The service marks a TV with an active guest item as gated. This
          // lets the receiver isolate guest ownership even for handoffs that
          // needed no approval prompt.
          state.guestOwned = true;
          if (state.session) state.session = { ...state.session, guestOwned: true };
        }
        if (state.session && !remote) {
          const availability = snapshot.availability;
          if (availability === "ready" || availability === "guest_gate" || availability === "approval_needed") {
            media.stop(state.session.sessionId, state.session.itemId);
            clearSessionTimers();
            state.session = null;
            state.media = null;
            state.upNext = null;
            state.infoVisible = false;
            progress.reset();
            if (snapshot.guestGate === true) updateGuestGate(true);
            setScreenForCurrentState();
            emit();
          }
        } else if (!state.session && snapshot.guestGate === true && !state.prompts.length) {
          if (!state.guestGate) {
            updateGuestGate(true);
            setScreenForCurrentState();
            emit();
          }
        } else if (!state.session && snapshot.guestGate === false && state.guestGate) {
          updateGuestGate(false);
          setScreenForCurrentState();
          emit();
        }
      }
      return payload;
    } catch (error) {
      if (error && (error.code === "AUTH_REQUIRED" || error.code === "STALE_STATE")) {
        await recoverAuth();
      }
      return null;
    } finally {
      reconcileInFlight = false;
    }
  }

  async function startPairing(options = {}) {
    if (pairingTimer) {
      pairingTimer = clearTimer(pairingTimer);
    }
    try {
      const issued = await client.issueChallenge();
      state.pairing = {
        challengeId: issued.challengeId,
        code: issued.code,
        codeGroups: issued.codeGroups || [String(issued.code || "").slice(0, 4), String(issued.code || "").slice(4)],
        qrHandle: issued.qrHandle || null,
        expiresAtMs: issued.expiresAtMs,
        ttlMs: issued.ttlMs
      };
      if (!options.silent) state.screen = "pairing";
      state.error = null;
      const remaining = Math.max(1000, issued.expiresAtMs - now());
      pairingTimer = timers.setTimeout(() => {
        if (state.pairing && state.pairing.expiresAtMs <= now()) {
          state.pairing = null;
          state.notice = { kind: "info", message: "The code expired. Make a new code." };
          setScreenForCurrentState();
          emit();
        }
      }, Math.min(remaining + 250, 130000));
      emit();
      return state.pairing;
    } catch (error) {
      state.error = { code: error.code || "UNAVAILABLE", message: "Could not make a pairing code. Try again." };
      emit();
      return null;
    }
  }

  async function refreshPairing() {
    return startPairing();
  }

  async function cancelPairing() {
    autoPairingSuppressed = true;
    pairingTimer = clearTimer(pairingTimer);
    state.pairing = null;
    try { await client.cancelChallenge(); } catch (_) {}
    setScreenForCurrentState();
    emit();
  }

  async function decidePromptInternal(promptId, decision, options = {}) {
    // LOCAL TV INPUT ONLY. Never call this from a network command handler.
    const prompt = state.prompts.find((entry) => entry.promptId === promptId);
    if (!prompt) return rejectedReceipt("NO_EXACT_MATCH", "That prompt is no longer active.");
    if (prompt.purpose === "profileUnlock" && decision === "approve" && options.pinVerified !== true) {
      return rejectedReceipt("NOT_ALLOWED", "Unlock this profile with its PIN on the TV.");
    }
    if (Number.isFinite(prompt.expiresAtMs) && prompt.expiresAtMs <= now()) {
      state.prompts = state.prompts.filter((entry) => entry.promptId !== promptId);
      state.notice = { kind: "info", message: "The TV kept playing." };
      setScreenForCurrentState();
      emit();
      return rejectedReceipt("EXPIRED", "The prompt expired.");
    }
    try {
      const result = await client.decide(
        prompt.pendingId,
        prompt.purpose,
        decision === "approve" ? "approve" : "decline",
        prompt.occupancyRevision,
        prompt.promptNonce
      );
      if (decision === "approve" && prompt.requester && prompt.requester.kind === "guest") {
        // A guest request that needed approval (hostSource or replacement)
        // marks the following item as guest-owned for gate handling.
        state.nextOpenGuest = true;
      }
      state.prompts = state.prompts.filter((entry) => entry.pendingId !== prompt.pendingId);
      state.notice = {
        kind: "info",
        message: decision === "approve"
          ? (prompt.purpose === "replacePlayback" ? "Allowed. Loading the new item." : "Allowed.")
          : (prompt.purpose === "replacePlayback" ? "The TV kept playing." : "Declined.")
      };
      setScreenForCurrentState();
      emit();
      reconcileState();
      return appliedReceipt(result);
    } catch (error) {
      if (error && (error.code === "STALE_STATE" || error.code === "EXPIRED")) {
        state.prompts = state.prompts.filter((entry) => entry.pendingId !== prompt.pendingId);
        state.notice = { kind: "info", message: "The TV kept playing." };
        setScreenForCurrentState();
        emit();
      }
      return failedReceipt(error.code || "UNAVAILABLE", "The decision could not be saved.");
    }
  }

  async function endGuestSession() {
    try {
      const result = await client.revokeAccess("guest");
      const gate = result && result.guestGate === true;
      // Revoking guest access must not stop an active member viewing session.
      // The service keeps that session when it reports guestGate=false.
      const memberContinues = Boolean(state.session) && state.guestOwned !== true &&
        state.session.guestOwned !== true && !gate;
      if (!memberContinues) {
        clearSessionTimers();
        media.release();
        state.session = null;
        state.media = null;
        state.upNext = null;
        state.guestOwned = false;
        state.infoVisible = false;
        state.info = null;
        state.tracks = { audio: [], subtitles: [], revision: 0, audioTrackId: null, subtitleTrackId: null };
        progress.reset();
      }
      // Guest requests are cancelled on the service; member prompts stay valid.
      state.prompts = state.prompts.filter((prompt) => !prompt.requester || prompt.requester.kind !== "guest");
      updateGuestGate(gate);
      setScreenForCurrentState();
      state.notice = {
        kind: "info",
        message: memberContinues ? "Guest access ended. Playback continues." : "Guest session ended."
      };
      emit();
      return appliedReceipt(result);
    } catch (error) {
      return failedReceipt(error.code || "UNAVAILABLE", "Could not end the guest session.");
    }
  }

  // Called after a deliberate local profile selection on the TV (full app or
  // sign-in). It is never triggered by the network or automatic restore.
  async function completeLocalProfileSelection(profileId) {
    if (state.session) {
      return rejectedReceipt("OCCUPIED", "Stop playback before choosing a profile.");
    }
    const chosenId = Math.trunc(Number(profileId));
    if (profileId === undefined || profileId === null || !Number.isFinite(chosenId) || chosenId < 1) {
      return rejectedReceipt("INVALID_REQUEST", "Choose a profile on this TV.");
    }
    try {
      const result = await client.endSession({ reason: "profileSelected" });
      updateGuestGate(false);
      state.guestOwned = false;
      state.prompts = [];
      state.notice = null;
      if (storage && typeof storage.saveActiveProfile === "function") {
        const cached = (storage.getAccountProfiles ? storage.getAccountProfiles() : [])
          .find((entry) => entry.profileId === chosenId);
        const summary = auth && auth.getAccountSummary ? auth.getAccountSummary() : {};
        storage.saveActiveProfile({
          profileId: chosenId,
          name: cached ? cached.name : `Profile ${chosenId}`,
          userId: summary.userId || ""
        });
      }
      setScreenForCurrentState();
      state.remoteSnapshot = null;
      emit();
      return appliedReceipt({ profileSelected: true, guestGate: false, profileId: chosenId, result });
    } catch (error) {
      return failedReceipt(error.code || "UNAVAILABLE", "Could not choose a profile.");
    }
  }

  async function decidePrompt(promptId, decision) {
    return decidePromptInternal(promptId, decision);
  }

  // ---- Account sign-in and device-local profile selection ----------------

  function clearLoginTimer() {
    if (loginPollTimer) {
      try { timers.clearTimeout(loginPollTimer); } catch (_) {}
      loginPollTimer = 0;
    }
  }

  function scheduleLoginPoll(seconds) {
    clearLoginTimer();
    if (!loginSession) return;
    const delayMs = Math.max(1, Number(seconds) || 3) * 1000;
    loginPollTimer = timers.setTimeout(() => {
      loginPollTimer = 0;
      pollAccountSignIn();
    }, delayMs);
  }

  function cancelAccountSignIn() {
    clearLoginTimer();
    loginSession = null;
    accountBusy = false;
    accountError = null;
    emit();
    return appliedReceipt({ cancelled: true });
  }

  function openSignIn() {
    if (state.session) {
      return rejectedReceipt("OCCUPIED", "Stop playback before signing in.");
    }
    clearLoginTimer();
    loginSession = null;
    accountError = null;
    state.screen = "sign_in";
    emit();
    return appliedReceipt({ screen: "sign_in" });
  }

  function closeAccountScreen() {
    clearLoginTimer();
    loginSession = null;
    accountBusy = false;
    profilesLoading = false;
    accountError = null;
    if (state.screen === "sign_in" || state.screen === "profiles") state.screen = "ready";
    setScreenForCurrentState();
    emit();
    return appliedReceipt({ closed: true });
  }

  async function startAccountSignIn() {
    if (!auth) return failedReceipt("AUTH_REQUIRED", "Sign-in is not available on this TV.");
    if (state.session) return rejectedReceipt("OCCUPIED", "Stop playback before signing in.");
    clearLoginTimer();
    loginSession = null;
    accountBusy = true;
    accountError = null;
    state.screen = "sign_in";
    emit();
    try {
      const login = await auth.startDeviceLogin();
      loginSession = login;
      accountBusy = false;
      scheduleLoginPoll(login.pollIntervalSeconds);
      emit();
      return appliedReceipt({ userCode: login.userCode, expiresAtMs: login.expiresAtMs });
    } catch (error) {
      accountBusy = false;
      accountError = "Could not start TV sign-in. Check the connection and try again.";
      emit();
      return failedReceipt(error && error.code ? error.code : "AUTH_REQUIRED", accountError);
    }
  }

  async function reopenForAccount(accountToken) {
    clearSessionTimers();
    clearLoginTimer();
    loginSession = null;
    state.prompts = [];
    state.upNext = null;
    state.pairing = null;
    state.remoteSnapshot = null;
    state.guestOwned = false;
    state.infoVisible = false;
    state.info = null;
    progress.reset();
    if (state.session) {
      await finalizeSession("stopped", state.media ? media.snapshot() : null);
    } else {
      media.release();
    }
    state.session = null;
    state.media = null;
    state.screen = "ready";
    try {
      await openReceiver({ accountToken });
      return true;
    } catch (error) {
      state.connection = "offline";
      state.error = {
        code: error && error.code ? error.code : "UNAVAILABLE",
        message: "Could not reconnect this TV. Try again."
      };
      accountError = state.error.message;
      return false;
    }
  }

  async function refreshAccountProfiles() {
    if (!auth || !state.accountSignedIn) return [];
    profilesLoading = true;
    accountError = null;
    emit();
    try {
      const profiles = await auth.fetchAccountProfiles();
      profilesLoading = false;
      emit();
      return profiles;
    } catch (error) {
      profilesLoading = false;
      accountError = error && error.code === "AUTH_REQUIRED"
        ? "Sign in again to load profiles."
        : "Could not load profiles. Try again.";
      emit();
      return [];
    }
  }

  async function selectProfile(profileId, pin) {
    const id = Math.trunc(Number(profileId));
    if (!Number.isFinite(id) || id < 1) {
      return rejectedReceipt("INVALID_REQUEST", "Choose a profile on this TV.");
    }
    if (!state.accountSignedIn) {
      return rejectedReceipt("AUTH_REQUIRED", "Sign in on this TV to choose a profile.");
    }
    let profiles = storage && typeof storage.getAccountProfiles === "function"
      ? storage.getAccountProfiles() : [];
    let profile = profiles.find((entry) => entry.profileId === id);
    if (!profile && auth) {
      profiles = await refreshAccountProfiles();
      profile = profiles.find((entry) => entry.profileId === id);
    }
    if (!profile) {
      return rejectedReceipt("NO_EXACT_MATCH", "That profile is not available on this TV.");
    }
    if (profile.pinEnabled) {
      if (!auth) return rejectedReceipt("NOT_ALLOWED", "Unlock this profile on the TV app.");
      const verified = await auth.verifyProfilePin(id, pin);
      if (!verified || verified.unavailable === true) {
        return failedReceipt("UNAVAILABLE", "Could not verify the PIN on this TV. Try again.");
      }
      if (!verified.unlocked) {
        const wait = Number(verified.retryAfterSeconds) || 0;
        return rejectedReceipt(
          wait > 0 ? "RATE_LIMITED" : "NOT_ALLOWED",
          wait > 0 ? `Wait ${wait} seconds before trying the PIN again.` : "PIN was not accepted."
        );
      }
    }
    const cleared = await completeLocalProfileSelection(id);
    if (cleared.status !== "applied") return cleared;
    state.screen = "ready";
    setScreenForCurrentState();
    emit();
    return appliedReceipt({ selected: true, profileId: id, profileName: profile.name });
  }

  async function openProfileChooser() {
    if (state.session) {
      return rejectedReceipt("OCCUPIED", "Stop playback before choosing a profile.");
    }
    if (!state.accountSignedIn) {
      accountError = "Sign in to choose a profile on this TV.";
      state.screen = "sign_in";
      emit();
      return appliedReceipt({ screen: "sign_in" });
    }
    accountError = null;
    state.screen = "profiles";
    emit();
    const cached = storage && typeof storage.getAccountProfiles === "function"
      ? storage.getAccountProfiles() : [];
    if (!cached.length) refreshAccountProfiles();
    return appliedReceipt({ screen: "profiles" });
  }

  async function approveProfileUnlock(promptId, pin) {
    const prompt = state.prompts.find((entry) => entry.promptId === promptId);
    if (!prompt || prompt.purpose !== "profileUnlock") {
      return rejectedReceipt("NO_EXACT_MATCH", "That prompt is no longer active.");
    }
    const profileId = Math.trunc(Number(prompt.profileId));
    if (!state.accountSignedIn || !Number.isFinite(profileId) || profileId < 1 || !auth) {
      return rejectedReceipt("NOT_ALLOWED", "PIN entry is not available here. Decline this request.");
    }
    const verified = await auth.verifyProfilePin(profileId, pin);
    if (!verified || verified.unavailable === true) {
      return failedReceipt("UNAVAILABLE", "Could not verify the PIN on this TV. Try again.");
    }
    if (!verified.unlocked) {
      const wait = Number(verified.retryAfterSeconds) || 0;
      return rejectedReceipt(
        wait > 0 ? "RATE_LIMITED" : "NOT_ALLOWED",
        wait > 0 ? `Wait ${wait} seconds before trying the PIN again.` : "PIN was not accepted."
      );
    }
    return decidePromptInternal(promptId, "approve", { pinVerified: true });
  }

  async function finishAccountSignIn(session) {
    accountBusy = true;
    accountError = null;
    emit();
    let token = null;
    try {
      token = await auth.getAccessToken();
    } catch (_) {
      token = null;
    }
    if (!token) {
      accountBusy = false;
      accountError = "Sign-in could not finish. Make a new code and try again.";
      emit();
      return failedReceipt("AUTH_REQUIRED", accountError);
    }
    const reopened = await reopenForAccount(token);
    if (!reopened) {
      accountBusy = false;
      emit();
      return failedReceipt("UNAVAILABLE", "Signed in, but this TV could not reconnect. Try again.");
    }
    profilesLoading = true;
    emit();
    let profiles = [];
    try {
      profiles = await auth.fetchAccountProfiles();
    } catch (error) {
      accountError = error && error.code === "AUTH_REQUIRED"
        ? "Sign in again to load profiles."
        : "Could not load profiles. Try again.";
    }
    profilesLoading = false;
    accountBusy = false;
    // A guest gate always stays closed until a person deliberately selects a
    // profile on this TV. Sign-in never clears it, even for zero or one profile.
    state.screen = "profiles";
    setScreenForCurrentState();
    emit();
    return appliedReceipt({ signedIn: true, guestGate: state.guestGate, profiles: profiles.length });
  }

  async function pollAccountSignIn() {
    if (!loginSession || !auth) return null;
    if (Number.isFinite(loginSession.expiresAtMs) && loginSession.expiresAtMs <= now()) {
      clearLoginTimer();
      loginSession = null;
      accountError = "The code expired. Make a new code.";
      emit();
      return { status: "expired" };
    }
    if (accountBusy) return { status: "busy" };
    try {
      const result = await auth.pollDeviceLogin(loginSession);
      if (!loginSession) return { status: "cancelled" };
      const status = String(result && result.status || "pending").toLowerCase();
      if (status === "approved") {
        clearLoginTimer();
        accountBusy = true;
        emit();
        let session;
        try {
          session = await auth.exchangeDeviceLogin(loginSession);
        } catch (error) {
          loginSession = null;
          accountBusy = false;
          accountError = "Sign-in could not finish. Make a new code and try again.";
          emit();
          return { status: "failed" };
        }
        loginSession = null;
        const finished = await finishAccountSignIn(session);
        return { status: finished.status === "applied" ? "signedIn" : "failed" };
      }
      if (["expired", "used", "cancelled", "denied", "consumed"].includes(status)) {
        clearLoginTimer();
        loginSession = null;
        accountError = "The code expired. Make a new code.";
        emit();
        return { status: "expired" };
      }
      if (Number.isFinite(result.expiresAtMs)) loginSession.expiresAtMs = result.expiresAtMs;
      scheduleLoginPoll(result.pollIntervalSeconds || loginSession.pollIntervalSeconds);
      return { status: "pending", expiresAtMs: loginSession.expiresAtMs };
    } catch (error) {
      accountError = "Could not check the sign-in. Trying again.";
      scheduleLoginPoll(loginSession.pollIntervalSeconds || 3);
      emit();
      return { status: "retry" };
    }
  }

  async function signOutAccount() {
    if (!auth) return failedReceipt("AUTH_REQUIRED", "Sign-out is not available on this TV.");
    clearLoginTimer();
    loginSession = null;
    accountBusy = true;
    accountError = null;
    emit();
    if (state.session) {
      await finalizeSession("stopped", state.media ? media.snapshot() : null);
    }
    media.release();
    state.session = null;
    state.media = null;
    if (storage && typeof storage.clearActiveProfile === "function") storage.clearActiveProfile();
    try { await auth.signOut(); } catch (_) {}
    const reopened = await reopenForAccount(null);
    state.accountSignedIn = false;
    state.remoteSnapshot = null;
    state.prompts = [];
    state.upNext = null;
    accountBusy = false;
    if (state.guestGate) {
      state.screen = "guest_gate";
      setScreenForCurrentState();
    } else {
      state.screen = "ready";
      setScreenForCurrentState();
    }
    emit();
    return reopened
      ? appliedReceipt({ signedOut: true, guestGate: state.guestGate })
      : failedReceipt("UNAVAILABLE", "Signed out, but this TV could not reconnect. Try again.");
  }

  async function removeDevice() {
    try {
      await client.revokeAccess("receiver");
    } catch (error) {
      if (!error || (error.code !== "AUTH_REQUIRED" && error.code !== "EXPIRED")) {
        state.notice = { kind: "error", message: "Could not remove this TV. Check the connection and try again." };
        emit();
        return failedReceipt(error && error.code ? error.code : "UNAVAILABLE", "Could not remove this TV.");
      }
    }
    clearSessionTimers();
    media.release();
    state.session = null;
    state.media = null;
    state.prompts = [];
    state.pairing = null;
    updateGuestGate(true);
    state.guestOwned = false;
    state.connection = "offline";
    state.screen = "removed";
    state.phase = "removed";
    state.error = { code: "EXPIRED", message: "This TV was removed from the account. Open the app again to set it up." };
    if (storage) {
      storage.clearSession();
      storage.setGuestGate(false);
    }
    // A removed TV leaves the account: clear local account access so the next
    // open is guest-only until a person signs in again on this TV.
    if (auth && typeof auth.signOut === "function") {
      try {
        await auth.signOut();
      } catch (_) {
        if (typeof auth.clearLocalSession === "function") {
          try { auth.clearLocalSession(); } catch (_) {}
        }
      }
    } else if (storage) {
      if (typeof storage.clearAccountSession === "function") storage.clearAccountSession();
      if (typeof storage.clearActiveProfile === "function") storage.clearActiveProfile();
      if (typeof storage.clearAccountToken === "function") storage.clearAccountToken();
    }
    state.accountSignedIn = false;
    state.account.signIn = null;
    running = false;
    abortActiveRequests();
    emit();
    return appliedReceipt({ removed: true });
  }

  function requestFullApp(reason = "openFull") {
    if (!fullAvailable) return false;
    return onNeedFullApp(reason, snapshotState());
  }

  async function togglePlayPause() {
    const session = state.session;
    if (!session) return rejectedReceipt("STALE_STATE", "Nothing is playing on the TV.");
    const wantPlaying = state.phase !== "playing";
    try {
      const result = await media.setPlaying(session.sessionId, session.itemId, wantPlaying);
      state.phase = wantPlaying ? "playing" : "paused";
      emit();
      return result;
    } catch (error) {
      return rejectedReceipt(error.code || "STALE_STATE", "The TV is on another item.");
    }
  }

  async function seekBy(deltaMs) {
    const session = state.session;
    if (!session) return rejectedReceipt("STALE_STATE", "Nothing is playing on the TV.");
    const sample = state.media || (media.snapshot ? media.snapshot() : null);
    const target = Math.max(0, (sample ? sample.positionMs : 0) + Number(deltaMs || 0));
    try {
      return await media.seekTo(session.sessionId, session.itemId, target);
    } catch (error) {
      return rejectedReceipt(error.code || "NOT_ALLOWED", "This stream cannot seek.");
    }
  }

  function cycleAudioTrack() {
    const session = state.session;
    if (!session) return rejectedReceipt("STALE_STATE", "Nothing is playing on the TV.");
    const audio = state.tracks.audio || [];
    if (audio.length <= 1) return rejectedReceipt("NOT_ALLOWED", "This stream has one audio track.");
    const index = Math.max(0, audio.findIndex((track) => track.id === state.tracks.audioTrackId));
    const next = audio[(index + 1) % audio.length];
    return media.setAudioTrack(session.sessionId, session.itemId, next.id);
  }

  function cycleSubtitleTrack() {
    const session = state.session;
    if (!session) return rejectedReceipt("STALE_STATE", "Nothing is playing on the TV.");
    const subtitles = state.tracks.subtitles || [];
    if (subtitles.length <= 1) return rejectedReceipt("NOT_ALLOWED", "This stream has no captions.");
    const index = Math.max(0, subtitles.findIndex((track) => track.id === (state.tracks.subtitleTrackId || "s-0")));
    const next = subtitles[(index + 1) % subtitles.length];
    return media.setSubtitleTrack(session.sessionId, session.itemId, next.off ? null : next.id);
  }

  function toggleInfo() {
    if (!state.session) return;
    if (state.infoVisible) {
      state.infoVisible = false;
      state.info = null;
      media.dismissInfo();
    } else {
      const result = media.showInfo();
      state.infoVisible = true;
      state.info = (result && result.result && result.result.info) || (state.media && state.media.info) || null;
    }
    emit();
  }

  function pruneExpiredPrompts() {
    if (!state.prompts.length) return false;
    const currentMs = now();
    const remaining = state.prompts.filter((prompt) => !Number.isFinite(prompt.expiresAtMs) || prompt.expiresAtMs > currentMs);
    if (remaining.length === state.prompts.length) return false;
    state.prompts = remaining;
    state.notice = { kind: "info", message: "The TV kept playing." };
    setScreenForCurrentState();
    emit();
    return true;
  }

  function enterConnect() {
    // Return-to-Connect boundary. The packaged full app reloads or calls this.
    running = true;
    if (!client.getSession()) {
      started = false;
      return start();
    }
    return resume();
  }

  return {
    start,
    stop,
    suspend,
    resume,
    pollOnce,
    handleInboxPayload,
    reconcileState,
    startPairing,
    refreshPairing,
    cancelPairing,
    decidePrompt,
    approveProfileUnlock,
    openSignIn,
    closeAccountScreen,
    startAccountSignIn,
    pollAccountSignIn,
    cancelAccountSignIn,
    refreshAccountProfiles,
    openProfileChooser,
    selectProfile,
    signOutAccount,
    playNext,
    cancelUpNext,
    dismissUpNext,
    stopPlayback,
    endGuestSession,
    completeLocalProfileSelection,
    removeDevice,
    requestFullApp,
    enterConnect,
    togglePlayPause,
    seekBy,
    cycleAudioTrack,
    cycleSubtitleTrack,
    toggleInfo,
    pruneExpiredPrompts,
    retryStart,
    showNotice,
    getState: snapshotState,
    _internal: {
      handleMediaEvent,
      dispatchCommand,
      ledger,
      progress,
      state,
      refreshMediaAccess,
      finalizeSession
    }
  };
}
