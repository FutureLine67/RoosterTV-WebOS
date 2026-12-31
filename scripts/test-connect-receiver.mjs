import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  backoffDelayMs, createCommandLedger, createProgressPolicy, validateConnectDescriptor
} from "../js/connect/protocol.js";
import { createMemoryStorage } from "../js/connect/storage.js";
import { exactLookupKey, resolveExactTvItem } from "../js/connect/media.js";
import { EXACT_MAPPINGS_KEY, MAX_EXACT_MAPPINGS, readExactMappings, writeExactMapping } from "../js/connect/exactStore.js";
import {
  connectContentFromPlayerParams, installConnectFullBridge, registerConnectPlaybackMapping
} from "../js/integrations/connectFullBridge.js";
import {
  PRODUCT_CONNECT, PRODUCT_FULL, assertConnectOnlyPackage, buildTizenConnectIndexHtml,
  buildTizenConnectMainJs, buildWebOsConnectIndexHtml, connectArtifactName,
  connectOnlyDistFileAllowed, normalizeConnectProduct, readConnectProductArgs,
  shouldCopyDistDir, shouldCopyDistFile, tizenAppIdentity, webOsAppIdentity
} from "./connectProducts.mjs";
import { assertConnectReceiverInputs } from "./build.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("Connect boot source graph stays independent from the full app", async () => {
  const dir = path.join(rootDir, "js", "connect");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".js"));
  assert.ok(files.length >= 8);
  for (const file of files) {
    const source = await readFile(path.join(dir, file), "utf8");
    const specifiers = [...source.matchAll(/from\s+["']([^"']+)["']|import\s+["']([^"']+)["']/g)]
      .map((match) => match[1] || match[2]);
    for (const specifier of specifiers) {
      assert.ok(specifier.startsWith("./"), `${file} imports outside js/connect: ${specifier}`);
      assert.ok(!specifier.startsWith("../"), `${file} must not import the full app graph: ${specifier}`);
    }
  }
  assert.doesNotThrow(() => assertConnectReceiverInputs({
    inputs: { "js/connect/full-boot.js": {}, "node_modules/@babel/runtime/helpers/x.js": {} }
  }, rootDir));
  assert.throws(() => assertConnectReceiverInputs({
    inputs: { "js/connect/full-boot.js": {}, "js/app.js": {} }
  }, rootDir), /independent of the full app graph/);
  assert.throws(() => assertConnectReceiverInputs({
    inputs: { "js/core/player/playerRuntimeController.js": {} }
  }, rootDir), /independent of the full app graph/);
  // The generic build only needs the local entry loader.
  try {
    const output = await readdir(path.join(rootDir, "dist", "connect"));
    assert.ok(output.includes("full-boot.js"));
    assert.ok(!output.some((name) => name.startsWith("receiver.bundle")));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
});

test("descriptor validation blocks unsafe or guest-credential media", () => {
  assert.equal(validateConnectDescriptor({ kind: "hls", url: "https://media.example.test/a.m3u8" }, { nowMs: 10 }).ok, true);
  assert.equal(validateConnectDescriptor({ kind: "hls", url: "http://media.example.test/a.m3u8" }).ok, false);
  assert.equal(validateConnectDescriptor({ kind: "hls", url: "https://user:pass@media.example.test/a.m3u8" }).ok, false);
  assert.equal(validateConnectDescriptor({ kind: "hls", url: "https://media.example.test/a", headers: { Authorization: "x" } }, { guest: true }).ok, false);
  assert.equal(validateConnectDescriptor({ kind: "hls", url: "https://media.example.test/a", headers: { "X-Token": "x" } }, { guest: false }).ok, true);
  assert.equal(validateConnectDescriptor({ kind: "exe", url: "https://media.example.test/a" }).ok, false);
  assert.equal(validateConnectDescriptor({ kind: "hls", url: "https://media.example.test/a", expiresAtMs: 5 }, { nowMs: 10 }).ok, false);
});

