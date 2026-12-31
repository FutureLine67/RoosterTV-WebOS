import "./polyfills.js";

// Start the ordinary player and account flow for explicit Full entry or LAN Connect.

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

// Profile selection belongs to the ordinary app even during a local handoff.
async function completeProfileSelection(profileId) {
  const numeric = Number(profileId);
  const safeProfileId = Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : null;
  return { status: "applied", result: { profileSelected: true, guestGate: false, profileId: safeProfileId, localOnly: true } };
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
  ensureStylesheet(doc, "css/bundle.css", "nv-full-bundle-css");
  // Profile selection is still a local action on the TV.
  if (typeof win.NuvioConnectCompleteProfileSelection !== "function") {
    win.NuvioConnectCompleteProfileSelection = (profileId) => completeProfileSelection(profileId);
  }
  const existingBridge = win.NuvioConnectFullBridge && typeof win.NuvioConnectFullBridge === "object"
    ? win.NuvioConnectFullBridge : {};
  win.NuvioConnectFullBridge = {
    ...existingBridge,
    completeProfileSelection: (profileId) => completeProfileSelection(profileId)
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
    startFullApp({ win, doc });
  }
  return true;
}

if (typeof window !== "undefined") {
  window.NuvioConnectFullBoot = { start: startFullApp, startConnectPlayback };
}
