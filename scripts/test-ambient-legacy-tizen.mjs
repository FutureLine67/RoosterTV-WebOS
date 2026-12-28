import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source =
  (await readFile(new URL("../js/ui/ambient/ambientMode.js", import.meta.url), "utf8"))
    .replace(/^import .*;$/gm, "")
    .replace(/export const /g, "const ") + "\nglobalThis.subject = AmbientMode;";

for (const nativeAbort of [false, true]) {
  const timers = new Map();
  let timerId = 0;
  const images = [];
  const loads = [];
  const element = () => ({
    children: [],
    style: { setProperty() {} },
    classList: {
      values: new Set(),
      add(value) {
        this.values.add(value);
      },
      contains(value) {
        return this.values.has(value);
      }
    },
    isConnected: true,
    getBoundingClientRect: () => ({ width: 1920, height: 1080 }),
    setAttribute() {},
    appendChild(child) {
      this.children.push(child);
    },
    remove() {},
    set textContent(value) {
      this.children = [];
      this.text = value;
    }
  });
  let focusRestored = 0;
  let trailersStopped = 0;
  const screen = {
    applyFocus() { focusRestored++; },
    stopTrailerPlayback() { trailersStopped++; }
  };
  const context = vm.createContext({
    ...(nativeAbort ? { AbortController } : {}),
    Event,
    Image: class {
      constructor() {
        this.naturalWidth = 1920;
        this.attributes = {};
        this.isConnected = true;
        this.getBoundingClientRect = () => ({ width: 1920, height: 1080 });
        images.push(this);
      }
      setAttribute(name, value) {
        this.attributes[name] = value;
      }
      removeAttribute(name) {
        delete this.attributes[name];
      }
      remove() {
        this.removed = true;
      }
      set src(value) {
        this.url = value;
      }
    },
    setTimeout(fn, delay) {
      const id = ++timerId;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    performance: { now: () => 1000 },
    console: { warn() {} },
    getComputedStyle: () => ({ opacity: "0" }),
    URL,
    document: {
      hidden: false,
      body: element(),
      activeElement: null,
      createElement: element,
      createDocumentFragment: () => new EventTarget(),
      dispatchEvent() {}
    },
    CustomEvent: Event,
    Platform: { isWebOS: () => false, isTizen: () => true },
    TizenScreenSaver: { block() {}, unblock() {} },
    isAmbientTrailerPlaying: () => false,
    Router: { getCurrent: () => "home", getCurrentScreen: () => screen },
    ProfileManager: { getActiveProfileId: () => "1" },
    AmbientModeStore: { get: () => ({ enabled: true, timeoutMinutes: 5, catalogKeys: [] }) },
    loadAmbientSlides(keys, signal) {
      return new Promise((resolve, reject) => loads.push({ signal, resolve, reject }));
    }
  });
  vm.runInContext(source, context);
  const ambient = context.subject;
  ambient.show();
  const overlay = ambient.root;
  assert.equal(ambient.showing, true);
  assert.equal(overlay.children.length, 1);
  assert.equal(overlay.children[0].src, "./assets/brand/app_logo_mark.png");
  assert.equal(overlay.children[0].alt, "");
  assert.match(overlay.children[0].style.cssText, /opacity:\.14/);
  assert.match(overlay.style.cssText, /background:rgba\(34,35,38,\.94\)/);
  ambient.show();
  assert.equal(ambient.root, overlay);
  assert.equal(loads.length, 0, "idle overlay must not request any catalog");
  assert.equal(images.length, 0, "idle overlay must not preload backdrops");
  ambient.dismiss();
  assert.equal(ambient.showing, false);
  assert.equal(ambient.root, null);
  assert.equal(trailersStopped, 1);
  assert.equal(focusRestored, 1);
  assert.equal(timers.size, 0, "no pending slideshow timers after wake");
}