test("command ledger orders sequences, deduplicates command IDs and skips gaps safely", () => {
  const ledger = createCommandLedger({ now: () => 1000 });
  const context = { nowMs: 1000, session: { sessionId: "s-1", itemId: "itm-1" } };
  const open = { seq: 1, commandId: "c-open", action: "openItem", args: {}, expectedSessionId: "s-1", expectedItemId: "itm-1", expiresAtMs: 2000 };
  assert.equal(ledger.evaluate(open, context).action, "execute");
  ledger.complete(open, { status: "applied", result: { ready: true } });
  assert.equal(ledger.evaluate({ ...open }, context).action, "duplicate");
  assert.equal(ledger.evaluate({ ...open }, context).receipt.status, "applied");
  assert.deepEqual(ledger.getReceipt("c-open"), { status: "applied", result: { ready: true } });

  const gap = ledger.evaluate({ seq: 3, commandId: "c-gap", action: "up", args: {} }, context);
  assert.equal(gap.action, "gap");
  const conflict = ledger.evaluate({ seq: 2, commandId: "c-open", action: "stop", args: {} }, context);
  assert.equal(conflict.action, "conflict");
  const expired = ledger.evaluate({ seq: 2, commandId: "c-exp", action: "up", args: {}, expiresAtMs: 999 }, context);
  assert.equal(expired.action, "expired");
  assert.equal(expired.receipt.status, "skipped");
  ledger.recordSkipped({ seq: 2, commandId: "c-exp" }, expired.receipt);
  assert.equal(ledger.getLastSeq(), 2);
  const stale = ledger.evaluate({
    seq: 3, commandId: "c-stale", action: "seekTo", args: { positionMs: 5 }, expectedSessionId: "s-1", expectedItemId: "old", expiresAtMs: 5000
  }, context);
  assert.equal(stale.action, "reject");
  assert.equal(stale.receipt.error.code, "STALE_STATE");
  const navGuest = ledger.evaluate({ seq: 3, commandId: "c-nav", action: "up", args: {}, expiresAtMs: 5000 }, { ...context, guest: true });
  assert.equal(navGuest.action, "reject");
  assert.equal(navGuest.receipt.error.code, "NOT_ALLOWED");
  const gated = ledger.evaluate({ seq: 3, commandId: "c-play", action: "setPlaying", args: { playing: true }, expectedSessionId: "s-1", expectedItemId: "itm-1", expiresAtMs: 5000 }, { ...context, guestGate: true, memberSession: true });
  assert.equal(gated.action, "reject");
});

test("progress policy writes no history before first frame and coalesces routine samples", () => {
  const policy = createProgressPolicy({ now: () => 1000 });
  assert.equal(policy.observe({ state: "opening", event: "ready", positionMs: 0 }), null);
  assert.equal(policy.observe({ state: "buffering", event: "buffering", positionMs: 0 }), null);
  const start = policy.observe({ state: "playing", event: "firstFrame", observedAtMs: 1000, positionMs: 100, durationMs: 60000 });
  assert.equal(start.eventSeq, 1);
  assert.equal(start.kind, "start");
  assert.equal(policy.observe({ state: "playing", event: "playing", observedAtMs: 5000, positionMs: 4000 }), null);
  const routine = policy.observe({ state: "playing", event: "playing", observedAtMs: 31000, positionMs: 30000 });
  assert.equal(routine.kind, "routine");
  assert.equal(routine.eventSeq, 2);
  const pause = policy.observe({ state: "paused", event: "paused", observedAtMs: 32000, positionMs: 9000 });
  assert.equal(pause.kind, "boundary");
  assert.equal(pause.positionMs, 9000);
  assert.equal(policy.observe({ state: "paused", event: "paused", observedAtMs: 33000, positionMs: 9000 }).positionMs, 9000);
  const checkpoint = policy.checkpoint({ state: "playing", observedAtMs: 34000, positionMs: 9500 });
  assert.equal(checkpoint.kind, "checkpoint");
  const final = policy.finalize({ state: "paused", observedAtMs: 35000, positionMs: 9500 });
  assert.equal(final.kind, "final");
  assert.equal(final.eventSeq, 6);
  assert.equal(policy.finalize({ positionMs: 1 }), null);
  assert.equal(policy.observe({ state: "playing", event: "playing", observedAtMs: 90000, positionMs: 50000 }), null);
  const fresh = createProgressPolicy({ now: () => 1000 });
  assert.equal(fresh.finalize({ positionMs: 0 }), null);
  assert.equal(fresh.isConfirmed(), false);
});

test("backoff follows 1,2,4,8,16,30 seconds with jitter and server delay", () => {
  const random = () => 0.5;
  assert.equal(backoffDelayMs(0, { random }), 1000);
  assert.equal(backoffDelayMs(1, { random }), 2000);
  assert.equal(backoffDelayMs(2, { random }), 4000);
  assert.equal(backoffDelayMs(3, { random }), 8000);
  assert.equal(backoffDelayMs(4, { random }), 16000);
  assert.equal(backoffDelayMs(5, { random }), 30000);
  assert.equal(backoffDelayMs(9, { random }), 30000);
  assert.equal(backoffDelayMs(0, { random, retryAfterMs: 7000 }), 7000);
  assert.ok(backoffDelayMs(0, { random: () => 0 }) >= 800);
  assert.ok(backoffDelayMs(0, { random: () => 1 }) <= 1200);
});

