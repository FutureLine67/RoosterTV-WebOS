const MAX_DESCRIPTION = 32_768;
const MAX_MESSAGE = 65_536;
const label = "roostertv-connect-v1";

function localAddress(value) {
    if (/^[a-z0-9-]{1,63}\.local$/i.test(value)) return true;
    const octets = value.split(".");
    if (octets.length !== 4 || octets.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return false;
    const [a, b] = octets.map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) || (a === 169 && b === 254);
}

export function localPairingDescription(description, type) {
    if (!description || description.type !== type || typeof description.sdp !== "string" ||
        description.sdp.length > MAX_DESCRIPTION) throw new Error("Invalid local pairing description.");
    const lines = description.sdp.split(/\r?\n/);
    const candidates = lines.filter(line => line.startsWith("a=candidate:"));
    const hostCandidates = candidates.filter(line => {
        const fields = line.trim().split(/\s+/);
        return fields[6] === "typ" && fields[7] === "host" && localAddress(fields[4] || "");
    });
    if (!hostCandidates.length) throw new Error("No reachable local candidate was advertised.");
    const keep = new Set(hostCandidates);
    return { type, sdp: lines.filter(line => !line.startsWith("a=candidate:") || keep.has(line)).join("\r\n") };
}

function awaitGathering(peer) {
    if (peer.iceGatheringState === "complete") return Promise.resolve();
    return new Promise((resolve, reject) => {
        function finish() {
            clearTimeout(timeout);
            peer.removeEventListener("icegatheringstatechange", changed);
        }
        function changed() {
            if (peer.iceGatheringState !== "complete") return;
            finish();
            resolve();
        }
        const timeout = setTimeout(() => { finish(); reject(new Error("Local discovery timed out.")); }, 5000);
        peer.addEventListener("icegatheringstatechange", changed);
        changed();
    });
}

/**
 * Manual, out-of-band SDP exchange. Pairing descriptions must be shown by
 * one device and supplied directly to the other; there is no signaling server.
 */
export function createLanPeer({ RTCPeer = globalThis.RTCPeerConnection, onChannel } = {}) {
    if (typeof RTCPeer !== "function") throw new Error("Local peer connections are unavailable.");
    const peer = new RTCPeer({ iceServers: [], iceTransportPolicy: "all" });
    let negotiationStarted = false;
    let lane;
    function accept(channel) {
        if (lane || channel.label !== label || !channel.ordered ||
            channel.maxRetransmits != null || channel.maxPacketLifeTime != null) {
            channel.close();
            return;
        }
        lane = channel;
        onChannel?.(channel);
    }
    async function publish(description) {
        await peer.setLocalDescription(description);
        await awaitGathering(peer);
        return localPairingDescription(peer.localDescription, description.type);
    }
    peer.addEventListener("datachannel", event => accept(event.channel));
    return {
        async offer() {
            if (negotiationStarted) throw new Error("This local pairing is already in progress.");
            negotiationStarted = true;
            accept(peer.createDataChannel(label, { ordered: true }));
            return publish(await peer.createOffer());
        },
        async answer(offer) {
            if (negotiationStarted) throw new Error("This local pairing is already in progress.");
            negotiationStarted = true;
            await peer.setRemoteDescription(localPairingDescription(offer, "offer"));
            return publish(await peer.createAnswer());
        },
        async confirm(answer) {
            if (peer.signalingState !== "have-local-offer") throw new Error("No local offer is pending.");
            await peer.setRemoteDescription(localPairingDescription(answer, "answer"));
        },
        send(message) {
            const text = JSON.stringify(message);
            if (typeof text !== "string" || new TextEncoder().encode(text).byteLength > MAX_MESSAGE) {
                throw new Error("Local Connect message is too large.");
            }
            if (lane?.readyState !== "open") throw new Error("Local Connect is disconnected.");
            lane.send(text);
        },
        close() { peer.close(); }
    };
}
