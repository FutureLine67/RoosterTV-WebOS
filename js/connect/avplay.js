// Standalone AVPlay adapter for the Connect receiver.
// Used only when the TV exposes AVPlay outside Samsung Tizen builds (for
// example LG webOS firmware with a native AVPlay bridge). Samsung Tizen and
// builds without AVPlay use the HTML video / HLS.js path in media.js.

import { appliedReceipt, rejectedReceipt, failedReceipt } from "./protocol.js";

function normalizeTrackType(value) {
  return String(value || "").trim().toUpperCase();
}

function parseExtraInfo(value) {
  if (!value) return {};
  if (typeof value === "object") return value;
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (_) {
    return {};
  }
}

function trackLabel(track, fallback) {
  const raw = track && (track.name || track.title || track.label || track.language || track.lang);
  return String(raw || fallback).slice(0, 80);
}

function trackLanguage(track) {
  if (!track) return "";
  const extra = parseExtraInfo(track.extra_info || track.extraInfo || null);
  return String(track.language || track.lang || extra.language || extra.lang || "").slice(0, 64);
}

export function findAvPlayApi(win, options = {}) {
  if (!win) return null;
  const platform = options.platform ||
    (win.__NUVIO_PLATFORM__ || "").toString().toLowerCase();
  const ua = String((win.navigator && win.navigator.userAgent) || "").toLowerCase();
  if (platform === "tizen" || win.tizen || ua.indexOf("tizen") !== -1) return null;
  const webapis = win.webapis || null;
  const doc = win.document || null;
  const candidates = [
    webapis && webapis.avplay,
    webapis && webapis.avPlay,
    win.avplay,
    win.avPlay,
    doc && typeof doc.getElementById === "function" ? doc.getElementById("avPlayerObject") : null
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (typeof candidate.open !== "function" || typeof candidate.play !== "function" ||
        typeof candidate.stop !== "function" || typeof candidate.close !== "function") continue;
    return candidate;
  }
  return null;
}

export function buildAvPlayTrackList(totalTracks, currentStreams) {
  const audio = [];
  const subtitles = [{ id: "s-0", label: "Off", language: "", off: true, active: true }];
  if (!Array.isArray(totalTracks)) {
    return { audio, subtitles, audioTrackId: null, subtitleTrackId: null, signature: "none" };
  }
  const current = Array.isArray(currentStreams) ? currentStreams : [];
  const currentAudio = current.find((track) => normalizeTrackType(track && track.type) === "AUDIO");
  const currentText = current.find((track) => normalizeTrackType(track && track.type) === "TEXT");
  const currentAudioIndex = Number(currentAudio && currentAudio.index);
  const currentTextIndex = Number(currentText && currentText.index);
  const selectedText = Number.isFinite(currentTextIndex) && currentTextIndex >= 0;
  let ordinalAudio = 0;
  let ordinalText = 0;
  totalTracks.forEach((track, fallbackIndex) => {
    if (!track || typeof track !== "object") return;
    const type = normalizeTrackType(track.type);
    const rawIndex = Number(track.index);
    const index = Number.isFinite(rawIndex) && rawIndex >= 0 ? rawIndex : fallbackIndex;
    if (type === "AUDIO") {
      ordinalAudio += 1;
      audio.push({
        id: `a-${index}`,
        label: trackLabel(track, `Audio ${ordinalAudio}`),
        language: trackLanguage(track),
        active: Number.isFinite(currentAudioIndex) && currentAudioIndex === index,
        avIndex: index
      });
    } else if (type === "TEXT" || type === "SUBTITLE") {
      ordinalText += 1;
      subtitles.push({
        id: `s-${index}`,
        label: trackLabel(track, `Subtitles ${ordinalText}`),
        language: trackLanguage(track),
        off: false,
        active: selectedText ? currentTextIndex === index : false,
        avIndex: index
      });
    }
  });
  if (audio.length && !audio.some((track) => track.active)) audio[0].active = true;
  if (selectedText && subtitles.length > 1) {
    const activeSub = subtitles.find((track) => !track.off && track.active);
    subtitles[0].active = !activeSub;
  }
  const activeAudio = audio.find((track) => track.active) || null;
  const activeSub = subtitles.find((track) => !track.off && track.active) || null;
  const signature = JSON.stringify({
    audio: audio.map((t) => [t.id, t.label, t.active]),
    subtitles: subtitles.map((t) => [t.id, t.label, t.active])
  });
  return {
    audio,
    subtitles,
    audioTrackId: activeAudio ? activeAudio.id : null,
    subtitleTrackId: activeSub ? activeSub.id : null,
    signature
  };
}

