import {
    isWebOsCompanionServiceAvailable,
    requestWebOsCompanionService
} from "./webosCompanionService.js";
import { WebOsLunaService } from "./webosLunaService.js";
import { AuthManager } from "../../core/auth/authManager.js";
import { SessionStore } from "../../core/storage/sessionStore.js";

const DEVICE_CREDENTIAL_URL = "https://api.roostertv.app/api/account/device-credential";

function accountAccessToken() {
    return SessionStore.isAnonymousSession ? null : SessionStore.accessToken;
}

async function issueReceiverCredential(publicKey, accessToken) {
    const response = await fetch(DEVICE_CREDENTIAL_URL, {
        method: "POST",
        redirect: "error",
        headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
        body: JSON.stringify({ publicKey })
    });
    if (!response.ok) return null;
    const { credential } = await response.json();
    return typeof credential === "string" && credential.length <= 2048 ? credential : null;
}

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
    let nextCredentialAttempt = 0;
    let pendingCredential;
    let pendingCredentialToken;
    let stopped = false;
    globalThis.addEventListener("pagehide", () => { stopped = true; }, { once: true });

    async function tick() {
        if (stopped) return;
        let delay = 500;
        if (!document.hidden) {
            try {
                const accessToken = accountAccessToken();
                const deviceCredential = accessToken && pendingCredentialToken === accessToken
                    ? pendingCredential : undefined;
                const { next, accountKey } = await send("localConnectPoll", {
                    ...lastResult, accountSignedIn: Boolean(accessToken),
                    accountGeneration: AuthManager.sessionGeneration, deviceCredential
                });
                pendingCredential = undefined;
                pendingCredentialToken = undefined;
                if (accountKey && accessToken && Date.now() >= nextCredentialAttempt) {
                    nextCredentialAttempt = Date.now() + 30_000;
                    void issueReceiverCredential(accountKey, accessToken).then(credential => {
                        if (credential && accessToken === accountAccessToken()) {
                            pendingCredential = credential;
                            pendingCredentialToken = accessToken;
                        }
                    }).catch(() => {});
                }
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
