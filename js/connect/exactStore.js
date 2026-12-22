// Bounded exact-lookup mapping storage shared by the Connect receiver and the
// combined full app. A mapping is only a descriptor for one typed item key.
// Never store account tokens, cookies or guest credentials here.

export const EXACT_MAPPINGS_KEY = "nuvio.connect.exactMappings.v1";
export const MAX_EXACT_MAPPINGS = 24;
export const EXACT_MAPPING_TTL_MS = 10 * 60 * 1000;
const ALLOWED_KINDS = ["hls", "file", "mp4", "dash", "native"];
const HEADER_NAME = /^(Authorization|X-[A-Za-z0-9-]{1,40}|Referer|User-Agent)$/;
const FORBIDDEN_GUEST_HEADERS = ["authorization", "proxy-authorization", "cookie", "set-cookie"];
const FORBIDDEN_HEADERS = /^(cookie|set-cookie|proxy-authorization)$/i;

function safeText(value, max) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
}

function safeId(value, max = 200) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || /[\u0000-\u001f\u007f\s]/.test(trimmed)) return "";
  return trimmed;
}

export function exactLookupKey(content) {
  if (!content || typeof content !== "object") return "";
  const kind = String(content.kind || "");
  if (kind === "live") {
    return ["live", safeId(content.stationId, 160), safeId(content.region || "", 96), safeId(content.feed || "", 96)].join(":");
  }
  if (kind === "episode") {
    const episode = safeId(content.videoId, 200) ||
      `s${Number.isFinite(Number(content.season)) ? Math.trunc(Number(content.season)) : ""}e${Number.isFinite(Number(content.episode)) ? Math.trunc(Number(content.episode)) : ""}`;
    return ["episode", safeId(content.catalogId, 200), episode].join(":");
  }
  if (kind === "catchup") {
    return ["catchup", safeId(content.stationId || content.catalogId, 160), safeId(content.programRef || content.programId, 160)].join(":");
  }
  const catalog = safeId(content.catalogId, 200);
  const video = safeId(content.videoId, 200) || catalog;
  return catalog ? ["movie", catalog, video].join(":") : "";
}

export function validateExactDescriptor(descriptor, options = {}) {
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const guest = options.guest === true;
  if (!descriptor || typeof descriptor !== "object" || Array.isArray(descriptor)) {
    return { ok: false, reason: "Descriptor is missing." };
  }
  const kind = String(descriptor.kind || "").toLowerCase();
  if (!ALLOWED_KINDS.includes(kind)) return { ok: false, reason: "Unsupported media kind." };
  const urlText = typeof descriptor.url === "string" ? descriptor.url.trim() : "";
  if (!urlText || urlText.length > 2048 || /[\u0000-\u001f\u007f]/.test(urlText)) {
    return { ok: false, reason: "Media URL is not valid." };
  }
  let parsed;
  try {
    parsed = new URL(urlText);
  } catch (_) {
    return { ok: false, reason: "Media URL is not valid." };
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || !parsed.hostname) {
    return { ok: false, reason: "Media must use HTTPS without credentials in the URL." };
  }
  parsed.hash = "";
  const expiresAtMs = Number(descriptor.expiresAtMs);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= 0) {
    return { ok: false, reason: "Media expiry is not valid." };
  }
  if (expiresAtMs <= nowMs) return { ok: false, reason: "Media descriptor expired." };
  let headers = null;
  if (descriptor.headers !== undefined && descriptor.headers !== null) {
    if (typeof descriptor.headers !== "object" || Array.isArray(descriptor.headers)) {
      return { ok: false, reason: "Media headers are not valid." };
    }
    const keys = Object.keys(descriptor.headers);
    if (keys.length > 8) return { ok: false, reason: "Too many media headers." };
    headers = {};
    for (const name of keys) {
      if (!HEADER_NAME.test(name)) return { ok: false, reason: "Media header is not allowed." };
      if (FORBIDDEN_HEADERS.test(name)) return { ok: false, reason: "Media header is not allowed." };
      if (guest && FORBIDDEN_GUEST_HEADERS.includes(name.toLowerCase())) {
        return { ok: false, reason: "Guest media must not carry credential headers." };
      }
      const value = descriptor.headers[name];
      if (typeof value !== "string" || value.length > 2048 || /[\r\n\u0000]/.test(value)) {
        return { ok: false, reason: "Media header value is not safe." };
      }
      headers[name] = value;
    }
    if (!Object.keys(headers).length) headers = null;
  }
  return {
    ok: true,
    descriptor: {
      kind,
      url: parsed.href,
      ...(headers ? { headers } : {}),
      expiresAtMs
    }
  };
}

