import assert from 'node:assert/strict';
import test from 'node:test';
import { createMediaEngine } from '../js/connect/media.js';
import { createAvPlayAdapter, findAvPlayApi, buildAvPlayTrackList } from '../js/connect/avplay.js';

test("AVPlay adapter opens on webOS, reports tracks, selects tracks, seeks and stops; absent on Tizen", async () => {
  const calls = [];
  const events = [];
  let listener = {};
  let currentTime = 0;
  let selectedAudio = 0;
  let selectedText = 2;
  let clock = 1_700_000_000_000;
  const totalTracks = [
    { type: "AUDIO", index: 0, name: "English" },
    { type: "AUDIO", index: 1, name: "Spanish" },
    { type: "TEXT", index: 2, name: "English CC" }
  ];
  const api = {
    open: (url) => calls.push(["open", url]),
    close: () => calls.push(["close"]),
    stop: () => calls.push(["stop"]),
    play: () => calls.push(["play"]),
    pause: () => calls.push(["pause"]),
    seekTo: (ms) => calls.push(["seekTo", ms]),
    setDisplayRect: (...args) => calls.push(["rect", ...args]),
    setListener: (next) => { listener = next || {}; },
    prepareAsync: (ok) => { calls.push(["prepare"]); ok(); },
    getState: () => "READY",
    getCurrentTime: () => currentTime,
    getDuration: () => 2700000,
    getTotalTrackInfo: () => totalTracks,
    getCurrentStreamInfo: () => [
      { type: "AUDIO", index: selectedAudio },
      ...(selectedText >= 0 ? [{ type: "TEXT", index: selectedText }] : [])
    ],
    setSelectTrack: (type, index) => {
      if (type === "AUDIO") selectedAudio = index;
      else selectedText = index;
      calls.push(["select", type, index]);
    }
  };
  const list = buildAvPlayTrackList(totalTracks, [
    { type: "AUDIO", index: 0 }, { type: "TEXT", index: 2 }
  ]);
  assert.deepEqual(list.audio.map((track) => track.id), ["a-0", "a-1"]);
  assert.deepEqual(list.subtitles.map((track) => track.id), ["s-0", "s-2"]);
  assert.equal(list.audioTrackId, "a-0");
  assert.equal(list.subtitleTrackId, "s-2");

  const win = {
    innerWidth: 1920,
    innerHeight: 1080,
    setTimeout,
    clearTimeout,
    navigator: { userAgent: "webOS TV" }
  };
  const adapter = createAvPlayAdapter({
    win,
    platform: "webos",
    avplay: api,
    now: () => clock,
    onEvent: (event) => events.push(event)
  });
  assert.equal(adapter.isAvailable(), true);
  const opened = await adapter.open({
    sessionId: "s-av", itemId: "i-av", mode: "handoff", ownerKind: "member",
    content: { kind: "movie" }, positionMs: 0, playWhenReady: true
  }, { url: "https://media.example.test/master.m3u8", kind: "hls" });
  assert.equal(opened.status, "applied");
  assert.equal(calls.some((call) => call[0] === "open" && call[1] === "https://media.example.test/master.m3u8"), true);
  assert.equal(calls.some((call) => call[0] === "rect"), true);
  assert.equal(calls.some((call) => call[0] === "prepare"), true);
  assert.equal(calls.some((call) => call[0] === "play"), true);
  assert.equal(adapter.snapshot().info.engine, "avplay");
  assert.equal(adapter.snapshot().tracks.audio.length, 2);
  assert.equal(adapter.snapshot().audioTrackId, "a-0");
  assert.equal(adapter.snapshot().subtitleTrackId, "s-2");

  clock += 500;
  currentTime = 600;
  listener.oncurrentplaytime(600);
  const firstFrame = events.find((event) => event.type === "firstFrame");
  assert.ok(firstFrame);
  assert.equal(firstFrame.positionMs, 600);

  const audioChanged = adapter.setAudioTrack("s-av", "i-av", "a-1");
  assert.equal(audioChanged.status, "applied");
  assert.equal(calls.some((call) => call[0] === "select" && call[1] === "AUDIO" && call[2] === 1), true);
  assert.equal(adapter.snapshot().audioTrackId, "a-1");

  const subtitlesOff = adapter.setSubtitleTrack("s-av", "i-av", null);
  assert.equal(subtitlesOff.status, "applied");
  assert.equal(calls.some((call) => call[0] === "select" && call[1] === "TEXT" && call[2] === -1), true);
  assert.equal(adapter.snapshot().subtitleTrackId, null);
  assert.equal(adapter.setSubtitleTrack("s-av", "i-av", "s-2").status, "applied");
  assert.equal(adapter.snapshot().subtitleTrackId, "s-2");

  const seek = adapter.seekTo("s-av", "i-av", 1234);
  assert.equal(seek.status, "applied");
  assert.equal(calls.some((call) => call[0] === "seekTo" && call[1] === 1234), true);
  await assert.rejects(() => adapter.setPlaying("s-av", "other", false), (error) => {
    assert.equal(error.code, "STALE_STATE");
    return true;
  });
  assert.equal((await adapter.setPlaying("s-av", "i-av", false)).status, "applied");
  assert.equal(calls.some((call) => call[0] === "pause"), true);

  const stopped = adapter.stop("s-av", "i-av");
  assert.equal(stopped.alreadyStopped, false);
  assert.equal(stopped.firstFrameConfirmed, true);
  assert.equal(adapter.isActive(), false);
  assert.ok(calls.some((call) => call[0] === "close"));

  // Samsung Tizen keeps the native video/HLS.js path even if an AVPlay object exists.
  assert.equal(findAvPlayApi({
    webapis: { avplay: api },
    tizen: {},
    navigator: { userAgent: "Tizen 7.0" }
  }, { platform: "tizen" }), null);

  // media.js selects the adapter for webOS when available.
  const mediaCalls = [];
  const mediaWin = {
    webapis: { avplay: api },
    innerWidth: 1920,
    innerHeight: 1080,
    setTimeout,
    clearTimeout,
    navigator: { userAgent: "webOS TV" },
    document: { createElement: () => ({ canPlayType: () => "" }) }
  };
  const media = createMediaEngine({
    win: mediaWin,
    doc: mediaWin.document,
    platform: "webos",
    container: null,
    now: () => clock,
    onEvent: (event) => mediaCalls.push(event)
  });
  const mediaOpened = await media.open({
    sessionId: "s-m", itemId: "i-m", mode: "handoff", ownerKind: "member",
    content: { kind: "movie" }, positionMs: 0, playWhenReady: false,
    descriptor: { kind: "hls", url: "https://media.example.test/live.m3u8" }
  });
  assert.equal(mediaOpened.status, "applied");
  assert.equal(media.snapshot().info.engine, "avplay");
  assert.equal(media.engineKind(), "avplay");
  assert.equal(media.stop("s-m", "i-m").alreadyStopped, false);
});
