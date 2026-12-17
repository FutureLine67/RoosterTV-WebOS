import { AuthManager } from "../auth/authManager.js";
import { SessionStore } from "../storage/sessionStore.js";
import { ProfileManager } from "./profileManager.js";
import { PluginSyncService } from "./pluginSyncService.js";
import { PluginStore } from "../../data/local/pluginStore.js";
import { addonRepository } from "../../data/repository/addonRepository.js";
import { SupabaseApi } from "../../data/remote/supabase/supabaseApi.js";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "../../config.js";
import { guestIptv, hasMediaSource, needsSourceSetup } from "./sourceSetup.js";
import { MediaServerStore } from "../../data/mediaserver/mediaServerStore.js";
import { LibrarySyncService } from "./librarySyncService.js";

export async function shouldOpenSources(profileId = ProfileManager.getActiveProfileId()) {
  const signedIn = AuthManager.isAuthenticated;
  const generation = AuthManager.sessionGeneration;
  const current = () =>
    generation === AuthManager.sessionGeneration &&
    signedIn === AuthManager.isAuthenticated &&
    String(profileId) === String(ProfileManager.getActiveProfileId());
  const hasLocal = () =>
    hasMediaSource({
      addons: addonRepository
        .getInstalledAddonUrls()
        .filter((url) => addonRepository.isAddonEnabled(url)),
      plugins: PluginStore.get(profileId),
      servers: MediaServerStore.get(profileId).connections,
      playlists: signedIn ? [] : guestIptv(profileId).list().playlists
    });

  async function readRemote() {
    const [, , rows, response] = await Promise.all([
      LibrarySyncService.pull(),
      PluginSyncService.pull(profileId),
      SupabaseApi.rpc("sync_pull_media_servers", { p_profile_id: Number(profileId) }, true),
      fetch(SUPABASE_URL + "/functions/v1/livetv-cloud/v1/playlists", {
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        headers: { apikey: SUPABASE_ANON_KEY, Authorization: "Bearer " + SessionStore.accessToken }
      })
    ]);
    if (!current() || !response.ok || !Array.isArray(rows)) return null;
    if (
      LibrarySyncService.getLastPullStatus().state !== "ok" ||
      !["ok", "unsupported"].includes(PluginSyncService.getLastPullStatus())
    )
      return null;
    const { playlists } = await response.json();
    const servers = rows.length ? rows[0]?.servers_json : [];
    if (!Array.isArray(playlists) || !Array.isArray(servers)) return null;
    return hasMediaSource({ servers, playlists, addons: [], plugins: {} });
  }

  return (await needsSourceSetup(hasLocal, signedIn ? readRemote : null)) && current();
}
