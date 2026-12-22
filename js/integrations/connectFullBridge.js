// Full-app bridge for Rooster TV Connect. This module is loaded by the full
// app bundle only. It never loads into the Connect-only receiver graph.
// It registers exact-lookup mappings when the full app resolves a real
// playback source, and exposes a bounded local hook for that purpose.

import {
  EXACT_MAPPING_TTL_MS,
  exactLookupKey,
  inferMediaKind,
  readExactMappings,
  sanitizePlaybackHeaders,
  writeExactMapping
} from "../connect/exactStore.js";

function safeId(value, max = 200) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > max || /[\u0000-\u001f\u007f\s]/.test(text)) return "";
  return text;
}

function safeTitle(value) {
  return String(value || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 256);
}

export function connectContentFromPlayerParams(params = {}) {
  if (!params || typeof params !== "object") return null;
  const itemType = String(params.itemType || params.contentType || "").toLowerCase();
  const catalogId = safeId(params.itemId, 200);
  const videoId = safeId(params.videoId, 200);
  if (itemType === "live" || itemType === "livetv" || itemType === "live-tv") {
    const stationId = safeId(params.stationId || params.channelId || params.videoId || params.itemId, 160);
    if (!stationId) return null;
    return {
      kind: "live",
      stationId,
      ...(safeId(params.region, 96) ? { region: safeId(params.region, 96) } : {}),
      ...(safeId(params.feed, 96) ? { feed: safeId(params.feed, 96) } : {})
    };
  }
  if (!catalogId) return null;
  const seasonNumber = params.season === undefined || params.season === null || params.season === ""
    ? NaN : Number(params.season);
  const episodeNumber = params.episode === undefined || params.episode === null || params.episode === ""
    ? NaN : Number(params.episode);
  const isEpisode = itemType === "series" || itemType === "tv" || itemType === "episode" ||
    (Number.isSafeInteger(seasonNumber) && Number.isSafeInteger(episodeNumber));
  if (isEpisode) {
    if (!Number.isSafeInteger(seasonNumber) || !Number.isSafeInteger(episodeNumber) ||
        seasonNumber < 0 || episodeNumber < 0) return null;
    return {
      kind: "episode",
      catalogId,
      videoId: videoId || `${catalogId}:${seasonNumber}:${episodeNumber}`,
      season: seasonNumber,
      episode: episodeNumber
    };
  }
  if (itemType && !["movie", "film"].includes(itemType)) return null;
  return {
    kind: "movie",
    catalogId,
    videoId: videoId || catalogId
  };
}

export function registerConnectPlaybackMapping(options = {}) {
  const win = options.win || (typeof globalThis !== "undefined" ? globalThis : null);
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const content = options.content || connectContentFromPlayerParams(options.params || {});
  if (!content) return { ok: false, reason: "Content key is not valid." };
  const urlText = typeof options.url === "string" ? options.url.trim() : "";
  if (!urlText) return { ok: false, reason: "Stream URL is missing." };
  const headers = sanitizePlaybackHeaders(options.headers || options.requestHeaders);
  const preview = options.preview || (options.title ? { title: safeTitle(options.title) } : null);
  const descriptor = {
    kind: options.kind || inferMediaKind(urlText),
    url: urlText,
    ...(headers ? { headers } : {}),
    expiresAtMs: nowMs + EXACT_MAPPING_TTL_MS
  };
  return writeExactMapping(win, content, descriptor, preview, { nowMs });
}

export function installConnectFullBridge(win = typeof globalThis !== "undefined" ? globalThis : null) {
  if (!win) return null;
  const bridge = {
    registerExactMapping(content, descriptor, preview) {
      const nowMs = Date.now();
      const descriptorInput = descriptor && descriptor.descriptor ? descriptor.descriptor : descriptor;
      return writeExactMapping(win, content, descriptorInput, preview, { nowMs });
    },
    registerPlaybackMapping(options = {}) {
      return registerConnectPlaybackMapping({ ...options, win });
    },
    lookupKey(content) {
      return exactLookupKey(content);
    },
    getMappings() {
      return readExactMappings(win);
    }
  };
  win.NuvioConnectFullBridge = bridge;
  // Safe local hook for full-app code and tests. Descriptors are validated and
  // bounded; URLs and credentials are never written to logs or Connect state.
  win.__NUVIO_CONNECT_REGISTER_EXACT_MAPPING__ = (content, descriptor, preview) =>
    bridge.registerExactMapping(content, descriptor, preview);
  return bridge;
}
