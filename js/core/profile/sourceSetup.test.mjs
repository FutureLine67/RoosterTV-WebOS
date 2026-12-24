import assert from "node:assert/strict";
import test from "node:test";
import { guestIptv, hasMediaSource, needsSourceSetup } from "./sourceSetup.js";

const defaults = {
  addons: ["https://v3-cinemeta.strem.io", "https://opensubtitles-v3.strem.io/manifest.json"],
  plugins: {},
  servers: [],
  playlists: [{ enabled: false }]
};
test("metadata, subtitles and disabled playlists leave setup available", async () => {
  assert.equal(await needsSourceSetup(() => hasMediaSource(defaults)), true);
  for (const source of [
    { addons: ["https://provider.example"] },
    { plugins: { repositories: [{}] } },
    { servers: [{}] },
    { playlists: [{}] }
  ])
    assert.equal(await needsSourceSetup(() => hasMediaSource({ ...defaults, ...source })), false);
});
test("signed-in setup waits for confirmed empty state and rechecks hydrated stores", async () => {
  const empty = () => false;
  assert.equal(await needsSourceSetup(empty, async () => false), true);
  assert.equal(await needsSourceSetup(empty, async () => true), false);
  assert.equal(
    await needsSourceSetup(empty, async () => {
      throw new Error();
    }),
    false
  );
  assert.equal(await needsSourceSetup(empty, () => new Promise(() => {}), 5), false);
  let installed = false;
  assert.equal(
    await needsSourceSetup(
      () => installed,
      async () => {
        installed = true;
        return false;
      }
    ),
    false
  );
});
test("guest links stay on this device, scoped to the profile and omitted from display data", () => {
  const map = new Map();
  const storage = { getItem: (key) => map.get(key), setItem: (key, value) => map.set(key, value) };
  const guest = guestIptv(1, storage);
  assert.throws(() => guest.add({ name: "bad", type: "m3u", url: "file:///test" }));
  const { playlist } = guest.add({
    name: "TV",
    type: "m3u",
    url: "https://example.org/list?secret"
  });
  guest.hide(["News"]);
  assert.equal(guestIptv(2, storage).list().playlists.length, 0);
  assert.equal(guestIptv(1, storage).list().playlists.length, 1);
  assert.ok(!JSON.stringify(guest.list()).includes("secret"));
  guest.remove(playlist.id);
  assert.equal(guest.list().playlists.length, 0);
});

test("guest raw playlist reads forward cancellation and never attach account credentials", async t => {
  const map = new Map(), storage = {getItem:key=>map.get(key),setItem:(key,value)=>map.set(key,value)};
  const guest = guestIptv(1,storage), {playlist} = guest.add({name:"TV",type:"m3u",url:"https://provider.test/playlist"});
  const previous = globalThis.fetch, controller = new AbortController();
  t.after(()=>{globalThis.fetch=previous;});
  globalThis.fetch = async (url,options) => {
    assert.equal(url,"https://provider.test/playlist");assert.equal(options.signal,controller.signal);
    assert.equal(options.credentials,"omit");assert.equal(options.referrerPolicy,"no-referrer");assert.equal(options.headers,undefined);
    return new Response('#EXTM3U');
  };
  const response = await guest.catalog(playlist.id,controller.signal,true);
  assert.ok(response instanceof Response);assert.equal(response.bodyUsed,false);
  assert.deepEqual(await guest.catalog(playlist.id,controller.signal),{text:'#EXTM3U'});
});
