import {
    isWebOsCompanionServiceAvailable,
    requestWebOsCompanionService
} from "./webosCompanionService.js";
import { WebOsLunaService } from "./webosLunaService.js";

async function request(method, parameters = {}) {
    const options = { method, parameters, timeoutMs: 3000 };
    const payload = globalThis.__NUVIO_CONNECT_PRODUCT__ === "connect"
        ? await WebOsLunaService.request("luna://cc.nolanslab.roostertv.connect.service", options)
        : (await requestWebOsCompanionService(options)).payload;
    if (!payload?.returnValue) throw new Error("Local TV service is unavailable");
    return payload;
}

export function webOsLanConnectAvailable() {
    return isWebOsCompanionServiceAvailable();
}

export function requestWebOsGuestCode() {
    return request("localConnectGuestCode");
}

export function disconnectWebOsController() {
    return request("localConnectDisconnect");
}

export function startWebOsLanReceiver(apply) {
    if (webOsLanConnectAvailable()) startNativeLanReceiver(apply, request);
}

export function startNativeLanReceiver(apply, send, onAvailable = () => {}) {
    let lastResult = {};
    let stopped = false;
    globalThis.addEventListener("pagehide", () => { stopped = true; }, { once: true });

    async function tick() {
        if (stopped) return;
        let delay = 500;
        if (!document.hidden) {
            try {
                const { next } = await send("localConnectPoll", lastResult);
                onAvailable(true);
                if (next && next.id !== lastResult.id) {
                    let result;
                    try { result = await apply(next.body); }
                    catch (_) { result = { status: "unavailable" }; }
                    lastResult = { id: next.id, result };
                } else if (!next) {
                    lastResult = {};
                }
            } catch (_) {
                onAvailable(false);
                // Resend the result if the companion did not receive the acknowledgement.
                delay = 3000;
            }
        }
        if (!stopped) setTimeout(tick, delay);
    }

    void tick();
}
