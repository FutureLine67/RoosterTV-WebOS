import "./polyfills.js";
import { createConnectStorage } from "./storage.js";
import { createConnectTransport } from "./transport.js";
import { createConnectClient } from "./client.js";
import { resolveConnectApiBase } from "./constants.js";

// Explicit full-app bootstrap for Connect + Full packages.
// This tiny script is loaded only when the viewer chooses "Open full Rooster TV"
// or when this run was started with ?mode=full. Connect-only packages never
// contain it.

function loadScript(doc, win, src, onload, onerror) {
  const script = doc.createElement("script");
  script.src = src;
  script.async = false;
  script.onload = onload || null;
  script.onerror = onerror || function onerror() {
    if (win.NuvioBootGuard && win.NuvioBootGuard.scriptFailed) win.NuvioBootGuard.scriptFailed(src);
  };
  (doc.body || doc.head || doc.documentElement).appendChild(script);
  return script;
}

function ensureStylesheet(doc, href, id) {
  if (doc.getElementById(id)) return;
  const link = doc.createElement("link");
  link.id = id;
  link.rel = "stylesheet";
  link.href = href;
  (doc.head || doc.documentElement).appendChild(link);
}

// The full app can run without the Connect receiver bundle in the same page.
// This bridge uses only the stored Connect receiver session to clear the guest
// gate after a deliberate local profile choice. It never handles media or
// exposes receiver tokens.
async function completeProfileSelection(win, profileId) {
  const numeric = Number(profileId);
  const safeProfileId = Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : null;
  if (win.__NUVIO_CONNECT_LAN_ONLY__ === true) {
    return { status: "applied", result: { profileSelected: true, guestGate: false, profileId: safeProfileId, localOnly: true } };
  }
  const existing = win.NuvioConnect && win.NuvioConnect.receiver;
  if (existing && typeof existing.completeLocalProfileSelection === "function") {
    return existing.completeLocalProfileSelection(safeProfileId);
  }
  let storage = null;
  try {
    storage = createConnectStorage(win);
  } catch (_) {
    return { status: "applied", result: { profileSelected: true, guestGate: false, profileId: safeProfileId, localOnly: true } };
  }
  if (safeProfileId !== null && typeof storage.saveActiveProfile === "function") {
    try {
      const cached = (storage.getAccountProfiles ? storage.getAccountProfiles() : [])
        .find((entry) => entry.profileId === safeProfileId);
      const previous = storage.getActiveProfile ? storage.getActiveProfile() : null;
      storage.saveActiveProfile({
        profileId: safeProfileId,
        name: cached ? cached.name : `Profile ${safeProfileId}`,
        userId: previous ? previous.userId : ""
      });
    } catch (_) {}
  }
  const session = storage.getSession();
  if (!session) {
    try { storage.setGuestGate(false); } catch (_) {}
    return { status: "applied", result: { profileSelected: true, guestGate: false, profileId: safeProfileId, localOnly: true } };
  }
  try {
    const client = createConnectClient({
      transport: createConnectTransport(win),
      baseUrl: resolveConnectApiBase(win),
      storage,
      product: "full",
      edition: "full",
      platform: win.__NUVIO_PLATFORM__ === "tizen" ? "tizen" : "webos"
    });
    const result = await client.endSession({ reason: "profileSelected" });
    try { storage.setGuestGate(false); } catch (_) {}
    return { status: "applied", result: { ...(result || {}), profileSelected: true, guestGate: false, profileId: safeProfileId } };
  } catch (error) {
    const code = error && error.code ? error.code : "UNAVAILABLE";
    if (code === "AUTH_REQUIRED" || code === "STALE_STATE" || code === "EXPIRED") {
      try { storage.setGuestGate(false); } catch (_) {}
      return { status: "applied", result: { profileSelected: true, guestGate: false, profileId: safeProfileId, localOnly: true } };
    }
    return { status: "failed", error: { code, message: "Could not save the profile choice." } };
  }
}

function hideConnectRoot(doc) {
  const boot = doc.getElementById && doc.getElementById("nv-connect-boot");
  if (boot && boot.parentNode) boot.parentNode.removeChild(boot);
  const root = doc.getElementById && doc.getElementById("nv-connect-root");
  if (root && root.style) root.style.display = "none";
}

