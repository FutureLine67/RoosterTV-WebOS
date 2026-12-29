const MAX_MESSAGE = 65_536;
const IDLE_MS = 15_000;

/** Attach after TV-side approval of the out-of-band peer exchange. */
export function serveApprovedLanChannel(channel, { apply, disconnect }) {
    let sequence = 0;
    let timer;
    let pending = false;
    let finished = false;
    const encoder = new TextEncoder();

    function stop() {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        channel.removeEventListener("open", refresh);
        channel.removeEventListener("message", receive);
        channel.removeEventListener("close", stop);
        channel.removeEventListener("error", stop);
        channel.close();
        disconnect?.();
    }
    function refresh() {
        clearTimeout(timer);
        timer = setTimeout(stop, IDLE_MS);
    }
    async function receive(event) {
        if (finished) return;
        if (pending || typeof event.data !== "string" ||
            event.data.length > MAX_MESSAGE || encoder.encode(event.data).byteLength > MAX_MESSAGE) {
            stop();
            return;
        }
        pending = true;
        try {
            const message = JSON.parse(event.data);
            if (!message || message.v !== 1 || message.seq !== sequence + 1 ||
                typeof message.requestId !== "string" || !message.requestId || message.requestId.length > 128 ||
                typeof message.type !== "string" || !message.type || message.type.length > 32 ||
                !message.body || typeof message.body !== "object" || Array.isArray(message.body)) {
                stop();
                return;
            }
            sequence = message.seq;
            refresh();
            const body = message.type === "ping" ? {} : await apply(message);
            if (finished) return;
            const reply = JSON.stringify({ v: 1, seq: sequence, requestId: message.requestId, type: "result", body });
            if (encoder.encode(reply).byteLength > MAX_MESSAGE) stop();
            else channel.send(reply);
        } catch (_) {
            stop();
        } finally {
            pending = false;
        }
    }
    channel.addEventListener("open", refresh);
    channel.addEventListener("message", receive);
    channel.addEventListener("close", stop);
    channel.addEventListener("error", stop);
    refresh();
    return stop;
}
