// Connect receiver entry for webOS and Tizen lightweight products.
// Imports only receiver-safe modules under js/connect and the standalone
// connect stylesheet. The full app graph is loaded only through full-boot.js.

import "./polyfills.js";
import {
  CONNECT_PRODUCT_CONNECT,
  CONNECT_PRODUCT_FULL,
  resolveConnectApiBase,
  resolveConnectProduct
} from "./constants.js";
import { createConnectStorage } from "./storage.js";
import { createConnectTransport } from "./transport.js";
import { createConnectClient } from "./client.js";
import { createConnectAuth } from "./auth.js";
import { createMediaEngine } from "./media.js";
import { createConnectReceiver } from "./receiver.js";
import { createConnectUI } from "./ui.js";

function detectPlatform(win) {
  const explicit = win && win.__NUVIO_PLATFORM__;
  if (explicit === "tizen" || explicit === "webos") return explicit;
  const ua = String((win && win.navigator && win.navigator.userAgent) || "").toLowerCase();
  if (ua.indexOf("tizen") !== -1 || (win && win.tizen)) return "tizen";
  return "webos";
}

function registerTizenRemoteKeys(win) {
  if (!win || !win.tizen || !win.tizen.tvinputdevice ||
      typeof win.tizen.tvinputdevice.registerKey !== "function") return;
  if (win.__NUVIO_CONNECT_KEYS_REGISTERED__) return;
  win.__NUVIO_CONNECT_KEYS_REGISTERED__ = true;
  for (const key of [
    "Back", "Return", "Info", "MediaPlay", "MediaPause", "MediaPlayPause",
    "MediaStop", "MediaFastForward", "MediaRewind"
  ]) {
    try { win.tizen.tvinputdevice.registerKey(key); } catch (_) {}
  }
}

export async function bootConnect(options = {}) {
  const win = options.win || (typeof window !== "undefined" ? window : null);
  const doc = options.doc || (win && win.document);
  if (!win || !doc) return null;
  if (win.__NUVIO_CONNECT_BOOTED__ && !options.force) return win.NuvioConnect || null;
  win.__NUVIO_CONNECT_BOOTED__ = true;
  const platform = options.platform || detectPlatform(win);
  const product = options.product || resolveConnectProduct(win);
  const apiBase = options.apiBase || resolveConnectApiBase(win);
  const tvName = options.tvName || win.__NUVIO_CONNECT_TV_NAME__ || "Rooster TV";

  if (win.NuvioOpening && typeof win.NuvioOpening.skip === "function") {
    try { win.NuvioOpening.skip(); } catch (_) {}
  }
  const opening = doc.getElementById && doc.getElementById("app-opening");
  if (opening && opening.parentNode) opening.parentNode.removeChild(opening);
  if (win.NuvioBootGuard && typeof win.NuvioBootGuard.ready === "function") {
    try { win.NuvioBootGuard.ready(false); } catch (_) {}
  }
  let css = doc.getElementById && doc.getElementById("nv-connect-css");
  if (!css) {
    css = doc.createElement("link");
    css.id = "nv-connect-css";
    css.rel = "stylesheet";
    css.href = "css/connect.css";
    (doc.head || doc.documentElement).appendChild(css);
  }
  if (doc.documentElement) doc.documentElement.className += " nv-connect-active";
  if (doc.body) doc.body.className += " nv-connect-active";
  registerTizenRemoteKeys(win);

  const root = (options.root || doc.getElementById("nv-connect-root")) || doc.createElement("div");
  root.id = "nv-connect-root";
  if (!root.parentNode) (doc.body || doc.documentElement).appendChild(root);
  const videoHost = doc.createElement("div");
  videoHost.id = "nv-connect-video";
  videoHost.className = "nv-connect-video-host";

  const storage = options.storage || createConnectStorage(win);
  const transport = options.transport || createConnectTransport(win);
  const client = options.client || createConnectClient({
    transport,
    baseUrl: apiBase,
    storage,
    product,
    edition: product === CONNECT_PRODUCT_FULL ? "full" : "connect",
    platform,
    name: tvName,
    buildId: `${platform}-connect-${product}`
  });
  let ui = null;
  const auth = options.auth || createConnectAuth({
    transport,
    win,
    storage,
    platform,
    deviceName: tvName
  });
  const media = options.media || createMediaEngine({
    win,
    doc,
    platform,
    container: videoHost,
    onEvent: (event) => {
      if (receiver) receiver._internal.handleMediaEvent(event);
    }
  });
  const receiver = options.receiver || createConnectReceiver({
    win,
    client,
    storage,
    auth,
    media,
    product,
    tvName,
    now: options.now,
    sleep: options.sleep,
    autoPoll: options.autoPoll,
    autoAdvanceNext: options.autoAdvanceNext,
    onChange: (state) => { if (ui) ui.render(state); },
    onTick: (state) => { if (ui) ui.updateTick(state); },
    onNavigate: (action) => (ui ? ui.handleRemoteNavigation(action) : false),
    onNeedFullApp: (reason) => {
      if (product !== CONNECT_PRODUCT_FULL) return false;
      const suffix = reason === "profileSelection" ? "&profile=select" : "";
      // Fixed in-package destination. Never passes media data in the route.
      win.location.href = `index.html?mode=full${suffix}`;
      return true;
    }
  });
  ui = options.ui || createConnectUI({
    win,
    doc,
    root,
    videoHost,
    receiver,
    product,
    onOpenFull: (reason) => {
      if (product !== CONNECT_PRODUCT_FULL) return;
      const suffix = reason === "profileSelection" ? "&profile=select" : "";
      win.location.href = `index.html?mode=full${suffix}`;
    },
    onChooseProfile: () => { receiver.openProfileChooser(); },
    onSignIn: () => { receiver.openSignIn(); }
  });
  ui.mount();

  if (doc.addEventListener) {
    doc.addEventListener("visibilitychange", () => {
      if (doc.hidden) receiver.suspend();
      else receiver.resume();
    });
    win.addEventListener("pagehide", () => receiver.suspend());
    win.addEventListener("pageshow", () => receiver.resume());
  }

  const handle = { receiver, client, auth, media, ui, storage, product, platform, apiBase, tvName };
  win.NuvioConnect = handle;
  // Local-only bridge for native/full-app profile selection. Never call from
  // a network message or an unauthenticated page.
  win.NuvioConnectCompleteProfileSelection = (profileId) => receiver.completeLocalProfileSelection(profileId);
  await receiver.start();
  return handle;
}

if (typeof window !== "undefined" && window.__NUVIO_CONNECT_NO_AUTOSTART__ !== true) {
  if (window.document && window.document.readyState === "loading") {
    window.document.addEventListener("DOMContentLoaded", () => { bootConnect(); });
  } else {
    bootConnect();
  }
}
