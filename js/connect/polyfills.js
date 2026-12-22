// Tiny legacy-safe polyfills for the standalone receiver. The receiver skips
// the full core-js bundle, so it carries only the methods it uses on
// Chromium 38 / Tizen 3 engines.

export function installConnectPolyfills() {
  const AP = typeof Array !== "undefined" ? Array.prototype : null;
  const SP = typeof String !== "undefined" ? String.prototype : null;
  if (AP && !AP.includes) {
    AP.includes = function includes(value, fromIndex) {
      const length = this.length >>> 0;
      let index = Math.max(Number(fromIndex) || 0, 0);
      for (; index < length; index += 1) {
        const item = this[index];
        if (item === value || (item !== item && value !== value)) return true;
      }
      return false;
    };
  }
  if (AP && !AP.find) {
    AP.find = function find(predicate, thisArg) {
      for (let i = 0; i < this.length; i += 1) {
        if (predicate.call(thisArg, this[i], i, this)) return this[i];
      }
      return undefined;
    };
  }
  if (AP && !AP.findIndex) {
    AP.findIndex = function findIndex(predicate, thisArg) {
      for (let i = 0; i < this.length; i += 1) {
        if (predicate.call(thisArg, this[i], i, this)) return i;
      }
      return -1;
    };
  }
  if (SP && !SP.includes) {
    SP.includes = function includes(search, position) {
      return this.indexOf(String(search), Number(position) || 0) !== -1;
    };
  }
  if (SP && !SP.startsWith) {
    SP.startsWith = function startsWith(search, position) {
      const start = Number(position) || 0;
      return this.slice(start, start + String(search).length) === String(search);
    };
  }
  if (typeof Object.assign !== "function") {
    Object.assign = function assign(target) {
      if (target === null || target === undefined) throw new TypeError("Cannot convert undefined or null to object");
      const output = Object(target);
      for (let i = 1; i < arguments.length; i += 1) {
        const source = arguments[i];
        if (source !== null && source !== undefined) {
          for (const key in source) {
            if (Object.prototype.hasOwnProperty.call(source, key)) output[key] = source[key];
          }
        }
      }
      return output;
    };
  }
  if (!Object.entries) {
    Object.entries = function entries(obj) {
      const out = [];
      for (const key in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, key)) out.push([key, obj[key]]);
      }
      return out;
    };
  }
  if (!Object.values) {
    Object.values = function values(obj) {
      const out = [];
      for (const key in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, key)) out.push(obj[key]);
      }
      return out;
    };
  }
  if (!Number.isFinite) {
    Number.isFinite = function isFiniteNumber(value) {
      return typeof value === "number" && isFinite(value);
    };
  }
  if (!Number.isSafeInteger) {
    Number.isSafeInteger = function isSafeIntegerNumber(value) {
      return typeof value === "number" && isFinite(value) && Math.floor(value) === value && Math.abs(value) <= 9007199254740991;
    };
  }
  if (!Number.isInteger) {
    Number.isInteger = function isIntegerNumber(value) {
      return typeof value === "number" && isFinite(value) && Math.floor(value) === value;
    };
  }
}

installConnectPolyfills();
