"use strict";

const dgram = require("dgram");

const group = "224.0.0.251";
const service = "_roostertv-connect._tcp.local";

function dnsName(name) {
    return Buffer.concat(name.split(".").map((label) => {
        const bytes = Buffer.from(label, "utf8");
        if (!bytes.length || bytes.length > 63) throw new Error("Invalid DNS-SD label");
        return Buffer.concat([Buffer.from([bytes.length]), bytes]);
    }).concat(Buffer.from([0])));
}

function record(name, type, flush, data) {
    const meta = Buffer.alloc(10);
    meta.writeUInt16BE(type);
    meta.writeUInt16BE(flush ? 0x8001 : 1, 2);
    meta.writeUInt32BE(15, 4);
    meta.writeUInt16BE(data.length, 8);
    return Buffer.concat([dnsName(name), meta, data]);
}

function advertisement(address, product) {
    const suffix = address.replace(/\./g, "-");
    const instance = "RoosterTV " + product + " " + suffix + "." + service;
    const host = "roostertv-" + product.toLowerCase() + "-" + suffix + ".local";
    const srv = Buffer.alloc(6);
    srv.writeUInt16BE(47654, 4);
    const txt = Buffer.concat(["v=1", "transport=roku-https-poll", "pairing=guest-code", "account=reverse-v1"].map((text) =>
        Buffer.concat([Buffer.from([text.length]), Buffer.from(text)])
    ));
    const header = Buffer.alloc(12);
    header.writeUInt16BE(0x8400, 2);
    header.writeUInt16BE(4, 6);
    return Buffer.concat([
        header, record(service, 12, false, dnsName(instance)),
        record(instance, 33, true, Buffer.concat([srv, dnsName(host)])),
        record(instance, 16, true, txt),
        record(host, 1, true, Buffer.from(address.split(".").map(Number)))
    ]);
}

function advertise(address, product) {
    const packet = advertisement(address, product);
    const query = dnsName(service);
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    let interval;
    let last = 0;
    let active = false;
    let closed = false;
    function announce() {
        if (!active || Date.now() - last < 250) return;
        last = Date.now();
        socket.send(packet, 5353, group, () => {});
    }
    function stop() {
        if (closed) return;
        closed = true;
        active = false;
        clearInterval(interval);
        try { socket.close(); } catch (_) {}
    }
    socket.on("error", stop);
    socket.on("message", (message) => {
        if (message.length >= 12 && (message[2] & 128) === 0 &&
            message.toString("latin1", 12).toLowerCase().indexOf(query.toString("latin1")) >= 0) announce();
    });
    socket.bind(5353, () => {
        try {
            socket.addMembership(group, address);
            socket.setMulticastInterface(address);
            socket.setMulticastTTL(255);
            active = true;
            announce();
            interval = setInterval(announce, 5000);
        } catch (_) { stop(); }
    });
    return { stop, isClosed: () => closed };
}

module.exports = { advertise, advertisement };
