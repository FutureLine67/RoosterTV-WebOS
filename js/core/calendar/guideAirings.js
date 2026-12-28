import { SUPABASE_URL, SUPABASE_ANON_KEY } from "../../config.js";
import { ProfileManager } from "../profile/profileManager.js";
import { AuthManager } from "../auth/authManager.js";
import { SessionStore } from "../storage/sessionStore.js";
import { liveChannelIdentity } from "./liveChannelIdentity.js";

async function guideCalendar(change) {
  const profile = Number(ProfileManager.getActiveProfileId() || 1);
  const guestKey = "roostertv:guest:calendar:" + profile;
  if (!AuthManager.isAuthenticated) {
    const rows = JSON.parse(localStorage.getItem(guestKey) || "[]");
    if (change) localStorage.setItem(guestKey, JSON.stringify(change(rows)));
    return rows;
  }
  const session = AuthManager.sessionGeneration;
  const headers = { Authorization: "Bearer " + SessionStore.accessToken, apikey: SUPABASE_ANON_KEY };
  const url = SUPABASE_URL + "/functions/v1/livetv-cloud/v1/setup";
  const options = { headers, credentials: "omit", cache: "no-store", redirect: "error" };
  const response = await fetch(url, options);
  if (!response.ok && response.status !== 404) throw new Error("Could not load your programme calendar.");
  const setup = response.ok ? await response.json() : { revision: 0, data: {} };
  if (!setup.data || typeof setup.data !== "object") throw new Error("Could not read your programme calendar.");
  const slot = profile > 1 ? "calendar_follows_p" + profile : "calendar_follows";
  const raw = setup.data[slot]?.v ?? setup.data[slot] ?? "[]";
  const rows = typeof raw === "string" ? JSON.parse(raw || "[]") : raw;
  if (!Array.isArray(rows)) throw new Error("Could not read calendar follows.");
  if (session !== AuthManager.sessionGeneration || profile !== Number(ProfileManager.getActiveProfileId() || 1)) throw new Error("Profile changed.");
  if (change) {
    if (session !== AuthManager.sessionGeneration || profile !== Number(ProfileManager.getActiveProfileId() || 1)) throw new Error("Profile changed.");
    setup.data[slot] = { t: "str", v: JSON.stringify(change(rows)) };
    const result = await fetch(url, { ...options, method: "PUT", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ data: setup.data, baseRevision: setup.revision, device: "smart-tv" }) });
    if (!result.ok) throw new Error("Could not save this airing. Try again.");
  }
  return rows;
}

export function saveGuideAiring(channel, source, programme) {
  const start = programme.start.getTime();
  const ch = liveChannelIdentity(source, channel);
  const entry = { id: "air|" + ch + "|" + start, type: "airing", name: programme.title, ch, chName: channel.name,
    start, stop: programme.stop.getTime(), at: Date.now() };
  return guideCalendar(rows => [...rows.filter(row => row.id !== entry.id), entry]);
}

export async function calendarAirings() {
  const rows = await guideCalendar();
  return rows.filter(row => row.type === "airing" && Number(row.start) > 0);
}

export function calendarFollows() { return guideCalendar(); }
