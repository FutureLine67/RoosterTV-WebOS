// Shared by the Live TV and Sports screens. Kept out of liveTvScreen.js so
// Sports can read a playlist without importing the router that owns it.
import {createChannelIdentityTail} from "./core/calendar/liveChannelIdentity.js";

export function mediaMimeType(ext, url = "") {
  const value =
    String(ext || "").toLowerCase() ||
    String(url).split(/[?#]/)[0].split(".").pop().toLowerCase();
  if (value === "mkv") return "video/x-matroska";
  if (value === "webm") return "video/webm";
  if (value === "mov") return "video/quicktime";
  if (value === "avi") return "video/x-msvideo";
  return "video/mp4";
}

function parseExtinfAttributes(line) {
  const attributes = {};
  const attributePattern = /([\w-]+)="([^"]*)"/g;
  let match = attributePattern.exec(line);
  while (match) {
    attributes[match[1].toLowerCase()] = match[2];
    match = attributePattern.exec(line);
  }
  return attributes;
}

export function parseM3u(text) {
  const parser = readEntries(text);
  let step;
  do { step = parser.next(); } while (!step.done);
  return step.value;
}

// Let the loading screen paint and Back cancel expensive imports on TV CPUs.
export async function importM3u(text, current, liveOnly = false, onBatch = null) {
  const parser = readEntries(text, liveOnly, onBatch);
  while (current()) {
    const step = parser.next();
    if (step.done) return step.value;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  throw new Error("Playlist import cancelled");
}

function* readEntries(text, liveOnly = false, onBatch = null) {
  const identity = createChannelIdentityTail();
  let lines = 0;
  const channels = [];
  const movies = [];
  let batch = [];
  const source = String(text || "");
  let pending = null;
  // Read one line at a time. Splitting first kept every line of a large
  // playlist in memory next to the channel objects built from them.
  for (let start = 0; start < source.length; ) {
    if (++lines % 800 === 0) yield;
    const newline = source.indexOf("\n", start);
    const end = newline < 0 ? source.length : newline;
    const line = source.slice(start, end).trim();
    start = end + 1;
    if (!line) continue;
    if (line.startsWith("#EXTINF:")) {
      const comma = line.lastIndexOf(",");
      const attributes = parseExtinfAttributes(line);
      pending = {
        name: comma >= 0 ? line.slice(comma + 1).trim() : attributes["tvg-name"] || "Channel",
        logo: attributes["tvg-logo"] || "",
        epgId: attributes["tvg-id"] || "",
        group: attributes["group-title"] || "Uncategorized"
      };
      continue;
    }
    if (!pending || line.startsWith("#")) continue;
    if (!/^https?:\/\//i.test(line)) {
      pending = null;
      continue;
    }
    const group = pending.group || "Uncategorized";
    const isVideoFile = /\.(mp4|mkv|avi|mov|m4v)(\?|$)/i.test(line);
    const isLive = /\.(m3u8|ts)(\?|$)/i.test(line) || /\/live\//i.test(line);
    // Xtream-style M3U links often have no file extension. Their path is the
    // only sign that the entry is a movie or an episode, so read it too.
    const isMoviePath = /\/movie\/|\/vod\//i.test(line);
    const looksVod =
      isVideoFile ||
      isMoviePath ||
      (!isLive && /\b(movie|movies|vod|film|cinema)\b/i.test(group));
    const item = {
      id: line,
      name: pending.name,
      logo: pending.logo,
      epgId: pending.epgId,
      group,
      groupId: group,
      url: line
    };
    pending = null;
    if (looksVod && liveOnly) continue;
    const entry = { ...item, kind: looksVod ? "movie" : "live" };
    if (!looksVod) entry.canonicalTail = identity(entry);
    if (onBatch) {
      batch.push(entry);
      if (batch.length === 128) {
        if (onBatch(batch) === false) return {channels, movies};
        batch = [];
        yield;
      }
    } else if (looksVod) movies.push(entry);
    else channels.push(entry);
  }
  if (onBatch && batch.length) onBatch(batch);
  return { channels, movies };
}