function readRaw(win) {
  try {
    const storage = win && win.localStorage;
    if (!storage) return {};
    const parsed = JSON.parse(storage.getItem(EXACT_MAPPINGS_KEY) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed;
  } catch (_) {
    return {};
  }
}

export function readExactMappings(win) {
  const raw = readRaw(win);
  const out = {};
  for (const key of Object.keys(raw).slice(0, MAX_EXACT_MAPPINGS)) {
    if (!key || key.length > 420) continue;
    const entry = raw[key];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    out[key] = entry;
  }
  return out;
}

export function writeExactMapping(win, content, descriptor, preview, options = {}) {
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const key = exactLookupKey(content);
  if (!key) return { ok: false, reason: "Content key is not valid." };
  const descriptorCandidate = descriptor && descriptor.descriptor ? descriptor.descriptor : descriptor;
  const checked = validateExactDescriptor(
    { ...(descriptorCandidate || {}), expiresAtMs: descriptorCandidate && descriptorCandidate.expiresAtMs ? descriptorCandidate.expiresAtMs : nowMs + EXACT_MAPPING_TTL_MS },
    { nowMs, guest: false }
  );
  if (!checked.ok) return { ok: false, reason: checked.reason };
  const sourcePreview = preview || (descriptor && descriptor.preview) || null;
  const cleanPreview = sourcePreview && typeof sourcePreview === "object" ? {
    ...(safeText(sourcePreview.title, 256) ? { title: safeText(sourcePreview.title, 256) } : {}),
    ...(safeText(sourcePreview.subtitle, 256) ? { subtitle: safeText(sourcePreview.subtitle, 256) } : {})
  } : null;
  const entry = {
    descriptor: checked.descriptor,
    ...(cleanPreview && Object.keys(cleanPreview).length ? { preview: cleanPreview } : {}),
    storedAtMs: nowMs
  };
  const mappings = readExactMappings(win);
  const next = { ...mappings, [key]: entry };
  const keys = Object.keys(next);
  if (keys.length > MAX_EXACT_MAPPINGS) {
    keys
      .sort((a, b) => Number(next[a].storedAtMs || 0) - Number(next[b].storedAtMs || 0))
      .slice(0, keys.length - MAX_EXACT_MAPPINGS)
      .forEach((oldKey) => { delete next[oldKey]; });
  }
  try {
    if (!win || !win.localStorage) return { ok: true, key, entry, persisted: false };
    win.localStorage.setItem(EXACT_MAPPINGS_KEY, JSON.stringify(next));
    return { ok: true, key, entry, persisted: true };
  } catch (_) {
    return { ok: false, reason: "Mapping storage is not available." };
  }
}

export function inferMediaKind(url) {
  const text = String(url || "").toLowerCase();
  if (/\.m3u8(?:$|[?#])/.test(text)) return "hls";
  return "file";
}

export function sanitizePlaybackHeaders(headers) {
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) return null;
  const out = {};
  for (const name of Object.keys(headers).slice(0, 16)) {
    if (!HEADER_NAME.test(name) || FORBIDDEN_HEADERS.test(name)) continue;
    const value = headers[name];
    if (typeof value !== "string" || value.length > 2048 || /[\r\n\u0000]/.test(value)) continue;
    out[name] = value;
    if (Object.keys(out).length >= 8) break;
  }
  return Object.keys(out).length ? out : null;
}
