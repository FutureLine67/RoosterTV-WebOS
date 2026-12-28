import { AuthManager } from "./core/auth/authManager.js";
import { guestIptv } from "./core/profile/sourceSetup.js";
import { SessionStore } from "./core/storage/sessionStore.js";
import { ProfileManager } from "./core/profile/profileManager.js";
import { Router } from "./ui/navigation/routerState.js";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "./config.js";
import { importM3u } from "./liveTvParsers.js";
import { localStations } from "./localStations.js";

const selected = () => Number(ProfileManager.getActiveProfileId() || 1);
const origin = "https://webapp.roostertv.app";
const api = SUPABASE_URL + "/functions/v1/livetv-cloud/v1";
export function localSettings(screen) {
  for (const mode of ["iptv", "local"]) {
    const returnFocusKey = "contentDiscovery:" + mode;
    screen.actionMap.set(returnFocusKey, async () => {
      const guest = AuthManager.isAuthenticated ? null : guestIptv(selected());
      const mount = screen.settingsMountToken;
      const profile = selected();
      const token = SessionStore.accessToken;
      let importController;
      const current = () =>
        screen.settingsMountToken === mount &&
        selected() === profile &&
        token === SessionStore.accessToken &&
        Router.getCurrent() === "settings";
      const alert = (message) =>
        screen.openOptionDialog({
          title: mode === "local" ? "Local TV" : "IPTV",
          message,
          returnFocusKey,
          options: [{ id: "close", label: "Close" }]
        });
      if (mode === "local" && (guest || !token))
        return alert("Sign in to RoosterTV to load your ZIP and stations.");
      async function request(url, zip, method = zip ? "PUT" : "GET", body = zip ? { zip } : null) {
        if (guest || !token || !current()) throw Error();
        const response = await fetch(url, {
          method,
          signal: importController?.signal,
          cache: "no-store",
          credentials: "omit",
          redirect: "error",
          headers: {
            Authorization: "Bearer " + token,
            ...(url.startsWith(api) ? { apikey: SUPABASE_ANON_KEY } : {}),
            ...(body ? { "Content-Type": "application/json" } : {})
          },
          body: body ? JSON.stringify(body) : undefined
        });
        if (!response.ok || !current()) throw Error();
        if (method === "DELETE" || response.status === 204) return;
        const data = await response.json();
        if (data.saved === false) throw Error();
        return data;
      }
      async function channels(single) {
        const setup = guest ? guest.list() : await request(api + "/playlists");
        const hidden = new Set(setup.hiddenChannels || []);
        const groups = new Set(setup.hiddenGroups || []);
        const result = [];
        for (const source of setup.playlists || []) {
          if (
            !source ||
            (single && single.id !== source.id) ||
            source.enabled === false ||
            source.importLive === false
          )
            continue;
          const base = api + "/catalog?playlistId=" + encodeURIComponent(source.id);
          try {
            const list =
              source.type === "m3u"
                ? (await importM3u(
                    (await (guest ? guest.catalog(source.id, importController?.signal) : request(base + "&kind=m3u"))).text,
                    current, true
                  )).channels
                : (await request(base + "&kind=live&action=get_live_streams")).map((c) => ({
                    name: c.name,
                    epgId: c.epg_channel_id,
                    logo: c.stream_icon,
                    id: String(c.stream_id),
                    groupId: String(c.category_id)
                  }));
            for (const item of list) {
              if (
                hidden.has(source.id + ":" + item.id) ||
                groups.has(item.groupId) ||
                groups.has(item.group)
              )
                continue;
              item.source = source.id;
              result.push(item);
            }
          } catch {
            if (!current()) throw Error();
          }
        }
        return result;
      }
      function edit(zip) {
        screen.openTextDialog({
          title: "Local TV · ZIP code",
          value: zip || "",
          placeholder: "Five-digit US ZIP",
          saveLabel: "Save ZIP",
          returnFocusKey,
          async onSubmit(value) {
            const dialog = screen.textDialog;
            if (!dialog || dialog.busy) return false;
            if (!/^\d{5}$/.test(value.trim())) {
              dialog.statusMessage = "Enter five digits.";
              return false;
            }
            dialog.busy = true;
            try {
              await show(value.trim(), dialog);
            } catch {
              dialog.statusMessage = "Could not save the ZIP. Please retry.";
            } finally {
              dialog.busy = false;
            }
            return false;
          }
        });
      }
      async function play(channel, title) {
        try {
          let url = channel.url;
          if (!url) {
            const result = await request(
              api +
                "/stream-ticket?playlistId=" +
                encodeURIComponent(channel.source) +
                "&kind=live&id=" +
                encodeURIComponent(channel.id) +
                "&ext=m3u8"
            );
            if (!result.ticket) throw Error();
            url = SUPABASE_URL + "/api/livetv/hls?ticket=" + encodeURIComponent(result.ticket);
          }
          if (!current() || !/^https?:\/\//i.test(url)) return false;
          const mimeType = /\.ts(\?|$)/i.test(url) ? "video/mp2t" : "application/vnd.apple.mpegurl";
          screen.closeOptionDialog();
          await Router.navigate("player", {
            streamUrl: url,
            playerTitle: title,
            itemType: "channel",
            streamCandidates: [
              {
                id: "rooster-local-" + Date.now(),
                url,
                title,
                addonName: "Rooster TV",
                mimeType,
                sourceType: mimeType
              }
            ]
          });
        } catch {
          if (current()) alert("Could not open this local channel. Try another source.");
        }
        return false;
      }
      async function show(zip, dialog) {
        const market = await request(origin + "/api/local-channels?profile=" + profile, zip);
        if (!market.zip) return edit("");
        const available = await channels().catch(() => []);
        if (!current() || (dialog && screen.textDialog !== dialog)) return;
        const rows = localStations(market, available);
        const options = rows.map((row, i) => ({
          id: String(i),
          label: row.title,
          stationLogo: row.logo,
          description: row.hits.length
            ? row.hits.length + " available · " + row.location
            : "No matching feed · " + row.location
        }));
        options.push({ id: "edit", label: "Edit ZIP · " + market.zip });
        function choose() {
          screen.openOptionDialog({
            title: "Local TV · " + market.zip,
            message: (market.area || "") + (rows.length ? "" : " — No starred channels. Star channels on the account dashboard."),
            options,
            returnFocusKey,
            optionRenderer: "single-choice",
            onSelect(option) {
              if (option.id === "edit") {
                edit(market.zip);
                return false;
              }
              const row = rows[Number(option.id)];
              if (row.hits.length === 1) return play(row.hits[0], row.title);
              screen.openOptionDialog({
                title: row.title,
                returnFocusKey,
                message: row.hits.length
                  ? "Select a channel"
                  : "This station is not in your enabled playlists.",
                options: [
                  ...row.hits.map((c, i) => ({ id: String(i), label: c.name })),
                  { id: "back", label: "Back to stations" }
                ],
                onSelect({ id }) {
                  if (id === "back") {
                    choose();
                    return false;
                  }
                  return play(row.hits[Number(id)], row.title);
                }
              });
              return false;
            }
          });
        }
        choose();
      }
      function addPlaylist(type) {
        const fields =
          type === "xtream"
            ? [
                ["name", "Playlist name"],
                ["server", "Xtream server URL"],
                ["username", "Username"],
                ["password", "Password"]
              ]
            : [
                ["name", "Playlist name"],
                ["url", "M3U playlist URL"]
              ];
        const draft = { type };
        function promptField(index) {
          const [field, label] = fields[index];
          const final = index === fields.length - 1;
          screen.openTextDialog({
            title: label,
            returnFocusKey,
            secret: field === "password" || field === "url",
            subtitle: guest
              ? "Your link is saved on this TV only."
              : "Saved to your RoosterTV account.",
            saveLabel: final ? "Add playlist" : "Next",
            async onSubmit(input) {
              const dialog = screen.textDialog;
              if (!current() || !dialog || dialog.busy) return false;
              const value = field === "password" ? input : input.trim();
              if (
                !value ||
                (["server", "url"].includes(field) && !/^https?:\/\/[^\s/]+/i.test(value))
              ) {
                dialog.statusMessage = "Enter a valid " + label.toLowerCase() + ".";
                return false;
              }
              draft[field] = value;
              if (!final) {
                promptField(index + 1);
                return false;
              }
              dialog.busy = true;
              try {
                if (guest) guest.add(draft);
                else await request(api + "/playlists", null, "POST", draft);
                if (current() && screen.textDialog === dialog) await manager();
              } catch {
                dialog.statusMessage = "Could not save. Check the playlist details and connection.";
              } finally {
                dialog.busy = false;
              }
              return false;
            }
          });
        }
        promptField(0);
      }

      async function browse(source) {
        if (screen.cancelIptvImport || !current()) return;
        importController = typeof AbortController === "function" ? new AbortController() : null;
        const loading = document.createElement("div");
        loading.setAttribute("role", "status");
        loading.textContent = "Loading IPTV channels…";
        loading.style.cssText = "position:fixed;top:0;left:0;right:0;bottom:0;display:flex;align-items:center;justify-content:center;background:#101118eb;color:white;font-size:2rem;z-index:2147483600;pointer-events:none";
        document.body.appendChild(loading);
        const cancel = () => {
          loading.remove();
          importController?.abort();
          if (screen.cancelIptvImport === cancel) screen.cancelIptvImport = null;
        };
        screen.cancelIptvImport = cancel;
        const timeout = setTimeout(() => importController?.abort(), 90000);
        let items;
        try {
          items = await channels(source);
        } catch {
          if (current()) alert("Check your connection and try loading channels again.");
          return;
        } finally {
          clearTimeout(timeout);
          cancel();
          importController = null;
        }
        if (!current()) return;
        if (!items.length)
          return alert("No live channels could be loaded. Check your playlist and connection.");
        function page(start) {
          const options = items.slice(start, start + 50).map((item, offset) => ({
            id: String(start + offset),
            label: item.name
          }));
          if (start) options.unshift({ id: "previous", label: "Previous channels" });
          if (items.length > start + 50) options.push({ id: "next", label: "More channels" });
          screen.openOptionDialog({
            title: source.name,
            returnFocusKey,
            options,
            optionRenderer: "single-choice",
            onSelect({ id }) {
              if (id === "previous" || id === "next") {
                page(start + (id === "previous" ? -50 : 50));
                return false;
              }
              return play(items[Number(id)], items[Number(id)].name);
            }
          });
        }
        page(0);
      }

      async function manager() {
        const setup = guest ? guest.list() : await request(api + "/playlists");
        if (!current()) return;
        const playlists = setup.playlists || [];
        const options = [{ id: "m3u", label: "Add M3U playlist" }];
        if (!guest) options.push({ id: "xtream", label: "Add Xtream login" });
        playlists.forEach((source, index) =>
          options.push({ id: String(index), label: source.name })
        );
        screen.openOptionDialog({
          title: "IPTV playlists",
          returnFocusKey,
          options,
          message: guest
            ? "Saved on this TV only. Sign in to sync playlists."
            : "Shared with your signed-in RoosterTV apps.",
          onSelect({ id }) {
            if (!current()) return true;
            if (id === "m3u" || id === "xtream") {
              addPlaylist(id);
              return false;
            }
            const source = playlists[Number(id)];
            screen.openOptionDialog({
              title: source.name,
              returnFocusKey,
              options: [
                { id: "browse", label: "Browse live channels" },
                { id: "remove", label: "Remove playlist" }
              ],
              async onSelect(option) {
                if (option.id === "browse") {
                  try {
                    await browse(source);
                  } catch {
                    if (current()) alert("Could not load live channels.");
                  }
                  return false;
                }
                screen.openOptionDialog({
                  title: guest ? "Remove from this TV?" : "Remove from all signed-in apps?",
                  returnFocusKey,
                  options: [
                    { id: "cancel", label: "Cancel" },
                    { id: "remove", label: "Remove" }
                  ],
                  async onSelect(choice) {
                    if (choice.id === "cancel" || !current()) return true;
                    try {
                      if (guest) guest.remove(source.id);
                      else
                        await request(
                          api + "/playlists?id=" + encodeURIComponent(source.id),
                          null,
                          "DELETE"
                        );
                      await manager();
                    } catch {
                      if (current()) alert("Could not update playlists. Check your connection.");
                    }
                    return false;
                  }
                });
                return false;
              }
            });
            return false;
          }
        });
      }

      if (mode === "iptv") {
        try {
          await manager();
        } catch {
          if (current()) alert("Could not load your playlists. Check your connection and retry.");
        }
        return;
      }
      try {
        await show();
      } catch {
        if (current())
          alert("Could not load your stations. Sign in again or check your connection.");
      }
    });
  }
}
