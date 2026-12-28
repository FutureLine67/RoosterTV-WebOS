// Built-in catalog metadata and subtitles cannot supply streams.
export function hasMediaSource({ addons, plugins, servers, playlists }) {
  const builtin = /^https?:\/\/(?:v3-cinemeta|cinemeta-v3|opensubtitles-v3)\.strem\.io(?:[/?#]|$)/i;
  const enabled = (entry) => entry && entry.enabled !== false;
  return (
    addons.some((url) => url && !builtin.test(url)) ||
    servers.some(enabled) ||
    playlists.some(enabled) ||
    (plugins.settings?.pluginsEnabled !== false &&
      [plugins.repositories, plugins.scrapers, plugins.legacySources].some((list) =>
        list?.some(enabled)
      ))
  );
}

// A failed or timed-out lookup cannot establish that the account is empty.
export async function needsSourceSetup(hasLocal, readRemote, timeout = 5500) {
  let timer;
  try {
    if (hasLocal()) return false;
    if (!readRemote) return true;
    const remote = await Promise.race([
      readRemote(),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), timeout);
      })
    ]);
    return remote === false && !hasLocal();
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Guest playlists are device-only and deliberately separate from synced
// preferences. Never return the link in the list displayed by the manager.
export function guestIptv(profileId, storage = globalThis.localStorage) {
  const key = "roostertv:guest:iptv:" + String(profileId || "1");
  const read = () => JSON.parse(storage.getItem(key) || '{"playlists":[]}');
  const write = (record) => storage.setItem(key, JSON.stringify(record));
  return {
    list() {
      const data = read();
      return {
        playlists: data.playlists.map(({ id, name }) => ({ id, name, type: "m3u", enabled: true })),
        hiddenGroups: data.hiddenGroups || []
      };
    },
    add({ name, url, type }) {
      if (type !== "m3u" || !name?.trim() || !/^https?:\/\/[^\s/]+/i.test(url)) {
        throw new Error("Enter a name and an HTTP or HTTPS M3U link.");
      }
      const data = read();
      const id = "local-" + Date.now();
      data.playlists.push({ id, name, url });
      write(data);
      return { playlist: { id, name } };
    },
    remove(id) {
      const data = read();
      data.playlists = data.playlists.filter((item) => item.id !== id);
      write(data);
    },
    hide(hiddenGroups) {
      write({ ...read(), hiddenGroups });
    },
    async catalog(id, signal, raw = false) {
      const entry = read().playlists.find((item) => item.id === id);
      if (!entry) throw new Error("Playlist not found.");
      const response = await fetch(entry.url, {
        signal,
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-store"
      });
      if (!response.ok) throw new Error("The playlist could not be loaded on this device.");
      return raw ? response : { text: await response.text() };
    }
  };
}
