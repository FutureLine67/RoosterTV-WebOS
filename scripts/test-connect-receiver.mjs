import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  backoffDelayMs, createCommandLedger, createProgressPolicy, validateConnectDescriptor
} from "../js/connect/protocol.js";
import { createMemoryStorage, createConnectStorage } from "../js/connect/storage.js";
import { createConnectTransport, createXhrTransport } from "../js/connect/transport.js";
import { createConnectClient, ConnectApiError } from "../js/connect/client.js";
import { createConnectReceiver } from "../js/connect/receiver.js";
import { createConnectAuth } from "../js/connect/auth.js";
import { createAvPlayAdapter, findAvPlayApi, buildAvPlayTrackList } from "../js/connect/avplay.js";
import { createMediaEngine, exactLookupKey, resolveExactTvItem } from "../js/connect/media.js";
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

class FakeXhr {
  constructor() {
    this.readyState = 0;
    this.status = 0;
    this.responseText = "";
    this.headers = {};
    this.method = "";
    this.url = "";
    FakeXhr.instances.push(this);
  }
  open(method, url) { this.method = method; this.url = url; }
  setRequestHeader(name, value) { this.headers[name] = value; }
  send(body) { this.body = body; }
  abort() {
    this.aborted = true;
    if (this.onabort) this.onabort();
  }
  respond(status, payload) {
    this.status = status;
    this.responseText = JSON.stringify(payload);
    this.readyState = 4;
    if (this.onreadystatechange) this.onreadystatechange();
  }
}
FakeXhr.instances = [];

function fakeWin(extra = {}) {
  return {
    XMLHttpRequest: FakeXhr,
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout: (id) => clearTimeout(id),
    setInterval: () => 1,
    clearInterval: () => {},
    document: { createElement: () => ({ canPlayType: () => "" }) },
    ...extra
  };
}

function fakeMedia() {
  const calls = [];
  let active = null;
  const snapshot = () => active ? { ...active } : null;
  return {
    calls,
    open: async (item) => {
      calls.push(["open", item.itemId, item]);
      active = {
        sessionId: item.sessionId, itemId: item.itemId, state: "playing", positionMs: item.positionMs || 0,
        durationMs: 2700000, seekable: true, observedAtMs: 1000, trackRevision: 1,
        audioTrackId: "a-1", subtitleTrackId: null,
        tracks: { audio: [{ id: "a-1", label: "English", active: true }], subtitles: [{ id: "s-0", label: "Off", active: true, off: true }] },
        info: { videoWidth: 1920, videoHeight: 1080, engine: "native", state: "playing" },
        mediaAccessId: item.mediaAccessId || null,
        ownerKind: item.ownerKind, content: item.content, preview: item.preview
      };
      return { status: "applied", result: { state: "playing", ready: true } };
    },
    stop: (sessionId, itemId) => {
      calls.push(["stop", sessionId, itemId]);
      if (!active || (sessionId && (active.sessionId !== sessionId || active.itemId !== itemId))) {
        return { alreadyStopped: true, sample: null };
      }
      const sample = snapshot();
      active = null;
      return { alreadyStopped: false, sample, firstFrameConfirmed: true };
    },
    release: () => { calls.push(["release"]); active = null; },
    snapshot,
    setPlaying: async (sessionId, itemId, playing) => {
      calls.push(["setPlaying", playing]);
      if (active) active.state = playing ? "playing" : "paused";
      return { status: "applied", result: { playing, state: playing ? "playing" : "paused" } };
    },
    seekTo: async () => ({ status: "applied", result: { positionMs: 1000 } }),
    goLive: () => ({ status: "applied", result: { positionMs: 1000 } }),
    setAudioTrack: () => ({ status: "applied", result: { audioTrackId: "a-1" } }),
    setSubtitleTrack: () => ({ status: "applied", result: { subtitleTrackId: null } }),
    refreshDescriptor: async () => ({ refreshed: true }),
    showInfo: () => ({ status: "applied", result: { info: { videoWidth: 1920 } } }),
    dismissInfo: () => ({ status: "applied", result: { info: null } }),
    _setActive: (next) => { active = next; }
  };
}

function fakeClient(overrides = {}) {
  const calls = [];
  let session = { receiverId: "rcv-1", generation: "gen-1", receiverToken: "rcv_tok", accountSignedIn: true };
  const client = {
    calls,
    getSession: () => session,
    setSession: (next) => { session = next; },
    openReceiver: async () => {
      calls.push(["open"]);
      session = { receiverId: "rcv-1", generation: "gen-2", receiverToken: "rcv_tok", accountSignedIn: true };
      return { receiverId: "rcv-1", generation: "gen-2", guestGate: false, requestId: "open-1" };
    },
    heartbeat: async () => ({ presence: "ready" }),
    closeReceiver: async () => ({ closed: true }),
    issueChallenge: async () => {
      calls.push(["issueChallenge"]);
      return {
        challengeId: "ch-1", code: "04829137", codeGroups: ["0482", "9137"], qrHandle: "qr_abc",
        expiresAtMs: 1000 + 120000, ttlMs: 120000
      };
    },
    cancelChallenge: async () => { calls.push(["cancelChallenge"]); return { cancelled: true }; },
    inboxWait: async () => ({ commands: [], prompts: [], cursor: 0, stateRevision: 0 }),
    inboxAck: async (cursor, results) => { calls.push(["ack", cursor, results]); return { cursor, stateRevision: cursor + 1 }; },
    sendEvent: async (body) => { calls.push(["event", body]); return { accepted: true }; },
    redeemMedia: async (sessionId, itemId, ref) => {
      calls.push(["redeem", itemId, ref]);
      return {
        mediaAccessId: "med-1", expiresAtMs: 1000 + 600000, refreshAfterMs: 30000,
        descriptor: { kind: "hls", url: "https://media.example.test/master.m3u8", expiresAtMs: 1000 + 600000 }
      };
    },
    refreshMedia: async () => ({
      mediaAccessId: "med-1", expiresAtMs: 1000 + 900000, refreshAfterMs: 30000,
      descriptor: { kind: "hls", url: "https://media.example.test/master.m3u8", expiresAtMs: 1000 + 900000 }
    }),
    decide: async (...args) => { calls.push(["decide", ...args]); return { status: "prepared" }; },
    endSession: async (payload) => { calls.push(["endSession", payload]); return { closed: true, guestGate: payload.reason === "guestExited" }; },
    advanceSession: async (payload) => {
      calls.push(["advance", payload]);
      return { status: "advancing", sessionId: "s-1", itemId: "itm-2", transferRef: "tr-2" };
    },
    revokeAccess: async (scope) => { calls.push(["revoke", scope]); return { revoked: scope, guestGate: true }; },
    waitState: async () => ({ changed: false, snapshot: { revision: 1, availability: "ready", current: null, guestGate: false } }),
    ...overrides
  };
  return client;
}