export function createAvPlayAdapter(options = {}) {
  const win = options.win || null;
  const platform = options.platform || (win && win.__NUVIO_PLATFORM__) || "";
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const emit = typeof options.onEvent === "function" ? options.onEvent : () => {};
  const api = options.avplay || findAvPlayApi(win, { platform });
  let generation = 0;
  let active = null;

  function isAvailable() {
    return Boolean(api);
  }

  function emitSafe(type, payload = {}) {
    if (!active || active.released) return;
    emit({
      type,
      generation: active.generation,
      sessionId: active.sessionId,
      itemId: active.itemId,
      ...payload
    });
  }

  function safeCall(fn, fallback) {
    try {
      if (typeof fn === "function") return fn();
    } catch (_) {}
    return fallback;
  }

  function currentMs(current) {
    const value = Number(safeCall(() => current.api.getCurrentTime(), current.currentMs || 0));
    if (Number.isFinite(value) && value >= 0) current.currentMs = value;
    return Math.max(0, Math.round(Number(current.currentMs) || 0));
  }

  function durationMs(current) {
    const value = Number(safeCall(() => current.api.getDuration(), 0));
    if (Number.isFinite(value) && value > 0) {
      current.durationMs = Math.round(value);
    }
    return current.durationMs || null;
  }

  function clearCurrentTimers(current) {
    if (!current || !current.timers) return;
    for (const id of current.timers) {
      try { win.clearTimeout(id); } catch (_) {}
    }
    current.timers = [];
  }

  function refreshTracks(current, force = false) {
    if (!current || current.released) return;
    const stamp = now();
    if (!force && stamp - current.lastTrackSyncAtMs < 220) return;
    current.lastTrackSyncAtMs = stamp;
    let total = null;
    try {
      const value = typeof current.api.getTotalTrackInfo === "function"
        ? current.api.getTotalTrackInfo() : null;
      if (Array.isArray(value)) total = value;
    } catch (_) {
      total = null;
    }
    if (total === null) return;
    let streams = [];
    try {
      const value = typeof current.api.getCurrentStreamInfo === "function"
        ? current.api.getCurrentStreamInfo() : [];
      streams = Array.isArray(value) ? value : [];
    } catch (_) {
      streams = [];
    }
    const list = buildAvPlayTrackList(total, streams);
    if (list.signature !== current.trackSignature) {
      current.trackSignature = list.signature;
      current.trackRevision += 1;
      current.tracks = { audio: list.audio, subtitles: list.subtitles };
      current.audioTrackId = list.audioTrackId;
      current.subtitleTrackId = list.subtitleTrackId;
      emitSafe("trackChanged", sample(current));
    } else {
      current.audioTrackId = list.audioTrackId;
      current.subtitleTrackId = list.subtitleTrackId;
    }
  }

  function infoOf(current) {
    const audio = current.tracks && current.tracks.audio
      ? current.tracks.audio.find((track) => track.active) : null;
    return {
      engine: "avplay",
      state: current.state,
      seekable: Boolean(current.seekable),
      audioLanguage: audio && audio.language ? audio.language : null,
      audioLabel: audio && audio.label ? audio.label : null,
      videoWidth: null,
      videoHeight: null,
      frameRate: null,
      videoCodec: null,
      audioCodec: null,
      bitrate: null,
      sourceQuality: null
    };
  }

  function sample(current = active) {
    if (!current || current.released) return null;
    if (current.ready) {
      currentMs(current);
      durationMs(current);
    }
    const duration = current.durationMs;
    const isLive = current.content && (current.content.kind === "live" || current.content.kind === "catchup");
    current.seekable = Boolean(duration && duration > 5000 && !(isLive && duration <= 5000));
    if (duration) current.seekableRange = { startMs: 0, endMs: duration };
    return {
      sessionId: current.sessionId,
      itemId: current.itemId,
      state: current.state,
      positionMs: Math.max(0, Math.round(Number(current.currentMs) || 0)),
      durationMs: duration,
      seekable: current.seekable,
      observedAtMs: now(),
      trackRevision: current.trackRevision,
      audioTrackId: current.audioTrackId,
      subtitleTrackId: current.subtitleTrackId,
      tracks: current.tracks,
      info: infoOf(current)
    };
  }

  function scheduleFirstFrameCheck(current) {
    if (!current || current.released || current.firstFrameConfirmed) return;
    const check = () => {
      if (!current || current.released || current !== active || current.firstFrameConfirmed) return;
      if (current.state !== "playing") return;
      const elapsed = now() - current.playbackStartedAtMs;
      const moved = currentMs(current) > (current.startAppliedPositionMs || 0) + 30;
      if (elapsed >= 350 || moved) {
        current.firstFrameConfirmed = true;
        emitSafe("firstFrame", sample(current));
        return;
      }
      const timer = win.setTimeout(check, 150);
      current.timers.push(timer);
    };
    const timer = win.setTimeout(check, 120);
    current.timers.push(timer);
  }

  function applyStartPosition(current) {
    if (current.startApplied) return;
    current.startApplied = true;
    const start = Math.max(0, Math.round(Number(current.startPositionMs) || 0));
    if (!start) return;
    const duration = durationMs(current);
    const clamped = duration ? Math.min(start, Math.max(0, duration - 500)) : start;
    current.startAppliedPositionMs = clamped;
    current.currentMs = clamped;
    safeCall(() => current.api.seekTo(clamped));
  }

  function releaseActive() {
    const current = active;
    if (!current) return null;
    active = null;
    current.released = true;
    clearCurrentTimers(current);
    try { if (typeof current.api.setListener === "function") current.api.setListener({}); } catch (_) {}
    try { current.api.stop(); } catch (_) {}
    try { current.api.close(); } catch (_) {}
    return current;
  }

  function displayRect() {
    let width = Number(win && win.innerWidth) || 1920;
    let height = Number(win && win.innerHeight) || 1080;
    if (options.container && options.container.getBoundingClientRect) {
      try {
        const rect = options.container.getBoundingClientRect();
        if (rect && Number(rect.width) > 0 && Number(rect.height) > 0) {
          width = Math.round(rect.width);
          height = Math.round(rect.height);
        }
      } catch (_) {}
    }
    return { left: 0, top: 0, width, height };
  }

  function configureDisplay(current) {
    const rect = displayRect();
    const applied = safeCall(() => {
      if (typeof current.api.setDisplayRect === "function") {
        current.api.setDisplayRect(rect.left, rect.top, rect.width, rect.height);
        return true;
      }
      return false;
    }, false);
    if (!applied && typeof current.api.setDisplayMethod === "function") {
      safeCall(() => current.api.setDisplayMethod("PLAYER_DISPLAY_MODE_FULL_SCREEN"));
    }
  }

  function open(item, descriptor) {
    return new Promise((resolve, reject) => {
      if (!api) {
        reject(Object.assign(new Error("AVPlay is not available."), { code: "UNSUPPORTED_MEDIA" }));
        return;
      }
      releaseActive();
      generation += 1;
      const current = {
        generation,
        sessionId: item.sessionId,
        itemId: item.itemId,
        mode: item.mode || "handoff",
        sourceMode: item.sourceMode || null,
        ownerKind: item.ownerKind || "member",
        content: item.content || {},
        preview: item.preview || null,
        descriptor,
        mediaAccessId: item.mediaAccessId || null,
        mediaExpiresAtMs: item.expiresAtMs || descriptor.expiresAtMs || null,
        api,
        startPositionMs: item.positionMs !== undefined ? item.positionMs : 0,
        startApplied: false,
        startAppliedPositionMs: 0,
        playWhenReady: item.playWhenReady !== false,
        state: "opening",
        ready: false,
        ended: false,
        seekable: true,
        seekableRange: { startMs: 0, endMs: null },
        durationMs: null,
        currentMs: Math.max(0, Math.round(Number(item.positionMs) || 0)),
        playbackStartedAtMs: 0,
        firstFrameConfirmed: false,
        trackRevision: 0,
        trackSignature: "",
        lastTrackSyncAtMs: 0,
        audioTrackId: null,
        subtitleTrackId: null,
        tracks: { audio: [], subtitles: [] },
        timers: [],
        released: false
      };
      active = current;
      let settled = false;
      let prepared = false;
      let pollTimer = 0;
      let prepareTimeout = 0;
      const cleanupPrepare = () => {
        if (pollTimer) { try { win.clearTimeout(pollTimer); } catch (_) {} pollTimer = 0; }
        if (prepareTimeout) { try { win.clearTimeout(prepareTimeout); } catch (_) {} prepareTimeout = 0; }
      };
      const onPrepared = () => {
        if (settled || current.released) return;
        if (prepared) return;
        prepared = true;
        settled = true;
        cleanupPrepare();
        current.ready = true;
        current.state = current.playWhenReady ? "opening" : "paused";
        refreshTracks(current, true);
        applyStartPosition(current);
        emitSafe("ready", {
          state: current.state,
          durationMs: durationMs(current),
          seekable: true,
          tracks: current.tracks,
          trackRevision: current.trackRevision,
          audioTrackId: current.audioTrackId,
          subtitleTrackId: current.subtitleTrackId,
          info: infoOf(current)
        });
        if (current.playWhenReady) {
          try {
            current.api.play();
            current.state = "playing";
            current.playbackStartedAtMs = now();
            scheduleFirstFrameCheck(current);
            emitSafe("playing", sample(current));
          } catch (_) {
            current.state = "paused";
            emitSafe("paused", sample(current));
          }
        }
        resolve(appliedReceipt({ state: current.state, ready: true }));
      };
      const onPrepareError = () => {
        if (settled || current.released) return;
        settled = true;
        cleanupPrepare();
        emitSafe("error", { code: "UNSUPPORTED_MEDIA", message: "This stream cannot play on this TV." });
        if (current === active) releaseActive();
        reject(Object.assign(new Error("AVPlay could not prepare the stream."), { code: "UNSUPPORTED_MEDIA" }));
      };
      current.onPrepared = onPrepared;
      current.onPrepareError = onPrepareError;
      try {
        if (descriptor.headers && Object.keys(descriptor.headers).length > 0) {
          throw Object.assign(new Error("AVPlay cannot apply custom headers."), { code: "UNSUPPORTED_MEDIA" });
        }
        current.api.open(descriptor.url);
        if (typeof current.api.setListener === "function") {
          current.api.setListener({
            onbufferingstart: () => {
              if (current !== active || current.released) return;
              current.state = "buffering";
              emitSafe("buffering", sample(current));
            },
            onbufferingcomplete: () => {
              if (current !== active || current.released) return;
              if (!prepared) {
                const state = String(safeCall(() => current.api.getState(), "") || "").toUpperCase();
                if (state === "READY") onPrepared();
                return;
              }
              if (!current.ended) {
                current.state = "playing";
                emitSafe("playing", sample(current));
              }
            },
            oncurrentplaytime: (timeMs) => {
              if (current !== active || current.released || current.ended) return;
              const value = Number(timeMs);
              if (Number.isFinite(value) && value >= 0) current.currentMs = value;
              refreshTracks(current);
              const snap = sample(current);
              if (!current.firstFrameConfirmed && current.state === "playing") {
                const elapsed = now() - current.playbackStartedAtMs;
                if (elapsed >= 350 || snap.positionMs > (current.startAppliedPositionMs || 0) + 30) {
                  current.firstFrameConfirmed = true;
                  emitSafe("firstFrame", snap);
                }
              }
              emitSafe("tick", snap);
            },
            onstreamcompleted: () => {
              if (current !== active || current.released) return;
              current.ended = true;
              current.state = "ended";
              const snap = sample(current);
              if (current.durationMs) current.currentMs = current.durationMs;
              emitSafe("ended", snap);
            },
            onerror: () => {
              if (current !== active || current.released) return;
              current.state = "error";
              emitSafe("error", { code: "UNSUPPORTED_MEDIA", message: "This stream cannot play on this TV." });
            },
            onpause: () => {
              if (current !== active || current.released) return;
              if (current.state === "playing") {
                current.state = "paused";
                emitSafe("paused", sample(current));
              }
            },
            onplay: () => {
              if (current !== active || current.released) return;
              current.state = "playing";
            }
          });
        }
        configureDisplay(current);
        if (typeof current.api.prepareAsync === "function") {
          current.api.prepareAsync(onPrepared, onPrepareError);
        } else if (typeof current.api.prepare === "function") {
          current.api.prepare();
          onPrepared();
        } else {
          throw Object.assign(new Error("AVPlay cannot prepare."), { code: "UNSUPPORTED_MEDIA" });
        }
      } catch (error) {
        onPrepareError();
        return;
      }
      if (prepared) return;
      // Some TV firmware reaches READY without firing the prepare callback.
      const deadline = now() + 20000;
      const poll = () => {
        if (prepared || current.released || current !== active) return;
        const state = String(safeCall(() => current.api.getState(), "") || "").toUpperCase();
        if (state === "READY") {
          onPrepared();
          return;
        }
        if (now() >= deadline) {
          onPrepareError();
          return;
        }
        pollTimer = win.setTimeout(poll, 400);
      };
      pollTimer = win.setTimeout(poll, 400);
      prepareTimeout = win.setTimeout(() => onPrepareError(), 21000);
    });
  }

  function assertActive(sessionId, itemId) {
    if (!active || active.released ||
        (sessionId && (active.sessionId !== sessionId || (itemId && active.itemId !== itemId)))) {
      const error = new Error("The TV is on another item.");
      error.code = "STALE_STATE";
      throw error;
    }
    return active;
  }

  async function setPlaying(sessionId, itemId, playing) {
    const current = assertActive(sessionId, itemId);
    const want = playing === true;
    if (want) current.api.play(); else current.api.pause();
    current.state = want ? "playing" : "paused";
    if (want && !current.playbackStartedAtMs) current.playbackStartedAtMs = now();
    if (want) {
      emitSafe("playing", sample(current));
      if (!current.firstFrameConfirmed) scheduleFirstFrameCheck(current);
    } else {
      emitSafe("paused", sample(current));
    }
    return appliedReceipt({ playing: want, state: current.state });
  }

  function seekTo(sessionId, itemId, positionMs) {
    const current = assertActive(sessionId, itemId);
    if (!current.seekable) {
      return rejectedReceipt("NOT_ALLOWED", "This live stream cannot seek.");
    }
    const requested = Math.max(0, Math.round(Number(positionMs) || 0));
    const duration = durationMs(current);
    const target = duration ? Math.min(duration, requested) : requested;
    try {
      current.api.seekTo(target);
    } catch (_) {
      return rejectedReceipt("NOT_ALLOWED", "This stream cannot seek yet.");
    }
    current.currentMs = target;
    const emitSeek = () => {
      if (current !== active || current.released || current.ended) return;
      const snap = sample(current);
      emitSafe("seekSettled", snap);
    };
    const timer = win.setTimeout(emitSeek, 250);
    current.timers.push(timer);
    return appliedReceipt({ positionMs: target });
  }

  function goLive(sessionId, itemId) {
    const current = assertActive(sessionId, itemId);
    const isLive = current.content && (current.content.kind === "live" || current.content.kind === "catchup");
    if (!isLive) return rejectedReceipt("NOT_ALLOWED", "This item is not live.");
    const duration = durationMs(current);
    if (!current.seekable || !duration) {
      return rejectedReceipt("NOT_ALLOWED", "This live stream has no seek window.");
    }
    return seekTo(sessionId, itemId, Math.max(0, duration - 1000));
  }

  function changeTrack(sessionId, itemId, type, trackId) {
    const current = assertActive(sessionId, itemId);
    if (type === "AUDIO") {
      const target = (current.tracks.audio || []).find((track) => track.id === trackId);
      if (!target) return rejectedReceipt("STALE_STATE", "That audio track is not available.");
      try { current.api.setSelectTrack("AUDIO", target.avIndex); }
      catch (_) { return rejectedReceipt("NOT_ALLOWED", "Audio track changes are not supported by this player."); }
      refreshTracks(current, true);
      return appliedReceipt({
        audioTrackId: current.audioTrackId,
        trackRevision: current.trackRevision,
        audioTracks: current.tracks.audio
      });
    }
    let index = -1;
    if (trackId !== null && trackId !== undefined && trackId !== "s-0") {
      const target = (current.tracks.subtitles || []).find((track) => track.id === trackId && !track.off);
      if (!target) return rejectedReceipt("STALE_STATE", "That subtitle track is not available.");
      index = target.avIndex;
    }
    try { current.api.setSelectTrack("TEXT", index); }
    catch (_) {
      if (index < 0) {
        try { current.api.setSelectTrack("TEXT", 0); } catch (_) {
          return rejectedReceipt("NOT_ALLOWED", "Caption changes are not supported by this player.");
        }
      } else {
        return rejectedReceipt("NOT_ALLOWED", "Caption changes are not supported by this player.");
      }
    }
    refreshTracks(current, true);
    return appliedReceipt({
      subtitleTrackId: current.subtitleTrackId,
      trackRevision: current.trackRevision,
      subtitles: current.tracks.subtitles
    });
  }

  function stop(sessionId, itemId) {
    if (!active) return { alreadyStopped: true, sample: null };
    if (sessionId && active.sessionId !== sessionId) {
      return { alreadyStopped: true, stale: true, sample: null };
    }
    if (itemId && active.itemId !== itemId) {
      return { alreadyStopped: true, stale: true, sample: null };
    }
    const snap = sample(active);
    const firstFrameConfirmed = active.firstFrameConfirmed;
    const mediaAccessId = active.mediaAccessId;
    releaseActive();
    return { alreadyStopped: false, sample: snap, firstFrameConfirmed, mediaAccessId };
  }

  function release() {
    releaseActive();
  }

  function snapshot() {
    if (!active || active.released) return null;
    return {
      ...sample(active),
      firstFrameConfirmed: active.firstFrameConfirmed,
      mediaAccessId: active.mediaAccessId,
      mediaExpiresAtMs: active.mediaExpiresAtMs,
      mode: active.mode,
      ownerKind: active.ownerKind,
      content: active.content,
      preview: active.preview
    };
  }

  function showInfo() {
    if (!active || active.released) return failedReceipt("STALE_STATE", "Nothing is playing.");
    return appliedReceipt({ info: infoOf(active) });
  }

  function dismissInfo() {
    return appliedReceipt({ info: null });
  }

  function activeItem() {
    if (!active || active.released) return null;
    return {
      sessionId: active.sessionId,
      itemId: active.itemId,
      mode: active.mode,
      sourceMode: active.sourceMode,
      ownerKind: active.ownerKind,
      content: active.content,
      preview: active.preview,
      mediaAccessId: active.mediaAccessId,
      state: active.state,
      positionMs: currentMs(active),
      playWhenReady: active.state === "playing" || active.state === "buffering"
    };
  }

  return {
    isAvailable,
    open,
    stop,
    release,
    snapshot,
    setPlaying,
    seekTo,
    goLive,
    setAudioTrack: (s, i, id) => changeTrack(s, i, "AUDIO", id),
    setSubtitleTrack: (s, i, id) => changeTrack(s, i, "TEXT", id),
    showInfo,
    dismissInfo,
    isActive: () => Boolean(active && !active.released),
    activeItem
  };
}
