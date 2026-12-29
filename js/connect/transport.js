// Outbound HTTPS transport for the Connect receiver.
// Uses fetch when AbortController exists; otherwise XMLHttpRequest with an
// explicit deadline and cancellation. No TLS bypass or ambient cookies.

export function createXhrTransport(win, options = {}) {
  const timeoutMs = options.defaultTimeoutMs || 30000;
  return {
    kind: "xhr",
    request(request) {
      let xhr = null;
      let settled = false;
      let timer = 0;
      let rejectRef = null;
      const promise = new Promise((resolve, reject) => {
        rejectRef = reject;
        try {
          xhr = new win.XMLHttpRequest();
          xhr.open(request.method || "POST", request.url, true);
          xhr.timeout = Number(request.timeoutMs) > 0 ? Number(request.timeoutMs) : timeoutMs;
          xhr.withCredentials = false;
          const headers = request.headers || {};
          for (const name of Object.keys(headers)) {
            if (headers[name] !== undefined && headers[name] !== null) {
              xhr.setRequestHeader(name, String(headers[name]));
            }
          }
          const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            if (timer) win.clearTimeout(timer);
            fn(value);
          };
          xhr.onreadystatechange = () => {
            if (xhr.readyState !== 4 || settled) return;
            const status = Number(xhr.status) || 0;
            if (status === 0) {
              finish(reject, new Error("Network request failed."));
              return;
            }
            finish(resolve, { status, text: String(xhr.responseText || "") });
          };
          xhr.onerror = () => finish(reject, new Error("Network request failed."));
          xhr.ontimeout = () => finish(reject, new Error("Network request timed out."));
          xhr.onabort = () => finish(reject, new Error("Network request aborted."));
          if (request.body !== undefined && request.body !== null) {
            xhr.send(String(request.body));
          } else {
            xhr.send();
          }
          timer = win.setTimeout(() => {
            try { xhr.abort(); } catch (_) {}
            finish(reject, new Error("Network request timed out."));
          }, xhr.timeout + 1500);
        } catch (error) {
          if (rejectRef) rejectRef(error);
        }
      });
      promise.abort = () => {
        if (settled) return;
        settled = true;
        if (timer) win.clearTimeout(timer);
        try { if (xhr) xhr.abort(); } catch (_) {}
        if (rejectRef) rejectRef(new Error("Network request aborted."));
      };
      return promise;
    }
  };
}

export function createFetchTransport(win, options = {}) {
  const timeoutMs = options.defaultTimeoutMs || 30000;
  return {
    kind: "fetch",
    request(request) {
      const controller = new win.AbortController();
      const timeout = Number(request.timeoutMs) > 0 ? Number(request.timeoutMs) : timeoutMs;
      let timer = 0;
      const promise = win.fetch(request.url, {
        method: request.method || "POST",
        headers: request.headers || {},
        body: request.body === undefined ? undefined : String(request.body),
        credentials: "omit",
        cache: "no-store",
        signal: controller.signal
      }).then(async (response) => ({
        status: response.status,
        text: await response.text()
      })).catch((error) => {
        if (error && error.name === "AbortError") throw new Error("Network request aborted.");
        throw new Error("Network request failed.");
      });
      const wrapped = new Promise((resolve, reject) => {
        timer = win.setTimeout(() => {
          try { controller.abort(); } catch (_) {}
          reject(new Error("Network request timed out."));
        }, timeout + 1500);
        promise.then(
          (value) => { win.clearTimeout(timer); resolve(value); },
          (error) => { win.clearTimeout(timer); reject(error); }
        );
      });
      wrapped.abort = () => {
        win.clearTimeout(timer);
        try { controller.abort(); } catch (_) {}
      };
      return wrapped;
    }
  };
}

export function createConnectTransport(win, options = {}) {
  if (win && win.__NUVIO_CONNECT_LAN_ONLY__ === true) {
    return {
      kind: "lan-only",
      request() {
        const result = Promise.reject(new Error("Rooster TV Connect uses the local network."));
        result.abort = () => {};
        return result;
      }
    };
  }
  if (win && typeof win.fetch === "function" && typeof win.AbortController === "function") {
    return createFetchTransport(win, options);
  }
  if (win && typeof win.XMLHttpRequest === "function") {
    return createXhrTransport(win, options);
  }
  throw new Error("This TV has no HTTPS transport for Connect.");
}
