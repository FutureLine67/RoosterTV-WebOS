import { createLanPeer } from "./lanPeer.js";

let disconnectActiveController;

function openNativeGuestPanel(doc, bridge) {
    const dialog = doc.createElement("dialog");
    dialog.id = "rooster-lan-pairing";
    if (typeof dialog.showModal !== "function") return false;
    dialog.innerHTML = `
      <h2>RoosterTV Connect</h2>
      <p>Choose this TV from Nearby Devices, then enter the guest code.</p>
      <p role="status"></p>
      <button type="button" data-guest>Show guest code</button>
      <button type="button" data-disconnect>Disconnect controller</button>
      <button type="button" data-close>Close</button>`;
    const status = dialog.querySelector("[role=status]");
    const guest = dialog.querySelector("[data-guest]");
    guest.addEventListener("click", async () => {
        guest.disabled = true;
        try {
            const { code } = await bridge.requestNativeGuestCode();
            status.textContent = code;
            guest.textContent = "New guest code";
        } catch (_) {
            status.textContent = "The local Connect service is unavailable.";
        } finally {
            guest.disabled = false;
        }
    });
    dialog.querySelector("[data-disconnect]").addEventListener("click", async () => {
        try {
            await bridge.disconnectNativeController();
            status.textContent = "Controller disconnected.";
        } catch (_) {
            status.textContent = "Could not disconnect the controller.";
        }
    });
    dialog.querySelector("[data-close]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    doc.body.appendChild(dialog);
    dialog.showModal();
    return true;
}

export function openLanPairingPanel(doc = document) {
    if (doc.getElementById("rooster-lan-pairing")) return;
    const bridge = globalThis.NuvioLanConnectPlayer;
    if (!bridge) return;
    if (bridge.nativeLanConnectAvailable?.() && openNativeGuestPanel(doc, bridge)) return;
    const dialog = doc.createElement("dialog");
    dialog.id = "rooster-lan-pairing";
    if (typeof dialog.showModal !== "function") return;
    if (disconnectActiveController) {
        dialog.innerHTML = `
          <h2>RoosterTV Connect</h2>
          <p>A local controller is connected.</p>
          <button type="button" data-lan-disconnect>Disconnect controller</button>
          <button type="button" data-lan-close>Close</button>`;
        dialog.querySelector("[data-lan-disconnect]").addEventListener("click", () => {
            disconnectActiveController?.();
            dialog.close();
        });
        dialog.querySelector("[data-lan-close]").addEventListener("click", () => dialog.close());
        dialog.addEventListener("close", () => dialog.remove(), { once: true });
        doc.body.appendChild(dialog);
        dialog.showModal();
        return;
    }
    dialog.innerHTML = `
      <h2>RoosterTV Connect local preview</h2>
      <label>Controller pairing offer <textarea rows="4" maxlength="34000"></textarea></label>
      <button type="button" data-lan-answer>Generate answer</button>
      <label>TV pairing answer <textarea rows="4" readonly></textarea></label>
      <p role="status"></p>
      <button type="button" data-lan-approve disabled>Approve controller</button>
      <button type="button" data-lan-stop>Cancel</button>`;
    const [offerInput, answerOutput] = dialog.querySelectorAll("textarea");
    const answer = dialog.querySelector("[data-lan-answer]");
    const approve = dialog.querySelector("[data-lan-approve]");
    const status = dialog.querySelector("[role=status]");
    let channel;
    let peer;
    let approved = false;
    let stopChannel;
    const expire = setTimeout(() => {
        if (!approved) dialog.close();
    }, 120_000);

    function cleanup() {
        if (disconnectActiveController === cleanup) disconnectActiveController = undefined;
        clearTimeout(expire);
        stopChannel?.();
        peer?.close();
    }
    function approveReplacement(title) {
        return Promise.resolve(globalThis.confirm("Replace TV playback with “" + title + "”?"));
    }
    answer.addEventListener("click", async () => {
        answer.disabled = true;
        try {
            const offer = JSON.parse(offerInput.value);
            peer = createLanPeer({ onChannel(value) {
                channel = value;
                channel.addEventListener("close", cleanup, { once: true });
                approve.disabled = false;
            } });
            answerOutput.value = JSON.stringify(await peer.answer(offer));
            status.textContent = "Share this answer with the controller you intend to pair.";
        } catch (_) {
            peer?.close();
            answer.disabled = false;
            status.textContent = "Could not create a local pairing answer.";
        }
    });
    approve.addEventListener("click", () => {
        if (!channel || approved) return;
        approved = true;
        disconnectActiveController = cleanup;
        clearTimeout(expire);
        stopChannel = bridge.attachApprovedChannel(channel, approveReplacement);
        dialog.close();
    });
    dialog.querySelector("[data-lan-stop]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
        if (!approved) cleanup();
        dialog.remove();
    });
    doc.body.appendChild(dialog);
    dialog.showModal();
}
