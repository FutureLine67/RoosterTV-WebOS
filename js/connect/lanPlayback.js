let armedPlayback;
let startedPlayback;

export function markLanPlaybackStarted(params, playToken) {
    if (!params?.lanConnectItemId) return;
    startedPlayback = { itemId: params.lanConnectItemId, videoId: params.videoId, playToken };
}

export function hasLanPlaybackStarted(params, playToken) {
    return Boolean(params?.lanConnectItemId && startedPlayback?.itemId === params.lanConnectItemId &&
        startedPlayback.videoId === params.videoId && startedPlayback.playToken === playToken);
}

export function setLanPlaybackAutoplay(itemId, armed) {
    if (!itemId) return;
    if (armed) armedPlayback = itemId;
    else if (armedPlayback === itemId) armedPlayback = undefined;
}

export function canAutoplayLanPlayback(itemId) {
    return !itemId || armedPlayback === itemId;
}

function label(value, max = 256) {
    return typeof value === "string" && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value)
        ? value.trim() : "";
}

export function localPlaybackParams(body) {
    const type = body?.contentType;
    const itemId = label(body?.contentId);
    const title = label(body?.title);
    const videoId = label(body?.videoId);
    const positionMs = body?.positionMs;
    let url;
    try { url = new URL(body?.streamUrl); } catch (_) { return null; }
    if (url.protocol !== "https:" || url.username || url.password ||
        !["movie", "series", "live"].includes(type) || !itemId || !title ||
        !Number.isSafeInteger(positionMs) || positionMs < 0 || (type === "live" && positionMs !== 0)) return null;
    const season = body.season;
    const episode = body.episode;
    if (type === "series" && (!videoId || !Number.isSafeInteger(season) || season < 0 ||
        !Number.isSafeInteger(episode) || episode < 1)) return null;
    return {
        streamUrl: url.href,
        playerTitle: title,
        itemId,
        itemType: type,
        ...(videoId ? { videoId } : {}),
        ...(type === "series" ? { season, episode } : {}),
        ...(positionMs > 0 ? { resumePositionMs: positionMs } : {})
    };
}

/** Uses the app's ordinary player path and profile for LAN playback history. */
export function createLanPlaybackCommands({ snapshot, open, approveReplacement, applyControl }) {
    return async ({ type, body }) => {
        const current = snapshot();
        if (type === "state") return { current };
        if (type === "openItem") {
            const params = localPlaybackParams(body);
            if (!params) return { status: "unsupported_media" };
            if (current && (!await approveReplacement(params.playerTitle) ||
                snapshot()?.itemId !== current.itemId || snapshot()?.sessionId !== current.sessionId)) {
                return { status: "receiver_busy" };
            }
            return open(params);
        }
        if (!current || current.sessionId !== body.sessionId || current.itemId !== body.itemId) {
            return { status: "stale_item" };
        }
        if (type === "setPaused" && typeof body.paused === "boolean") return applyControl(type, { paused: body.paused });
        if (type === "seekTo" && Number.isSafeInteger(body.positionMs) && body.positionMs >= 0 && !current.live) {
            return applyControl(type, { positionMs: body.positionMs });
        }
        if (["armNext", "cancelNext", "stop"].includes(type)) return applyControl(type, {});
        return { status: "unsupported_command" };
    };
}
