import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createConnectUI } from "../js/connect/ui.js";
import { bootConnect } from "../js/connect/main.js";
import { buildTizenConnectMainJs, PRODUCT_CONNECT } from "./connectProducts.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

class FakeElement {
  constructor(tagName, document) {
    this.tagName = String(tagName).toUpperCase();
    this.ownerDocument = document;
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.listeners = {};
    this.style = {};
    this._text = "";
    this._innerHTML = "";
    this.classList = makeClassList(this);
  }

  get textContent() {
    return this._text + this.children.map((child) => child.textContent).join(" ");
  }

  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }

  get firstChild() { return this.children[0] || null; }

  get className() { return this.attributes.class || ""; }
  set className(value) { this.attributes.class = String(value); }

  get id() { return this.attributes.id || ""; }
  set id(value) { this.attributes.id = String(value); }

  get innerHTML() { return this._innerHTML; }
  set innerHTML(value) { this._innerHTML = String(value); this.children = []; }

  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index !== -1) this.children.splice(index, 1);
    child.parentNode = null;
    return child;
  }

  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }

  addEventListener(type, listener) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(listener);
  }

  removeEventListener(type, listener) {
    this.listeners[type] = (this.listeners[type] || []).filter((entry) => entry !== listener);
  }

  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null; }

  click() {
    for (const listener of [...(this.listeners.click || [])]) {
      listener({ preventDefault() {}, stopPropagation() {} });
    }
  }

  walk(callback) {
    callback(this);
    for (const child of this.children) child.walk(callback);
  }

  querySelectorAll(selector) {
    const match = /^\[([a-zA-Z-]+)="([^"]+)"\]$/.exec(selector);
    const out = [];
    this.walk((node) => {
      if (node !== this && match && node.attributes[match[1]] === match[2]) out.push(node);
    });
    return out;
  }

  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function makeClassList(element) {
  const read = () => new Set(String(element.attributes.class || "").split(/\s+/).filter(Boolean));
  const write = (set) => { element.attributes.class = [...set].join(" "); };
  return {
    add(...names) { const set = read(); names.forEach((name) => set.add(name)); write(set); },
    remove(...names) { const set = read(); names.forEach((name) => set.delete(name)); write(set); },
    contains(name) { return read().has(name); }
  };
}

function makeDoc() {
  return {
    activeElement: null,
    listeners: {},
    head: null,
    body: null,
    documentElement: null,
    createElement(tagName) { return new FakeElement(tagName, this); },
    addEventListener(type, listener) {
      if (!this.listeners[type]) this.listeners[type] = [];
      this.listeners[type].push(listener);
    },
    removeEventListener(type, listener) {
      this.listeners[type] = (this.listeners[type] || []).filter((entry) => entry !== listener);
    },
    getElementById() { return null; }
  };
}

function playerState(overrides = {}) {
  return {
    screen: "player",
    phase: "playing",
    connection: "online",
    product: "connect",
    fullAvailable: false,
    tvName: "Rooster TV",
    accountSignedIn: true,
    guestGate: false,
    pairing: null,
    prompts: [],
    notice: null,
    error: null,
    session: {
      sessionId: "s-1",
      itemId: "itm-1",
      content: { kind: "movie", title: "Movie" },
      preview: { title: "Movie" }
    },
    media: {
      positionMs: 1000,
      durationMs: 60000,
      seekable: true,
      info: { videoWidth: 1920, videoHeight: 1080 }
    },
    infoVisible: false,
    info: null,
    upNext: null,
    tracks: { audio: [], subtitles: [], revision: 0, audioTrackId: null, subtitleTrackId: null },
    account: {
      signedIn: true, label: "alice@example.test", profiles: [], activeProfileId: 1,
      signIn: null, busy: false, profilesLoading: false, error: null
    },
    remoteSnapshot: null,
    pendingCount: 0,
    guestOwned: false,
    ...overrides
  };
}

const SIGN_PROMPT = {
  promptId: "pnd-1:replacePlayback",
  pendingId: "pnd-1",
  purpose: "replacePlayback",
  promptNonce: "prn_secret",
  expiresAtMs: Date.now() + 30000,
  occupancyRevision: 4,
  requester: { kind: "member", label: "Alice" },
  title: "New Movie",
  hasCurrentPlayback: true
};

