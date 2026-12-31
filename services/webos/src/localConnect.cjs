"use strict";

const crypto = require("crypto");
const http = require("http");
const https = require("https");
const net = require("net");

const maxBody = 16384;

function privateIPv4(address) {
    if (net.isIP(address) !== 4) return false;
    const bytes = address.split(".").map(Number);
    const a = bytes[0];
    const b = bytes[1];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) || (a === 169 && b === 254);
}

function base64url(bytes) {
    return bytes.toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function readJson(message) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let length = 0;
        message.on("data", (chunk) => {
            length += chunk.length;
            if (length > maxBody) message.destroy(new Error("Connect message exceeds size limit"));
            else chunks.push(chunk);
        });
        message.on("error", reject);
        message.on("end", () => {
            try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
            catch (error) { reject(error); }
        });
    });
}

function post(offer, method, body) {
    const bytes = Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
        const request = https.request({
            hostname: offer.host,
            port: 47653,
            path: "/lan-connect/" + method,
            method: "POST",
            ca: offer.certificate,
            rejectUnauthorized: true,
            agent: false,
            headers: { "Content-Type": "application/json", "Content-Length": bytes.length }
        }, (response) => {
            if (response.statusCode !== 200) {
                response.resume();
                reject(new Error("Local controller declined the request"));
            } else {
                readJson(response).then(resolve, reject);
            }
        });
        request.setTimeout(4000, () => request.destroy(new Error("Local controller timed out")));
        request.on("error", reject);
        request.end(bytes);
    });
}

function authenticateOffer(request, source, challenge) {
    if (!challenge || Date.now() >= challenge.expires || !privateIPv4(source) ||
        !request || typeof request.ticket !== "string" || request.ticket.length > 12000 ||
        typeof request.proof !== "string" || !/^[a-f0-9]{64}$/.test(request.proof)) return null;
    const mac = (domain) => crypto.createHmac("sha256", challenge.key)
        .update(domain + "." + request.ticket).digest();
    if (!crypto.timingSafeEqual(mac("roostertv-roku-guest-v1"), Buffer.from(request.proof, "hex"))) return null;
    const offer = readOffer(request.ticket, source);
    return offer && Object.assign(offer, { secret: base64url(mac("roostertv-roku-poll-v1")) });
}

function readOffer(ticket, source) {
    if (typeof ticket !== "string" || ticket.length > 12000) return null;
    const offer = JSON.parse(Buffer.from(ticket, "base64").toString("utf8"));
    if (offer.v !== 1 || offer.host !== source || offer.port !== 47653 ||
        typeof offer.nonce !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(offer.nonce) ||
        typeof offer.certificate !== "string" || offer.certificate.length > 4096 ||
        !/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\r?\n?$/.test(offer.certificate)) return null;
    return offer;
}

