import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createConnectPlayerMedia } from "../js/connect/playerBridge.js";
import {
  buildConnectPlayerRouteParams,
  createConnectPlayerHost
} from "../js/integrations/connectPlayerHost.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeWin() {
  const timers = [];
  const win = {
    timers,
    setTimeout(fn, ms) {
      const id = timers.length + 1;
      timers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const timer = timers.find((entry) => entry.id === id);
      if (timer) timer.cleared = true;
    },
    runTimers() {
      for (const timer of [...timers]) {
        if (timer.cleared) continue;
        timer.cleared = true;
        timer.fn();
      }
    },
    document: {
      head: {
        children: [],
        appendChild(node) { this.children.push(node); if (node.onload) node.onload(); }
      },
      createElement(tag) { return { tagName: tag }; }
    }
  };
  return win;
}

function descriptor(overrides = {}) {
  return {
    kind: "hls",
    url: "https://cdn.example.test/live/master.m3u8",
    headers: { "User-Agent": "RoosterTV" },
    expiresAtMs: Date.now() + 60000,
    ...overrides
  };
}

function openItem(overrides = {}) {
  return {
    sessionId: "s-1",
    itemId: "itm-1",
    mode: "handoff",
    sourceMode: "phone",
    ownerKind: "member",
    content: { kind: "live", catalogId: "c-1", videoId: "v-1" },
    preview: { title: "NE | Lincoln" },
    descriptor: descriptor(),
    mediaAccessId: "ma-1",
    positionMs: 0,
    playWhenReady: true,
    ...overrides
  };
}

function makeMedia(win, extra = {}) {
  const events = [];
  const media = createConnectPlayerMedia({ win, platform: "webos", now: () => 5000, onEvent: (event) => events.push(event), ...extra });
  return { media, events };
}

test("full-product adapter boots the full player for a valid direct stream", async () => {
  const win = makeWin();
  const bootRequests = [];
  win.NuvioConnectFullBoot = {
    startConnectPlayback(request) {
      bootRequests.push(request);
      return true;
    }
  };
  const { media, events } = makeMedia(win);
  const receipt = await media.open(openItem());
  assert.equal(receipt.status, "applied");
  assert.equal(receipt.result.state, "opening");
  assert.equal(bootRequests.length, 1);
  const request = bootRequests[0];
  assert.equal(request.sessionId, "s-1");
  assert.equal(request.descriptor.url, "https://cdn.example.test/live/master.m3u8");
  assert.deepEqual(request.descriptor.headers, { "User-Agent": "RoosterTV" });
  assert.equal(request.positionMs, 0);
  assert.equal(typeof win.NuvioConnectPlaybackSink, "function");
  assert.equal(media.engineKind(), "nuvio-player");
  assert.equal(events.length, 0);
});

test("full-product adapter loads connect/full-boot.js on demand when the boot helper is absent", async () => {
  const win = makeWin();
  const { media } = makeMedia(win);
  await media.open(openItem());
  const script = win.document.head.children[0];
  assert.equal(script.tagName, "script");
  assert.equal(script.src, "connect/full-boot.js");
  assert.equal(win.NuvioConnectPendingPlayback, undefined);
});

test("full-product adapter rejects unsafe, expired, guest-credential or insecure descriptors", async () => {
  const win = makeWin();
  const { media } = makeMedia(win);
  await assert.rejects(
    media.open(openItem({ descriptor: descriptor({ url: "http://cdn.example.test/a.m3u8" }) })),
    (error) => error.code === "UNSUPPORTED_MEDIA"
  );
  await assert.rejects(
    media.open(openItem({ descriptor: descriptor({ expiresAtMs: 1 }) })),
    (error) => error.code === "UNSUPPORTED_MEDIA"
  );
  await assert.rejects(
    media.open(openItem({ ownerKind: "guest", descriptor: descriptor({ headers: { Authorization: "Bearer x" } }) })),
    (error) => error.code === "UNSUPPORTED_MEDIA"
  );
  assert.equal(win.NuvioConnectPlaybackSink !== undefined, true);
  assert.equal(media.snapshot(), null);
});

