// Rooster TV Connect v1 constants shared by the webOS / Tizen receiver.
// Keep this module free of full-app imports. The receiver bundle must stay
// independent from the catalog, router, sync and full player graphs.

export const CONNECT_PROTOCOL_VERSION = 1;
export const CONNECT_DEFAULT_API_BASE = "https://api.roostertv.app/api/connect/v1";
export const CONNECT_LONG_POLL_MS = 20000;
export const CONNECT_MAX_WAIT_SLICE_MS = 15000;
export const CONNECT_HEARTBEAT_INTERVAL_MS = 15000;
export const CONNECT_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 16000, 30000];
export const CONNECT_ROUTINE_SYNC_MS = 30000;
export const CONNECT_CHECKPOINT_MS = 15000;
export const CONNECT_UP_NEXT_PROMPT_MS = 15000;

export const CONNECT_PRODUCT_CONNECT = "connect";
export const CONNECT_PRODUCT_FULL = "full";

export const CONNECT_NAV_ACTIONS = ["up", "down", "left", "right", "select", "back", "appHome"];
export const CONNECT_PLAYBACK_ACTIONS = [
  "setPlaying",
  "seekTo",
  "goLive",
  "setAudioTrack",
  "setSubtitleTrack",
  "setQuality",
  "setRate",
  "showInfo",
  "dismissInfo",
  "cancelNext",
  "stop"
];
export const CONNECT_ALL_ACTIONS = [...CONNECT_NAV_ACTIONS, ...CONNECT_PLAYBACK_ACTIONS];

// Safe media descriptor kinds. The receiver never relays, proxies or converts
// media. It only opens these direct descriptors after authorization.
export const CONNECT_MEDIA_KINDS = ["hls", "dash", "mp4", "file", "native"];
export const CONNECT_FORBIDDEN_HEADERS = [
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie"
];

export function resolveConnectApiBase(win) {
  const explicit = win && win.__NUVIO_CONNECT_API_BASE__;
  if (typeof explicit === "string" && /^https:\/\//i.test(explicit.trim())) {
    return explicit.trim().replace(/\/+$/, "");
  }
  const origin = win && win.location && win.location.origin;
  if (typeof origin === "string" && /^https:\/\//i.test(origin)) {
    return `${origin.replace(/\/+$/, "")}/api/connect/v1`;
  }
  return CONNECT_DEFAULT_API_BASE;
}

export function resolveConnectProduct(win) {
  const explicit = win && win.__NUVIO_CONNECT_PRODUCT__;
  return explicit === CONNECT_PRODUCT_CONNECT ? CONNECT_PRODUCT_CONNECT : CONNECT_PRODUCT_FULL;
}
