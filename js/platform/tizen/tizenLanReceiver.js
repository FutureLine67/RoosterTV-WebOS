import { TizenPluginService } from "./tizenPluginService.js";
import { startNativeLanReceiver } from "../webos/webosLanReceiver.js";
import { createLanIdentifier } from "../../connect/protocol.js";

let available = false;
let portSetup;
let remotePort;
let localPort;
const pending = new Map();

function receive(items, remote) {
    if (!remote?.isTrusted || remote.appId !== remotePort?.appId) return;
    try {
        const { id, result } = JSON.parse(items.find(item => item.key === "result")?.value);
        pending.get(id)?.(result);
    } catch (_) {}
}

async function preparePorts() {
    const api = globalThis.tizen?.messageport;
    const id = globalThis.__NUVIO_TIZEN_PLUGIN_SERVICE_ID__;
    if (!id || !api?.requestTrustedRemoteMessagePort || !api?.requestTrustedLocalMessagePort) {
        throw new Error("Trusted message ports are unavailable");
    }
    if ((await TizenPluginService.ensureStarted()).status !== "success") {
        throw new Error("Tizen companion service is unavailable");
    }
    remotePort = api.requestTrustedRemoteMessagePort(id, "RoosterTVConnect");
    localPort = api.requestTrustedLocalMessagePort("RoosterTVConnectUI");
    localPort.addMessagePortListener(receive);
}

async function request(method, payload = {}) {
    portSetup ||= preparePorts().catch(error => { portSetup = null; throw error; });
    await portSetup;
    const id = createLanIdentifier();
    return new Promise((resolve, reject) => {
        function finish(callback, value) {
            clearTimeout(timer);
            pending.delete(id);
            callback(value);
        }
        const timer = setTimeout(() => finish(reject, new Error("Tizen Connect service timed out")), 2000);
        pending.set(id, result => result?.returnValue
            ? finish(resolve, result)
            : finish(reject, new Error("Tizen Connect service declined the request")));
        try {
            remotePort.sendMessage([{ key: "request", value: JSON.stringify({ id, method, payload }) }], localPort);
        } catch (error) {
            finish(reject, error);
        }
    });
}

export function startTizenLanReceiver(apply) {
    if (globalThis.tizen?.messageport?.requestTrustedRemoteMessagePort) {
        startNativeLanReceiver(apply, request, ready => { available = ready; });
    }
}
export const tizenLanConnectAvailable = () => available;
export const requestTizenGuestCode = () => request("localConnectGuestCode");
export const disconnectTizenController = () => request("localConnectDisconnect");
