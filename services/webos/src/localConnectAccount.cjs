"use strict";

const crypto = require("crypto");

const issuer = "-----BEGIN PUBLIC KEY-----\n" +
    "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAELeHAIwrSEi9ysgciMx3iPltJb3GH7fyFuQrHWwSBOHlQTty6AX0l07oniTev/keX3CXe5dZsHOVYQmHNPFyiMg\n" +
    "-----END PUBLIC KEY-----\n";

function encode(bytes) {
    return bytes.toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function decode(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid base64url");
    const bytes = Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (encode(bytes) !== value) throw new Error("Noncanonical base64url");
    return bytes;
}

function derInteger(bytes) {
    let offset = 0;
    while (offset < bytes.length - 1 && bytes[offset] === 0) offset++;
    const value = bytes.slice(offset);
    const padded = value[0] >= 128;
    return Buffer.concat([Buffer.from([2, value.length + Number(padded)]),
        padded ? Buffer.from([0]) : Buffer.alloc(0), value]);
}

function pem(label, der) {
    return "-----BEGIN " + label + "-----\n" +
        der.toString("base64").match(/.{1,64}/g).join("\n") +
        "\n-----END " + label + "-----\n";
}

function publicKeyPem(key) {
    // SubjectPublicKeyInfo for id-ecPublicKey with the prime256v1 parameters.
    return pem("PUBLIC KEY", Buffer.concat([
        Buffer.from("3059301306072a8648ce3d020106082a8648ce3d03010703420004", "hex"),
        decode(key.x), decode(key.y)
    ]));
}

function accountTranscript(role, address, nonce, clientNonce, credential, ticket) {
    const fingerprint = encode(crypto.createHash("sha256").update(credential).digest());
    const fields = ["roostertv-reverse-account-v1", role, address, nonce, clientNonce, fingerprint];
    if (ticket) fields.push(encode(crypto.createHash("sha256").update(ticket).digest()));
    return fields.join(".");
}

function verifyDeviceCredential(token) {
    if (typeof token !== "string" || token.length > 2048) return null;
    try {
        const parts = token.split(".");
        if (parts.length !== 3) return null;
        const header = JSON.parse(decode(parts[0]).toString("utf8"));
        const signature = decode(parts[2]);
        if (header.alg !== "ES256" || header.typ !== "roostertv-device+jwt" || signature.length !== 64) return null;
        const pair = Buffer.concat([derInteger(signature.slice(0, 32)), derInteger(signature.slice(32))]);
        const der = Buffer.concat([Buffer.from([48, pair.length]), pair]);
        const verifier = crypto.createVerify("SHA256");
        verifier.update(parts[0] + "." + parts[1]);
        if (!verifier.verify(issuer, der)) return null;
        const claims = JSON.parse(decode(parts[1]).toString("utf8"));
        const now = Math.floor(Date.now() / 1000);
        const key = claims.cnf.jwk;
        if (claims.iss !== "https://api.roostertv.app" || claims.aud !== "roostertv-local-device" ||
            decode(claims.sub).length !== 32 || !Number.isSafeInteger(claims.iat) ||
            !Number.isSafeInteger(claims.exp) || claims.iat < now - 900 || claims.iat > now + 30 ||
            claims.exp <= now || claims.exp > claims.iat + 900 ||
            key.kty !== "EC" || key.crv !== "P-256" || decode(key.x).length !== 32 || decode(key.y).length !== 32) return null;
        return { key, subject: claims.sub, expires: claims.exp };
    } catch (_) {
        return null;
    }
}

function createLocalConnectAccount() {
    let key;
    let identity = null;
    return {
        get publicKey() {
            // Node 8 supplies P-256 key generation through createECDH.
            // The private key stays in the native service.
            try {
                if (!key) {
                    const generated = crypto.createECDH("prime256v1");
                    generated.generateKeys();
                    key = generated;
                }
                const point = key.getPublicKey();
                return { kty: "EC", crv: "P-256", x: encode(point.slice(1, 33)), y: encode(point.slice(33)) };
            } catch (_) {
                return null;
            }
        },
        install(token) {
            const credential = verifyDeviceCredential(token);
            const publicKey = this.publicKey;
            identity = credential && publicKey && credential.key.x === publicKey.x && credential.key.y === publicKey.y
                ? { token, subject: credential.subject, expires: credential.expires }
                : null;
            return identity !== null;
        },
        current() {
            return identity && identity.expires > Math.floor(Date.now() / 1000) ? identity : null;
        },
        answer(request, address, nonce, ticket) {
            const local = this.current();
            if (!local || !request || typeof request.proof !== "string" || request.proof.length > 100 ||
                typeof request.clientNonce !== "string" || request.clientNonce.length !== 43 ||
                decode(request.clientNonce).length !== 32) return null;
            const controller = verifyDeviceCredential(request.credential);
            if (!controller || controller.subject !== local.subject) return null;
            const verifier = crypto.createVerify("SHA256");
            verifier.update(accountTranscript("controller", address, nonce, request.clientNonce, request.credential, ticket));
            if (!verifier.verify(publicKeyPem(controller.key), decode(request.proof))) return null;

            // SEC1 ECPrivateKey with a P-256 scalar and named-curve parameters.
            const scalar = key.getPrivateKey();
            const padded = Buffer.alloc(32);
            scalar.copy(padded, padded.length - scalar.length);
            const privateKey = pem("EC PRIVATE KEY", Buffer.concat([
                Buffer.from("30310201010420", "hex"), padded,
                Buffer.from("a00a06082a8648ce3d030107", "hex")
            ]));
            const signer = crypto.createSign("SHA256");
            signer.update(accountTranscript("receiver", address, nonce, request.clientNonce, local.token, ticket));
            return {
                proof: { credential: local.token, proof: encode(signer.sign(privateKey)) },
                stillAuthorized: () => {
                    const current = this.current();
                    return current && current.subject === controller.subject &&
                        controller.expires > Math.floor(Date.now() / 1000);
                }
            };
        },
        clear() { identity = null; }
    };
}

module.exports = { createLocalConnectAccount };
