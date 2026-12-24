import { matchesDeviceVodLanguage } from "./iptvVodLanguage.js";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "../../config.js";
import { ProfileManager } from "../profile/profileManager.js";
import { SessionStore } from "../storage/sessionStore.js";
import { liveHlsProxyUrl } from "./liveStreamUrl.js";

// The optional bridge between an Xtream provider's VOD library and the normal
// movie/show source list. Catalog rows and provider logins stay in the backend;
// the player only receives URLs that carry a short-lived stream ticket.

const API_BASE = SUPABASE_URL ? `${SUPABASE_URL}/functions/v1/livetv-cloud/v1` : "";
const CATALOG_TTL_MS = 10 * 60 * 1000;
const PARTIAL_CATALOG_TTL_MS = 2 * 60 * 1000;
const SERIES_INFO_TTL_MS = 10 * 60 * 1000;
const PLAYLISTS_TTL_MS = 5 * 60 * 1000;
const TOTAL_TIMEOUT_MS = 25000;
const CATALOG_TIMEOUT_MS = 15000;
const CATEGORY_TIMEOUT_MS = 12000;
const CATEGORY_CONCURRENCY = 4;
const MAX_CATEGORIES = 120;
const SOURCE_CONCURRENCY = 3;
const MAX_CACHED_CATALOGS = 4;
const MAX_CACHED_SERIES_INFO = 80;
const SERIES_TYPES = new Set(["series", "tv", "show"]);
const VOD_ORDER_INDEX = 5000;

const catalogCache = new Map();
const catalogRequests = new Map();
const seriesInfoCache = new Map();
let playlistsCache = null;
let catalogProfile = null;
let catalogUser = null;

// Catalogs are provider-sized: one can hold tens of thousands of rows. Expired
// entries used to stay until the next request for the same key, and every new
// source added another one. Drop them and keep a small upper bound instead.
function pruneCache(cache, maxEntries) {
  const now = Date.now();
  for (const [key, entry] of cache) {
    if (!(Number(entry?.expiresAt || 0) > now)) {
      cache.delete(key);
    }
  }
  while (cache.size > maxEntries) {
    cache.delete(cache.keys().next().value);
  }
}


function normalizedType(value) {
  return String(value || "")
    .trim()
    .toLowerCase();
}

function isSeriesType(type) {
  return SERIES_TYPES.has(normalizedType(type));
}

function cleanText(value, maxLength = 240) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function cleanFilename(value) {
  return cleanText(value, 200).replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
}

function providerDisplayName(value) {
  return cleanText(value)
    .replace(
      /\b(?:4k|uhd|fhd|1080p|720p|480p|360p|bluray|blu-ray|webrip|web-dl|webdl|hdtv|x264|x265|h264|h265|hevc|av1)\b/gi,
      " "
    )
    .replace(/\s*[[(](?:19|20)\d{2}[)\]]\s*/g, " ")
    .replace(/\s+(?:19|20)\d{2}\s*$/, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function safeExtension(value) {
  const extension = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^\./, "");
  return /^[a-z0-9]{1,8}$/.test(extension) ? extension : "mp4";
}

export function yearFromValue(value) {
  return String(value || "").match(/\b(?:19|20)\d{2}\b/)?.[0] || "";
}

// Providers decorate names with years, quality tags and release groups. Both
// sides are reduced to the same token form so "The Matrix (1999) 1080p" can
// match metadata named "The Matrix".
export function normalizeVodTitle(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[[(][^)\]]*[)\]]/g, " ")
    .replace(/\s+(?:19|20)\d{2}\s*$/, " ")
    .replace(
      /\b(?:4k|uhd|fhd|1080p|720p|480p|360p|bluray|blu-ray|webrip|web-dl|webdl|hdtv|x264|x265|h264|h265|hevc|av1|aac|dts)\b/gi,
      " "
    )
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const EDITION_TOKENS = new Set([
  "extended",
  "unrated",
  "uncut",
  "remastered",
  "directors",
  "director",
  "cut",
  "edition",
  "imax",
  "final",
  "special",
  "multi",
  "dual",
  "audio",
  "subbed",
  "dubbed"
]);

function onlyEditionTokens(value) {
  const tokens = String(value || "")
    .split(" ")
    .filter(Boolean);
  return tokens.length > 0 && tokens.every((token) => EDITION_TOKENS.has(token));
}

