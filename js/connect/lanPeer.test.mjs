import assert from "node:assert/strict";
import test from "node:test";
import { canAutoplayLanPlayback, hasLanPlaybackStarted, setLanPlaybackAutoplay, markLanPlaybackStarted } from "./lanPlayback.js";
import { localPairingDescription } from "./lanPeer.js";
import { serveApprovedLanChannel } from "./lanCommands.js";

test("out-of-band pairing keeps only local host candidates", () => {
    const sdp = [
        "v=0",
        "a=candidate:1 1 udp 100 192.168.4.50 40000 typ host",
        "a=candidate:2 1 udp 100 203.0.113.1 40000 typ host",
        "a=candidate:3 1 udp 100 192.168.4.51 40000 typ relay",
        ""
    ].join("\r\n");
    const result = localPairingDescription({ type: "offer", sdp }, "offer");
    assert.match(result.sdp, /192\.168\.4\.50/);
    assert.doesNotMatch(result.sdp, /203\.0\.113\.1|typ relay/);
    assert.throws(() => localPairingDescription({ type: "offer", sdp: result.sdp.replace("192.168.4.50", "8.8.8.8") }, "offer"));
});

test("an approved channel closes on a replay and does not apply it", async () => {
    const channel = new EventTarget();
    let applied = 0;
    let closed = 0;
    let reply;
    channel.close = () => { closed++; };
    channel.send = value => { reply = JSON.parse(value); };
    serveApprovedLanChannel(channel, { apply: () => { applied++; return { status: "applied" }; } });
    const data = JSON.stringify({ v: 1, seq: 1, requestId: "seek", type: "seekTo", body: { positionMs: 2000 } });
    channel.dispatchEvent(new MessageEvent("message", { data }));
    await Promise.resolve();
    assert.equal(reply.body.status, "applied");
    channel.dispatchEvent(new MessageEvent("message", { data }));
    assert.equal(applied, 1);
    assert.equal(closed, 1);
});

test("only the active handoff is armed and canceling a stale handoff does not disarm it", () => {
    assert.equal(canAutoplayLanPlayback(undefined), true);
    assert.equal(canAutoplayLanPlayback("first"), false);
    setLanPlaybackAutoplay("first", true);
    assert.equal(canAutoplayLanPlayback("first"), true);
    setLanPlaybackAutoplay("second", true);
    setLanPlaybackAutoplay("first", false);
    try {
        assert.equal(canAutoplayLanPlayback("first"), false);
        assert.equal(canAutoplayLanPlayback("second"), true);
    } finally {
        setLanPlaybackAutoplay("second", false);
    }
    assert.equal(canAutoplayLanPlayback("second"), false);
});
test("first-frame confirmation belongs to the current LAN episode and playback attempt", () => {
    const episode = { lanConnectItemId: "handoff", videoId: "series:1:1" };
    const successor = { ...episode, videoId: "series:1:2" };
    assert.equal(hasLanPlaybackStarted(episode, 8), false);
    markLanPlaybackStarted(episode, 8);
    assert.equal(hasLanPlaybackStarted(episode, 8), true);
    assert.equal(hasLanPlaybackStarted(episode, 9), false);
    assert.equal(hasLanPlaybackStarted(successor, 8), false);
    markLanPlaybackStarted(successor, 9);
    assert.equal(hasLanPlaybackStarted(successor, 9), true);
    assert.equal(hasLanPlaybackStarted(episode, 8), false);
});