export function startFullApp(options = {}) {
  const win = options.win || (typeof window !== "undefined" ? window : null);
  const doc = options.doc || (win && win.document);
  if (!win || !doc) return false;
  const product = win.__NUVIO_CONNECT_PRODUCT__ === "connect" ? "connect" : "full";
  // Connect-only packages hide the full app UI, but the Connect player boot
  // (options.connectPlayback) may still open the full app player.
  if (product !== "full" && options.connectPlayback !== true) return false;
  // Fixed in-package return destination; never derived from media data.
  const returnPath = "index.html";
  ensureStylesheet(doc, "css/bundle.css", "nv-full-bundle-css");
  const existing = doc.getElementById("nv-return-connect");
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  // Connect playback opens the Nuvio player directly and returns to Connect
  // through its own exit path, so the manual button is not added there.
  if (options.connectPlayback !== true) {
    const back = doc.createElement("button");
    back.id = "nv-return-connect";
    back.type = "button";
    back.textContent = "Return to Connect";
    back.setAttribute("aria-label", "Return to Connect");
    back.setAttribute("data-return-connect", "1");
    back.style.cssText = "position:fixed;top:16px;right:16px;z-index:2147483600;padding:10px 18px;background:#111820;color:#fff;border:2px solid #ffb15c;border-radius:8px;font-size:16px;cursor:pointer;";
    back.onclick = function onReturnClick() {
      win.location.assign(returnPath);
    };
    (doc.body || doc.documentElement).appendChild(back);
  }

  // Full-app profile selection bridge: used only after local input in the
  // combined product. Connect-only packages do not contain this script.
  if (typeof win.NuvioConnectCompleteProfileSelection !== "function") {
    win.NuvioConnectCompleteProfileSelection = (profileId) => completeProfileSelection(win, profileId);
  }
  const existingBridge = win.NuvioConnectFullBridge && typeof win.NuvioConnectFullBridge === "object"
    ? win.NuvioConnectFullBridge : {};
  win.NuvioConnectFullBridge = {
    ...existingBridge,
    completeProfileSelection: (profileId) => completeProfileSelection(win, profileId),
    returnToConnect: () => { win.location.assign(returnPath); }
  };

  const guard = win.NuvioBootGuard;
  const loadApp = () => {
    const appBundle = guard && typeof guard.resolveAppBundle === "function"
      ? guard.resolveAppBundle() : "app.bundle.js";
    loadScript(doc, win, appBundle);
  };
  const coreBundle = guard && typeof guard.resolveCoreJsBundle === "function"
    ? guard.resolveCoreJsBundle() : "core-js.bundle.js";
  let started = false;
  const begin = () => {
    if (started) return;
    started = true;
    loadScript(doc, win, "nuvio.env.js", loadApp, loadApp);
  };
  if (guard && typeof guard.stage === "function") guard.stage("Opening full Rooster TV");
  // Core-JS polyfills load first on legacy engines, matching the old startup.
  loadScript(doc, win, coreBundle, begin, begin);
  return true;
}

// Connect playback handoff: the receiver keeps running in this page and the
// full app opens its own Nuvio player for the direct stream. The bounded
// request is kept in memory only (never in the URL, registry or logs).
export function startConnectPlayback(request) {
  const win = typeof window !== "undefined" ? window : null;
  const doc = win && win.document;
  if (!win || !doc || !request || typeof request !== "object") return false;
  const bridge = win.NuvioConnectPlayerBridge;
  if (bridge && typeof bridge.open === "function") {
    try {
      Promise.resolve(bridge.open(request)).catch(() => {});
    } catch (_) {}
    return true;
  }
  win.NuvioConnectPendingPlayback = request;
  hideConnectRoot(doc);
  if (!win.__NUVIO_CONNECT_FULL_STARTING__) {
    win.__NUVIO_CONNECT_FULL_STARTING__ = true;
    startFullApp({ win, doc, connectPlayback: true });
  }
  return true;
}

if (typeof window !== "undefined") {
  window.NuvioConnectFullBoot = { start: startFullApp, startConnectPlayback };
}