test("full-product adapter maps player events into the receiver media contract", async () => {
  const win = makeWin();
  win.NuvioConnectFullBoot = { startConnectPlayback() { return true; } };
  const { media, events } = makeMedia(win);
  await media.open(openItem({ positionMs: 12000, content: { kind: "movie", catalogId: "c-1", videoId: "v-1" } }));
  const sink = win.NuvioConnectPlaybackSink;
  sink({ type: "ready", sessionId: "s-1", itemId: "itm-1", state: "opening", durationMs: 3600000, seekable: true });
  assert.equal(media.snapshot().state, "opening");
  assert.equal(media.snapshot().durationMs, 3600000);
  assert.equal(events[0].type, "ready");
  assert.equal(events[0].generation, 1);

  sink({ type: "firstFrame", sessionId: "s-1", itemId: "itm-1", positionMs: 12000 });
  assert.equal(media.snapshot().state, "playing");
  assert.equal(media.snapshot().firstFrameConfirmed, true);
  assert.equal(events.at(-1).type, "firstFrame");

  sink({ type: "tick", sessionId: "s-1", itemId: "itm-1", positionMs: 15000 });
  assert.equal(media.snapshot().positionMs, 15000);
  assert.equal(events.at(-1).type, "tick");

  sink({
    type: "trackChanged",
    sessionId: "s-1",
    itemId: "itm-1",
    trackRevision: 2,
    audioTrackId: "audio-1",
    subtitleTrackId: "sub-1",
    tracks: { audio: [{ id: "audio-1", label: "English", active: true }], subtitles: [{ id: "sub-1", label: "English", active: true }] }
  });
  assert.equal(media.snapshot().trackRevision, 2);
  assert.equal(media.snapshot().tracks.audio.length, 1);

  // Events for another session or item are ignored.
  const before = events.length;
  sink({ type: "firstFrame", sessionId: "s-other", itemId: "itm-other" });
  assert.equal(events.length, before);

  sink({ type: "error", sessionId: "s-1", itemId: "itm-1", code: "EXPIRED" });
  assert.equal(media.snapshot().state, "error");
  assert.equal(events.at(-1).code, "EXPIRED");
  assert.equal(media.getLastErrorCode(), "EXPIRED");
});

test("full-product adapter drives the player bridge for playback commands", async () => {
  const win = makeWin();
  win.NuvioConnectFullBoot = { startConnectPlayback() { return true; } };
  const controls = [];
  win.NuvioConnectPlayerBridge = {
    open: async () => ({ status: "applied", result: { ready: true } }),
    control: async (action, args) => {
      controls.push([action, args]);
      if (action === "setAudioTrack") return { status: "applied", result: { audioTrackId: args.trackId, trackRevision: 3, audioTracks: [] } };
      if (action === "setSubtitleTrack") return { status: "applied", result: { subtitleTrackId: args.trackId, trackRevision: 4, subtitles: [] } };
      return { status: "applied", result: {} };
    }
  };
  const { media } = makeMedia(win);
  await media.open(openItem({ content: { kind: "movie", catalogId: "c", videoId: "v" }, positionMs: 30000 }));
  const sink = win.NuvioConnectPlaybackSink;
  sink({ type: "ready", sessionId: "s-1", itemId: "itm-1", durationMs: 100000, seekable: true });
  sink({
    type: "trackChanged",
    sessionId: "s-1",
    itemId: "itm-1",
    trackRevision: 1,
    tracks: {
      audio: [{ id: "audio-0", label: "English", active: true }, { id: "audio-1", label: "Spanish", active: false }],
      subtitles: [{ id: "s-0", label: "Off", active: true, off: true }, { id: "sub-1", label: "English", active: false }]
    }
  });

  const paused = await media.setPlaying("s-1", "itm-1", false);
  assert.equal(paused.status, "applied");
  assert.equal(media.snapshot().state, "paused");

  const seek = media.seekTo("s-1", "itm-1", 4000);
  assert.equal(seek.status, "applied");
  assert.equal(seek.result.positionMs, 4000);

  const audio = await media.setAudioTrack("s-1", "itm-1", "audio-1");
  assert.equal(audio.status, "applied");
  assert.equal(media.snapshot().audioTrackId, "audio-1");

  const subtitle = await media.setSubtitleTrack("s-1", "itm-1", "sub-1");
  assert.equal(subtitle.status, "applied");
  assert.equal(media.snapshot().subtitleTrackId, "sub-1");

  assert.equal(media.showInfo().status, "applied");
  assert.equal(media.dismissInfo().status, "applied");

  // The stream refresh keeps the current play intent (paused here).
  const pausedRefresh = await media.refreshDescriptor(
    descriptor({ url: "https://cdn.example.test/live/refreshed.m3u8" })
  );
  assert.equal(pausedRefresh.refreshed, true);
  const pausedRefreshCall = controls.find((entry) => entry[0] === "refreshDescriptor");
  assert.equal(pausedRefreshCall[1].playWhenReady, false);

  await media.setPlaying("s-1", "itm-1", true);
  const refreshed = await media.refreshDescriptor(
    descriptor({ url: "https://cdn.example.test/live/refreshed.m3u8" })
  );
  assert.equal(refreshed.refreshed, true);

  // Commands for another item are rejected by the receiver's media contract.
  await assert.rejects(media.setPlaying("s-other", "itm-other", true), (error) => error.code === "STALE_STATE");

  const actions = controls.map((entry) => entry[0]);
  assert.deepEqual(actions, [
    "setPlaying",
    "seekTo",
    "setAudioTrack",
    "setSubtitleTrack",
    "showInfo",
    "dismissInfo",
    "refreshDescriptor",
    "setPlaying",
    "refreshDescriptor"
  ]);
  const refreshCalls = controls.filter((entry) => entry[0] === "refreshDescriptor");
  assert.equal(refreshCalls.at(-1)[1].descriptor.url, "https://cdn.example.test/live/refreshed.m3u8");
  assert.equal(refreshCalls.at(-1)[1].playWhenReady, true);
});

