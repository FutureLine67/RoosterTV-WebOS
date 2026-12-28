import { isAmbientTrailerPlaying } from "./ambientPlaybackPolicy.js";
import { focusWithoutScroll } from "../navigation/focusWithoutScroll.js";
import { WebOSPlayerExtensions } from "../../platform/webos/webosPlayerExtensions.js";
import { TizenScreenSaver } from "../../platform/tizen/tizenScreenSaver.js";
import { Platform } from "../../platform/index.js";
import { AmbientModeStore } from "../../data/local/ambientModeStore.js";
import { ProfileManager } from "../../core/profile/profileManager.js";
import { Router } from "../navigation/routerState.js";


const BLOCKED_ROUTES = new Set([
  "player",
  "profileSelection",
  "account",
  "experienceModeSelection",
  "essentialAddonSetup",
  "authQrSignIn",
  "authSignIn",
  "serverConnection"
]);
const TIZEN_SCREEN_SAVER_BLOCK_IDLE_MS = 10000;
const now = () => globalThis.performance?.now?.() ?? Date.now();
const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit"
]);

// An element that opens the TV's on-screen keyboard while it has focus.
function isTextEntryElement(element) {
  if (!element) return false;
  if (element.isContentEditable) return true;
  const tag = String(element.tagName || "").toUpperCase();
  if (tag === "TEXTAREA") return true;
  return tag === "INPUT" && !NON_TEXT_INPUT_TYPES.has(String(element.type || "text").toLowerCase());
}