test("exact lookup uses typed keys and returns only a mapped or resolved item", async () => {
  assert.equal(exactLookupKey({ kind: "movie", catalogId: "fixture:m", videoId: "fixture:m:v1" }), "movie:fixture:m:fixture:m:v1");
  assert.equal(exactLookupKey({ kind: "episode", catalogId: "fixture:s", season: 1, episode: 4 }), "episode:fixture:s:s1e4");
  assert.equal(exactLookupKey({ kind: "live", stationId: "fixture:st", region: "west", feed: "main" }), "live:fixture:st:west:main");
  const missing = await resolveExactTvItem(null, { kind: "movie", catalogId: "fixture:none" }, { mappings: {} });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "NO_EXACT_MATCH");
  const mappings = {
    "episode:fixture:s:s1e4": { descriptor: { kind: "hls", url: "https://media.example.test/s1e4.m3u8", expiresAtMs: 999999 } }
  };
  const found = await resolveExactTvItem(null, { kind: "episode", catalogId: "fixture:s", season: 1, episode: 4 }, { mappings, nowMs: 10 });
  assert.equal(found.ok, true);
  assert.equal(found.descriptor.url, "https://media.example.test/s1e4.m3u8");
  const unsafe = await resolveExactTvItem(null, { kind: "movie", catalogId: "bad" }, {
    mappings: { "movie:bad:": { descriptor: { kind: "hls", url: "http://insecure.example.test/a.m3u8" } } }
  });
  assert.equal(unsafe.ok, false);
  // A resolver throwing must fail closed to a generic offer, never a playlist scan.
  const failed = await resolveExactTvItem(null, { kind: "movie", catalogId: "x" }, { resolver: async () => { throw new Error("boom"); } });
  assert.equal(failed.ok, false);
});

