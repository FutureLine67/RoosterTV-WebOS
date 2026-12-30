import {
    isWebOsCompanionServiceAvailable,
    requestWebOsCompanionService
} from "./webosCompanionService.js";

async function request(method, parameters = {}) {
    const { payload } = await requestWebOsCompanionService({ method, parameters, timeoutMs: 3000 });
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
    if (!webOsLanConnectAvailable()) return;
    let lastResult = {};
    let stopped = false;
    globalThis.addEventListener("pagehide", () => { stopped = true; }, { once: true });

    async function tick() {
        if (stopped) return;
        if (!document.hidden) {
            try {
                const { next } = await request("localConnectPoll", lastResult);
                if (next && next.id !== lastResult.id) {
                    let result;
                    try { result = await apply(next.body); }
                    catch (_) { result = { status: "unavailable" }; }
                    lastResult = { id: next.id, result };
                } else if (!next) {
                    lastResult = {};
                }
            } catch (_) {
                lastResult = {};
            }
        }
        if (!stopped) setTimeout(tick, 500);
    }

    void tick();
}