export const AmbientMode = {
  showing: false,
  lastInteraction: 0,
  swallowedKey: null,
  exiting: false,
  start() {
    if (this.started) return;
    this.started = true;
    this.lastInteraction = now();
    window.addEventListener("keydown", (event) => this.key(event, false), true);
    window.addEventListener("keyup", (event) => this.key(event, true), true);
    for (const type of ["pointerdown", "mousedown", "click", "wheel", "touchstart"])
      document.addEventListener(
        type,
        (event) => {
          this.lastInteraction = now();
          if (this.showing) {
            this.dismiss();
            this.pointerSwallowUntil = now() + 500;
          }
          if (now() < (this.pointerSwallowUntil || 0)) {
            event.preventDefault();
            event.stopImmediatePropagation();
          }
        },
        { capture: true, passive: false }
      );
    document.addEventListener(
      "mousemove",
      () => {
        if (!this.showing) this.lastInteraction = now();
      },
      true
    );
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.dismiss();
        if (!this.exiting) this.setTizenScreenSaverBlocked(false);
      }
      this.lastInteraction = now();
    });
    if (Platform.isTizen())
      document.addEventListener("nuvio:beforeExitApp", () => {
        // Android drops keepScreenOn with the window; the launcher then owns
        // the screensaver. Re-enabling the Samsung one here lets the TV's
        // black screensaver cover the exit and Smart Hub on sets where it is
        // due, which is the exit black screen reported on Tizen 6 (#1375).
        this.exiting = true;
      });
    this.interval = setInterval(() => this.tick(), 1000);
    this.tick();
  },
  key(event, up) {
    this.lastInteraction = now();
    const code = event.keyCode || event.key;
    if ((this.swallowedKey === code && (up || event.repeat)) || (!up && this.showing)) {
      this.swallowedKey = up ? null : code;
      this.dismiss();
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    this.swallowedKey = null;
  },
  setTizenScreenSaverBlocked(blocked) {
    if (!Platform.isTizen() || this.exiting) return;
    if (blocked) TizenScreenSaver.block("ambient-mode");
    else TizenScreenSaver.unblock("ambient-mode");
  },
  allowed(settings) {
    const route = Router.getCurrent();
    return (
      settings.enabled &&
      route &&
      !BLOCKED_ROUTES.has(route) &&
      !this.trailerPlaying &&
      !document.hidden
    );
  },
  tick() {
    if (this.exiting) return;
    const route = Router.getCurrent();
    if (BLOCKED_ROUTES.has(route)) {
      // Playback and sign-in routes never show Ambient Mode. Skip the settings
      // read and JSON signature there: one storage parse per second for the
      // whole film competed with AVPlay and key handling (issue #1208). A
      // settings or profile change made on such a route is picked up by the
      // first tick after leaving it.
      this.lastInteraction = now();
      this.idleRoute = route;
      this.setTizenScreenSaverBlocked(false);
      if (this.showing) this.dismiss();
      return;
    }
    const trailerPlaying = isAmbientTrailerPlaying(Router.getCurrentScreen?.());
    if (route !== this.idleRoute || trailerPlaying || this.trailerPlaying !== trailerPlaying) {
      // A completed/paused trailer starts a fresh idle period, as on Android.
      this.lastInteraction = now();
    }
    this.idleRoute = route;
    this.trailerPlaying = trailerPlaying;
    const profileId = ProfileManager.getActiveProfileId();
    let rawAmbientSettings;
    try {
      if (typeof localStorage !== "undefined" && typeof localStorage?.getItem === "function") {
        rawAmbientSettings = localStorage.getItem("ambientModeSettings");
      }
    } catch (_) {
      rawAmbientSettings = undefined;
    }
    let settings;
    let signature;
    if (
      rawAmbientSettings !== undefined &&
      this.cachedAmbientSettings &&
      this.lastAmbientProfileId === profileId &&
      this.lastAmbientRaw === rawAmbientSettings &&
      this.lastAmbientSignature === this.signature
    ) {
      settings = this.cachedAmbientSettings;
      signature = this.signature;
    } else {
      settings = AmbientModeStore.get();
      signature = JSON.stringify([profileId, settings]);
      if (rawAmbientSettings !== undefined) {
        this.cachedAmbientSettings = settings;
        this.lastAmbientProfileId = profileId;
        this.lastAmbientRaw = rawAmbientSettings;
        this.lastAmbientSignature = signature;
      }
    }
    if (signature !== this.signature) {
      this.signature = signature;
      this.dismiss();
    }
    if (!this.allowed(settings)) {
      this.setTizenScreenSaverBlocked(false);
      if (this.showing) this.dismiss();
      return;
    }
    // The first AppCommon call loads Samsung's plugin synchronously (243 ms on
    // a UE50RU7400), and the first allowed tick lands while Home is mounting.
    // The TV screensaver needs minutes of idle, so wait for a quiet moment.
    if (now() - this.lastInteraction >= TIZEN_SCREEN_SAVER_BLOCK_IDLE_MS)
      this.setTizenScreenSaverBlocked(true);
    if (!this.showing && now() - this.lastInteraction >= settings.timeoutMinutes * 60000)
      this.show();
  },
  show() {
    if (this.showing) return;
    this.showing = true;
    if (Platform.isWebOS())
      WebOSPlayerExtensions.startAmbientKeepAwake(() => this.showing && !document.hidden);
    // On a Tizen 5 set the slide animations advanced but were only seen on
    // screen while something kept requesting frames, so Ambient Mode does.
    if (Platform.isTizen() && typeof requestAnimationFrame === "function") {
      const keepPresenting = () => {
        if (this.showing) requestAnimationFrame(keepPresenting);
      };
      requestAnimationFrame(keepPresenting);
    }
    const screen = Router.getCurrentScreen?.();
    screen?.stopTrailerPlayback?.();
    screen?.cancelFocusedPosterFlow?.();
    screen?.clearFocusedPosterFlowState?.();
    for (const layer of screen?.container?.querySelectorAll?.(
      ".home-trailer-layer, .home-hero-trailer-layer, .home-poster-trailer-layer"
    ) || [])
      screen?.clearTrailerLayer?.(layer);
    if (typeof screen?.dismissDialogsForAmbient === "function") screen.dismissDialogsForAmbient();
    else {
      screen?.closeOptionDialog?.();
      screen?.closeTextDialog?.();
    }
    // Ask owning dialogs to close themselves, preserving their own focus/state cleanup.
    document.dispatchEvent(new CustomEvent("nuvio:ambient-shown"));
    this.previousScreen = screen;
    this.previousProfileId = ProfileManager.getActiveProfileId();
    this.previousFocus = document.activeElement;
    // Android hides the on-screen keyboard when Ambient Mode starts. On TVs the
    // keyboard follows the focused text field, so release it; the field keeps
    // its D-pad highlight and is not refocused afterwards, so it stays closed.
    this.previousFocusWasTextEntry = isTextEntryElement(this.previousFocus);
    if (this.previousFocusWasTextEntry) this.previousFocus.blur?.();
    const root = document.createElement("div");
    root.className = "ambient-mode";
    root.setAttribute("role", "presentation");
    document.body.appendChild(root);
    this.root = root;
    root.style.cssText = "display:flex;align-items:center;justify-content:center;background:rgba(34,35,38,.94)";
    const logo = document.createElement("img");
    logo.src = "./assets/brand/app_logo_mark.png";
    logo.alt = "";
    logo.style.cssText = "width:13vw;opacity:.14";
    root.appendChild(logo);
  },
  dismiss() {
    if (Platform.isWebOS()) WebOSPlayerExtensions.stopAmbientKeepAwake();
    if (!this.showing) return;
    this.showing = false;
    this.lastInteraction = now();
    this.root?.remove();
    this.root = null;
    const canRestoreFocus =
      Router.getCurrentScreen?.() === this.previousScreen &&
      ProfileManager.getActiveProfileId() === this.previousProfileId;
    if (canRestoreFocus && this.previousFocusWasTextEntry) {
      // Leave the keyboard closed, as Android does.
    } else if (
      canRestoreFocus &&
      this.previousFocus?.isConnected &&
      this.previousFocus !== document.body &&
      this.previousFocus !== document.documentElement
    ) {
      focusWithoutScroll(this.previousFocus);
    } else if (canRestoreFocus) {
      this.previousScreen?.applyFocus?.();
    }
    this.previousFocus = null;
    this.previousFocusWasTextEntry = false;
    this.previousScreen = null;
    this.previousProfileId = null;
  }
};
