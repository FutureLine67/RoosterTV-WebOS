// Connect media adapter for the full product.
//
// The Connect receiver keeps owning the phone protocol (commands, progress,
// events, media refresh) while playback itself runs in the full app's Nuvio
// player. This module stays receiver-safe: it never imports the full player,
// catalog or proxy graph. The full app installs
// window.NuvioConnectPlayerBridge in the same page and sends normalized events
// back through window.NuvioConnectPlaybackSink. URLs, headers and tokens stay
// in memory and are never written to labels, logs, route state or storage.

import {
  appliedReceipt,
  rejectedReceipt,
  validateConnectDescriptor
} from "./protocol.js";

const HOST_BRIDGE_KEY = "NuvioConnectPlayerBridge";
const SINK_KEY = "NuvioConnectPlaybackSink";
const FULL_BOOT_SCRIPT = "connect/full-boot.js";

function clampSeekPosition(positionMs, seekable) {
  const requested = Math.max(0, Math.round(Number(positionMs) || 0));
  if (!seekable) return { allowed: false, positionMs: 0 };
  const start = Math.max(0, Number(seekable.startMs) || 0);
  const end = Number(seekable.endMs);
  if (!Number.isFinite(end) || end <= start) return { allowed: true, positionMs: requested };
  return { allowed: true, positionMs: Math.min(end, Math.max(start, requested)) };
}