function makeReceiver(overrides = {}) {
  const storage = overrides.storage || createConnectStorage({ localStorage: createMemoryStorage() });
  const client = overrides.client || fakeClient();
  const media = overrides.media || fakeMedia();
  let clock = 1000 + 500000;
  const sleeps = [];
  const receiver = createConnectReceiver({
    client,
    storage,
    media,
    product: PRODUCT_FULL,
    autoPoll: false,
    now: () => clock,
    sleep: async (ms) => { sleeps.push(ms); },
    timers: {
      setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {}
    },
    ...overrides.receiverOptions
  });
  return { receiver, client, media, storage, sleeps, advance: (ms) => { clock += ms; }, setClock: (ms) => { clock = ms; }, getClock: () => clock };
}

test("Connect receiver source graph stays independent from the full app", async () => {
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
    inputs: { "js/connect/main.js": {}, "node_modules/@babel/runtime/helpers/x.js": {} }
  }, rootDir));
  assert.throws(() => assertConnectReceiverInputs({
    inputs: { "js/connect/main.js": {}, "js/app.js": {} }
  }, rootDir), /independent of the full app graph/);
  assert.throws(() => assertConnectReceiverInputs({
    inputs: { "js/core/player/playerRuntimeController.js": {} }
  }, rootDir), /independent of the full app graph/);
  // Built output, when present, ships both bundles and no full-bundle canary.
  try {
    const [modern, legacy] = await Promise.all([
      readFile(path.join(rootDir, "dist/connect/receiver.bundle.js"), "utf8"),
      readFile(path.join(rootDir, "dist/connect/receiver.bundle.legacy.js"), "utf8")
    ]);
    assert.ok(modern.length > 1000 && legacy.length > 1000);
    assert.doesNotMatch(modern, /js\/app\.js/);
    const legacyCheck = await readFile(path.join(rootDir, "dist/app.bundle.legacy.js"), "utf8");
    assert.ok(legacyCheck.length > 0);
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

test("XHR transport fallback sends headers and supports cancellation", async () => {
  FakeXhr.instances = [];
  const win = fakeWin();
  const transport = createConnectTransport(win);
  assert.equal(transport.kind, "xhr");
  const pending = transport.request({
    method: "POST", url: "https://api.example.test/api/connect/v1/inbox/wait",
    headers: { Authorization: "Bearer rcv_tok", "Content-Type": "application/json" }, body: "{\"v\":1}"
  });
  const xhr = FakeXhr.instances[0];
  assert.equal(xhr.method, "POST");
  assert.equal(xhr.url, "https://api.example.test/api/connect/v1/inbox/wait");
  assert.equal(xhr.headers.Authorization, "Bearer rcv_tok");
  assert.equal(xhr.body, "{\"v\":1}");
  xhr.respond(200, { v: 1, ok: true, result: { commands: [] } });
  const response = await pending;
  assert.equal(response.status, 200);
  assert.match(response.text, /commands/);

  const cancelled = transport.request({ method: "POST", url: "https://api.example.test/x", headers: {} });
  cancelled.abort();
  await assert.rejects(cancelled, /aborted/);

  const fetchWin = fakeWin({ fetch: async () => ({ status: 200, text: async () => "{}" }), AbortController: class { constructor() { this.signal = {}; } abort() {} } });
  assert.equal(createConnectTransport(fetchWin).kind, "fetch");
});

test("API client sends bearer tokens, stores session tokens and maps error envelopes", async () => {
  const storage = createConnectStorage({ localStorage: createMemoryStorage() });
  const requests = [];
  const transport = {
    request: async (request) => {
      requests.push(request);
      const body = JSON.parse(request.body);
      if (body.receiverId) {
        return { status: 200, text: JSON.stringify({ v: 1, ok: true, requestId: body.requestId, result: { commands: [], prompts: [], cursor: 0, stateRevision: 1 } }) };
      }
      return {
        status: 200,
        text: JSON.stringify({
          v: 1, ok: true, requestId: body.requestId,
          result: { receiverId: "rcv-1", generation: "gen-1", receiverToken: "rcv_secret", receiverTokenExpiresAtMs: 9999999999999, guestGate: false }
        })
      };
    }
  };
  const client = createConnectClient({ transport, baseUrl: "https://api.example.test/api/connect/v1", storage, product: "connect", platform: "webos" });
  const opened = await client.openReceiver();
  assert.equal(opened.receiverId, "rcv-1");
  assert.equal(requests[0].headers.Authorization, undefined);
  assert.match(requests[0].url, /\/receivers\/open$/);
  assert.equal(JSON.parse(requests[0].body).edition, "connect");
  assert.equal(client.getSession().receiverToken, "rcv_secret");

  await client.inboxWait({ cursor: 3, waitMs: 20000 });
  assert.equal(requests[1].headers.Authorization, "Bearer rcv_secret");
  assert.equal(JSON.parse(requests[1].body).cursor, 3);

  const failing = createConnectClient({
    transport: { request: async () => ({ status: 429, text: JSON.stringify({ v: 1, ok: false, requestId: "r", error: { code: "RATE_LIMITED", message: "Too many attempts.", retryable: true, retryAfterMs: 5000 } }) }) },
    baseUrl: "https://api.example.test/api/connect/v1", storage
  });
  await assert.rejects(() => failing.heartbeat({}), (error) => {
    assert.ok(error instanceof ConnectApiError);
    assert.equal(error.code, "RATE_LIMITED");
    assert.equal(error.retryable, true);
    assert.equal(error.retryAfterMs, 5000);
    return true;
  });
});

test("receiver opens a handed-off item, orders commands and acknowledges results", async () => {
  const storage = createConnectStorage({ localStorage: createMemoryStorage() });
  const { receiver, client, media } = makeReceiver({ storage });
  await receiver.start();
  assert.equal(receiver.getState().screen, "ready");
  const payload = {
    commands: [
      {
        seq: 1, commandId: "open-1", action: "openItem", args: {
          sessionId: "s-1", itemId: "itm-1", mode: "handoff", sourceMode: "phone",
          content: { kind: "movie", catalogId: "fixture:m", videoId: "fixture:m" }, transferRef: "tr-1"
        },
        expectedSessionId: "s-1", expectedItemId: "itm-1", expiresAtMs: 999999999
      }
    ],
    prompts: [], stateRevision: 2
  };
  await receiver.handleInboxPayload(payload);
  assert.equal(receiver.getState().session.sessionId, "s-1");
  assert.equal(receiver.getState().session.itemId, "itm-1");
  assert.ok(media.calls.some((call) => call[0] === "open" && call[1] === "itm-1"));
  const firstAck = client.calls.find((call) => call[0] === "ack");
  assert.equal(firstAck[1], 1);
  assert.equal(firstAck[2][0].status, "applied");

  // Duplicate commandId is acknowledged with the stored result and never re-run.
  await receiver.handleInboxPayload({ commands: [payload.commands[0]], prompts: [], stateRevision: 2 });
  assert.equal(media.calls.filter((call) => call[0] === "open").length, 1);

  // New command updates state and is acknowledged at seq 2.
  await receiver.handleInboxPayload({
    commands: [{
      seq: 2, commandId: "pause-1", action: "setPlaying", args: { playing: false },
      expectedSessionId: "s-1", expectedItemId: "itm-1", expiresAtMs: 999999999
    }],
    prompts: [], stateRevision: 3
  });
  assert.equal(receiver.getState().phase, "paused");
  assert.ok(media.calls.some((call) => call[0] === "setPlaying" && call[1] === false));
  const acks = client.calls.filter((call) => call[0] === "ack");
  assert.equal(acks[acks.length - 1][1], 2);
  assert.equal(acks[acks.length - 1][2][0].commandId, "pause-1");
});

test("local prompt gates block remote commands and only local decisions approve", async () => {
  const { receiver, client, media } = makeReceiver();
  await receiver.start();
  await receiver.handleInboxPayload({
    commands: [{
      seq: 1, commandId: "open-active", action: "openItem", args: {
        sessionId: "s-active", itemId: "itm-active", mode: "handoff",
        content: { kind: "movie", catalogId: "fixture:m", videoId: "fixture:m" }, transferRef: "tr-active"
      },
      expectedSessionId: "s-active", expectedItemId: "itm-active", expiresAtMs: 9_999_999_999_999
    }], prompts: [], stateRevision: 1
  });
  const mediaCallsBeforePrompt = media.calls.length;
  await receiver.handleInboxPayload({
    commands: [], prompts: [{
      promptId: "pnd-1:replacePlayback", pendingId: "pnd-1", purpose: "replacePlayback",
      promptNonce: "prn_secret", expiresAtMs: 9_999_999_999_999, occupancyRevision: 4,
      requester: { kind: "member", label: "Alice" }, title: "New Movie", hasCurrentPlayback: true
    }], stateRevision: 1
  });
  await receiver.handleInboxPayload({
    commands: [
      { seq: 2, commandId: "remote-select", action: "select", args: { screenRevision: 1 }, expiresAtMs: 9_999_999_999_999 },
      { seq: 3, commandId: "remote-pause", action: "setPlaying", args: { playing: false }, expectedSessionId: "s-active", expectedItemId: "itm-active", expiresAtMs: 9_999_999_999_999 }
    ],
    prompts: [{
      promptId: "pnd-1:replacePlayback", pendingId: "pnd-1", purpose: "replacePlayback",
      promptNonce: "prn_secret", expiresAtMs: 9_999_999_999_999, occupancyRevision: 4,
      requester: { kind: "member", label: "Alice" }, title: "New Movie", hasCurrentPlayback: true
    }], stateRevision: 2
  });
  assert.equal(client.calls.filter((call) => call[0] === "decide").length, 0);
  const ack = client.calls.filter((call) => call[0] === "ack").pop();
  assert.equal(ack[2][0].status, "rejected");
  assert.equal(ack[2][0].error.code, "NOT_ALLOWED");
  assert.equal(ack[2][1].status, "rejected");

  // Local input approves once with the prompt nonce.
  const result = await receiver.decidePrompt("pnd-1:replacePlayback", "approve");
  assert.equal(result.status, "applied");
  const decision = client.calls.find((call) => call[0] === "decide");
  assert.deepEqual(decision.slice(1), ["pnd-1", "replacePlayback", "approve", 4, "prn_secret"]);
  assert.equal(receiver.getState().prompts.length, 0);
  assert.equal(media.calls.length, mediaCallsBeforePrompt);
});

test("profileUnlock prompt approves only after local PIN verification", async () => {
  const client = fakeClient();
  const auth = {
    getAccessToken: async () => null,
    verifyProfilePin: async (profileId, pin) => ({ unlocked: profileId === 2 && pin === "2345", retryAfterSeconds: 0 })
  };
  const { receiver } = makeReceiver({ client, receiverOptions: { auth } });
  await receiver.start();
  const prompt = {
    promptId: "pnd-pin:profileUnlock", pendingId: "pnd-pin", purpose: "profileUnlock",
    promptNonce: "prn_pin", expiresAtMs: 9_999_999_999_999, occupancyRevision: 7,
    requester: { kind: "member", label: "Alice" }, profileId: 2
  };
  await receiver.handleInboxPayload({ commands: [], prompts: [prompt], stateRevision: 1 });
  assert.equal(receiver.getState().prompts.length, 1);

  const direct = await receiver.decidePrompt(prompt.promptId, "approve");
  assert.equal(direct.status, "rejected");
  assert.equal(direct.error.code, "NOT_ALLOWED");
  assert.equal(client.calls.filter((call) => call[0] === "decide").length, 0);

  const wrong = await receiver.approveProfileUnlock(prompt.promptId, "0000");
  assert.equal(wrong.status, "rejected");
  assert.equal(wrong.error.code, "NOT_ALLOWED");
  assert.equal(client.calls.filter((call) => call[0] === "decide").length, 0);
  assert.equal(receiver.getState().prompts.length, 1);

  const approved = await receiver.approveProfileUnlock(prompt.promptId, "2345");
  assert.equal(approved.status, "applied");
  const decision = client.calls.find((call) => call[0] === "decide");
  assert.deepEqual(decision.slice(1), ["pnd-pin", "profileUnlock", "approve", 7, "prn_pin"]);
  assert.equal(receiver.getState().prompts.length, 0);
});

test("guest gate persists neutral screen and blocks member playback until local profile selection", async () => {
  const localStorage = createMemoryStorage({ "nuvio.connect.guestGate.v1": "1" });
  const storage = createConnectStorage({ localStorage });
  const { receiver, client, media } = makeReceiver({ storage, client: fakeClient({ openReceiver: async () => ({ receiverId: "rcv-1", generation: "gen-1", guestGate: true, accountSignedIn: false }) }) });
  await receiver.start();
  assert.equal(receiver.getState().screen, "guest_gate");
  assert.equal(receiver.getState().guestGate, true);
  assert.equal(storage.getGuestGate(), true);
  await receiver.handleInboxPayload({
    commands: [{
      seq: 1, commandId: "member-play", action: "setPlaying", args: { playing: true },
      expectedSessionId: "s-old", expectedItemId: "i-old", expiresAtMs: 9_999_999_999_999
    }],
    prompts: [], stateRevision: 1
  });
  assert.equal(media.calls.length, 0);
  const gateAck = client.calls.filter((call) => call[0] === "ack").pop();
  assert.equal(gateAck[2][0].status, "rejected");

  // No network path can clear the gate.
  assert.equal(receiver.getState().guestGate, true);
  const cleared = await receiver.completeLocalProfileSelection(2);
  assert.equal(cleared.status, "applied");
  const end = client.calls.find((call) => call[0] === "endSession");
  assert.equal(end[1].reason, "profileSelected");
  assert.equal(receiver.getState().guestGate, false);
  assert.equal(receiver.getState().screen, "ready");
  assert.equal(storage.getGuestGate(), false);
});

test("guest handoff opens at the guest gate while member playback stays blocked", async () => {
  const localStorage = createMemoryStorage({ "nuvio.connect.guestGate.v1": "1" });
  const storage = createConnectStorage({ localStorage });
  const { receiver, client, media } = makeReceiver({
    storage,
    client: fakeClient({ openReceiver: async () => ({ receiverId: "rcv-1", generation: "gen-1", guestGate: true, accountSignedIn: false }) })
  });
  await receiver.start();
  assert.equal(receiver.getState().screen, "guest_gate");

  const openCommand = (seq, ownerKind) => ({
    commands: [{
      seq, commandId: `open-${ownerKind}`, action: "openItem", args: {
        sessionId: `s-${ownerKind}`, itemId: `itm-${ownerKind}`, mode: "handoff", sourceMode: "phone", ownerKind,
        ...(ownerKind === "member" ? { profileId: 1 } : { transferRef: "tr-guest" }),
        content: { kind: "live", catalogId: "fixture:live", videoId: "fixture:live" }, positionMs: 0
      },
      expectedSessionId: `s-${ownerKind}`, expectedItemId: `itm-${ownerKind}`, expiresAtMs: 9_999_999_999_999
    }], prompts: [], stateRevision: seq + 1
  });

  // A member openItem is still refused while the TV shows the guest gate.
  await receiver.handleInboxPayload(openCommand(1, "member"));
  let ack = client.calls.filter((call) => call[0] === "ack").pop();
  assert.equal(ack[2][0].status, "rejected");
  assert.equal(ack[2][0].error.code, "NOT_ALLOWED");
  assert.equal(media.calls.some((call) => call[0] === "open"), false);
  assert.equal(receiver.getState().guestOwned, false);

  // The paired guest's first handoff must open the player and own the session.
  await receiver.handleInboxPayload(openCommand(2, "guest"));
  ack = client.calls.filter((call) => call[0] === "ack").pop();
  assert.equal(ack[2][0].status, "applied");
  assert.equal(receiver.getState().guestOwned, true);
  assert.equal(receiver.getState().screen, "player");
  assert.equal(receiver.getState().session.itemId, "itm-guest");
  assert.equal(media.calls.some((call) => call[0] === "open" && call[1] === "itm-guest"), true);
});

test("handoff profile is staged until first frame and failed opens close the server session", async () => {
  const storage = createConnectStorage({ localStorage: createMemoryStorage() });
  storage.saveAccountProfiles([{ profileId: 1, name: "Main", pinEnabled: false }, { profileId: 2, name: "Phone", pinEnabled: false }]);
  storage.saveActiveProfile({ profileId: 1, name: "Main", userId: "user-1" });
  const { receiver, client, media } = makeReceiver({ storage });
  await receiver.start();
  await receiver.handleInboxPayload({
    commands: [{
      seq: 1, commandId: "open-stage", action: "openItem", args: {
        sessionId: "s-stage", itemId: "itm-stage", mode: "handoff", sourceMode: "phone", ownerKind: "member", profileId: 2,
        content: { kind: "movie", catalogId: "fixture:m", videoId: "fixture:m" }, transferRef: "tr-stage"
      },
      expectedSessionId: "s-stage", expectedItemId: "itm-stage", expiresAtMs: 9_999_999_999_999
    }], prompts: [], stateRevision: 1
  });
  assert.equal(media.calls.filter((call) => call[0] === "open").length, 1);
  // The phone profile is not committed on open; the previous TV profile stays.
  assert.equal(storage.getActiveProfile().profileId, 1);
  assert.equal(receiver.getState().session.tvProfileCommitted, false);
  receiver._internal.handleMediaEvent({ type: "firstFrame", sessionId: "s-stage", itemId: "itm-stage" });
  assert.equal(storage.getActiveProfile().profileId, 2);
  assert.equal(receiver.getState().session.tvProfileCommitted, true);

  for (const failure of ["redeem", "local"]) {
    const failStorage = createConnectStorage({ localStorage: createMemoryStorage() });
    failStorage.saveActiveProfile({ profileId: 1, name: "Main", userId: "user-1" });
    const failClient = fakeClient(failure === "redeem" ? {
      redeemMedia: async () => { throw Object.assign(new Error("expired"), { code: "EXPIRED" }); }
    } : {});
    const failMedia = fakeMedia();
    const { receiver: failReceiver } = makeReceiver({ storage: failStorage, client: failClient, media: failMedia });
    await failReceiver.start();
    const sessionId = failure === "redeem" ? "s-fail" : "s-local";
    const itemId = failure === "redeem" ? "itm-fail" : "itm-local";
    await failReceiver.handleInboxPayload({
      commands: [{
        seq: 1, commandId: `open-${failure}`, action: "openItem", args: {
          sessionId, itemId, mode: failure === "redeem" ? "handoff" : "local", sourceMode: "phone", ownerKind: "member", profileId: 2,
          positionMs: failure === "redeem" ? 5000 : 0,
          content: { kind: "movie", catalogId: "fixture:missing", videoId: "fixture:missing" },
          ...(failure === "redeem" ? { transferRef: "tr-fail" } : {})
        },
        expectedSessionId: sessionId, expectedItemId: itemId, expiresAtMs: 9_999_999_999_999
      }], prompts: [], stateRevision: 1
    });
    const ack = failClient.calls.filter((call) => call[0] === "ack").pop();
    assert.equal(ack[2][0].status, "failed");
    const end = failClient.calls.find((call) => call[0] === "endSession");
    assert.ok(end, "failed open must end the committed session");
    assert.equal(end[1].sessionId, sessionId);
    assert.equal(end[1].itemId, itemId);
    assert.equal(end[1].reason, "error");
    assert.equal(end[1].final.positionMs, failure === "redeem" ? 5000 : 0);
    assert.equal(failStorage.getActiveProfile().profileId, 1);
  }
});

test("receiver emits progress only after first frame, stops with final state and ends guest sessions", async () => {
  const storage = createConnectStorage({ localStorage: createMemoryStorage() });
  const { receiver, client, media, advance } = makeReceiver({ storage });
  await receiver.start();
  await receiver.handleInboxPayload({
    commands: [{
      seq: 1, commandId: "open-1", action: "openItem", args: {
        sessionId: "s-1", itemId: "itm-1", mode: "handoff", content: { kind: "movie", catalogId: "fixture:m", videoId: "fixture:m" },
        transferRef: "tr-1"
      },
      expectedSessionId: "s-1", expectedItemId: "itm-1", expiresAtMs: 9_999_999_999_999
    }], prompts: [], stateRevision: 1
  });
  const active = media.snapshot();
  receiver._internal.handleMediaEvent({ type: "buffering", sessionId: "s-1", itemId: "itm-1" });
  assert.equal(client.calls.filter((call) => call[0] === "event").length, 0);
  receiver._internal.handleMediaEvent({ type: "firstFrame", sessionId: "s-1", itemId: "itm-1" });
  await Promise.resolve();
  await Promise.resolve();
  let events = client.calls.filter((call) => call[0] === "event");
  assert.equal(events.length, 1);
  assert.equal(events[0][1].event, "firstFrame");
  assert.equal(events[0][1].eventSeq, 1);
  assert.equal(events[0][1].state, "playing");
  receiver._internal.handleMediaEvent({ type: "tick", sessionId: "s-1", itemId: "itm-1" });
  await Promise.resolve();
  await Promise.resolve();
  events = client.calls.filter((call) => call[0] === "event");
  assert.equal(events.length, 1);

  const stopped = await receiver.stopPlayback();
  assert.equal(stopped.status, "applied");
  const end = client.calls.find((call) => call[0] === "endSession");
  assert.equal(end[1].reason, "stopped");
  assert.equal(end[1].final.positionMs, active.positionMs);
  assert.equal(receiver.getState().session, null);
  assert.equal(receiver.getState().screen, "ready");
  assert.equal(media.calls.some((call) => call[0] === "stop" && call[1] === "s-1"), true);

  // Guest session end: server revocation returns guestGate and clears session.
  await receiver.handleInboxPayload({
    commands: [{
      seq: 1, commandId: "open-guest", action: "openItem", args: {
        sessionId: "s-guest", itemId: "itm-g", mode: "handoff", content: { kind: "movie", catalogId: "fixture:g", videoId: "fixture:g" },
        transferRef: "tr-g"
      },
      expectedSessionId: "s-guest", expectedItemId: "itm-g", expiresAtMs: 9_999_999_999_999
    }], prompts: [], stateRevision: 2
  });
  const ended = await receiver.endGuestSession();
  assert.equal(ended.status, "applied");
  assert.equal(receiver.getState().guestGate, true);
  assert.equal(receiver.getState().screen, "guest_gate");
  assert.equal(receiver.getState().session, null);
  assert.equal(storage.getGuestGate(), true);
  assert.ok(client.calls.some((call) => call[0] === "revoke" && call[1] === "guest"));
  advance(1000);
});

test("pairing issues grouped code, refreshes and cancels without logging secrets", async () => {
  const { receiver, client } = makeReceiver();
  await receiver.start();
  const pairing = await receiver.startPairing();
  assert.equal(pairing.code, "04829137");
  assert.deepEqual(pairing.codeGroups, ["0482", "9137"]);
  assert.equal(receiver.getState().screen, "pairing");
  await receiver.refreshPairing();
  assert.equal(client.calls.filter((call) => call[0] === "issueChallenge").length, 2);
  await receiver.cancelPairing();
  assert.equal(receiver.getState().pairing, null);
  assert.equal(receiver.getState().screen, "ready");
  assert.ok(client.calls.some((call) => call[0] === "cancelChallenge"));
});

test("retry after an offline start leaves the offline screen and reconnects", async () => {
  const client = fakeClient();
  const realOpen = client.openReceiver;
  let attempts = 0;
  client.openReceiver = async (...args) => {
    attempts += 1;
    if (attempts <= 2) throw Object.assign(new Error("offline"), { code: "UNAVAILABLE" });
    client.calls.push(["open"]);
    client.setSession({ receiverId: "rcv-1", generation: "gen-2", receiverToken: "rcv_tok", accountSignedIn: true });
    return { receiverId: "rcv-1", generation: "gen-2", guestGate: false, requestId: "open-1" };
  };
  const { receiver } = makeReceiver({ client });
  await receiver.start();
  assert.equal(receiver.getState().screen, "offline");
  assert.equal(receiver.getState().connection, "offline");
  assert.equal(receiver.getState().phase, "offline");

  // pageshow after the failed start must not resume with the old stored
  // session. With the network still down the TV stays on the offline screen.
  client.setSession({ receiverId: "rcv-old", generation: "gen-old", receiverToken: "rcv_old", accountSignedIn: true });
  await receiver.resume();
  assert.equal(attempts, 2);
  assert.equal(receiver.getState().screen, "offline");
  assert.equal(receiver.getState().connection, "offline");

  // Try again after the network returns opens a fresh receiver and leaves offline.
  await receiver.retryStart();
  assert.equal(attempts, 3);
  assert.equal(receiver.getState().connection, "online");
  assert.equal(receiver.getState().screen, "ready");
  assert.equal(receiver.getState().phase, "ready");
  assert.equal(receiver.getState().error, null);
  assert.equal(receiver.getState().generation, "gen-2");
});

test("auth loss during polling reopens the receiver and clears stale playback", async () => {
  const client = fakeClient();
  let waits = 0;
  client.inboxWait = async () => {
    waits += 1;
    if (waits === 1) throw new ConnectApiError("AUTH_REQUIRED", "expired", { status: 401 });
    return { commands: [], prompts: [], cursor: 0, stateRevision: 0 };
  };
  const { receiver, media } = makeReceiver({ client });
  await receiver.start();
  const result = await receiver.pollOnce();
  assert.equal(result.ok, true);
  assert.equal(result.recovered, true);
  assert.equal(client.calls.filter((call) => call[0] === "open").length, 2);
  assert.equal(receiver.getState().connection, "online");
  assert.equal(receiver.getState().screen, "ready");
  assert.equal(receiver.getState().notice.message, "Reconnected to the TV service.");
  assert.equal(media.calls.filter((call) => call[0] === "release").length, 1);
});

test("ending guest access keeps an active member session on screen and on the service", async () => {
  const client = fakeClient({
    revokeAccess: async (scope) => {
      client.calls.push(["revoke", scope]);
      return { revoked: "guest", guestGate: false };
    }
  });
  const { receiver, media } = makeReceiver({ client });
  await receiver.start();
  await receiver.handleInboxPayload({
    commands: [{
      seq: 1, commandId: "open-member", action: "openItem", args: {
        sessionId: "s-member", itemId: "itm-member", mode: "handoff", sourceMode: "phone", ownerKind: "member",
        content: { kind: "movie", catalogId: "fixture:m", videoId: "fixture:m" }, transferRef: "tr-member"
      },
      expectedSessionId: "s-member", expectedItemId: "itm-member", expiresAtMs: 9_999_999_999_999
    }], prompts: [], stateRevision: 1
  });
  receiver._internal.handleMediaEvent({ type: "firstFrame", sessionId: "s-member", itemId: "itm-member" });
  await Promise.resolve();
  await Promise.resolve();
  const releasesBefore = media.calls.filter((call) => call[0] === "release").length;
  const ended = await receiver.endGuestSession();
  assert.equal(ended.status, "applied");
  const state = receiver.getState();
  assert.equal(state.session.sessionId, "s-member");
  assert.equal(state.screen, "player");
  assert.equal(state.guestGate, false);
  assert.equal(state.phase, "playing");
  assert.equal(state.notice.message, "Guest access ended. Playback continues.");
  assert.equal(media.calls.filter((call) => call[0] === "release").length, releasesBefore);
  assert.equal(media.calls.some((call) => call[0] === "stop"), false);
  assert.equal(client.calls.some((call) => call[0] === "endSession"), false);
  assert.ok(media.snapshot() && media.snapshot().itemId === "itm-member");
});

test("removing the TV clears local account access so the next open is guest only", async () => {
  const storage = createConnectStorage({ localStorage: createMemoryStorage() });
  storage.saveAccountSession({ accessToken: "acct-token", refreshToken: "refresh", expiresAtMs: 9_999_999_999_999, userId: "user-1", label: "alice@example.test" });
  storage.saveAccountProfiles([{ profileId: 1, name: "Main", pinEnabled: false }]);
  storage.saveActiveProfile({ profileId: 1, name: "Main", userId: "user-1" });
  storage.saveSession({ receiverId: "rcv-1", generation: "gen-1", receiverToken: "rcv_tok" });
  let signedOut = 0;
  const auth = {
    signOut: async () => {
      signedOut += 1;
      storage.clearAccountSession();
      storage.clearActiveProfile();
      storage.clearAccountToken();
      return { signedOut: true };
    }
  };
  const client = fakeClient({
    revokeAccess: async (scope) => {
      client.calls.push(["revoke", scope]);
      return { revoked: "receiver", removed: true, guestGate: true };
    }
  });
  const { receiver } = makeReceiver({ storage, client, receiverOptions: { auth } });
  await receiver.start();
  assert.equal(receiver.getState().accountSignedIn, true);
  const removed = await receiver.removeDevice();
  assert.equal(removed.status, "applied");
  assert.deepEqual(client.calls.find((call) => call[0] === "revoke"), ["revoke", "receiver"]);
  assert.equal(signedOut, 1);
  const state = receiver.getState();
  assert.equal(state.screen, "removed");
  assert.equal(state.accountSignedIn, false);
  assert.equal(state.session, null);
  assert.equal(storage.getSession(), null);
  assert.equal(storage.getAccountSession(), null);
  assert.equal(storage.getAccountToken(), null);
  assert.equal(storage.getActiveProfile(), null);
});

test("poll failures back off and recover without reloading media", async () => {
  let fail = true;
  const client = fakeClient({
    inboxWait: async () => {
      if (fail) {
        const error = new ConnectApiError("UNAVAILABLE", "offline", { retryable: true, retryAfterMs: 0 });
        fail = false;
        throw error;
      }
      return { commands: [], prompts: [], cursor: 0, stateRevision: 0 };
    }
  });
  const { receiver, sleeps, media } = makeReceiver({ client });
  await receiver.start();
  media.calls.length = 0;
  const failed = await receiver.pollOnce();
  assert.equal(failed.ok, false);
  assert.equal(sleeps.length, 1);
  assert.ok(sleeps[0] >= 800 && sleeps[0] <= 1200, `delay ${sleeps[0]}`);
  const recovered = await receiver.pollOnce();
  assert.equal(recovered.ok, true);
  assert.equal(media.calls.filter((call) => call[0] === "open").length, 0);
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

test("up next requires a local TV choice for guest host-source items", async () => {
  const makeOpenCommand = (args) => ({
    commands: [{
      seq: 1, commandId: "open-next", action: "openItem", args: {
        sessionId: "s-1", itemId: "itm-1", mode: "handoff", sourceMode: "host", ownerKind: "guest",
        content: { kind: "episode", catalogId: "fixture:s", videoId: "fixture:s:1:1", season: 1, episode: 1 },
        transferRef: "tr-1", positionMs: 0,
        ...args
      },
      expectedSessionId: "s-1", expectedItemId: "itm-1", expiresAtMs: 9_999_999_999_999
    }], prompts: [], stateRevision: 1
  });
  const next = {
    ref: "next-ref-2",
    content: { kind: "episode", catalogId: "fixture:s", videoId: "fixture:s:1:2", season: 1, episode: 2 },
    preview: { title: "Episode 2" }
  };
  const { receiver, client, media } = makeReceiver({ receiverOptions: { autoAdvanceNext: true } });
  await receiver.start();
  await receiver.handleInboxPayload(makeOpenCommand({ next }));
  receiver._internal.handleMediaEvent({ type: "firstFrame", sessionId: "s-1", itemId: "itm-1" });
  await Promise.resolve();
  await Promise.resolve();
  const active = media.snapshot();
  media._setActive({ ...active, positionMs: 2_640_000, durationMs: 2_700_000, state: "playing" });
  receiver._internal.handleMediaEvent({ type: "tick", sessionId: "s-1", itemId: "itm-1" });
  const offer = receiver.getState().upNext;
  assert.ok(offer);
  assert.equal(offer.nextRef, "next-ref-2");
  assert.equal(offer.requiresConfirmation, true);
  assert.equal(offer.autoAdvance, false);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(client.calls.some((call) => call[0] === "event" && call[1].event === "nextOffered"), true);

  // An automatic path cannot advance a guest/host-source item without local input.
  const denied = await receiver.playNext({ localInput: false });
  assert.equal(denied.status, "rejected");
  assert.equal(denied.error.code, "LOCAL_DECISION_REQUIRED");
  assert.equal(client.calls.some((call) => call[0] === "advance"), false);

  const advanced = await receiver.playNext();
  assert.equal(advanced.status, "applied");
  const advance = client.calls.find((call) => call[0] === "advance");
  assert.ok(advance);
  assert.equal(advance[1].localConsent, true);
  assert.equal(advance[1].nextRef, "next-ref-2");
  assert.deepEqual(advance[1].successor.content, next.content);
  assert.equal(receiver.getState().session.itemId, "itm-2");
  assert.ok(media.calls.some((call) => call[0] === "open" && call[1] === "itm-2"));
});

for (const ownerKind of ["member", "guest"]) test(`${ownerKind} personal-source credits offer requires fresh phone confirmation`, async () => {
  const { receiver, client, media } = makeReceiver({ receiverOptions: { autoAdvanceNext: true } });
  await receiver.start();
  await receiver.handleInboxPayload({ commands: [{ seq: 1, commandId: "member-next", action: "openItem", args: {
    sessionId: "s-1", itemId: "itm-1", mode: "handoff", ownerKind, sourceMode: "phone",
    content: { kind: "episode", catalogId: "series", videoId: "one", season: 1, episode: 1 }, transferRef: "tr-1",
    next: { ref: "next", content: { kind: "episode", catalogId: "series", videoId: "two", season: 1, episode: 2 } }
  }, expectedSessionId: "s-1", expectedItemId: "itm-1", expiresAtMs: 9_999_999_999_999 }], prompts: [], stateRevision: 1 });
  receiver._internal.handleMediaEvent({ type: "firstFrame", sessionId: "s-1", itemId: "itm-1" });
  await Promise.resolve();
  media._setActive({ ...media.snapshot(), positionMs: 2640000, durationMs: 2700000, state: "playing" });
  receiver._internal.handleMediaEvent({ type: "tick", sessionId: "s-1", itemId: "itm-1" });
  assert.equal(receiver.getState().upNext.autoAdvance, false);
  assert.equal(receiver.getState().upNext.requiresConfirmation, false);
  assert.equal(receiver.getState().upNext.deadlineMs, 0);
  assert.equal((await receiver.playNext({ localInput: false })).status, "rejected");
  assert.equal(client.calls.some(([operation]) => operation === "advance"), false);
  assert.equal(receiver.getState().session.itemId, "itm-1");
});

test("cancelNext and unsupported rate or quality controls report honest results", async () => {
  const { receiver, client, media } = makeReceiver();
  await receiver.start();
  await receiver.handleInboxPayload({
    commands: [{
      seq: 1, commandId: "open-cancel", action: "openItem", args: {
        sessionId: "s-c", itemId: "itm-c", mode: "handoff", sourceMode: "phone", ownerKind: "member",
        content: { kind: "episode", catalogId: "fixture:s", videoId: "fixture:s:1:1", season: 1, episode: 1 },
        transferRef: "tr-c",
        next: { ref: "n-2", content: { kind: "episode", catalogId: "fixture:s", videoId: "fixture:s:1:2", season: 1, episode: 2 } }
      },
      expectedSessionId: "s-c", expectedItemId: "itm-c", expiresAtMs: 9_999_999_999_999
    }], prompts: [], stateRevision: 1
  });
  receiver._internal.handleMediaEvent({ type: "firstFrame", sessionId: "s-c", itemId: "itm-c" });
  await Promise.resolve();
  await Promise.resolve();
  await receiver.handleInboxPayload({
    commands: [{ seq: 2, commandId: "cancel-next", action: "cancelNext", args: {}, expectedSessionId: "s-c", expectedItemId: "itm-c", expiresAtMs: 9_999_999_999_999 }],
    prompts: [], stateRevision: 2
  });
  const ack = client.calls.filter((call) => call[0] === "ack").pop();
  assert.equal(ack[2][0].status, "applied");
  assert.equal(receiver.getState().session.next, null);
  await Promise.resolve();
  await Promise.resolve();
  const dismissed = client.calls.find((call) => call[0] === "event" && call[1].event === "nextDismissed");
  assert.ok(dismissed);
  assert.equal(dismissed[1].appliedCommandId, "cancel-next");

  const rate = await receiver._internal.dispatchCommand({ commandId: "c-rate", action: "setRate", args: { rate: 1.5 } });
  assert.equal(rate.status, "skipped");
  const quality = await receiver._internal.dispatchCommand({ commandId: "c-quality", action: "setQuality", args: { quality: "auto" } });
  assert.equal(quality.status, "skipped");
  const info = await receiver._internal.dispatchCommand({ commandId: "c-info", action: "dismissInfo", args: {} });
  assert.equal(info.status, "applied");
  assert.equal(media.calls.length > 0, true);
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

test("full-app profile selection and return-to-connect hooks exist without entering Connect-only", async () => {
  const fullBoot = await readFile(path.join(rootDir, "js/connect/full-boot.js"), "utf8");
  assert.match(fullBoot, /Return to Connect/);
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
    "connect/receiver.bundle.js", "connect/receiver.bundle.legacy.js", "connect/full-boot.js",
    "css/connect.css", "css/bundle.css", "app.bundle.js", "app.bundle.legacy.js", "core-js.bundle.js", "index.html"
  ];
  assert.doesNotThrow(() => assertConnectOnlyPackage(playerFiles));
  assert.throws(() => assertConnectOnlyPackage(playerFiles.filter((file) => file !== "connect/full-boot.js")), /full-boot/);
  assert.throws(() => assertConnectOnlyPackage(playerFiles.filter((file) => file !== "app.bundle.js")), /app\.bundle\.js/);
  assert.throws(() => assertConnectOnlyPackage([...playerFiles, "app.bundle.js.map"]), /source map/);

  assert.equal(webOsAppIdentity(PRODUCT_CONNECT).appId, "cc.nolanslab.roostertv.connect");
  assert.equal(webOsAppIdentity(PRODUCT_CONNECT).title, "Rooster TV Connect");
  assert.deepEqual(webOsAppIdentity(PRODUCT_CONNECT).services, []);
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

test("generated entry pages cold-launch Connect and defer full app code", () => {
  const connectWebOs = buildWebOsConnectIndexHtml({ product: PRODUCT_CONNECT, appTitle: "Rooster TV Connect" });
  assert.match(connectWebOs, /__NUVIO_CONNECT_PRODUCT__ = "connect"/);
  assert.match(connectWebOs, /resolveConnectBundle\(\)/);
  assert.match(connectWebOs, /css\/connect\.css/);
  assert.match(connectWebOs, /id="app-opening"/);
  assert.match(connectWebOs, /assets\/brand\/rooster-tv-opening\.mp4/);
  assert.match(connectWebOs, /window\.NuvioOpening = \{/);
  assert.doesNotMatch(connectWebOs, /full-boot|app\.bundle|bundle\.css|resolveAppBundle|writeAppBundleScript|webOSTV/);

  const fullWebOs = buildWebOsConnectIndexHtml({ product: PRODUCT_FULL, appTitle: "Rooster TV", webOsScriptPath: "assets/libs/webOSTV.js", pluginServiceId: "cc.nolanslab.roostertv.webos.plugin.service" });
  assert.match(fullWebOs, /__NUVIO_CONNECT_PRODUCT__ = "full"/);
  assert.match(fullWebOs, /resolveConnectBundle\(\)/);
  assert.match(fullWebOs, /connect\/full-boot\.js/);
  assert.match(fullWebOs, /mode=full/);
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
  assert.match(connectMain, /resolveConnectBundle\(\)/);
  assert.doesNotMatch(connectMain, /full-boot|app\.bundle|startFullNuvioApp|__NUVIO_TIZEN_ENGINEFS_SERVICE_ENABLED__ = true/);

  const fullIndex = buildTizenConnectIndexHtml({ product: PRODUCT_FULL, appTitle: "Rooster TV", includeEngineFsService: true, includePluginService: true, selfUpdate: true });
  assert.match(fullIndex, /wrt:service/);
  assert.match(fullIndex, /update-loader\.js/);
  assert.match(fullIndex, /css\/connect\.css/);
  assert.doesNotMatch(fullIndex, /id="app-opening"/);
  const fullMain = buildTizenConnectMainJs({ product: PRODUCT_FULL, packageId: "NuvioTV001", includeEngineFsService: true, includePluginService: true });
  assert.match(fullMain, /__NUVIO_TIZEN_ENGINEFS_SERVICE_ENABLED__ = true/);
  assert.match(fullMain, /connect\/full-boot\.js/);
  assert.match(fullMain, /mode=full/);
  assert.match(fullMain, /resolveConnectBundle\(\)/);
});

test("dist index keeps Connect entry first and the legacy full loader path", async () => {
  let index;
  try {
    index = await readFile(path.join(rootDir, "dist", "index.html"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  assert.match(index, /css\/connect\.css/);
  assert.match(index, /resolveConnectBundle\(\)/);
  assert.match(index, /connect\/full-boot\.js/);
  assert.match(index, /writeCoreJsScript\(/);
  assert.match(index, /writeAppBundleScript\(/);
  assert.doesNotMatch(index, /<link rel="stylesheet" href="css\/bundle\.css"/);
  assert.doesNotMatch(index, /<script[^>]+src="app\.bundle/);
});

test("member local playback events bind the active TV profile and guests never send one", async () => {
  const storage = createConnectStorage({ localStorage: createMemoryStorage() });
  storage.saveActiveProfile({ profileId: 3, name: "Kids", userId: "user-1" });
  const exactMappings = {
    "movie:fixture:local:fixture:local": {
      descriptor: { kind: "hls", url: "https://media.example.test/local.m3u8", expiresAtMs: 9_999_999_999_999 }
    },
    "movie:fixture:guest:fixture:guest": {
      descriptor: { kind: "hls", url: "https://media.example.test/guest.m3u8", expiresAtMs: 9_999_999_999_999 }
    }
  };
  const { receiver, client } = makeReceiver({ storage, receiverOptions: { exactMappings } });
  await receiver.start();
  await receiver.handleInboxPayload({
    commands: [{
      seq: 1, commandId: "open-local", action: "openItem", args: {
        sessionId: "s-local", itemId: "itm-local", mode: "local", sourceMode: "tv", ownerKind: "member",
        content: { kind: "movie", catalogId: "fixture:local", videoId: "fixture:local" }, positionMs: 0
      },
      expectedSessionId: "s-local", expectedItemId: "itm-local", expiresAtMs: 9_999_999_999_999
    }], prompts: [], stateRevision: 1
  });
  receiver._internal.handleMediaEvent({ type: "firstFrame", sessionId: "s-local", itemId: "itm-local" });
  await Promise.resolve();
  await Promise.resolve();
  let events = client.calls.filter((call) => call[0] === "event");
  assert.equal(events.length, 1);
  assert.equal(events[0][1].event, "firstFrame");
  assert.equal(events[0][1].profileId, 3);
  await receiver.stopPlayback();
  events = client.calls.filter((call) => call[0] === "event");
  assert.ok(events.length >= 1 && events.every((call) => call[1].profileId === 3));

  const memberEventCount = events.length;
  await receiver.handleInboxPayload({
    commands: [{
      seq: 2, commandId: "open-guest-local", action: "openItem", args: {
        sessionId: "s-guest-local", itemId: "itm-guest-local", mode: "local", sourceMode: "host", ownerKind: "guest",
        content: { kind: "movie", catalogId: "fixture:guest", videoId: "fixture:guest" }, positionMs: 0
      },
      expectedSessionId: "s-guest-local", expectedItemId: "itm-guest-local", expiresAtMs: 9_999_999_999_999
    }], prompts: [], stateRevision: 2
  });
  receiver._internal.handleMediaEvent({ type: "firstFrame", sessionId: "s-guest-local", itemId: "itm-guest-local" });
  await Promise.resolve();
  await Promise.resolve();
  const allEvents = client.calls.filter((call) => call[0] === "event");
  assert.ok(allEvents.length > memberEventCount);
  for (const call of allEvents.slice(memberEventCount)) {
    assert.equal(Object.prototype.hasOwnProperty.call(call[1], "profileId"), false);
  }

  // The API client forwards profileId only when the receiver supplied it.
  const requests = [];
  const transport = {
    request: async (request) => {
      const parsed = JSON.parse(request.body);
      requests.push(parsed);
      return {
        status: 200,
        text: JSON.stringify({
          v: 1, ok: true, requestId: parsed.requestId,
          result: parsed.sessionId
            ? { accepted: true }
            : { receiverId: "rcv-1", generation: "gen-1", receiverToken: "rcv_tok", guestGate: false }
        })
      };
    }
  };
  const direct = createConnectClient({ transport, baseUrl: "https://api.example.test/api/connect/v1", storage: createConnectStorage({ localStorage: createMemoryStorage() }) });
  await direct.openReceiver();
  await direct.sendEvent({ sessionId: "s-1", itemId: "itm-1", eventSeq: 1, state: "playing", event: "firstFrame", observedAtMs: 10, positionMs: 0, profileId: 3 });
  assert.equal(requests[requests.length - 1].profileId, 3);
  await direct.sendEvent({ sessionId: "s-1", itemId: "itm-1", eventSeq: 2, state: "playing", event: "playing", observedAtMs: 20, positionMs: 10 });
  assert.equal(Object.prototype.hasOwnProperty.call(requests[requests.length - 1], "profileId"), false);
});