const LANGUAGE_EDITIONS = {
  en: "English", eng: "English", fr: "French", fre: "French", fra: "French",
  es: "Spanish", spa: "Spanish", de: "German", ger: "German", deu: "German",
  it: "Italian", ita: "Italian", pl: "Polish", pol: "Polish",
  pt: "Portuguese", por: "Portuguese", sc: "Nordic edition",
  multi: "Multilingual edition", msub: "Multilingual subtitles"
};
const LANGUAGE_SUFFIX = new RegExp(
  "(?:[-_]|\\s|\\()(" + Object.keys(LANGUAGE_EDITIONS).join("|") + ")\\)?\\s*$", "i"
);

function editionOf(title) {
  const match = LANGUAGE_SUFFIX.exec(String(title || ""));
  return match ? LANGUAGE_EDITIONS[match[1].toLowerCase()] : "";
}

export function sourceTitleKey(title) {
  return normalizeVodTitle(String(title || "").replace(LANGUAGE_SUFFIX, ""))
    .replace(/^dc s legends of tomorrow$/, "legends of tomorrow");
}

export function vodTitleScore(candidate, target) {
  const candidateTitle = normalizeVodTitle(candidate);
  const targetTitle = normalizeVodTitle(target);
  if (!candidateTitle || !targetTitle) return 0;
  if (candidateTitle === targetTitle) return 100;
  if (sourceTitleKey(candidate) === sourceTitleKey(target)) return 95;
  if (targetTitle.length < 6) return 0;
  if (candidateTitle.startsWith(`${targetTitle} `)) {
    return onlyEditionTokens(candidateTitle.slice(targetTitle.length + 1)) ? 80 : 0;
  }
  if (targetTitle.startsWith(`${candidateTitle} `)) {
    return onlyEditionTokens(targetTitle.slice(candidateTitle.length + 1)) ? 60 : 0;
  }
  return 0;
}

function matchingYear(candidateYear, targetYear) {
  if (!candidateYear || !targetYear) return true;
  return Math.abs(Number(candidateYear) - Number(targetYear)) <= 1;
}

export function selectVodMatches(items = [], { title, year = "", limit = Infinity } = {}) {
  const targetYear = yearFromValue(year);
  return (Array.isArray(items) ? items : [])
    .map((item) => {
      const score = vodTitleScore(item?.name, title);
      if (!score || !matchingYear(item?.year, targetYear)) return null;
      return {
        ...item,
        matchScore:
          score + (item.year && targetYear && String(item.year) === String(targetYear) ? 20 : 0)
      };
    })
    .filter(Boolean)
    .sort((left, right) => right.matchScore - left.matchScore)
    .slice(0, Math.max(1, limit));
}

function qualityFromName(value) {
  const match = String(value || "").match(/\b(2160p|4k|uhd|1080p|fhd|720p|hd|480p|sd)\b/i);
  if (!match) return "";
  const quality = match[1].toUpperCase();
  return quality === "UHD" ? "4K" : quality;
}

function compactMovie(item = {}) {
  const rawName = cleanText(item.name || item.title);
  const name = providerDisplayName(rawName) || rawName;
  const id = String(item.stream_id ?? item.id ?? "").trim();
  if (!name || !id) return null;
  return {
    id,
    name,
    year: yearFromValue(item.year || item.releaseDate || item.release_date),
    ext: safeExtension(item.container_extension || item.containerExtension),
    quality: qualityFromName(rawName)
  };
}

function compactSeries(item = {}) {
  const rawName = cleanText(item.name || item.title);
  const name = providerDisplayName(rawName) || rawName;
  const id = String(item.series_id ?? item.id ?? "").trim();
  if (!name || !id) return null;
  return {
    id,
    name,
    year: yearFromValue(item.releaseDate || item.release_date || item.year),
    quality: qualityFromName(rawName)
  };
}