export function createConnectPlayerMedia(options = {}) {
  const win = options.win || null;
  const doc = options.doc || (win && win.document) || null;
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const emit = typeof options.onEvent === "function" ? options.onEvent : () => {};
  const fullBootScript = options.fullBootScript || FULL_BOOT_SCRIPT;

  let generation = 0;
  let active = null;
  let lastErrorCode = null;
  let pendingCloseRequest = null;
  let pendingCloseTimer = null;

  const schedule = (fn, ms) => {
    if (win && typeof win.setTimeout === "function") return win.setTimeout(fn, ms);
    return setTimeout(fn, ms);
  };
  const cancel = (id) => {
    if (id === null || id === undefined) return;
    if (win && typeof win.clearTimeout === "function") {
      try { win.clearTimeout(id); } catch (_) {}
    } else {
      try { clearTimeout(id); } catch (_) {}
    }
  };

  function hostBridge() {
    const bridge = win ? win[HOST_BRIDGE_KEY] : null;
    return bridge && typeof bridge === "object" ? bridge : null;
  }

  function emitSafe(type, payload = {}) {
    if (!active || active.released) return;
    emit({
      type,
      generation: active.generation,
      sessionId: active.sessionId,
      itemId: active.itemId,
      ...sampleOf(active),
      ...payload
    });
  }

  function sampleOf(current) {
    return {
      sessionId: current.sessionId,
      itemId: current.itemId,
      state: current.state,
      positionMs: current.positionMs,
      durationMs: current.durationMs,
      seekable: current.seekable,
      observedAtMs: now(),
      trackRevision: current.trackRevision,
      audioTrackId: current.audioTrackId,
      subtitleTrackId: current.subtitleTrackId
    };
  }

  function snapshotOf(current) {
    if (!current || current.released) return null;
    return {
      ...sampleOf(current),
      firstFrameConfirmed: current.firstFrameConfirmed,
      tracks: current.tracks,
      info: current.info,
      mediaAccessId: current.mediaAccessId,
      mediaExpiresAtMs: current.mediaExpiresAtMs,
      mode: current.mode,
      ownerKind: current.ownerKind,
      content: current.content,
      preview: current.preview,
      seekableRange: { ...current.seekableRange }
    };
  }

  function isCurrent(requestGeneration) {
    return Boolean(active && !active.released && active.generation === requestGeneration);
  }

  function failActive(requestGeneration, error) {
    if (!isCurrent(requestGeneration)) return;
    lastErrorCode = (error && error.code) || lastErrorCode || "UNSUPPORTED_MEDIA";
    emitSafe("error", {
      code: lastErrorCode,
      message: "This stream cannot play on this TV."
    });
  }

  function cancelPendingClose() {
    if (pendingCloseTimer !== null) {
      cancel(pendingCloseTimer);
      pendingCloseTimer = null;
    }
    pendingCloseRequest = null;
  }

  function flushHostClose() {
    if (!pendingCloseRequest) return;
    const request = pendingCloseRequest;
    cancelPendingClose();
    void hostControl("stop", { sessionId: request.sessionId, itemId: request.itemId }).catch(() => {});
  }

  // The player stays up until the receiver has sent the final session state to
  // the service (onSessionFinalized). A fallback closes it if that never comes.
  function scheduleHostClose(sessionId, itemId) {
    cancelPendingClose();
    pendingCloseRequest = { sessionId, itemId };
    pendingCloseTimer = schedule(() => {
      pendingCloseTimer = null;
      flushHostClose();
    }, 6000);
  }

  function loadFullBoot(onload, onerror) {
    if (!doc || typeof doc.createElement !== "function") {
      onerror();
      return;
    }
    const script = doc.createElement("script");
    script.src = fullBootScript;
    script.async = true;
    script.onload = () => onload();
    script.onerror = () => onerror();
    try {
      (doc.head || doc.body || doc.documentElement).appendChild(script);
    } catch (_) {
      onerror();
    }
  }

  function startOnHost(request, requestGeneration) {
    const bridge = hostBridge();
    if (bridge && typeof bridge.open === "function") {
      let started;
      try {
        started = bridge.open(request);
      } catch (error) {
        failActive(requestGeneration, error);
        return;
      }
      Promise.resolve(started).catch((error) => failActive(requestGeneration, error));
      return;
    }
    const boot = win ? win.NuvioConnectFullBoot : null;
    const launch = () => {
      if (!isCurrent(requestGeneration)) return;
      const booted = win ? win.NuvioConnectFullBoot : null;
      if (!booted || typeof booted.startConnectPlayback !== "function") {
        failActive(requestGeneration, { code: "UNAVAILABLE" });
        return;
      }
      try {
        Promise.resolve(booted.startConnectPlayback(request)).catch((error) => failActive(requestGeneration, error));
      } catch (error) {
        failActive(requestGeneration, error);
      }
    };
    if (boot && typeof boot.startConnectPlayback === "function") {
      launch();
      return;
    }
    loadFullBoot(launch, () => failActive(requestGeneration, { code: "UNAVAILABLE" }));
  }

  function hostControl(action, args = {}) {
    const bridge = hostBridge();
    if (!bridge || typeof bridge.control !== "function") {
      return Promise.resolve(null);
    }
    try {
      return Promise.resolve(bridge.control(action, args));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  function assertActive(sessionId, itemId) {
    if (!active || active.released || active.sessionId !== sessionId || (itemId && active.itemId !== itemId)) {
      const error = new Error("The TV is on another item.");
      error.code = "STALE_STATE";
      throw error;
    }
    return active;
  }

  function buildRequest(item, valid, current) {
    const descriptor = {
      kind: valid.kind,
      url: valid.url
    };
    if (valid.headers) descriptor.headers = { ...valid.headers };
    if (Number.isFinite(Number(item.descriptor?.expiresAtMs))) {
      descriptor.expiresAtMs = Number(item.descriptor.expiresAtMs);
    }
    return {
      sessionId: current.sessionId,
      itemId: current.itemId,
      mode: current.mode,
      sourceMode: current.sourceMode,
      ownerKind: current.ownerKind,
      content: current.content,
      preview: current.preview,
      descriptor,
      mediaAccessId: current.mediaAccessId,
      expiresAtMs: current.mediaExpiresAtMs,
      positionMs: current.positionMs,
      playWhenReady: current.playWhenReady
    };
  }

  function handleHostEvent(event) {
    if (!event || typeof event !== "object") return;
    const current = active;
    if (!current || current.released) return;
    if (event.sessionId !== current.sessionId || event.itemId !== current.itemId) return;

    const positionMs = Number(event.positionMs);
    if (Number.isFinite(positionMs) && positionMs >= 0) {
      current.positionMs = Math.round(positionMs);
    }
    const durationMs = Number(event.durationMs);
    if (Number.isFinite(durationMs) && durationMs > 0) {
      current.durationMs = Math.round(durationMs);
      current.seekableRange = { startMs: 0, endMs: current.durationMs };
      if (typeof event.seekable !== "boolean") {
        const isLive = current.content && (current.content.kind === "live" || current.content.kind === "catchup");
        current.seekable = Boolean(current.durationMs > 5000 && !(isLive && current.durationMs <= 5000));
      }
    }
    if (typeof event.seekable === "boolean") current.seekable = event.seekable;
    if (typeof event.state === "string" && event.state) current.state = event.state;
    if (event.tracks && typeof event.tracks === "object") {
      current.tracks = {
        audio: Array.isArray(event.tracks.audio) ? event.tracks.audio : [],
        subtitles: Array.isArray(event.tracks.subtitles) ? event.tracks.subtitles : []
      };
    }
    if (Number.isFinite(Number(event.trackRevision))) {
      current.trackRevision = Number(event.trackRevision);
    }
    if (event.audioTrackId !== undefined) current.audioTrackId = event.audioTrackId;
    if (event.subtitleTrackId !== undefined) current.subtitleTrackId = event.subtitleTrackId;
    if (event.info && typeof event.info === "object") current.info = event.info;

    const type = String(event.type || "");
    if (!type) return;
    switch (type) {
      case "ready":
        if (event.state) current.state = event.state;
        break;
      case "firstFrame":
        current.firstFrameConfirmed = true;
        current.state = "playing";
        break;
      case "playing":
        current.state = "playing";
        break;
      case "paused":
        current.state = "paused";
        break;
      case "buffering":
        current.state = "buffering";
        break;
      case "seekSettled":
        if (current.state === "buffering" || !current.state) current.state = "playing";
        break;
      case "ended":
        current.state = "ended";
        break;
      case "error":
        current.state = "error";
        lastErrorCode = event.code || lastErrorCode || "UNSUPPORTED_MEDIA";
        break;
      case "tick":
      case "trackChanged":
        break;
      default:
        return;
    }
    const payload = {};
    if (type === "error") {
      payload.code = event.code || lastErrorCode || "UNSUPPORTED_MEDIA";
      payload.message = event.message || "This stream cannot play on this TV.";
    }
    if (type === "ready" && event.info && typeof event.info === "object") payload.info = event.info;
    emitSafe(type, payload);
  }

  async function open(item) {
    const valid = validateConnectDescriptor(item.descriptor, {
      guest: item.ownerKind === "guest",
      nowMs: now()
    });
    if (!valid.ok) {
      const error = new Error(valid.reason);
      error.code = "UNSUPPORTED_MEDIA";
      throw error;
    }
    cancelPendingClose();
    if (active && !active.released) {
      active.released = true;
    }
    generation += 1;
    const startPositionMs = Math.max(
      0,
      Math.round(Number(item.positionMs !== undefined ? item.positionMs : item.startPositionMs) || 0)
    );
    const playWhenReady = item.playWhenReady !== false;
    const current = {
      generation,
      sessionId: item.sessionId,
      itemId: item.itemId,
      mode: item.mode || "handoff",
      sourceMode: item.sourceMode || null,
      ownerKind: item.ownerKind || "member",
      content: item.content || {},
      preview: item.preview || null,
      descriptor: {
        kind: valid.kind,
        url: valid.url,
        headers: valid.headers || null
      },
      mediaAccessId: item.mediaAccessId || null,
      mediaExpiresAtMs: item.expiresAtMs || item.descriptor?.expiresAtMs || null,
      positionMs: startPositionMs,
      durationMs: null,
      seekable: true,
      seekableRange: { startMs: 0, endMs: null },
      playWhenReady,
      state: playWhenReady ? "opening" : "paused",
      firstFrameConfirmed: false,
      trackRevision: 0,
      audioTrackId: null,
      subtitleTrackId: null,
      tracks: { audio: [], subtitles: [] },
      info: null,
      released: false
    };
    active = current;
    const request = buildRequest(item, valid, current);
    startOnHost(request, current.generation);
    return appliedReceipt({ state: current.state, ready: true });
  }

  async function setPlaying(sessionId, itemId, playing) {
    const current = assertActive(sessionId, itemId);
    const want = playing === true;
    const result = await hostControl("setPlaying", { sessionId, itemId, playing: want });
    if (result && result.status && result.status !== "applied") return result;
    current.state = want ? "playing" : "paused";
    return appliedReceipt({ playing: want, state: current.state });
  }

  function seekTo(sessionId, itemId, positionMs) {
    const current = assertActive(sessionId, itemId);
    if (!current.seekable) {
      return rejectedReceipt("NOT_ALLOWED", "This live stream cannot seek.");
    }
    const clamped = clampSeekPosition(positionMs, current.seekableRange);
    if (!clamped.allowed) return rejectedReceipt("NOT_ALLOWED", "This stream cannot seek.");
    current.positionMs = clamped.positionMs;
    void hostControl("seekTo", { sessionId, itemId, positionMs: clamped.positionMs }).catch(() => {});
    return appliedReceipt({ positionMs: clamped.positionMs });
  }

  function goLive(sessionId, itemId) {
    const current = assertActive(sessionId, itemId);
    const isLive = current.content && (current.content.kind === "live" || current.content.kind === "catchup");
    if (!isLive) return rejectedReceipt("NOT_ALLOWED", "This item is not live.");
    const endMs = current.seekableRange && current.seekableRange.endMs;
    if (!current.seekable || !endMs) {
      return rejectedReceipt("NOT_ALLOWED", "This live stream has no seek window.");
    }
    void hostControl("goLive", { sessionId, itemId }).catch(() => {});
    current.positionMs = Math.max(0, Number(endMs) - 1000);
    return appliedReceipt({ live: true, positionMs: current.positionMs });
  }

  async function setAudioTrack(sessionId, itemId, trackId) {
    const current = assertActive(sessionId, itemId);
    if (!current.tracks || current.tracks.audio.length <= 1) {
      return rejectedReceipt("NOT_ALLOWED", "This stream has one audio track.");
    }
    const result = await hostControl("setAudioTrack", { sessionId, itemId, trackId });
    if (!result) return rejectedReceipt("NOT_ALLOWED", "Audio track changes are not supported by this player.");
    if (result.status && result.status !== "applied") return result;
    const applied = result.result || {};
    if (applied.audioTrackId !== undefined) current.audioTrackId = applied.audioTrackId;
    if (Number.isFinite(Number(applied.trackRevision))) current.trackRevision = Number(applied.trackRevision);
    if (Array.isArray(applied.audioTracks)) current.tracks = { ...current.tracks, audio: applied.audioTracks };
    return appliedReceipt({
      audioTrackId: current.audioTrackId,
      trackRevision: current.trackRevision,
      audioTracks: current.tracks.audio
    });
  }

  async function setSubtitleTrack(sessionId, itemId, trackId) {
    const current = assertActive(sessionId, itemId);
    const result = await hostControl("setSubtitleTrack", { sessionId, itemId, trackId });
    if (!result) return rejectedReceipt("NOT_ALLOWED", "Subtitle track changes are not supported by this player.");
    if (result.status && result.status !== "applied") return result;
    const applied = result.result || {};
    if (applied.subtitleTrackId !== undefined) current.subtitleTrackId = applied.subtitleTrackId;
    if (Number.isFinite(Number(applied.trackRevision))) current.trackRevision = Number(applied.trackRevision);
    if (Array.isArray(applied.subtitles)) current.tracks = { ...current.tracks, subtitles: applied.subtitles };
    return appliedReceipt({
      subtitleTrackId: current.subtitleTrackId,
      trackRevision: current.trackRevision,
      subtitles: current.tracks.subtitles
    });
  }

  async function refreshDescriptor(descriptor) {
    const current = active;
    if (!current || current.released) {
      const error = new Error("No active item.");
      error.code = "STALE_STATE";
      throw error;
    }
    const valid = validateConnectDescriptor(descriptor, {
      guest: current.ownerKind === "guest",
      nowMs: now()
    });
    if (!valid.ok) {
      const error = new Error(valid.reason);
      error.code = "UNSUPPORTED_MEDIA";
      throw error;
    }
    const refreshDescriptor = { kind: valid.kind, url: valid.url };
    if (valid.headers) refreshDescriptor.headers = { ...valid.headers };
    if (Number.isFinite(Number(descriptor?.expiresAtMs))) {
      refreshDescriptor.expiresAtMs = Number(descriptor.expiresAtMs);
    }
    const positionMs = current.positionMs;
    const wasPlaying = current.state === "playing" || current.state === "buffering";
    const result = await hostControl("refreshDescriptor", {
      sessionId: current.sessionId,
      itemId: current.itemId,
      descriptor: refreshDescriptor,
      positionMs,
      playWhenReady: wasPlaying
    });
    if (result && result.status && result.status !== "applied") {
      const error = new Error((result.error && result.error.message) || "Could not refresh the stream.");
      error.code = (result.error && result.error.code) || "UNAVAILABLE";
      throw error;
    }
    current.descriptor = { kind: valid.kind, url: valid.url, headers: valid.headers || null };
    current.mediaExpiresAtMs = descriptor?.expiresAtMs || current.mediaExpiresAtMs;
    return { refreshed: true };
  }

  function showInfo() {
    const current = active;
    if (!current || current.released) return rejectedReceipt("STALE_STATE", "Nothing is playing.");
    void hostControl("showInfo", { sessionId: current.sessionId, itemId: current.itemId }).catch(() => {});
    return appliedReceipt({ info: current.info || null });
  }

  function dismissInfo() {
    const current = active;
    if (!current || current.released) return appliedReceipt({ info: null });
    void hostControl("dismissInfo", { sessionId: current.sessionId, itemId: current.itemId }).catch(() => {});
    return appliedReceipt({ info: null });
  }

  function stop(sessionId, itemId) {
    if (!active || active.released) return { alreadyStopped: true, sample: null };
    if (sessionId && (active.sessionId !== sessionId || (itemId && active.itemId !== itemId))) {
      // Never stop a newer item for a late command.
      return { alreadyStopped: true, stale: true, sample: null };
    }
    const current = active;
    const sample = sampleOf(current);
    const firstFrameConfirmed = current.firstFrameConfirmed;
    const mediaAccessId = current.mediaAccessId;
    current.released = true;
    active = null;
    scheduleHostClose(current.sessionId, current.itemId);
    return { alreadyStopped: false, sample, firstFrameConfirmed, mediaAccessId };
  }

  function release() {
    cancelPendingClose();
    if (!active) return;
    const current = active;
    current.released = true;
    active = null;
    void hostControl("stop", { sessionId: current.sessionId, itemId: current.itemId }).catch(() => {});
  }

  function snapshot() {
    if (!active) return null;
    return snapshotOf(active);
  }

  // Called by the receiver after the ended/stopped session was reported to the
  // service. Only then close the full player and return to the Connect UI.
  function onSessionFinalized(sessionId, itemId) {
    if (!pendingCloseRequest) return;
    if (sessionId && pendingCloseRequest.sessionId !== sessionId) return;
    if (itemId && pendingCloseRequest.itemId !== itemId) return;
    flushHostClose();
  }

  if (win) {
    try {
      win[SINK_KEY] = handleHostEvent;
    } catch (_) {}
  }

  return {
    open,
    stop,
    release,
    snapshot,
    setPlaying,
    seekTo,
    goLive,
    setAudioTrack,
    setSubtitleTrack,
    refreshDescriptor,
    showInfo,
    dismissInfo,
    onSessionFinalized,
    getLastErrorCode: () => lastErrorCode,
    isActive: () => Boolean(active) || Boolean(hostBridge()),
    engineKind: () => "nuvio-player",
    _handleHostEvent: handleHostEvent
  };
}