function mountUi(state, options = {}) {
  const doc = makeDoc();
  doc.body = doc.createElement("body");
  doc.documentElement = doc.createElement("html");
  const root = doc.createElement("div");
  doc.body.appendChild(root);
  const calls = [];
  let current = state;
  const receiver = {
    getState: () => current,
    togglePlayPause() { calls.push(["togglePlayPause"]); return Promise.resolve(); },
    toggleInfo() { calls.push(["toggleInfo"]); },
    stopPlayback() { calls.push(["stopPlayback"]); return Promise.resolve(); },
    seekBy(deltaMs) { calls.push(["seekBy", deltaMs]); return Promise.resolve(); },
    decidePrompt(promptId, decision) { calls.push(["decidePrompt", promptId, decision]); return Promise.resolve(); },
    pruneExpiredPrompts() { return false; },
    startPairing() { calls.push(["startPairing"]); },
    cancelPairing() { calls.push(["cancelPairing"]); },
    refreshPairing() { calls.push(["refreshPairing"]); },
    openProfileChooser() { calls.push(["openProfileChooser"]); },
    openSignIn() { calls.push(["openSignIn"]); },
    endGuestSession() { calls.push(["endGuestSession"]); },
    removeDevice() { calls.push(["removeDevice"]); },
    signOutAccount() { calls.push(["signOutAccount"]); },
    closeAccountScreen() { calls.push(["closeAccountScreen"]); },
    ...(options.receiver || {})
  };
  const win = {
    document: doc,
    setInterval: () => 1,
    clearInterval: () => {},
    location: { reload() { calls.push(["reload"]); } },
    ...(options.win || {})
  };
  const ui = createConnectUI({ win, doc, root, receiver, product: options.product || "connect" });
  ui.mount();
  const fire = (type, event) => {
    for (const listener of [...(doc.listeners[type] || [])]) listener(event);
  };
  const key = (keyCode, extra = {}) => {
    const event = {
      keyCode,
      repeat: false,
      defaultPrevented: false,
      preventDefault() { event.defaultPrevented = true; },
      stopPropagation() {},
      ...extra
    };
    fire("keydown", event);
    return event;
  };
  const keyup = (keyCode) => {
    fire("keyup", { keyCode, preventDefault() {}, stopPropagation() {} });
  };
  const render = (nextState) => { current = nextState; ui.render(nextState); };
  const byKey = (keyName) => ui._internal.getFocusables().find((entry) => entry.key === keyName);
  const text = () => root.textContent;
  return { doc, root, win, calls, key, keyup, render, ui, byKey, text, getState: () => current };
}

test("Tizen Play/Pause key (10252) toggles playback and never answers a prompt", () => {
  const harness = mountUi(playerState());
  const first = harness.key(10252);
  assert.equal(first.defaultPrevented, true);
  assert.deepEqual(harness.calls, [["togglePlayPause"]]);

  // Held repeat cannot flip playback back and forth.
  harness.key(10252, { repeat: true });
  assert.deepEqual(harness.calls, [["togglePlayPause"]]);

  // A local prompt blocks media keys until the person answers it.
  harness.render(playerState({ prompts: [SIGN_PROMPT] }));
  assert.equal(harness.key(10252).defaultPrevented, false);
  assert.equal(harness.key(19).defaultPrevented, false);
  assert.equal(harness.key(415).defaultPrevented, false);
  assert.deepEqual(harness.calls, [["togglePlayPause"]]);

  // No session: the key is ignored so the TV keeps its normal remote behavior.
  harness.render(playerState({ screen: "ready", session: null, prompts: [], phase: "ready" }));
  harness.key(10252);
  assert.deepEqual(harness.calls, [["togglePlayPause"]]);
});

test("Tizen discrete Play and Pause keys act only in the matching phase", () => {
  const playHarness = mountUi(playerState({ phase: "paused" }));
  assert.equal(playHarness.key(415).defaultPrevented, true);
  assert.deepEqual(playHarness.calls, [["togglePlayPause"]]);
  playHarness.key(19, { repeat: true });
  assert.deepEqual(playHarness.calls, [["togglePlayPause"]]);

  const pauseHarness = mountUi(playerState({ phase: "playing" }));
  assert.equal(pauseHarness.key(19).defaultPrevented, true);
  assert.deepEqual(pauseHarness.calls, [["togglePlayPause"]]);
  pauseHarness.key(415);
  assert.deepEqual(pauseHarness.calls, [["togglePlayPause"]]);

  const pausedHarness = mountUi(playerState({ phase: "paused" }));
  assert.equal(pausedHarness.key(19).defaultPrevented, false);
  assert.deepEqual(pausedHarness.calls, []);
});

