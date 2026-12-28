// Receiver media boundary. Opens one authorized direct descriptor at a time
// and never imports the full player, catalog or proxy graph.

import { CONNECT_MEDIA_KINDS } from "./constants.js";
import { createAvPlayAdapter } from "./avplay.js";
import {
  appliedReceipt,
  rejectedReceipt,
  failedReceipt,
  validateConnectDescriptor
} from "./protocol.js";
import { exactLookupKey, readExactMappings } from "./exactStore.js";

export { exactLookupKey };

// Narrow exact lookup hook for Play using TV. It accepts a typed identifier
// and returns at most one authorized descriptor from a pre-existing mapping.
// It never loads a playlist, guide or catalog.
export async function resolveExactTvItem(win, content, options = {}) {
  const custom = options.resolver ||
    (win && typeof win.__NUVIO_CONNECT_LOCAL_RESOLVER__ === "function"
      ? win.__NUVIO_CONNECT_LOCAL_RESOLVER__
      : null);
  const guest = options.guest === true;
  if (custom) {
    try {
      const result = await custom(content, options);
      if (!result || !result.descriptor) return { ok: false, code: "NO_EXACT_MATCH" };
      const valid = validateConnectDescriptor(result.descriptor, { guest, nowMs: options.nowMs });
      if (!valid.ok) return { ok: false, code: guest ? "NOT_ALLOWED" : "UNSUPPORTED_MEDIA" };
      return { ok: true, descriptor: result.descriptor, preview: result.preview || null };
    } catch (_) {
      return { ok: false, code: "NO_EXACT_MATCH" };
    }
  }
  let mappings = options.mappings || null;
  if (!mappings && win) mappings = readExactMappings(win);
  const key = exactLookupKey(content);
  if (!mappings || typeof mappings !== "object" || !key) return { ok: false, code: "NO_EXACT_MATCH" };
  const entry = mappings[key];
  if (!entry || typeof entry !== "object") return { ok: false, code: "NO_EXACT_MATCH" };
  const descriptor = entry.descriptor || entry;
  const valid = validateConnectDescriptor(descriptor, { guest, nowMs: options.nowMs });
  if (!valid.ok) return { ok: false, code: guest ? "NOT_ALLOWED" : "UNSUPPORTED_MEDIA" };
  return { ok: true, descriptor, preview: entry.preview || null };
}

export function clampSeekPosition(positionMs, seekable) {
  const requested = Math.max(0, Math.round(Number(positionMs) || 0));
  if (!seekable) return { allowed: false, positionMs: 0 };
  const start = Math.max(0, Number(seekable.startMs) || 0);
  const end = Number(seekable.endMs);
  if (!Number.isFinite(end) || end <= start) return { allowed: true, positionMs: requested };
  return { allowed: true, positionMs: Math.min(end, Math.max(start, requested)) };
}

function trackLabel(track, fallback) {
  const label = track && (track.name || track.label || track.language || track.lang);
  return String(label || fallback).slice(0, 80);
}

export function buildTrackList(hls, video) {
  const audio = [];
  const subtitles = [{ id: "s-0", label: "Off", language: "", off: true, active: true }];
  let revisionSource = "";
  if (hls && Array.isArray(hls.audioTracks) && hls.audioTracks.length > 0) {
    hls.audioTracks.forEach((track, index) => {
      audio.push({
        id: `a-${index + 1}`,
        label: trackLabel(track, `Audio ${index + 1}`),
        language: String(track.lang || track.language || ""),
        active: index === hls.audioTrack
      });
    });
    revisionSource += `hls-a:${audio.map((t) => `${t.id}:${t.label}:${t.active ? 1 : 0}`).join(",")};`;
  }
  if (hls && Array.isArray(hls.subtitleTracks) && hls.subtitleTracks.length > 0) {
    hls.subtitleTracks.forEach((track, index) => {
      subtitles.push({
        id: `s-${index + 1}`,
        label: trackLabel(track, `Subtitles ${index + 1}`),
        language: String(track.lang || track.language || ""),
        off: false,
        active: index === hls.subtitleTrack
      });
    });
    revisionSource += `hls-s:${subtitles.map((t) => `${t.id}:${t.label}:${t.active ? 1 : 0}`).join(",")}`;
  }
  if (!audio.length && video && video.audioTracks && video.audioTracks.length > 0) {
    for (let index = 0; index < video.audioTracks.length; index += 1) {
      const track = video.audioTracks[index];
      const id = `a-${index + 1}`;
      audio.push({
        id,
        label: trackLabel(track, `Audio ${index + 1}`),
        language: String(track.language || ""),
        active: audio.length === 0
      });
    }
    revisionSource += `video-a:${audio.map((t) => `${t.id}:${t.label}`).join(",")};`;
  }
  if (!subtitles.length || (subtitles.length === 1 && video && video.textTracks && video.textTracks.length > 0)) {
    for (let index = 0; index < (video.textTracks ? video.textTracks.length : 0); index += 1) {
      const track = video.textTracks[index];
      if (track.kind === "chapters" || track.kind === "metadata") continue;
      subtitles.push({
        id: `s-${index + 1}`,
        label: trackLabel(track, `Subtitles ${index + 1}`),
        language: String(track.language || ""),
        off: false,
        active: track.mode === "showing"
      });
    }
    revisionSource += `video-s:${subtitles.map((t) => `${t.id}:${t.label}:${t.active ? 1 : 0}`).join(",")}`;
  }
  if (audio.length && !audio.some((track) => track.active)) audio[0].active = true;
  return { audio, subtitles, signature: revisionSource };
}