test("full-product adapter closes the player on stop but not when the next item replaces it", async () => {
  const win = makeWin();
  const controls = [];
  win.NuvioConnectPlayerBridge = {
    open: async (request) => ({ status: "applied", result: { ready: true, item: request.itemId } }),
    control: async (action, args) => {
      controls.push([action, args]);
      return { status: "applied", result: {} };
    }
  };
  const { media } = makeMedia(win);
  await media.open(openItem());
  win.runTimers();
  await media.open(openItem({ sessionId: "s-2", itemId: "itm-2" }));
  // Switching items must not close the newly opened player.
  assert.equal(controls.some((entry) => entry[0] === "stop"), false);

  const stopped = media.stop("s-2", "itm-2");
  assert.equal(stopped.alreadyStopped, false);
  assert.equal(media.snapshot(), null);
  // The player stays up until the receiver reports the final session state.
  assert.equal(controls.length, 0);
  media.onSessionFinalized("s-1", "itm-1");
  assert.equal(controls.length, 0);
  media.onSessionFinalized("s-2", "itm-2");
  assert.deepEqual(controls.at(-1), ["stop", { sessionId: "s-2", itemId: "itm-2" }]);
  win.runTimers();
  assert.equal(controls.filter((entry) => entry[0] === "stop").length, 1);

  // Stale stop never hits the host.
  const before = controls.length;
  const stale = media.stop("s-1", "itm-1");
  assert.equal(stale.alreadyStopped, true);
  win.runTimers();
  assert.equal(controls.length, before);
});

test("route params from a Connect request use the full Nuvio player contract", () => {
  const request = {
    sessionId: "s-9",
    itemId: "itm-9",
    descriptor: descriptor({ kind: "hls" }),
    content: { kind: "movie", catalogId: "c-9", videoId: "v-9" },
    preview: { title: "Start\nWars" },
    positionMs: 91000,
    playWhenReady: true
  };
  const params = buildConnectPlayerRouteParams(request);
  assert.equal(params.streamUrl, request.descriptor.url);
  assert.equal(params.playerTitle, "StartWars");
  assert.equal(params.itemType, "movie");
  assert.equal(params.resumePositionMs, 91000);
  assert.deepEqual(params.connectPlayback, { sessionId: "s-9", itemId: "itm-9", positionMs: 91000, playWhenReady: true });
  assert.equal(params.streamCandidates.length, 1);
  const candidate = params.streamCandidates[0];
  assert.equal(candidate.url, request.descriptor.url);
  assert.equal(candidate.isSynthetic, true);
  assert.equal(candidate.mimeType, "application/vnd.apple.mpegurl");
  assert.deepEqual(candidate.behaviorHints.proxyHeaders.request, { "User-Agent": "RoosterTV" });

  const live = buildConnectPlayerRouteParams({
    ...request,
    content: { kind: "live", catalogId: "c-live", videoId: "v-live" }
  });
  assert.equal(live.itemType, "live");
  assert.equal(live.resumePositionMs, undefined);

  assert.equal(buildConnectPlayerRouteParams({ ...request, descriptor: descriptor({ url: "http://x.test/a" }) }), null);
  assert.equal(buildConnectPlayerRouteParams({ ...request, sessionId: "" }), null);
});