/** Reverse HTTPS receiver for Smart TVs. The guest-code protocol matches the Roku receiver. */
function createLocalConnectReceiver(address, command, account, product) {
    if (!privateIPv4(address)) throw new Error("A private IPv4 address is required");
    let challenge;
    let session;
    let timer;
    let closed = false;
    const accountChallenges = new Map();

    function disconnect() {
        clearTimeout(timer);
        session = undefined;
    }

    function startSession(offer, authorization) {
        session = { offer, authorization, sequence: 0 };
        const active = session;
        timer = setTimeout(() => poll(active), 0);
    }

    async function poll(active) {
        if (session !== active || closed) return;
        try {
            if (active.authorization && !active.authorization.stillAuthorized()) throw new Error("Account authorization expired");
            if (!active.credential) {
                const credential = active.authorization
                    ? await post(active.offer, "pair-account", active.authorization.proof)
                    : await post(active.offer, "pair", { secret: active.offer.secret });
                if (!credential || typeof credential.controllerId !== "string" || typeof credential.token !== "string") {
                    throw new Error("Missing controller credential");
                }
                active.credential = credential;
            } else {
                const next = await post(active.offer, "poll", active.credential);
                if (session !== active || closed) return;
                if (active.authorization && !active.authorization.stillAuthorized()) throw new Error("Account authorization expired");
                if (next.command) {
                    if (!Number.isSafeInteger(next.seq) || next.seq <= active.sequence) throw new Error("Stale command");
                    active.sequence = next.seq;
                    const result = await command(next.command);
                    if (session === active && !closed) {
                        await post(active.offer, "reply", Object.assign({}, active.credential, { seq: next.seq, result }));
                    }
                }
            }
        } catch (_) {
            if (session === active) disconnect();
            return;
        }
        if (session === active && !closed) timer = setTimeout(() => poll(active), 900);
    }

    const server = http.createServer(async (request, response) => {
        let status = 404;
        let reply;
        try {
            const source = request.socket.remoteAddress;
            if (privateIPv4(source) && request.method === "GET" && request.url === "/lan-connect/identity") {
                status = 200;
                reply = { v: 1, name: "RoosterTV " + product, transport: "roku-https-poll", account: "reverse-v1" };
            } else if (account && account.current() && privateIPv4(source) &&
                request.method === "GET" && request.url === "/lan-connect/account-challenge") {
                const now = Date.now();
                for (const [peer, entry] of accountChallenges) {
                    if (entry.expires <= now) accountChallenges.delete(peer);
                }
                const entry = accountChallenges.get(source);
                if (entry || accountChallenges.size < 32) {
                    const fresh = entry || { nonce: base64url(crypto.randomBytes(32)), expires: now + 15000 };
                    accountChallenges.set(source, fresh);
                    status = 200;
                    reply = { nonce: fresh.nonce };
                } else {
                    status = 429;
                }
            } else if (account && privateIPv4(source) &&
                request.method === "POST" && request.url === "/lan-connect/account-probe") {
                status = 403;
                const length = Number(request.headers["content-length"]);
                if (Number.isInteger(length) && length > 0 && length <= maxBody && !request.headers["transfer-encoding"]) {
                    const payload = await readJson(request);
                    const entry = accountChallenges.get(source);
                    if (entry && entry.expires > Date.now() && entry.nonce === payload.nonce) {
                        accountChallenges.delete(source);
                        const authorization = account.answer(payload, address, entry.nonce);
                        if (authorization) {
                            reply = authorization.proof;
                            status = 200;
                        }
                    }
                }
            } else if (account && privateIPv4(source) &&
                request.method === "POST" && request.url === "/lan-connect/account-open") {
                status = 403;
                const length = Number(request.headers["content-length"]);
                if (!session && Number.isInteger(length) && length > 0 && length <= maxBody && !request.headers["transfer-encoding"]) {
                    const payload = await readJson(request);
                    const entry = accountChallenges.get(source);
                    const offer = readOffer(payload.ticket, source);
                    if (!session && !closed && entry && entry.expires > Date.now() &&
                        entry.nonce === payload.nonce && offer && offer.nonce === payload.clientNonce) {
                        accountChallenges.delete(source);
                        const authorization = account.answer(payload, address, entry.nonce, payload.ticket);
                        if (authorization) {
                            challenge = undefined;
                            startSession(offer, authorization);
                            status = 200;
                        }
                    }
                }
            } else if (request.method === "POST" && request.url === "/lan-connect/guest") {
                status = 403;
                const length = Number(request.headers["content-length"]);
                if (!session && Number.isInteger(length) && length > 0 && length <= maxBody &&
                    !request.headers["transfer-encoding"]) {
                    const payload = await readJson(request);
                    const offer = authenticateOffer(payload, request.socket.remoteAddress, challenge);
                    if (offer && !session && !closed) {
                        challenge = undefined;
                        startSession(offer);
                        status = 200;
                    }
                }
            }
        } catch (_) {
            status = 403;
        }
        const body = status === 200 ? JSON.stringify(reply || { ok: true }) : '{"ok":false}';
        response.writeHead(status, {
            "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body),
            "Cache-Control": "no-store", Connection: "close"
        });
        response.end(body);
    });
    server.setTimeout(4000, (socket) => socket.destroy());

    return {
        listen() {
            return new Promise((resolve, reject) => {
                server.once("error", reject);
                server.listen(47654, address, () => {
                    server.removeListener("error", reject);
                    resolve();
                });
            });
        },
        showGuestCode() {
            const key = crypto.randomBytes(16);
            key[6] = (key[6] & 15) | 64;
            key[8] = (key[8] & 63) | 128;
            challenge = { key, expires: Date.now() + 120000 };
            return "RR1-" + key.toString("hex");
        },
        connected() { return Boolean(session && session.credential); },
        disconnect() {
            challenge = undefined;
            accountChallenges.clear();
            disconnect();
        },
        close() {
            closed = true;
            challenge = undefined;
            accountChallenges.clear();
            disconnect();
            server.close();
        }
    };
}

module.exports = { createLocalConnectReceiver, privateIPv4 };
