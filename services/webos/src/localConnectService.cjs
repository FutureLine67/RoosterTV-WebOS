"use strict";

const crypto = require("crypto");
const os = require("os");
const transport = require("./localConnect.cjs");
const createLocalConnectReceiver = transport.createLocalConnectReceiver;
const privateIPv4 = transport.privateIPv4;
const advertise = require("./localConnectDiscovery.cjs").advertise;
const createLocalConnectAccount = require("./localConnectAccount.cjs").createLocalConnectAccount;

function registerLocalConnect(service, product) {
    product = product || "LG";
    const account = createLocalConnectAccount();
    let receiver;
    let boundAddress;
    let startup;
    let advertisement;
    let lastAdvertisementStart = 0;
    let command;
    let lease;
    let accountGeneration;

    function stop() {
        clearTimeout(lease);
        if (advertisement) advertisement.stop();
        advertisement = undefined;
        lastAdvertisementStart = 0;
        if (receiver) receiver.close();
        receiver = undefined;
        boundAddress = undefined;
        if (command) command.finish({ status: "unavailable" });
        account.clear();
    }

    function refreshLease() {
        clearTimeout(lease);
        lease = setTimeout(stop, 10000);
    }

    async function start() {
        if (startup) return startup;
        const interfaces = os.networkInterfaces();
        const localAddresses = Object.keys(interfaces).reduce((all, key) => all.concat(interfaces[key]), [])
            .filter((entry) => !entry.internal && privateIPv4(entry.address))
            .map((entry) => entry.address);
        if (receiver && localAddresses.indexOf(boundAddress) !== -1) {
            if (advertisement.isClosed() && Date.now() - lastAdvertisementStart >= 5000) {
                lastAdvertisementStart = Date.now();
                advertisement = advertise(boundAddress, product);
            }
            return;
        }
        if (receiver) stop();
        const address = localAddresses[0];
        if (!address) throw new Error("No local network address");
        const pending = createLocalConnectReceiver(address, (body) => new Promise((resolve) => {
            const id = crypto.randomBytes(16).toString("hex");
            const timeout = setTimeout(() => finish({ status: "unavailable" }), 8000);
            function finish(result) {
                clearTimeout(timeout);
                if (command && command.id === id) command = undefined;
                resolve(result);
            }
            command = { id, body, finish };
        }), account, product);
        startup = pending.listen().then(() => {
            receiver = pending;
            boundAddress = address;
            lastAdvertisementStart = Date.now();
            advertisement = advertise(address, product);
            refreshLease();
        }).catch((error) => {
            pending.close();
            throw error;
        });
        try { await startup; }
        finally { startup = undefined; }
    }

    service.register("localConnectPoll", async (message) => {
        try {
            await start();
            refreshLease();
            const payload = message.payload || {};
            if (payload.accountGeneration !== accountGeneration) {
                account.clear();
                accountGeneration = payload.accountGeneration;
            }
            if (payload.accountSignedIn !== true) account.clear();
            else if (typeof payload.deviceCredential === "string") account.install(payload.deviceCredential);
            if (command && payload.id === command.id && payload.result && typeof payload.result === "object") {
                command.finish(payload.result);
            }
            const next = command ? { id: command.id, body: command.body } : null;
            const identity = account.current();
            const refreshAccount = !identity || identity.expires < Math.floor(Date.now() / 1000) + 60;
            message.respond({
                returnValue: true,
                connected: receiver.connected(),
                next,
                accountKey: payload.accountSignedIn === true && refreshAccount ? account.publicKey : null
            });
        } catch (_) {
            stop();
            message.respond({ returnValue: false, errorText: "Local Connect unavailable" });
        }
    });
    service.register("localConnectGuestCode", async (message) => {
        try {
            await start();
            refreshLease();
            message.respond({ returnValue: true, code: receiver.showGuestCode() });
        } catch (_) {
            message.respond({ returnValue: false, errorText: "Could not show the local guest code" });
        }
    });
    service.register("localConnectDisconnect", (message) => {
        if (receiver) receiver.disconnect();
        if (command) command.finish({ status: "unavailable" });
        message.respond({ returnValue: true });
    });

    return stop;
}

module.exports = { registerLocalConnect };
