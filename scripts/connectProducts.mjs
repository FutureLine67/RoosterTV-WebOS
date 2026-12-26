// Product rules for the two lightweight-family TV builds:
//   connect = Connect only (receiver graph only, no full app code)
//   full    = Connect + Full (receiver first, deferred full app on request)
// Shared by webOS and Tizen packaging and their tests.

import { compatibilityPolicy } from "./compatibilityPolicy.mjs";

export const PRODUCT_CONNECT = "connect";
export const PRODUCT_FULL = "full";

export const CONNECT_ONLY_FILES = [
  "appinfo.json",
  "boot-guard.js",
  "nuvio.env.js",
  "css/connect.css",
  "assets/brand/rooster-tv-opening.mp4",
  "assets/runtime/legacy-features.js",
  "assets/runtime/webos-timezone-shim.js",
  "assets/libs/hls.min.js",
  "assets/libs/hls.js.LICENSE",
  "assets/libs/qrcode-generator.js"
];
export const CONNECT_ONLY_PREFIXES = ["connect/"];

function isConnectOnlyResourcePath(rel) {
  // Compatibility strings and theme values only. Full-app translation bundles
  // (res/i18n) are excluded from Connect only.
  return /^res\/values(?:-[a-z0-9-]+)?\//.test(rel);
}

export const CONNECT_ONLY_FORBIDDEN_PATTERNS = [
  /^app\.bundle(?:\.legacy)?\.js(?:\.map)?$/,
  /^core-js(?:\.legacy)?\.bundle\.js$/,
  /^css\/bundle\.css$/,
  /^js\//,
  /^youtube-proxy\.html$/,
  /^update-loader\.js$/,
  /^update\.json$/,
  /^assets\/runtime\/plugin-worker\.js$/,
  /^assets\/libs\/quickjs/,
  /^assets\/libs\/webOSTV\.js$/,
  /^services\//,
  /\.map$/
];

export function normalizeConnectProduct(value, fallback = PRODUCT_FULL) {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  const normalized = String(value).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (["connect", "connect-only", "receiver", "receiver-only"].includes(normalized)) {
    return PRODUCT_CONNECT;
  }
  if (["full", "connect-full", "connectfull", "combined"].includes(normalized)) {
    return PRODUCT_FULL;
  }
  throw new Error(`Unknown Connect product "${value}". Use "connect" or "full".`);
}

export function readConnectProductArgs(argv = [], env = process.env, fallback = PRODUCT_FULL) {
  let raw = env && env.NUVIO_CONNECT_PRODUCT ? env.NUVIO_CONNECT_PRODUCT : "";
  let explicit = Boolean(raw);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--product") {
      raw = argv[index + 1] || "";
      explicit = true;
      index += 1;
    } else if (arg.startsWith("--product=")) {
      raw = arg.slice("--product=".length);
      explicit = true;
    }
  }
  return { product: normalizeConnectProduct(raw, fallback), explicit };
}