test("full-app host bridge opens the player, forwards state and accepts commands", async () => {
  const win = makeWin();
  const opened = [];
  const host = createConnectPlayerHost({
    win,
    openPlayer: async (request) => {
      opened.push(request);
      return { status: "applied", result: { ready: true } };
    }
  });
  host.install();

  const request = {
    sessionId: "s-1",
    itemId: "itm-1",
    descriptor: descriptor(),
    content: { kind: "movie" },
    preview: { title: "Test" },
    positionMs: 0,
    playWhenReady: true
  };
  const result = await win.NuvioConnectPlayerBridge.open(request);
  assert.equal(result.status, "applied");
  assert.equal(opened.length, 1);

  // The Connect receiver side sink receives normalized events.
  const emitted = [];
  win.NuvioConnectPlaybackSink = (event) => emitted.push(event);

  const screen = {
    params: { connectPlayback: { sessionId: "s-1", itemId: "itm-1" } },
    calls: [],
    async connectPlaybackControl(action, args) {
      this.calls.push([action, args]);
      return { status: "applied", result: { echo: action } };
    },
    connectPlaybackExit() {}
  };
  assert.equal(host.registerScreen(screen), true);
  host.notify(screen, "firstFrame", { state: "playing", positionMs: 10 });
  assert.deepEqual(emitted.at(-1), {
    type: "firstFrame",
    sessionId: "s-1",
    itemId: "itm-1",
    state: "playing",
    positionMs: 10
  });

  const controlResult = await win.NuvioConnectPlayerBridge.control("seekTo", { positionMs: 5000 });
  assert.equal(controlResult.status, "applied");
  assert.deepEqual(screen.calls[0], ["seekTo", { positionMs: 5000 }]);

  // A screen without a Connect marker is not registered and cannot notify.
  assert.equal(host.registerScreen({ params: {} }), false);
  host.unregisterScreen(screen);
  const before = emitted.length;
  host.notify(screen, "tick", {});
  assert.equal(emitted.length, before);
  const stale = await win.NuvioConnectPlayerBridge.control("setPlaying", { playing: true });
  assert.equal(stale.status, "failed");
  assert.equal(stale.error.code, "STALE_STATE");

  // Pending playback survives until the app consumes it, and is consumed once.
  win.NuvioConnectPendingPlayback = request;
  assert.equal(host.hasPending(), true);
  assert.equal(host.consumePending(), request);
  assert.equal(host.consumePending(), null);
});

test("wiring: both products use the Nuvio player and connect-only hides the full app", async () => {
  const main = await readFile(path.join(rootDir, "js/connect/main.js"), "utf8");
  assert.match(main, /createConnectPlayerMedia/);
  assert.doesNotMatch(main, /createMediaEngine/);
  assert.match(main, /playerOverlay: true/);
  const fullBoot = await readFile(path.join(rootDir, "js/connect/full-boot.js"), "utf8");
  assert.match(fullBoot, /export function startConnectPlayback/);
  assert.match(fullBoot, /NuvioConnectFullBoot = \{ start: startFullApp, startConnectPlayback \}/);
  assert.match(fullBoot, /options\.connectPlayback !== true/);
  const app = await readFile(path.join(rootDir, "js/app.js"), "utf8");
  assert.match(app, /installConnectPlayerHost\(globalThis/);
  assert.match(app, /openPendingConnectPlaybackRoute/);
  assert.match(app, /if \(connectPlaybackRouteActive\) return;/);
  assert.match(app, /isLegacyConnectOnlyProduct\(\) && !hasConnectPlaybackWork\(globalThis\)/);
  assert.match(app, /returnToConnectEntry\(\)/);
  const mount = await readFile(path.join(rootDir, "js/ui/screens/player/playerScreenMethods-01-mount.js"), "utf8");
  assert.match(mount, /registerConnectPlayerScreen\(this\)/);
  assert.match(mount, /connectPlaybackControl\(action/);
  const cleanup = await readFile(path.join(rootDir, "js/ui/screens/player/playerScreenMethods-73-cleanup.js"), "utf8");
  assert.match(cleanup, /unregisterConnectPlayerScreen\(this\)/);
});

test("startConnectPlayback opens the player for both products and startFullApp stays gated", async () => {
  const fullBoot = await import("../js/connect/full-boot.js");
  assert.equal(typeof fullBoot.startConnectPlayback, "function");
  const source = await readFile(path.join(rootDir, "js/connect/full-boot.js"), "utf8");
  const playbackBlock = source.slice(source.indexOf("export function startConnectPlayback"));
  assert.doesNotMatch(playbackBlock, /__NUVIO_CONNECT_PRODUCT__/);

  const appended = [];
  const body = { appendChild(node) { appended.push(node); } };
  const doc = { body, head: body, createElement: tag => ({ tag }), getElementById: () => null };
  const win = { document: doc, __NUVIO_CONNECT_PRODUCT__: "connect" };
  assert.equal(fullBoot.startFullApp({ win, doc }), false);
  win.__NUVIO_CONNECT_LAN_ONLY__ = true;
  assert.equal(fullBoot.startFullApp({ win, doc }), true);
  appended.find(node => node.src === "core-js.bundle.js").onload();
  appended.find(node => node.src === "nuvio.env.js").onload();
  assert.ok(appended.some(node => node.src === "app.bundle.js"));
  assert.ok(!appended.some(node => node.id === "nv-return-connect"));
});
