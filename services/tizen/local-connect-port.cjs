"use strict";

const crypto = require("crypto");
const registerLocalConnect = require("../webos/src/localConnectService.cjs").registerLocalConnect;

function startTrustedPort(messageport) {
    if (!messageport || typeof messageport.requestTrustedLocalMessagePort !== "function" ||
        typeof crypto.timingSafeEqual !== "function" || typeof Buffer.from !== "function") return null;
    const methods = new Map();
    const port = messageport.requestTrustedLocalMessagePort("RoosterTVConnect");
    const stop = registerLocalConnect({ register(name, fn) { methods.set(name, fn); } }, "Samsung");
    const listener = port.addMessagePortListener((items, remote) => {
        if (!remote || remote.isTrusted !== true || !Array.isArray(items)) return;
        const field = items.find((item) => item.key === "request");
        if (!field || typeof field.value !== "string" || field.value.length > 16384) return;
        let request;
        try { request = JSON.parse(field.value); } catch (_) { return; }
        if (!request || typeof request.id !== "string" || request.id.length > 64 || !methods.has(request.method)) return;
        methods.get(request.method)({
            payload: request.payload,
            respond(result) {
                try { remote.sendMessage([{key: "result", value: JSON.stringify({ id: request.id, result })}]); }
                catch (_) { /* The app may have closed before the response. */ }
            }
        });
    });
    return () => {
        port.removeMessagePortListener(listener);
        stop();
    };
}

module.exports = { startTrustedPort };
