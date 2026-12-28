// Full-app side of the Rooster TV Connect playback handoff.
//
// In the combined ("full") product the Connect receiver stays in the page and
// hands playback to the app's own Nuvio player screen (route "player"). The
// live player screen registers here, reports playback state to the receiver
// and accepts the receiver's playback commands. Media URLs, headers and tokens
// stay in memory: they are never written to the URL, labels, logs or storage.

const PENDING_KEY = "NuvioConnectPendingPlayback";
const BRIDGE_KEY = "NuvioConnectPlayerBridge";
const SINK_KEY = "NuvioConnectPlaybackSink";

let activeHost = null;

function safeHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) return out;
  for (const name of Object.keys(headers)) {
    const key = String(name || "").trim();
    const value = String(headers[name] == null ? "" : headers[name]);
    if (!/^[a-z0-9-]+$/i.test(key) || /[\r\n]/.test(value)) continue;
    out[key] = value;
  }
  return out;
}

function safeText(value, max = 200) {
  let out = "";
  for (const char of String(value == null ? "" : value)) {
    const code = char.charCodeAt(0);
    if (code < 32 || code === 127) continue;
    out += char;
  }
  return out.trim().slice(0, max);
}

// Converts a bounded Connect direct-play request into the player route params
// used by the full app (same contract as Local TV and detail playback).
export function buildConnectPlayerRouteParams(request) {
  if (!request || typeof request !== "object") return null;
  const descriptor = request.descriptor && typeof request.descriptor === "object" ? request.descriptor : null;
  const url = descriptor ? String(descriptor.url || "").trim() : "";
  if (!/^https:\/\//i.test(url)) return null;
  const sessionId = safeText(request.sessionId, 120);
  const itemId = safeText(request.itemId, 120);
  if (!sessionId || !itemId) return null;
  const content = request.content && typeof request.content === "object" ? request.content : {};
  const preview = request.preview && typeof request.preview === "object" ? request.preview : {};
  const title = safeText(preview.title || content.title || "Rooster TV", 200) || "Rooster TV";
  const kind = String(descriptor.kind || "").toLowerCase();
  const isLive = content.kind === "live";
  const headers = safeHeaders(descriptor.headers);
  const mimeType =
    kind === "hls"
      ? "application/vnd.apple.mpegurl"
      : kind === "dash"
        ? "application/dash+xml"
        : kind === "mp4"
          ? "video/mp4"
          : "";
  const candidate = {
    id: `connect-${sessionId}-${itemId}`.slice(0, 160),
    url,
    title,
    addonName: "Rooster TV",
    isSynthetic: true,
    ...(mimeType ? { mimeType, sourceType: mimeType } : {}),
    ...(Object.keys(headers).length
      ? { behaviorHints: { proxyHeaders: { request: headers } } }
      : {})
  };
  const positionMs = Math.max(0, Math.round(Number(request.positionMs) || 0));
  return {
    streamUrl: url,
    playerTitle: title,
    itemType: isLive ? "live" : "movie",
    streamCandidates: [candidate],
    connectPlayback: {
      sessionId,
      itemId,
      positionMs,
      playWhenReady: request.playWhenReady !== false
    },
    ...(!isLive && positionMs > 0 ? { resumePositionMs: positionMs } : {})
  };
}

export function createConnectPlayerHost(options = {}) {
  const win = options.win || (typeof globalThis !== "undefined" ? globalThis : null);
  const openPlayer = typeof options.openPlayer === "function" ? options.openPlayer : null;
  const subscribers = new Set();
  let screen = null;

  function emit(event) {
    if (!event || typeof event !== "object") return;
    if (win && typeof win[SINK_KEY] === "function") {
      try { win[SINK_KEY](event); } catch (_) {}
    }
    for (const listener of [...subscribers]) {
      try { listener(event); } catch (_) {}
    }
  }

  function sessionOf(target) {
    const marker = target && target.params && target.params.connectPlayback;
    if (!marker || typeof marker !== "object") return null;
    const sessionId = safeText(marker.sessionId, 120);
    const itemId = safeText(marker.itemId, 120);
    if (!sessionId || !itemId) return null;
    return { sessionId, itemId };
  }

  function makeBridge() {
    return {
      version: 1,
      async open(request) {
        if (!openPlayer) {
          const error = new Error("Player route is not available.");
          error.code = "UNAVAILABLE";
          throw error;
        }
        return openPlayer(request);
      },
      async control(action, args = {}) {
        const current = screen;
        if (!current || typeof current.connectPlaybackControl !== "function") {
          return { status: "failed", error: { code: "STALE_STATE", message: "Nothing is playing on the TV." } };
        }
        try {
          const result = await current.connectPlaybackControl(String(action || ""), args || {});
          return result && typeof result === "object" ? result : { status: "applied", result: null };
        } catch (error) {
          return {
            status: "failed",
            error: { code: (error && error.code) || "UNAVAILABLE", message: "The TV could not do that." }
          };
        }
      },
      subscribe(listener) {
        if (typeof listener !== "function") return () => {};
        subscribers.add(listener);
        return () => subscribers.delete(listener);
      },
      close() {
        if (screen && typeof screen.connectPlaybackExit === "function") {
          screen.connectPlaybackExit("stopped", { fromHost: true });
        }
      }
    };
  }

  const host = {
    install() {
      if (!win) return host;
      win[BRIDGE_KEY] = makeBridge();
      return host;
    },
    uninstall() {
      if (!win) return host;
      try { delete win[BRIDGE_KEY]; } catch (_) { win[BRIDGE_KEY] = undefined; }
      return host;
    },
    consumePending() {
      if (!win) return null;
      const request = win[PENDING_KEY];
      if (!request || typeof request !== "object") return null;
      try { delete win[PENDING_KEY]; } catch (_) { win[PENDING_KEY] = undefined; }
      return request;
    },
    hasPending() {
      return Boolean(win && win[PENDING_KEY]);
    },
    registerScreen(target) {
      const session = sessionOf(target);
      if (!session) return false;
      if (screen && screen !== target) {
        // A new player replaced the previous one (up next or a new open item).
        // Stop the old screen from treating that as a user exit.
        try { screen.connectPlayback = null; } catch (_) {}
      }
      screen = target;
      return true;
    },
    unregisterScreen(target) {
      if (screen === target) screen = null;
    },
    notify(target, type, data = {}) {
      if (screen !== target) return;
      const session = sessionOf(target);
      if (!session) return;
      emit({
        type: String(type || ""),
        sessionId: session.sessionId,
        itemId: session.itemId,
        ...(data && typeof data === "object" ? data : {})
      });
    },
    isActive() {
      return Boolean(screen);
    },
    hasWork() {
      return Boolean(screen) || Boolean(win && win[PENDING_KEY]);
    },
    bridge: () => (win ? win[BRIDGE_KEY] : null)
  };

  return host;
}

export function installConnectPlayerHost(win = typeof globalThis !== "undefined" ? globalThis : null, options = {}) {
  const host = createConnectPlayerHost({ win, openPlayer: options.openPlayer });
  activeHost = host;
  host.install();
  return host;
}

export function getConnectPlayerHost() {
  return activeHost;
}

export function consumePendingConnectPlayback() {
  return activeHost ? activeHost.consumePending() : null;
}

export function hasConnectPlaybackWork(win) {
  if (activeHost && activeHost.hasWork()) return true;
  return Boolean(win && win[PENDING_KEY]);
}

export function registerConnectPlayerScreen(target) {
  return activeHost ? activeHost.registerScreen(target) : false;
}

export function unregisterConnectPlayerScreen(target) {
  if (activeHost) activeHost.unregisterScreen(target);
}

export function notifyConnectPlayerEvent(target, type, data) {
  if (activeHost) activeHost.notify(target, type, data);
}