test("Tizen Info key (457) toggles stream info only on the player and Back closes it", () => {
  const harness = mountUi(playerState());
  const infoKey = harness.key(457);
  assert.equal(infoKey.defaultPrevented, true);
  assert.deepEqual(harness.calls, [["toggleInfo"]]);

  // The panel renders actual player facts and no stream address.
  harness.render(playerState({ infoVisible: true, info: { videoWidth: 1920, videoHeight: 1080, videoCodec: "avc1" } }));
  assert.match(harness.text(), /Stream information/);
  assert.match(harness.text(), /1920 × 1080/);
  assert.doesNotMatch(harness.text(), /m3u8|https?:\/\//);

  // Back closes the info panel before any other Back action.
  const back = harness.key(10009);
  assert.equal(back.defaultPrevented, true);
  assert.deepEqual(harness.calls, [["toggleInfo"], ["toggleInfo"]]);

  // Prompt open: Info cannot hide or change anything behind the prompt.
  harness.render(playerState({ prompts: [SIGN_PROMPT] }));
  assert.equal(harness.key(457).defaultPrevented, false);

  // Ready screen: Info does nothing.
  harness.render(playerState({ screen: "ready", session: null, prompts: [], phase: "ready" }));
  assert.equal(harness.key(457).defaultPrevented, false);
  assert.deepEqual(harness.calls, [["toggleInfo"], ["toggleInfo"]]);
});

test("Tizen transport keys map to seek and stop and prompt opens with safe Decline focus", () => {
  const harness = mountUi(playerState());
  assert.equal(harness.key(412).defaultPrevented, true);
  assert.equal(harness.key(417).defaultPrevented, true);
  assert.equal(harness.key(413).defaultPrevented, true);
  assert.deepEqual(harness.calls.slice(0, 3), [["seekBy", -10000], ["seekBy", 10000], ["stopPlayback"]]);

  const before = harness.calls.length;
  harness.render(playerState({ prompts: [SIGN_PROMPT] }));
  assert.match(harness.text(), /Replace what's playing\?/);
  const focused = harness.byKey("prompt-decline");
  assert.ok(focused);
  assert.equal(harness.doc.activeElement, focused.el);

  // Enter right after the prompt appears cannot approve or decline it.
  harness.key(13);
  assert.equal(harness.calls.length, before);
  // After key release a fresh Enter activates the focused safe Decline action.
  harness.keyup(13);
  harness.key(13);
  assert.deepEqual(harness.calls[before], ["decidePrompt", SIGN_PROMPT.promptId, "decline"]);

  // Back declines an open prompt instead of exiting.
  harness.render(playerState({ prompts: [SIGN_PROMPT] }));
  const back = harness.key(10009);
  assert.equal(back.defaultPrevented, true);
  assert.deepEqual(harness.calls[before + 1], ["decidePrompt", SIGN_PROMPT.promptId, "decline"]);
});

test("Tizen startup snippet registers media, info and track keys once", async () => {
  const main = buildTizenConnectMainJs({ product: PRODUCT_CONNECT, packageId: "NuvioTVC01" });
  for (const keyName of [
    "Back", "Return", "Info", "MediaPlay", "MediaPause", "MediaPlayPause",
    "MediaStop", "MediaFastForward", "MediaRewind", "MediaTrackPrevious", "MediaTrackNext"
  ]) {
    assert.match(main, new RegExp(`"${keyName}"`), `Tizen startup must register ${keyName}`);
  }

  const registered = [];
  const doc = makeDoc();
  doc.head = doc.createElement("head");
  doc.body = doc.createElement("body");
  doc.documentElement = doc.createElement("html");
  const win = {
    document: doc,
    navigator: { userAgent: "Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) Chrome/85.0 TV Safari/537.36" },
    location: { origin: "https://example.test", reload() {} },
    addEventListener() {},
    removeEventListener() {},
    tizen: { tvinputdevice: { registerKey(name) { registered.push(name); } } },
    setInterval: () => 1,
    clearInterval: () => {}
  };
  const options = {
    win,
    doc,
    platform: "tizen",
    product: PRODUCT_CONNECT,
    tvName: "Lounge TV",
    storage: {},
    client: {},
    auth: {},
    transport: { kind: "fake", request: async () => ({ status: 200, text: "{}" }) },
    media: {},
    receiver: { start: async () => {} },
    ui: { mount() {}, render() {}, updateTick() {}, handleRemoteNavigation() { return false; } }
  };
  const handle = await bootConnect(options);
  assert.equal(handle.receiver.start !== undefined, true);
  assert.deepEqual(registered, [
    "Back", "Return", "Info", "MediaPlay", "MediaPause", "MediaPlayPause",
    "MediaStop", "MediaFastForward", "MediaRewind", "MediaTrackPrevious", "MediaTrackNext"
  ]);
  assert.equal(win.__NUVIO_CONNECT_KEYS_REGISTERED__, true);

  // A forced boot keeps the one-time guard.
  await bootConnect({ ...options, force: true });
  assert.equal(registered.length, 11);
});

test("built Connect bundles carry the Tizen remote key fixes", async () => {
  for (const file of ["receiver.bundle.js", "receiver.bundle.legacy.js"]) {
    let source;
    try {
      source = await readFile(path.join(rootDir, "dist", "connect", file), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    assert.match(source, /10252/, `${file} must map the Tizen Play/Pause key`);
    assert.match(source, /457/, `${file} must map the Tizen Info key`);
    assert.match(source, /MediaTrackPrevious/, `${file} must register MediaTrackPrevious`);
    assert.match(source, /MediaTrackNext/, `${file} must register MediaTrackNext`);
  }
});