async function readApi(path, { signal = null, timeoutMs = 12000 } = {}) {
  const token = SessionStore.accessToken;
  const profile = ProfileManager.getActiveProfileId();
  if (!API_BASE || !token) throw new Error("Live TV is not available.");
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, timeoutMs);
  if (signal?.aborted) abort();
  else signal?.addEventListener?.("abort", abort, { once: true });
  try {
    const response = await fetch(`${API_BASE}${path}`, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`
      },
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`Live TV request failed (${response.status}).`);
    const data = await response.json();
    if (token !== SessionStore.accessToken || profile !== ProfileManager.getActiveProfileId()) {
      throw new Error("The active profile changed.");
    }
    return data;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", abort);
  }
}

async function getPlaylists() {
  if (playlistsCache && playlistsCache.expiresAt > Date.now()) return playlistsCache.rows;
  const data = await readApi("/playlists", { timeoutMs: 8000 });
  const rows = (Array.isArray(data?.playlists) ? data.playlists : []).filter(
    (source) => source?.id && source.enabled !== false && source.importVod !== false
  );
  playlistsCache = { expiresAt: Date.now() + PLAYLISTS_TTL_MS, rows };
  return rows;
}

function catalogRequest(playlistId, part, extra = {}) {
  const query = new URLSearchParams({
    playlistId,
    kind: part === "movies" ? "vod" : "series",
    action: part === "movies" ? "get_vod_streams" : "get_series",
    ...extra
  });
  return `/catalog?${query}`;
}

function compactCatalogRows(rows, part) {
  return (Array.isArray(rows) ? rows : [])
    .map(part === "movies" ? compactMovie : compactSeries)
    .filter(Boolean);
}

async function fetchCatalogByCategory(playlistId, part) {
  const kind = part === "movies" ? "vod" : "series";
  const categoriesQuery = new URLSearchParams({
    playlistId,
    kind,
    action: part === "movies" ? "get_vod_categories" : "get_series_categories"
  });
  const categories = await readApi(`/catalog?${categoriesQuery}`, {
    timeoutMs: CATEGORY_TIMEOUT_MS
  });
  const ids = (Array.isArray(categories) ? categories : [])
    .map((category) => String(category?.category_id || "").trim())
    .filter(Boolean)
    .slice(0, MAX_CATEGORIES);
  if (!ids.length) throw new Error("The provider did not send its VOD categories.");

  const rows = [];
  let answered = 0;
  for (let index = 0; index < ids.length; index += CATEGORY_CONCURRENCY) {
    const batch = ids.slice(index, index + CATEGORY_CONCURRENCY);
    const answers = await Promise.allSettled(
      batch.map((categoryId) =>
        readApi(catalogRequest(playlistId, part, { category_id: categoryId }), {
          timeoutMs: CATEGORY_TIMEOUT_MS
        })
      )
    );
    answers.forEach((answer) => {
      if (answer.status !== "fulfilled" || !Array.isArray(answer.value)) return;
      answered += 1;
      rows.push(...answer.value);
    });
  }
  if (!answered) throw new Error("The provider did not send its VOD library.");
  const seen = new Set();
  return {
    rows: compactCatalogRows(rows, part).filter((item) => {
      if (!item?.id || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    }),
    partial: answered < ids.length
  };
}

async function fetchCatalogPart(playlistId, part) {
  try {
    const data = await readApi(catalogRequest(playlistId, part), {
      timeoutMs: CATALOG_TIMEOUT_MS
    });
    if (!Array.isArray(data)) throw new Error("The provider did not send its VOD library.");
    return { rows: compactCatalogRows(data, part), partial: false };
  } catch (_) {
    // Some providers answer a full library with more than the backend's 12 MB
    // response cap. Category answers are smaller and still cover the library.
    return fetchCatalogByCategory(playlistId, part);
  }
}

async function loadCatalogPart(playlistId, part) {
  pruneCache(catalogCache, MAX_CACHED_CATALOGS);
  const key = `${playlistId}:${part}`;
  const cached = catalogCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.rows;
  if (catalogRequests.has(key)) return catalogRequests.get(key);
  // The catalog is deliberately not tied to one screen's abort signal. A
  // provider can take a while to send a large library, and the next detail
  // page should reuse the result instead of asking again.
  const request = fetchCatalogPart(playlistId, part)
    .then((result) => {
      catalogCache.set(key, {
        rows: result.rows,
        expiresAt: Date.now() + (result.partial ? PARTIAL_CATALOG_TTL_MS : CATALOG_TTL_MS)
      });
      pruneCache(catalogCache, MAX_CACHED_CATALOGS);
      return result.rows;
    })
    .finally(() => {
      catalogRequests.delete(key);
    });
  catalogRequests.set(key, request);
  return request;
}

async function loadSeriesEpisodes(playlistId, seriesId) {
  pruneCache(seriesInfoCache, MAX_CACHED_SERIES_INFO);
  const key = `${playlistId}:${seriesId}`;
  const cached = seriesInfoCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.episodes;
  const query = new URLSearchParams({
    playlistId,
    kind: "series",
    action: "get_series_info",
    series_id: seriesId
  });
  const data = await readApi(`/catalog?${query}`, { timeoutMs: 12000 });
  const episodes = [];
  Object.entries(data?.episodes || {}).forEach(([seasonKey, rows]) => {
    (Array.isArray(rows) ? rows : []).forEach((episode, index) => {
      const id = String(episode?.id ?? "").trim();
      if (!id) return;
      episodes.push({
        id,
        season: Number(episode?.season ?? seasonKey ?? 0),
        episode: Number(episode?.episode_num ?? episode?.episode ?? index + 1),
        title: cleanText(episode?.title || `Episode ${index + 1}`),
        audioLanguage: cleanText(episode?.info?.audio?.tags?.language, 12),
        ext: safeExtension(
          episode?.container_extension ||
            episode?.info?.container_extension ||
            episode?.info?.ext ||
            "mp4"
        )
      });
    });
  });
  seriesInfoCache.set(key, { expiresAt: Date.now() + SERIES_INFO_TTL_MS, episodes });
  pruneCache(seriesInfoCache, MAX_CACHED_SERIES_INFO);
  return episodes;
}

async function streamTicket(playlistId, kind, id, ext, signal) {
  const query = new URLSearchParams({ playlistId, kind, id, ext: safeExtension(ext) });
  const data = await readApi(`/stream-ticket?${query}`, { signal, timeoutMs: 8000 });
  const ticket = String(data?.ticket || "");
  if (!ticket) throw new Error("The stream ticket is empty.");
  // The Live TV edge proxy also streams non-playlist bodies with Range
  // support. Going through it keeps the provider URL and login server-side.
  return liveHlsProxyUrl(SUPABASE_URL, ticket);
}

function episodeCode(season, episode) {
  return `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
}

function sourceLabel(source = {}) {
  const name = cleanText(source.name, 80);
  return name ? `IPTV VOD · ${name}` : "IPTV VOD";
}

function makeStream({ source, kind, item, url, name, filename, quality = "", catalogName = name }) {
  const addonName = sourceLabel(source);
  const addonId = `iptv-vod:${source.id}`;
  const id = `iptv-vod:${source.id}:${kind}:${item.id}`;
  const streamOrigin = {
    kind: "addon",
    addonId,
    addonName,
    addonOrderIndex: VOD_ORDER_INDEX,
    sourceProviderId: addonId,
    iptvVod: { playlistId: source.id, kind, itemId: item.id, audioLanguage: item.audioLanguage || "" }
  };
  return {
    id,
    name: addonName,
    title: name,
    description: [
      item.year, quality,
      item.audioLanguage && item.audioLanguage !== "und" ? `${item.audioLanguage.toUpperCase()} audio` : "",
      editionOf(catalogName) ? `Catalog: ${editionOf(catalogName)}` :
        (!item.audioLanguage || item.audioLanguage === "und" ? "Audio language unknown" : "")
    ].filter(Boolean).join(" · "),
    url,
    filename,
    behaviorHints: { filename },
    quality: quality || null,
    qualityValue: quality === "4K" ? 2160 : Number.parseInt(quality, 10) || -1,
    addonId,
    addonName,
    addonLogo: null,
    addonOrderIndex: VOD_ORDER_INDEX,
    streamOrigin
  };
}

async function movieGroup(source, options, signal) {
  const movies = await loadCatalogPart(source.id, "movies");
  const matches = selectVodMatches(movies, {
    title: options.title,
    year: options.year
  });
  const streams = [];
  for (const movie of matches) {
    if (signal?.aborted) break;
    try {
      const url = await streamTicket(source.id, "movie", movie.id, movie.ext, signal);
      const filename = `${cleanFilename(movie.name)}${movie.year ? ` (${movie.year})` : ""}.${movie.ext}`;
      streams.push(
        makeStream({
          source,
          kind: "movie",
          item: movie,
          url,
          name: movie.name,
          filename,
          quality: movie.quality
        })
      );
    } catch (_) {
      // One unavailable movie must not hide the other matches.
    }
  }
  return streams.length
    ? {
        addonId: `iptv-vod:${source.id}`,
        addonName: sourceLabel(source),
        addonLogo: null,
        addonOrderIndex: VOD_ORDER_INDEX,
        sourceProviderId: `iptv-vod:${source.id}`,
        streamOrigin: {
          kind: "addon",
          addonId: `iptv-vod:${source.id}`,
          addonName: sourceLabel(source),
          addonOrderIndex: VOD_ORDER_INDEX
        },
        streams: streams.sort((a, b) =>
          Number(matchesDeviceVodLanguage(b.streamOrigin.iptvVod.audioLanguage)) -
          Number(matchesDeviceVodLanguage(a.streamOrigin.iptvVod.audioLanguage))
        )
      }
    : null;
}

async function seriesGroup(source, options, signal) {
  const season = Number(options.season);
  const episode = Number(options.episode);
  if (!Number.isInteger(season) || season < 0 || !Number.isInteger(episode) || episode < 1) {
    return null;
  }
  const shows = await loadCatalogPart(source.id, "series");
  const matches = selectVodMatches(shows, {
    title: options.title,
    year: options.year
  });
  const streams = [];
  for (const show of matches) {
    if (signal?.aborted) break;
    try {
      const episodes = await loadSeriesEpisodes(source.id, show.id);
      const match = episodes.find(
        (item) => Number(item.season) === season && Number(item.episode) === episode
      );
      if (!match) continue;
      const url = await streamTicket(source.id, "series", match.id, match.ext, signal);
      const code = episodeCode(season, episode);
      const name = [show.name, code, match.title].filter(Boolean).join(" · ");
      const filename = `${cleanFilename(show.name)} - ${code}${
        match.title ? ` - ${cleanFilename(match.title)}` : ""
      }.${match.ext}`;
      streams.push(
        makeStream({
          source,
          kind: "series",
          item: match,
          url,
          name,
          filename,
          quality: show.quality,
          catalogName: show.name
        })
      );
    } catch (_) {
      // A show with a broken detail response must not hide other matches.
    }
  }
  if (!streams.length) return null;
  return {
    addonId: `iptv-vod:${source.id}`,
    addonName: sourceLabel(source),
    addonLogo: null,
    addonOrderIndex: VOD_ORDER_INDEX,
    sourceProviderId: `iptv-vod:${source.id}`,
    streamOrigin: {
      kind: "addon",
      addonId: `iptv-vod:${source.id}`,
      addonName: sourceLabel(source),
      addonOrderIndex: VOD_ORDER_INDEX
    },
    streams: streams.sort((a, b) =>
      Number(matchesDeviceVodLanguage(b.streamOrigin.iptvVod.audioLanguage)) -
      Number(matchesDeviceVodLanguage(a.streamOrigin.iptvVod.audioLanguage))
    )
  };
}

async function buildSourceGroup(source, options, signal) {
  if (source.type !== "xtream" || source.importVod === false) return null;
  return isSeriesType(options.type)
    ? seriesGroup(source, options, signal)
    : movieGroup(source, options, signal);
}

/**
 * Finds matching VOD entries in the signed-in account's Xtream sources.
 * Returns stream groups in the same shape as add-on groups. Disabled, signed
 * out, or unmatched lookups return an empty list.
 */
export async function findIptvVodStreams(options = {}, onGroup = null) {
  if (!SessionStore.accessToken) return [];
  const profile = ProfileManager.getActiveProfileId();
  const session = SessionStore.accessToken;
  if (catalogProfile !== profile || catalogUser !== session) {
    clearIptvVodCache();
    catalogProfile = profile;
    catalogUser = session;
  }
  const current = () => ProfileManager.getActiveProfileId() === profile && SessionStore.accessToken === session;
  if (!API_BASE || !SessionStore.accessToken) return [];
  const type = normalizedType(options.type);
  if (type !== "movie" && !isSeriesType(type)) return [];
  const title = cleanText(options.title);
  if (title.length < 2) return [];
  if (
    isSeriesType(type) &&
    (options.season == null ||
      options.episode == null ||
      !Number.isInteger(Number(options.season)) ||
      !Number.isInteger(Number(options.episode)))
  ) {
    return [];
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TOTAL_TIMEOUT_MS);
  let deadlineTimer = null;
  const foundGroups = [];
  const report = (group) => {
    if (!group || controller.signal.aborted || !current()) return;
    foundGroups.push(group);
    if (typeof onGroup !== "function") return;
    try {
      onGroup(group);
    } catch (_) {
      // A display callback must not stop the source lookup.
    }
  };
  const work = (async () => {
    const sources = await getPlaylists();
    const groups = [];
    for (let index = 0; index < sources.length && !controller.signal.aborted; index += SOURCE_CONCURRENCY) {
      groups.push(...await Promise.all(
      sources.slice(index, index + SOURCE_CONCURRENCY).map(async (source) => {
        const group = await buildSourceGroup(
          source,
          {
            type,
            title,
            year: yearFromValue(options.year),
            season: options.season,
            episode: options.episode
          },
          controller.signal
        ).catch(() => null);
        if (group) report(group);
        return group;
      })
      ));
    }
    return current() ? groups.filter(Boolean) : [];
  })().catch(() => []);

  try {
    return await Promise.race([
      work,
      new Promise((resolve) => {
        deadlineTimer = setTimeout(() => resolve(current() ? [...foundGroups] : []), TOTAL_TIMEOUT_MS + 50);
      })
    ]);
  } finally {
    clearTimeout(timer);
    clearTimeout(deadlineTimer);
    controller.abort();
  }
}

export function clearIptvVodCache() {
  catalogCache.clear();
  catalogRequests.clear();
  seriesInfoCache.clear();
  playlistsCache = null;
}