function validateRequestedUrl(url, baseOrigin) {
  try {
    const parsed = new URL(url, baseOrigin || undefined);
    if (parsed.protocol !== "https:") return { ok: false };
    if (parsed.username || parsed.password) return { ok: false };
    return { ok: true, url: parsed.href, origin: parsed.origin };
  } catch (_) {
    return { ok: false };
  }
}

export function createMediaEngine(options = {}) {
  const win = options.win;
  const doc = options.doc || (win && win.document);
  const container = options.container;
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const emit = typeof options.onEvent === "function" ? options.onEvent : () => {};
  const loadHlsLibrary = options.loadHls || null;
  const avplay = createAvPlayAdapter({
    win,
    platform: options.platform,
    container,
    now,
    onEvent: (event) => { if (typeof emit === "function") emit(event); }
  });
  let generation = 0;
  let active = null;
  let hlsLibraryPromise = null;
  let lastErrorCode = null;

  function loadHlsOnce() {
    if (loadHlsLibrary) return Promise.resolve(loadHlsLibrary());
    if (win && win.Hls) return Promise.resolve(win.Hls);
    if (hlsLibraryPromise) return hlsLibraryPromise;
    hlsLibraryPromise = new Promise((resolve, reject) => {
      if (!doc || !doc.createElement) { reject(new Error("no document")); return; }
      const script = doc.createElement("script");
      script.src = "assets/libs/hls.min.js";
      script.async = true;
      script.onload = () => (win && win.Hls ? resolve(win.Hls) : reject(new Error("no Hls")));
      script.onerror = () => reject(new Error("hls load failed"));
      (doc.head || doc.body || doc.documentElement).appendChild(script);
    });
    return hlsLibraryPromise;
  }

  function emitSafe(type, payload = {}) {
    if (!active) return;
    emit({ type, generation: active.generation, sessionId: active.sessionId, itemId: active.itemId, ...payload });
  }

  function releaseActive() {
    const current = active;
    if (!current) return null;
    active = null;
    current.released = true;
    try {
      if (current.hls && typeof current.hls.destroy === "function") current.hls.destroy();
    } catch (_) {}
    if (current.avplay) {
      try { current.avplay.stop(); } catch (_) {}
      try { current.avplay.close(); } catch (_) {}
    }
    const video = current.video;
    if (video) {
      try { video.pause(); } catch (_) {}
      try { video.removeAttribute("src"); } catch (_) {}
      try { video.load(); } catch (_) {}
      try { if (video.parentNode) video.parentNode.removeChild(video); } catch (_) {}
    }
    if (typeof current.clearTimer === "function") current.clearTimer();
    if (current.mutationObserver) {
      try { current.mutationObserver.disconnect(); } catch (_) {}
    }
    return current;
  }

  function sampleOf(current) {
    const video = current.video;
    const positionMs = current.avplay
      ? Math.max(0, Math.round((Number(current.avplay.getCurrentTime()) || 0) * 1000))
      : Math.max(0, Math.round((Number(video && video.currentTime) || 0) * 1000));
    let durationMs = null;
    if (current.avplay) {
      durationMs = Math.max(0, Math.round((Number(current.avplay.getDuration()) || 0) * 1000)) || null;
    } else if (video && Number.isFinite(video.duration) && video.duration > 0) {
      durationMs = Math.round(video.duration * 1000);
    }
    return {
      sessionId: current.sessionId,
      itemId: current.itemId,
      state: current.state,
      positionMs,
      durationMs,
      seekable: current.seekable,
      observedAtMs: now(),
      trackRevision: current.trackRevision,
      audioTrackId: current.audioTrackId,
      subtitleTrackId: current.subtitleTrackId
    };
  }

  function refreshTracks(current) {
    if (!current || current.released) return;
    const list = current.avplay
      ? { audio: [{ id: "a-1", label: "Default", language: "", active: true }],
          subtitles: [{ id: "s-0", label: "Off", language: "", off: true, active: true }], signature: "avplay" }
      : buildTrackList(current.hls, current.video);
    if (list.signature !== current.trackSignature) {
      current.trackSignature = list.signature;
      current.trackRevision += 1;
      current.tracks = { audio: list.audio, subtitles: list.subtitles };
      const activeAudio = list.audio.find((track) => track.active);
      const activeSub = list.subtitles.find((track) => track.active && !track.off);
      current.audioTrackId = activeAudio ? activeAudio.id : null;
      current.subtitleTrackId = activeSub ? activeSub.id : null;
      emitSafe("trackChanged", {
        trackRevision: current.trackRevision,
        audioTrackId: current.audioTrackId,
        subtitleTrackId: current.subtitleTrackId,
        tracks: current.tracks
      });
    }
  }

  function applyStartPosition(current) {
    if (current.startApplied) return;
    current.startApplied = true;
    const startMs = Math.max(0, Math.round(Number(current.startPositionMs) || 0));
    if (!startMs) return;
    try {
      const video = current.video;
      let endMs = null;
      if (video && video.seekable && video.seekable.length > 0) {
        const endSec = video.seekable.end(video.seekable.length - 1);
        if (Number.isFinite(endSec) && endSec > 0) endMs = endSec * 1000;
      } else if (Number.isFinite(video && video.duration) && video.duration > 0) {
        endMs = video.duration * 1000;
      }
      const clamped = endMs ? Math.min(startMs, Math.max(0, endMs - 500)) : startMs;
      video.currentTime = clamped / 1000;
      current.startAppliedPositionMs = clamped;
    } catch (_) {}
  }

  function updateSeekable(current) {
    const video = current.video;
    let startMs = 0;
    let endMs = null;
    if (video && video.seekable && video.seekable.length > 0) {
      startMs = Math.max(0, Math.round(video.seekable.start(0) * 1000));
      const endSec = video.seekable.end(video.seekable.length - 1);
      if (Number.isFinite(endSec) && endSec > 0) endMs = Math.round(endSec * 1000);
    } else if (video && Number.isFinite(video.duration) && video.duration > 0) {
      endMs = Math.round(video.duration * 1000);
    }
    const isLive = current.content && (current.content.kind === "live" || current.content.kind === "catchup");
    current.seekable = Boolean(endMs && endMs > 5000 && !(isLive && endMs <= 5000));
    current.seekableRange = { startMs, endMs };
  }

  function bindNativeVideo(current, sourceUrl, headerMap) {
    return new Promise((resolve, reject) => {
      const video = doc.createElement("video");
      current.video = video;
      current.engineKind = "native";
      video.playsInline = true;
      video.setAttribute("playsinline", "");
      video.setAttribute("webkit-playsinline", "");
      video.preload = "metadata";
      video.controls = false;
      video.className = "nv-connect-video";
      if (container) {
        container.innerHTML = "";
        container.appendChild(video);
      }
      let settled = false;
      const timeout = win.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error("Media did not become ready."));
      }, 20000);
      current.clearTimer = () => win.clearTimeout(timeout);
      const ready = () => {
        if (settled) return;
        settled = true;
        win.clearTimeout(timeout);
        updateSeekable(current);
        refreshTracks(current);
        applyStartPosition(current);
        current.state = current.playWhenReady === false ? "paused" : "opening";
        emitSafe("ready", {
          state: current.state,
          durationMs: sampleOf(current).durationMs,
          seekable: current.seekable,
          tracks: current.tracks,
          trackRevision: current.trackRevision,
          audioTrackId: current.audioTrackId,
          subtitleTrackId: current.subtitleTrackId,
          info: infoOf(current)
        });
        resolve(appliedReceipt({ state: current.state, ready: true }));
        if (current.playWhenReady !== false) {
          const attempt = video.play();
          if (attempt && typeof attempt.catch === "function") {
            attempt.catch(() => {
              if (!current.released) {
                current.state = "paused";
                emitSafe("paused", sampleOf(current));
              }
            });
          }
        }
      };
      const fail = () => {
        if (settled || current.released) return;
        settled = true;
        win.clearTimeout(timeout);
        lastErrorCode = "UNSUPPORTED_MEDIA";
        emitSafe("error", { code: lastErrorCode, message: "This stream cannot play on this TV." });
        reject(new Error("Media failed."));
      };
      video.addEventListener("loadedmetadata", ready);
      video.addEventListener("error", fail);
      video.addEventListener("playing", () => {
        if (current.released) return;
        current.state = "playing";
        emitSafe("playing", sampleOf(current));
      });
      video.addEventListener("waiting", () => {
        if (current.released) return;
        current.state = "buffering";
        emitSafe("buffering", sampleOf(current));
      });
      video.addEventListener("pause", () => {
        if (current.released || current.state === "ended") return;
        current.state = "paused";
        emitSafe("paused", sampleOf(current));
      });
      video.addEventListener("seeked", () => {
        if (current.released) return;
        current.pendingSeek = null;
        current.state = video.paused ? "paused" : "playing";
        updateSeekable(current);
        emitSafe("seekSettled", sampleOf(current));
      });
      video.addEventListener("ended", () => {
        if (current.released) return;
        current.state = "ended";
        emitSafe("ended", sampleOf(current));
      });
      video.addEventListener("timeupdate", () => {
        if (current.released) return;
        updateSeekable(current);
        const sample = sampleOf(current);
        if (!current.firstFrameConfirmed && current.state === "playing" &&
            video.readyState >= 2 && sample.positionMs >= 0) {
          if (!current.playingSinceMs) current.playingSinceMs = now();
          if (now() - current.playingSinceMs >= 120 || sample.positionMs > (current.startAppliedPositionMs || 0)) {
            current.firstFrameConfirmed = true;
            emitSafe("firstFrame", sample);
          }
        }
        emitSafe("tick", sample);
      });
      if (current.hls) {
        const HlsLib = current.HlsLib || (win && win.Hls);
        const events = HlsLib && HlsLib.Events ? HlsLib.Events : {};
        current.hls.attachMedia(video);
        current.hls.on(events.MANIFEST_PARSED, () => {
          refreshTracks(current);
        });
        current.hls.on(events.AUDIO_TRACKS_UPDATED, () => refreshTracks(current));
        current.hls.on(events.SUBTITLE_TRACKS_UPDATED, () => refreshTracks(current));
        current.hls.on(events.ERROR, (_event, data) => {
          if (data && data.fatal) fail();
        });
        current.hls.loadSource(sourceUrl);
      } else {
        video.src = sourceUrl;
        if (headerMap) {
          // Native HTML video cannot set request headers. When headers are
          // required, only HLS.js can enforce them; refuse rather than strip.
          settled = true;
          win.clearTimeout(timeout);
          reject(new Error("Headers require HLS.js."));
          return;
        }
        try { video.load(); } catch (_) {}
      }
    });
  }

  function infoOf(current) {
    const info = {
      engine: current.engineKind,
      state: current.state,
      seekable: Boolean(current.seekable),
      audioLanguage: null,
      audioLabel: null,
      videoWidth: null,
      videoHeight: null,
      frameRate: null,
      videoCodec: null,
      audioCodec: null,
      bitrate: null,
      sourceQuality: null
    };
    const video = current.video;
    if (video) {
      if (Number.isFinite(video.videoWidth) && video.videoWidth > 0) info.videoWidth = video.videoWidth;
      if (Number.isFinite(video.videoHeight) && video.videoHeight > 0) info.videoHeight = video.videoHeight;
    }
    if (current.hls && current.hls.levels && current.hls.levels.length > 0) {
      const level = current.hls.levels[current.hls.currentLevel] || current.hls.levels[0];
      if (level) {
        if (Number.isFinite(level.bitrate)) info.bitrate = level.bitrate;
        if (level.videoCodec) info.videoCodec = String(level.videoCodec).slice(0, 40);
        if (level.audioCodec) info.audioCodec = String(level.audioCodec).slice(0, 40);
        if (Number.isFinite(level.width) && !info.videoWidth) info.videoWidth = level.width;
        if (Number.isFinite(level.height) && !info.videoHeight) info.videoHeight = level.height;
      }
    }
    const audio = current.tracks && current.tracks.audio
      ? current.tracks.audio.find((track) => track.active) : null;
    if (audio) {
      info.audioLanguage = audio.language || null;
      info.audioLabel = audio.label || null;
    }
    return info;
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
    releaseActive();
    avplay.release();
    const avHeaders = valid.headers && Object.keys(valid.headers).length > 0;
    if (avplay.isAvailable() && !avHeaders) {
      return avplay.open(item, valid);
    }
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
      descriptor: item.descriptor,
      mediaAccessId: item.mediaAccessId || null,
      mediaExpiresAtMs: item.expiresAtMs || item.descriptor.expiresAtMs || null,
      startPositionMs: item.positionMs !== undefined ? item.positionMs : item.startPositionMs,
      playWhenReady: item.playWhenReady !== false,
      state: "opening",
      seekable: true,
      seekableRange: { startMs: 0, endMs: null },
      trackRevision: 0,
      trackSignature: "",
      audioTrackId: null,
      subtitleTrackId: null,
      tracks: { audio: [], subtitles: [] },
      firstFrameConfirmed: false,
      startApplied: false,
      startAppliedPositionMs: 0,
      released: false,
      pendingSeek: null,
      hls: null
    };
    active = current;
    const headers = valid.headers || null;
    const needsHls = valid.kind === "hls" &&
      (Boolean(headers) || (current.video && false)) ;
    let sourceUrl = valid.url;
    if (valid.kind === "hls") {
      const nativeHls = Boolean(doc &&
        doc.createElement("video").canPlayType &&
        doc.createElement("video").canPlayType("application/vnd.apple.mpegurl"));
      if (headers || !nativeHls) {
        const Hls = await loadHlsOnce();
        if (!Hls || !Hls.isSupported || !Hls.isSupported()) {
          if (!nativeHls) {
            releaseActive();
            const error = new Error("HLS is not supported on this TV.");
            error.code = "UNSUPPORTED_MEDIA";
            throw error;
          }
        } else {
          const origin = new URL(valid.url).origin;
          const hls = new Hls({
            enableWorker: true,
            maxBufferLength: 30,
            backBufferLength: 30,
            xhrSetup: (xhr, url) => {
              const checked = validateRequestedUrl(url, origin);
              if (!checked.ok) {
                try { xhr.abort(); } catch (_) {}
                return;
              }
              if (headers && checked.origin === origin) {
                for (const name of Object.keys(headers)) {
                  try { xhr.setRequestHeader(name, String(headers[name])); } catch (_) {}
                }
              }
            }
          });
          current.hls = hls;
          current.HlsLib = Hls;
        }
      }
    }
    if (current.hls) {
      // Hls.js needs a video element before attachMedia; bindNativeVideo
      // creates it and attaches the already configured instance.
    }
    try {
      const result = await bindNativeVideo(current, sourceUrl, headers);
      return result;
    } catch (error) {
      releaseActive();
      const failure = new Error(error && error.message ? error.message : "Media failed.");
      failure.code = error && error.code ? error.code : "UNSUPPORTED_MEDIA";
      throw failure;
    }
  }

  function assertActive(sessionId, itemId) {
    if (avplay.isActive()) {
      // AVPlay calls assert its own target and throws STALE_STATE when needed.
      return true;
    }
    if (!active || active.released || active.sessionId !== sessionId || active.itemId !== itemId) {
      const error = new Error("The TV is on another item.");
      error.code = "STALE_STATE";
      throw error;
    }
    return active;
  }

  async function setPlaying(sessionId, itemId, playing) {
    if (avplay.isActive()) return avplay.setPlaying(sessionId, itemId, playing);
    const current = assertActive(sessionId, itemId);
    const want = playing === true;
    if (current.avplay) {
      if (want) current.avplay.play(); else current.avplay.pause();
    } else if (current.video) {
      if (want) await current.video.play().catch(() => {});
      else current.video.pause();
    }
    current.state = want ? "playing" : "paused";
    return appliedReceipt({ playing: want, state: current.state });
  }

  function seekTo(sessionId, itemId, positionMs) {
    if (avplay.isActive()) return avplay.seekTo(sessionId, itemId, positionMs);
    const current = assertActive(sessionId, itemId);
    if (!current.seekable) {
      return rejectedReceipt("NOT_ALLOWED", "This live stream cannot seek.");
    }
    const clamped = clampSeekPosition(positionMs, current.seekableRange);
    if (!clamped.allowed) return rejectedReceipt("NOT_ALLOWED", "This stream cannot seek.");
    if (current.avplay) {
      current.avplay.seekTo(clamped.positionMs);
      current.state = "playing";
      emitSafe("seekSettled", sampleOf(current));
      return appliedReceipt({ positionMs: clamped.positionMs });
    }
    const video = current.video;
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        video.removeEventListener("seeked", finish);
        current.pendingSeek = null;
        const actual = Math.round((Number(video.currentTime) || 0) * 1000);
        resolve(appliedReceipt({ positionMs: actual, requestedMs: clamped.positionMs }));
      };
      current.pendingSeek = { positionMs: clamped.positionMs, startedAtMs: now() };
      video.addEventListener("seeked", finish);
      try {
        video.currentTime = clamped.positionMs / 1000;
      } catch (_) {
        finish();
        return;
      }
      win.setTimeout(finish, 2200);
    });
  }

  function goLive(sessionId, itemId) {
    if (avplay.isActive()) return avplay.goLive(sessionId, itemId);
    const current = assertActive(sessionId, itemId);
    const isLive = current.content && (current.content.kind === "live" || current.content.kind === "catchup");
    if (!isLive) return rejectedReceipt("NOT_ALLOWED", "This item is not live.");
    const endMs = current.seekableRange && current.seekableRange.endMs;
    if (!current.seekable || !endMs) return rejectedReceipt("NOT_ALLOWED", "This live stream has no seek window.");
    return seekTo(sessionId, itemId, Math.max(0, endMs - 1000));
  }

  function setAudioTrack(sessionId, itemId, trackId) {
    if (avplay.isActive()) return avplay.setAudioTrack(sessionId, itemId, trackId);
    const current = assertActive(sessionId, itemId);
    if (!current.tracks || current.tracks.audio.length <= 1) {
      return rejectedReceipt("NOT_ALLOWED", "This stream has one audio track.");
    }
    if (current.hls && Array.isArray(current.hls.audioTracks)) {
      const index = current.tracks.audio.findIndex((track) => track.id === trackId);
      if (index < 0 || index >= current.hls.audioTracks.length) {
        return rejectedReceipt("STALE_STATE", "That audio track is not available.");
      }
      current.hls.audioTrack = index;
      refreshTracks(current);
      return appliedReceipt({
        audioTrackId: current.audioTrackId, trackRevision: current.trackRevision,
        audioTracks: current.tracks.audio
      });
    }
    return rejectedReceipt("NOT_ALLOWED", "Audio track changes are not supported by this player.");
  }

  function setSubtitleTrack(sessionId, itemId, trackId) {
    if (avplay.isActive()) return avplay.setSubtitleTrack(sessionId, itemId, trackId);
    const current = assertActive(sessionId, itemId);
    if (current.hls && Array.isArray(current.hls.subtitleTracks)) {
      const index = trackId === null || trackId === "s-0"
        ? -1
        : current.tracks.subtitles.findIndex((track) => track.id === trackId) - 1;
      if (index < -1 || index >= current.hls.subtitleTracks.length) {
        return rejectedReceipt("STALE_STATE", "That subtitle track is not available.");
      }
      current.hls.subtitleTrack = index;
      refreshTracks(current);
      return appliedReceipt({
        subtitleTrackId: current.subtitleTrackId, trackRevision: current.trackRevision,
        subtitles: current.tracks.subtitles
      });
    }
    return rejectedReceipt("NOT_ALLOWED", "Subtitle track changes are not supported by this player.");
  }

  async function refreshDescriptor(descriptor) {
    if (avplay.isActive()) {
      const item = avplay.activeItem();
      const valid = validateConnectDescriptor(descriptor, {
        guest: item && item.ownerKind === "guest",
        nowMs: now()
      });
      if (!valid.ok) {
        const error = new Error(valid.reason);
        error.code = "UNSUPPORTED_MEDIA";
        throw error;
      }
      const positionMs = item.positionMs;
      const wasPlaying = item.state === "playing" || item.state === "buffering";
      avplay.release();
      await avplay.open({
        sessionId: item.sessionId,
        itemId: item.itemId,
        mode: item.mode,
        sourceMode: item.sourceMode,
        ownerKind: item.ownerKind,
        content: item.content,
        preview: item.preview,
        mediaAccessId: item.mediaAccessId,
        expiresAtMs: descriptor.expiresAtMs || undefined,
        positionMs,
        playWhenReady: wasPlaying
      }, valid);
      return { refreshed: true };
    }
    if (!active || active.released) {
      const error = new Error("No active item.");
      error.code = "STALE_STATE";
      throw error;
    }
    const valid = validateConnectDescriptor(descriptor, {
      guest: active.ownerKind === "guest",
      nowMs: now()
    });
    if (!valid.ok) {
      const error = new Error(valid.reason);
      error.code = "UNSUPPORTED_MEDIA";
      throw error;
    }
    const current = active;
    const video = current.video;
    const wasPlaying = current.state === "playing" || current.state === "buffering";
    const positionMs = sampleOf(current).positionMs;
    current.descriptor = descriptor;
    current.mediaExpiresAtMs = descriptor.expiresAtMs || current.mediaExpiresAtMs;
    current.startApplied = false;
    current.startPositionMs = positionMs;
    current.state = wasPlaying ? "opening" : "paused";
    const restore = () => {
      if (current.released || current !== active || !current.video) return;
      updateSeekable(current);
      refreshTracks(current);
      current.startApplied = false;
      current.startPositionMs = positionMs;
      applyStartPosition(current);
      if (wasPlaying) {
        const attempt = current.video.play();
        if (attempt && typeof attempt.catch === "function") {
          attempt.catch(() => {
            if (current.released) return;
            current.state = "paused";
            emitSafe("paused", sampleOf(current));
          });
        }
      } else {
        try { current.video.pause(); } catch (_) {}
      }
      emitSafe("ready", {
        state: current.state,
        durationMs: sampleOf(current).durationMs,
        seekable: current.seekable,
        tracks: current.tracks,
        trackRevision: current.trackRevision,
        audioTrackId: current.audioTrackId,
        subtitleTrackId: current.subtitleTrackId,
        info: infoOf(current)
      });
    };
    if (video) video.addEventListener("loadedmetadata", restore, { once: true });
    if (current.hls) {
      current.hls.loadSource(valid.url);
      return { refreshed: true };
    }
    if (video) {
      video.src = valid.url;
      try { video.load(); } catch (_) {}
    }
    return { refreshed: true };
  }

  function stop(sessionId, itemId) {
    if (avplay.isActive()) return avplay.stop(sessionId, itemId);
    if (!active) return { alreadyStopped: true, sample: null };
    if (sessionId && (active.sessionId !== sessionId || (itemId && active.itemId !== itemId))) {
      // Never stop a newer item for a late command.
      return { alreadyStopped: true, stale: true, sample: null };
    }
    const sample = sampleOf(active);
    const firstFrameConfirmed = active.firstFrameConfirmed;
    const mediaAccessId = active.mediaAccessId;
    releaseActive();
    return { alreadyStopped: false, sample, firstFrameConfirmed, mediaAccessId };
  }

  function snapshot() {
    if (avplay.isActive()) return avplay.snapshot();
    if (!active) return null;
    return {
      ...sampleOf(active),
      firstFrameConfirmed: active.firstFrameConfirmed,
      trackRevision: active.trackRevision,
      audioTrackId: active.audioTrackId,
      subtitleTrackId: active.subtitleTrackId,
      tracks: active.tracks,
      info: infoOf(active),
      mediaAccessId: active.mediaAccessId,
      mediaExpiresAtMs: active.mediaExpiresAtMs,
      mode: active.mode,
      ownerKind: active.ownerKind,
      content: active.content,
      preview: active.preview
    };
  }

  function release() {
    releaseActive();
    avplay.release();
  }

  function showInfo() {
    if (avplay.isActive()) return avplay.showInfo();
    if (!active) return rejectedReceipt("STALE_STATE", "Nothing is playing.");
    return appliedReceipt({ info: infoOf(active) });
  }

  function dismissInfo() {
    if (avplay.isActive()) return avplay.dismissInfo();
    return appliedReceipt({ info: null });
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
    getLastErrorCode: () => lastErrorCode,
    isActive: () => Boolean(active) || avplay.isActive(),
    engineKind: () => (avplay.isActive() ? "avplay" : (active ? active.engineKind : null))
  };
}