test("full-app exact lookup bridge registers bounded mappings and honors guest header rules", async () => {
  const localStorage = createMemoryStorage();
  const win = { localStorage };
  const params = { itemType: "series", itemId: "tmdb:9", videoId: "tmdb:9:1:4", season: 1, episode: 4, playerTitle: "Episode 4" };
  const content = connectContentFromPlayerParams(params);
  assert.deepEqual(content, { kind: "episode", catalogId: "tmdb:9", videoId: "tmdb:9:1:4", season: 1, episode: 4 });
  const saved = registerConnectPlaybackMapping({
    win, params, url: "https://cdn.example.test/e4/master.m3u8",
    headers: { Authorization: "Bearer provider", "X-Test": "1", Cookie: "blocked" }, nowMs: 1000
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.persisted, true);
  assert.ok(JSON.parse(localStorage.getItem(EXACT_MAPPINGS_KEY))[saved.key]);
  const lookup = await resolveExactTvItem(win, content, { nowMs: 2000 });
  assert.equal(lookup.ok, true);
  assert.equal(lookup.descriptor.kind, "hls");
  assert.equal(lookup.descriptor.headers.Authorization, "Bearer provider");
  assert.equal(lookup.descriptor.headers.Cookie, undefined);
  const guest = await resolveExactTvItem(win, content, { nowMs: 2000, guest: true });
  assert.equal(guest.ok, false);
  assert.equal(guest.code, "NOT_ALLOWED");
  assert.equal(registerConnectPlaybackMapping({ win, params, url: "http://insecure.example.test/a.m3u8", nowMs: 1000 }).ok, false);
  assert.equal(registerConnectPlaybackMapping({ win, params, url: "https://user:pass@cdn.example.test/a.m3u8", nowMs: 1000 }).ok, false);
  // The combined full app exposes one validated local hook and a bounded store.
  const bridge = installConnectFullBridge(win);
  assert.equal(typeof win.__NUVIO_CONNECT_REGISTER_EXACT_MAPPING__, "function");
  assert.equal(typeof bridge.registerExactMapping, "function");
  assert.equal(typeof bridge.registerPlaybackMapping, "function");
  const registered = win.__NUVIO_CONNECT_REGISTER_EXACT_MAPPING__(
    { kind: "movie", catalogId: "tmdb:77", videoId: "tmdb:77" },
    { kind: "hls", url: "https://cdn.example.test/movie.m3u8", expiresAtMs: Date.now() + 60000 }, { title: "Movie 77" }
  );
  assert.equal(registered.ok, true);
  assert.equal(readExactMappings(win)["movie:tmdb:77:tmdb:77"].preview.title, "Movie 77");
  for (let index = 0; index < MAX_EXACT_MAPPINGS + 3; index += 1) {
    assert.equal(writeExactMapping(win, { kind: "movie", catalogId: `bulk:${index}`, videoId: `bulk:${index}` }, {
      kind: "hls", url: `https://cdn.example.test/${index}.m3u8`, expiresAtMs: 9_999_999
    }, null, { nowMs: 1000 + index }).ok, true);
  }
  assert.equal(Object.keys(readExactMappings(win)).length, MAX_EXACT_MAPPINGS);
});

test("full-app profile selection stays available during local Connect", async () => {
  const fullBoot = await readFile(path.join(rootDir, "js/connect/full-boot.js"), "utf8");
  assert.doesNotMatch(fullBoot, /Return to Connect/);
  assert.match(fullBoot, /NuvioConnectCompleteProfileSelection/);
  assert.match(fullBoot, /completeProfileSelection/);
  assert.doesNotMatch(fullBoot, /app\.bundle\.js\.unexpected/);
  const activate = await readFile(path.join(rootDir, "js/core/profile/profileSelectionScreenMethods-07-activate-focused-node.js"), "utf8");
  assert.match(activate, /completeProfileSelection/);
  assert.match(activate, /NuvioConnectCompleteProfileSelection/);
  assert.match(activate, /searchParams\.delete\("profile"\)/);
  const app = await readFile(path.join(rootDir, "js/app.js"), "utf8");
  assert.match(app, /launchRequestsProfileSelection/);
  assert.match(app, /params\.get\("profile"\) === "select"/);
  assert.match(app, /installConnectFullBridge/);
  const playerStart = await readFile(path.join(rootDir, "js/ui/screens/player/playerScreenMethods-18-start-player-controller-playback.js"), "utf8");
  assert.match(playerStart, /registerConnectPlaybackMapping/);
  // The Connect receiver graph must not import the full-app integration module.
  const connectMedia = await readFile(path.join(rootDir, "js/connect/media.js"), "utf8");
  assert.doesNotMatch(connectMedia, /integrations\/connectFullBridge/);
});

test("product rules define two distinct TV builds and isolate Connect-only content", () => {
  assert.equal(normalizeConnectProduct("connect-only"), PRODUCT_CONNECT);
  assert.equal(normalizeConnectProduct("Connect + Full"), PRODUCT_FULL);
  assert.throws(() => normalizeConnectProduct("lite"));
  assert.deepEqual(readConnectProductArgs(["--product=connect"], {}, PRODUCT_FULL), { product: PRODUCT_CONNECT, explicit: true });
  assert.deepEqual(readConnectProductArgs([], { NUVIO_CONNECT_PRODUCT: "full" }, PRODUCT_CONNECT), { product: PRODUCT_FULL, explicit: true });
  assert.deepEqual(readConnectProductArgs([], {}, PRODUCT_FULL), { product: PRODUCT_FULL, explicit: false });

  // Connect-only ships the full app code and player, but no source maps.
  assert.equal(connectOnlyDistFileAllowed("connect/receiver.bundle.js"), true);
  assert.equal(connectOnlyDistFileAllowed("connect/full-boot.js"), true);
  assert.equal(connectOnlyDistFileAllowed("css/connect.css"), true);
  assert.equal(connectOnlyDistFileAllowed("css/bundle.css"), true);
  assert.equal(connectOnlyDistFileAllowed("app.bundle.js"), true);
  assert.equal(connectOnlyDistFileAllowed("js/app.js"), true);
  assert.equal(connectOnlyDistFileAllowed("assets/libs/hls.min.js"), true);
  assert.equal(connectOnlyDistFileAllowed("assets/brand/rooster-tv-opening.mp4"), true);
  assert.equal(connectOnlyDistFileAllowed("assets/brand/splash.webp"), true);
  assert.equal(connectOnlyDistFileAllowed("assets/libs/webOSTV.js"), true);
  assert.equal(connectOnlyDistFileAllowed("app.bundle.js.map"), false);
  assert.equal(shouldCopyDistFile("app.bundle.js", PRODUCT_CONNECT), true);
  assert.equal(shouldCopyDistFile("app.bundle.legacy.js", PRODUCT_FULL), true);
  assert.equal(shouldCopyDistFile("js/app.js", PRODUCT_CONNECT), true);
  assert.equal(shouldCopyDistFile("app.bundle.js.map", PRODUCT_CONNECT), false);
  assert.equal(shouldCopyDistDir("assets/libs", PRODUCT_CONNECT), true);
  assert.equal(shouldCopyDistDir("assets/brand", PRODUCT_CONNECT), true);
  assert.equal(shouldCopyDistFile("assets/brand/rooster-tv-opening.mp4", PRODUCT_CONNECT), true);
  assert.equal(shouldCopyDistFile("assets/brand/app_icon_original.png", PRODUCT_CONNECT), true);

  const playerFiles = [
    "connect/full-boot.js",
    "css/connect.css", "css/bundle.css", "app.bundle.js", "app.bundle.legacy.js", "core-js.bundle.js", "index.html"
  ];
  assert.doesNotThrow(() => assertConnectOnlyPackage(playerFiles));
  assert.throws(() => assertConnectOnlyPackage([...playerFiles, "connect/receiver.bundle.js"]), /hosted receiver/);
  assert.throws(() => assertConnectOnlyPackage(playerFiles.filter((file) => file !== "connect/full-boot.js")), /full-boot/);
  assert.throws(() => assertConnectOnlyPackage(playerFiles.filter((file) => file !== "app.bundle.js")), /app\.bundle\.js/);
  assert.throws(() => assertConnectOnlyPackage([...playerFiles, "app.bundle.js.map"]), /source map/);

  assert.equal(webOsAppIdentity(PRODUCT_CONNECT).appId, "cc.nolanslab.roostertv.connect");
  assert.equal(webOsAppIdentity(PRODUCT_CONNECT).title, "Rooster TV Connect");
  assert.deepEqual(webOsAppIdentity(PRODUCT_CONNECT).services, ["cc.nolanslab.roostertv.connect.service"]);
  assert.equal(webOsAppIdentity(PRODUCT_FULL).appId, "cc.nolanslab.roostertv.webos");
  assert.deepEqual(tizenAppIdentity(PRODUCT_CONNECT), { appId: "NuvioTVC01.Connect", packageId: "NuvioTVC01" });
  assert.deepEqual(tizenAppIdentity(PRODUCT_FULL), { appId: "NuvioTV001.NuvioTV", packageId: "NuvioTV001" });
  const names = new Set([
    connectArtifactName({ platform: "webos", product: PRODUCT_CONNECT, version: "1.2.3", resolution: "1920x1080", explicitProduct: true }),
    connectArtifactName({ platform: "webos", product: PRODUCT_FULL, version: "1.2.3", resolution: "1920x1080", explicitProduct: true }),
    connectArtifactName({ platform: "webos", product: PRODUCT_CONNECT, version: "1.2.3", resolution: "1280x720", explicitProduct: true }),
    connectArtifactName({ platform: "webos", product: PRODUCT_FULL, version: "1.2.3", resolution: "1280x720", explicitProduct: true }),
    connectArtifactName({ platform: "tizen", product: PRODUCT_CONNECT, version: "1.2.3", explicitProduct: true }),
    connectArtifactName({ platform: "tizen", product: PRODUCT_FULL, version: "1.2.3", explicitProduct: true })
  ]);
  assert.equal(names.size, 6);
  assert.equal([...names].some((name) => name === "app.bundle.js"), false);
});

test("generated entry pages start LAN Connect through the full loader", () => {
  const connectWebOs = buildWebOsConnectIndexHtml({ product: PRODUCT_CONNECT, appTitle: "Rooster TV Connect" });
  assert.match(connectWebOs, /__NUVIO_CONNECT_PRODUCT__ = "connect"/);
  assert.doesNotMatch(connectWebOs, /resolveConnectBundle\(\)/);
  assert.match(connectWebOs, /css\/connect\.css/);
  assert.match(connectWebOs, /id="app-opening"/);
  assert.match(connectWebOs, /assets\/brand\/rooster-tv-opening\.mp4/);
  assert.match(connectWebOs, /window\.NuvioOpening = \{/);
  assert.doesNotMatch(connectWebOs, /app\.bundle|bundle\.css|resolveAppBundle|writeAppBundleScript|webOSTV/);

  const fullWebOs = buildWebOsConnectIndexHtml({ product: PRODUCT_FULL, appTitle: "Rooster TV", webOsScriptPath: "assets/libs/webOSTV.js", pluginServiceId: "cc.nolanslab.roostertv.webos.plugin.service" });
  assert.match(fullWebOs, /__NUVIO_CONNECT_PRODUCT__ = "full"/);
  assert.doesNotMatch(fullWebOs, /resolveConnectBundle\(\)/);
  assert.match(fullWebOs, /connect\/full-boot\.js/);
  assert.doesNotMatch(fullWebOs, /mode=full/);
  assert.doesNotMatch(fullWebOs, /id="app-opening"/);
  assert.doesNotMatch(fullWebOs, /<link rel="stylesheet" href="css\/bundle\.css"/);
  assert.doesNotMatch(fullWebOs, /<script src="app\.bundle/);

  const connectIndex = buildTizenConnectIndexHtml({ product: PRODUCT_CONNECT, appTitle: "Rooster TV Connect" });
  assert.doesNotMatch(connectIndex, /wrt:service|app\.bundle|full-boot|update-loader/);
  assert.match(connectIndex, /css\/connect\.css/);
  assert.match(connectIndex, /id="app-opening"/);
  assert.match(connectIndex, /assets\/brand\/rooster-tv-opening\.mp4/);
  assert.match(connectIndex, /window\.NuvioOpening = \{/);
  const connectMain = buildTizenConnectMainJs({ product: PRODUCT_CONNECT, packageId: "NuvioTVC01" });
  assert.match(connectMain, /__NUVIO_CONNECT_PRODUCT__ = "connect"/);
  assert.doesNotMatch(connectMain, /resolveConnectBundle\(\)/);
  assert.doesNotMatch(connectMain, /app\.bundle|__NUVIO_TIZEN_ENGINEFS_SERVICE_ENABLED__ = true/);

  const fullIndex = buildTizenConnectIndexHtml({ product: PRODUCT_FULL, appTitle: "Rooster TV", includeEngineFsService: true, includePluginService: true, selfUpdate: true });
  assert.match(fullIndex, /wrt:service/);
  assert.match(fullIndex, /update-loader\.js/);
  assert.match(fullIndex, /css\/connect\.css/);
  assert.doesNotMatch(fullIndex, /id="app-opening"/);
  const fullMain = buildTizenConnectMainJs({ product: PRODUCT_FULL, packageId: "NuvioTV001", includeEngineFsService: true, includePluginService: true });
  assert.match(fullMain, /__NUVIO_TIZEN_ENGINEFS_SERVICE_ENABLED__ = true/);
  assert.match(fullMain, /connect\/full-boot\.js/);
  assert.doesNotMatch(fullMain, /mode=full/);
  assert.doesNotMatch(fullMain, /resolveConnectBundle\(\)/);
});

test("LAN-only Connect editions boot the local player with native receiver support", () => {
  const webOS = buildWebOsConnectIndexHtml({ product: PRODUCT_CONNECT, pluginServiceId: "fixture.plugin" });
  const tizen = buildTizenConnectMainJs({
    product: PRODUCT_CONNECT, packageId: "NuvioTVC01",
    includeEngineFsService: true, includePluginService: true
  });
  for (const entry of [webOS, tizen]) {
    assert.match(entry, /__NUVIO_CONNECT_PRODUCT__ = "connect"/);
    assert.match(entry, /__NUVIO_CONNECT_LAN_ONLY__ = true/);
    assert.match(entry, /connect\/full-boot\.js/);
    assert.doesNotMatch(entry, /resolveConnectBundle\(\)|mode=full/);
    assert.doesNotMatch(entry, /ENGINEFS_SERVICE_ENABLED__ = true/);
  }
  assert.match(webOS, /startFull\(\);/);
  assert.match(tizen, /startFullNuvioApp\(\);/);
  assert.match(tizen, /__NUVIO_TIZEN_PLUGIN_SERVICE_ID__ = "NuvioTVC01\.PluginService"/);
});

test("dist index starts the LAN app through the full loader", async () => {
  let index;
  try {
    index = await readFile(path.join(rootDir, "dist", "index.html"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  assert.match(index, /css\/connect\.css/);
  assert.match(index, /__NUVIO_CONNECT_LAN_ONLY__ = true/);
  assert.doesNotMatch(index, /resolveConnectBundle\(\)/);
  assert.match(index, /connect\/full-boot\.js/);
  assert.doesNotMatch(index, /<link rel="stylesheet" href="css\/bundle\.css"/);
  assert.doesNotMatch(index, /<script[^>]+src="app\.bundle/);
});