export function normalizeRelativePath(relative) {
  return String(relative || "").replace(/\\/g, "/").replace(/^\.?\//, "");
}

export function connectOnlyDistFileAllowed(relative) {
  const rel = normalizeRelativePath(relative);
  if (!rel) return false;
  // full-boot.js is the explicit full-app loader. Connect only never ships it.
  if (rel === "connect/full-boot.js" || rel.endsWith(".map")) return false;
  if (CONNECT_ONLY_FILES.includes(rel)) return true;
  if (isConnectOnlyResourcePath(rel)) return true;
  return CONNECT_ONLY_PREFIXES.some((prefix) => rel.startsWith(prefix));
}

export function shouldCopyDistFile(relative, product) {
  const rel = normalizeRelativePath(relative);
  if (product !== PRODUCT_CONNECT) return true;
  return connectOnlyDistFileAllowed(rel);
}

export function shouldCopyDistDir(relative, product) {
  const rel = normalizeRelativePath(relative);
  if (product !== PRODUCT_CONNECT || !rel) return true;
  const withSlash = `${rel}/`;
  if (rel === "res" || rel === "res/values" || /^res\/values-[a-z0-9-]+$/.test(rel)) return true;
  if (CONNECT_ONLY_PREFIXES.some((prefix) => prefix.startsWith(withSlash) || prefix === withSlash)) return true;
  return CONNECT_ONLY_FILES.some((file) => file.startsWith(withSlash));
}

export function assertConnectOnlyPackage(files) {
  const list = files.map(normalizeRelativePath);
  for (const file of list) {
    const forbidden = CONNECT_ONLY_FORBIDDEN_PATTERNS.some((pattern) => pattern.test(file));
    if (forbidden) {
      throw new Error(`Connect only package contains a full-app file: ${file}`);
    }
  }
  const hasModern = list.includes("connect/receiver.bundle.js");
  const hasLegacy = list.includes("connect/receiver.bundle.legacy.js");
  const hasCss = list.includes("css/connect.css");
  const hasIndex = list.includes("index.html");
  if (!hasModern || !hasLegacy || !hasCss || !hasIndex) {
    throw new Error("Connect only package is missing required receiver files.");
  }
  if (list.includes("connect/full-boot.js")) {
    throw new Error("Connect only package must not include full-boot.js.");
  }
  return true;
}

export function webOsAppIdentity(product) {
  if (product === PRODUCT_CONNECT) {
    return {
      appId: "cc.nolanslab.roostertv.connect",
      title: "Rooster TV Connect",
      description: "Play and control Rooster TV on this TV from your phone.",
      services: []
    };
  }
  return {
    appId: "cc.nolanslab.roostertv.webos",
    title: "Rooster TV",
    description: "Live channels, VOD and your sources in one TV library.",
    services: ["cc.nolanslab.roostertv.webos.service", "cc.nolanslab.roostertv.webos.plugin.service"]
  };
}

export function tizenAppIdentity(product, explicit = {}) {
  const defaults = product === PRODUCT_CONNECT
    ? { appId: "NuvioTVC01.Connect", packageId: "NuvioTVC01" }
    : { appId: "NuvioTV001.NuvioTV", packageId: "NuvioTV001" };
  return {
    appId: explicit.appId || defaults.appId,
    packageId: explicit.packageId || defaults.packageId
  };
}

export function connectArtifactName({ platform, product, version, resolution, explicitProduct, packageId }) {
  if (platform === "webos") {
    const resolutionSuffix = resolution && resolution !== "1920x1080" ? `_${resolution}` : "";
    if (product === PRODUCT_CONNECT) return `RoosterTV-Connect-webOS_${version}${resolutionSuffix}_all.ipk`;
    if (explicitProduct) return `RoosterTV-ConnectFull-webOS_${version}${resolutionSuffix}_all.ipk`;
    return `cc.nolanslab.roostertv.webos_${version}${resolutionSuffix}_all.ipk`;
  }
  if (product === PRODUCT_CONNECT) return `RoosterTV-Connect-Tizen_${version}.wgt`;
  if (explicitProduct) return `RoosterTV-ConnectFull-Tizen_${version}.wgt`;
  return `${packageId || "NuvioTV001"}_${version}.wgt`;
}

export function buildConnectOpeningHtml() {
  // Shared RoosterTV opening video for the Connect-only entry pages. Written in ES5 so
  // older TV Chromium engines (webOS 3, Tizen 3) can run it without the full app bundle.
  return `  <div id="app-opening" role="status" aria-label="Loading RoosterTV"
       style="position:fixed;top:0;left:0;width:100%;height:100%;z-index:2147483000;background:#0b0d10;display:flex;align-items:center;justify-content:center">
    <video muted playsinline webkit-playsinline preload="auto" disablepictureinpicture
           style="display:block;width:68%;height:68%;object-fit:contain"></video>
  </div>
  <script>
    (function () {
      var overlay = document.getElementById("app-opening");
      var video = overlay.firstElementChild;
      var ready = false;
      var ended = false;
      var timer = window.setTimeout(skip, 6000);

      function skip() {
        if (!overlay.parentNode) return;
        window.clearTimeout(timer);
        document.removeEventListener("visibilitychange", visibility);
        overlay.parentNode.removeChild(overlay);
        video.onerror = video.onended = overlay.onclick = null;
        video.pause();
        video.removeAttribute("src");
        video.load();
        window.NuvioOpening = null;
      }
      function visibility() {
        if (document.hidden) skip();
      }
      function play() {
        try {
          var attempt = video.play();
          if (attempt && attempt.catch) attempt.catch(skip);
        } catch (error) { skip(); }
      }
      window.NuvioOpening = {
        play: play,
        finish: function () { ready = true; if (ended) skip(); },
        skip: skip
      };
      overlay.onclick = video.onerror = skip;
      video.onended = function () { ended = true; if (ready) skip(); };
      document.addEventListener("visibilitychange", visibility);
      var disabled = false;
      try { disabled = window.localStorage.getItem("startupSplashEnabled") === "false"; } catch (ignored) {}
      if (disabled || (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) {
        skip();
        return;
      }
      video.muted = true;
      video.src = "assets/brand/rooster-tv-opening.mp4";
      play();
    })();
  </script>
`;
}

export function buildWebOsConnectIndexHtml({
  product = PRODUCT_FULL,
  appTitle = "Rooster TV",
  webOsScriptPath = "",
  pluginServiceId = ""
} = {}) {
  const connectOnly = product === PRODUCT_CONNECT;
  const compatibilityOptions = JSON.stringify({
    platform: "webos",
    minVersion: Number.parseInt(compatibilityPolicy.webOsRequiredVersion, 10),
    minChrome: compatibilityPolicy.legacyChromiumVersion,
    requiredLabel: `LG webOS ${compatibilityPolicy.webOsRequiredVersion}+ · Chromium ${compatibilityPolicy.legacyChromiumVersion}+ (${compatibilityPolicy.webOsSupportYear}+)`
  });
  const webOsScriptTag = !connectOnly && webOsScriptPath
    ? `  <script src="${webOsScriptPath}"></script>\n` : "";
  const pluginFlags = !connectOnly && pluginServiceId
    ? `  <script>window.__NUVIO_WEBOS_PLUGIN_SERVICE_ENABLED__ = true; window.__NUVIO_WEBOS_PLUGIN_SERVICE_ID__ = "${pluginServiceId}";</script>\n`
    : "";
  const fullBranch = connectOnly ? "" : `
        function startFull() {
          loadScript("connect/full-boot.js", function () {
            if (window.NuvioConnectFullBoot) window.NuvioConnectFullBoot.start();
          });
        }
        function legacyFullScripts() {
          window.NuvioBootGuard.writeCoreJsScript(false);
          window.NuvioBootGuard.writeAppBundleScript(false);
        }`;
  const selection = connectOnly
    ? "startConnect();"
    : "(/[?&]mode=full(?:&|$)/.test(String(window.location.search || \"\")) ? startFull() : startConnect());";
  const opening = connectOnly ? buildConnectOpeningHtml() : "";
  return `<!DOCTYPE html>
<html lang="en" class="no-flex-gap no-css-grid no-css-math no-backdrop-filter no-aspect-ratio">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>${appTitle}</title>
  <script src="assets/runtime/webos-timezone-shim.js"></script>
  <script src="assets/runtime/legacy-features.js"></script>
  <link rel="stylesheet" href="css/connect.css" />
</head>
<body>
${opening}  <div id="nv-connect-boot" role="status" style="position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147481000;background:#0b0d10;color:#f5f5f5;display:flex;align-items:center;justify-content:center;font:600 28px Arial,sans-serif">${appTitle}</div>
${webOsScriptTag}  <script src="boot-guard.js"></script>
  <script>window.__NUVIO_PLATFORM__ = "webos"; window.__NUVIO_CONNECT_PRODUCT__ = "${product}";</script>
${pluginFlags}  <script src="nuvio.env.js"></script>
  <script>
    (function bootRoosterConnect() {
      var root = window;
      function loadScript(src, callback) {
        var script = root.document.createElement("script");
        script.src = src;
        script.async = false;
        script.onload = callback || null;
        script.onerror = function () {
          if (root.NuvioBootGuard && root.NuvioBootGuard.scriptFailed) root.NuvioBootGuard.scriptFailed(src);
        };
        (root.document.body || root.document.documentElement).appendChild(script);
      }
      function startConnect() {
        var boot = root.document.getElementById("nv-connect-boot");
        if (boot && boot.parentNode) boot.parentNode.removeChild(boot);
        loadScript(root.NuvioBootGuard.resolveConnectBundle());
      }${fullBranch}
      var options = ${compatibilityOptions};
      if (root.NuvioBootGuard && typeof root.NuvioBootGuard.runCompatibilityGate === "function") {
        root.NuvioBootGuard.runCompatibilityGate(options, function () { ${selection} });
      } else {
        ${selection}
      }
    })();
  </script>
</body>
</html>
`;
}

export function buildTizenServiceBridgeMarkup(enabled) {
  if (!enabled) return "";
  return `  <script type="module">
    import * as service from "wrt:service";
    if (typeof window !== "undefined") {
      window.__NUVIO_TIZEN_WRT_SERVICE__ = service;
    }
  </script>
`;
}

export function buildTizenConnectIndexHtml({
  product = PRODUCT_FULL,
  appTitle = "Rooster TV",
  includeEngineFsService = false,
  includePluginService = false,
  selfUpdate = false
} = {}) {
  const connectOnly = product === PRODUCT_CONNECT;
  const bridge = connectOnly ? "" : buildTizenServiceBridgeMarkup(includeEngineFsService || includePluginService);
  const updateLoader = !connectOnly && selfUpdate
    ? '  <script src="update-loader.js"></script>\n' : "";
  const opening = connectOnly ? buildConnectOpeningHtml() : "";
  return `<!DOCTYPE html>
<html lang="en" class="no-flex-gap no-css-grid no-css-math no-backdrop-filter no-aspect-ratio">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=1920, height=1080, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <title>${appTitle}</title>
  <script src="$WEBAPIS/webapis/webapis.js"></script>
${updateLoader}  <script src="assets/runtime/legacy-features.js"></script>
${bridge}  <link rel="stylesheet" href="css/connect.css" />
</head>
<body>
${opening}  <div id="nv-connect-boot" role="status" style="position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147481000;background:#0b0d10;color:#f5f5f5;display:flex;align-items:center;justify-content:center;font:600 28px Arial,sans-serif">${appTitle}</div>
  <script src="boot-guard.js"></script>
  <script defer src="main.js" onerror="window.NuvioBootGuard &amp;&amp; window.NuvioBootGuard.scriptFailed(this.src)"></script>
</body>
</html>
`;
}

export function buildTizenConnectMainJs({
  product = PRODUCT_FULL,
  packageId = "NuvioTV001",
  includeEngineFsService = false,
  includePluginService = false
} = {}) {
  const connectOnly = product === PRODUCT_CONNECT;
  const engineFsEnabled = !connectOnly && includeEngineFsService;
  const pluginEnabled = !connectOnly && includePluginService;
  const engineFsServiceId = engineFsEnabled ? `${packageId}.EngineFsService` : "";
  const pluginServiceId = pluginEnabled ? `${packageId}.PluginService` : "";
  const compatibilityOptions = JSON.stringify({
    platform: "tizen",
    minVersion: Number.parseInt(compatibilityPolicy.tizenRequiredVersion, 10),
    minChrome: compatibilityPolicy.legacyChromiumVersion,
    requiredLabel: `Samsung Tizen ${compatibilityPolicy.tizenRequiredVersion}+ · Chromium ${compatibilityPolicy.legacyChromiumVersion}+ (${compatibilityPolicy.tizenSupportYear}+)`
  });
  const fullBranch = connectOnly ? "" : `
function startFullNuvioApp() {
  loadScript("connect/full-boot.js", function () {
    if (window.NuvioConnectFullBoot) window.NuvioConnectFullBoot.start();
  });
}`;
  const selectStart = connectOnly
    ? "startConnectReceiver();"
    : "(/[?&]mode=full(?:&|$)/.test(String(window.location.search || \"\")) ? startFullNuvioApp() : startConnectReceiver());";
  return `window.__NUVIO_PLATFORM__ = "tizen";
window.__NUVIO_CONNECT_PRODUCT__ = "${product}";
window.__NUVIO_TIZEN_ENGINEFS_SERVICE_ENABLED__ = ${engineFsEnabled};
window.__NUVIO_TIZEN_ENGINEFS_SERVICE_ID__ = ${JSON.stringify(engineFsServiceId)};
window.__NUVIO_TIZEN_PLUGIN_SERVICE_ENABLED__ = ${pluginEnabled};
window.__NUVIO_TIZEN_PLUGIN_SERVICE_ID__ = ${JSON.stringify(pluginServiceId)};

var tvInput = window.tizen && window.tizen.tvinputdevice;
if (tvInput && typeof tvInput.registerKey === "function" && !window.__NUVIO_TIZEN_MEDIA_KEYS_REGISTERED__) {
  [
    "Back", "Return", "Info", "MediaPlay", "MediaPause", "MediaPlayPause",
    "MediaStop", "MediaFastForward", "MediaRewind", "MediaTrackPrevious", "MediaTrackNext"
  ].forEach(function registerKey(keyName) {
    try { tvInput.registerKey(keyName); } catch (_) {}
  });
  window.__NUVIO_TIZEN_MEDIA_KEYS_REGISTERED__ = true;
}

function loadScript(src, callback) {
  var script = document.createElement("script");
  script.async = false;
  script.src = src;
  script.defer = false;
  script.onload = callback || null;
  script.onerror = function handleStartupScriptError() {
    if (window.NuvioBootGuard) window.NuvioBootGuard.scriptFailed(src);
  };
  if (window.NuvioBootGuard && typeof window.NuvioBootGuard.stage === "function") {
    window.NuvioBootGuard.stage("Loading " + src);
  }
  (document.body || document.documentElement).appendChild(script);
}

function startConnectReceiver() {
  loadScript("nuvio.env.js");
  loadScript(window.NuvioBootGuard.resolveConnectBundle());
}${fullBranch}

function startNuvio() {
  ${selectStart}
}

if (window.NuvioBootGuard && typeof window.NuvioBootGuard.runCompatibilityGate === "function") {
  window.NuvioBootGuard.runCompatibilityGate(${compatibilityOptions}, startNuvio);
} else {
  startNuvio();
}
`;
}
