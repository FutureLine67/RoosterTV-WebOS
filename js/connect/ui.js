// Receiver UI for webOS and Tizen. DOM-only, remote-first and independent of
// the full app bundle. Untrusted titles and labels are rendered as text.

import { CONNECT_PRODUCT_FULL } from "./constants.js";
import { formatTimeMs, groupPairCode } from "./protocol.js";

const KEY_ACTIONS = {
  38: "up", 40: "down", 37: "left", 39: "right", 13: "enter",
  461: "back", 10009: "back", 8: "back", 27: "back",
  415: "play", 19: "pause", 179: "playpause", 10252: "playpause",
  178: "stop", 413: "stop", 412: "rewind", 417: "forward",
  457: "info"
};

function clearNode(node) {
  while (node && node.firstChild) node.removeChild(node.firstChild);
}

function el(doc, tag, attrs = {}, text = null) {
  const node = doc.createElement(tag);
  for (const name of Object.keys(attrs)) {
    const value = attrs[name];
    if (value === undefined || value === null || value === false) continue;
    if (name === "className") node.className = value;
    else if (name === "id") node.id = value;
    else if (name === "dataset") {
      for (const key of Object.keys(value)) node.setAttribute(`data-${key}`, String(value[key]));
    } else if (name === "text") {
      node.textContent = String(value);
    } else {
      node.setAttribute(name, String(value === true ? "true" : value));
    }
  }
  if (text !== null && text !== undefined) node.textContent = String(text);
  return node;
}

function contentTitle(session) {
  if (!session) return "";
  if (session.preview && session.preview.title) return String(session.preview.title).slice(0, 256);
  if (session.content) {
    if (session.content.title) return String(session.content.title).slice(0, 256);
    if (session.content.kind === "live") return "Live TV";
    if (session.content.kind === "episode") return "Episode";
  }
  return "Playing";
}

function contentSubtitle(session) {
  if (!session) return "";
  if (session.preview && session.preview.subtitle) return String(session.preview.subtitle).slice(0, 256);
  if (session.content && session.content.kind === "episode") {
    const parts = [];
    if (session.content.season !== undefined) parts.push(`Season ${session.content.season}`);
    if (session.content.episode !== undefined) parts.push(`Episode ${session.content.episode}`);
    return parts.join(" · ");
  }
  return "";
}

export function createConnectUI(options = {}) {
  const win = options.win;
  const doc = options.doc || win.document;
  const root = options.root;
  const receiver = options.receiver;
  const product = options.product || "connect";
  const fullAvailable = product === CONNECT_PRODUCT_FULL;
  // Combined product: the full app's Nuvio player draws the video and its own
  // controls. The receiver then only draws approval prompts and the Up Next
  // card above the player, and captures the remote keys while they are shown.
  const playerOverlay = options.playerOverlay === true;
  const onOpenFull = typeof options.onOpenFull === "function" ? options.onOpenFull : () => receiver.requestFullApp("openFull");
  const onChooseProfile = typeof options.onChooseProfile === "function" ? options.onChooseProfile : null;
  const onSignIn = typeof options.onSignIn === "function" ? options.onSignIn : null;

  let state = receiver.getState();
  let focusables = [];
  let focusIndex = 0;
  let focusKey = "";
  let screenEl = null;
  let videoHost = null;
  let overlayEl = null;
  let promptShownAt = 0;
  let promptIdShown = null;
  let confirmDialog = null;
  let ticker = 0;
  let qrLoaded = false;
  let qrLoading = false;
  let lastRenderedScreen = null;
  let promptFocusStart = 0;
  let confirmFocusStart = 0;
  let pinEntry = { purpose: null, promptId: null, profileId: null, profileName: "", digits: "", error: "", busy: false };

  function buildShell() {
    clearNode(root);
    root.className = "nv-connect-root";
    videoHost = options.videoHost || el(doc, "div", { id: "nv-connect-video", className: "nv-connect-video-host", "aria-hidden": "true" });
    screenEl = el(doc, "div", { id: "nv-connect-screen", className: "nv-connect-screen" });
    root.appendChild(videoHost);
    root.appendChild(screenEl);
    if (playerOverlay) {
      // Fixed layer outside the Connect root so it stays visible after the
      // Connect UI root is hidden for the full Nuvio player.
      overlayEl = el(doc, "div", { id: "nv-connect-tv-overlay", className: "nv-connect-tv-overlay" });
      const host = doc.body || doc.documentElement || root;
      host.appendChild(overlayEl);
    }
  }

  function addButton(parent, label, key, onClick, opts = {}) {
    const button = el(doc, "button", {
      type: "button",
      className: `nv-btn${opts.primary ? " nv-btn-primary" : ""}${opts.danger ? " nv-btn-danger" : ""}`,
      dataset: { focusKey: key },
      "aria-label": opts.ariaLabel || label,
      disabled: opts.disabled === true
    }, label);
    button.addEventListener("click", () => {
      if (opts.disabled) return;
      const index = focusables.findIndex((entry) => entry.el === button);
      if (index >= 0) focusIndex = index;
      focusKey = key;
      onClick();
    });
    parent.appendChild(button);
    if (!opts.disabled) focusables.push({ el: button, key });
    return button;
  }

  function applyFocus(nextIndex) {
    if (!focusables.length) {
      if (doc.activeElement && doc.activeElement.blur) doc.activeElement.blur();
      return;
    }
    focusIndex = (nextIndex + focusables.length) % focusables.length;
    for (let i = 0; i < focusables.length; i += 1) {
      const entry = focusables[i];
      if (i === focusIndex) entry.el.classList.add("nv-focus");
      else entry.el.classList.remove("nv-focus");
    }
    const active = focusables[focusIndex];
    focusKey = active.key;
    try { active.el.focus(); } catch (_) {}
  }

  function restoreFocus() {
    if (!focusables.length) return;
    if (confirmDialog) {
      applyFocus(confirmFocusStart || 0);
      return;
    }
    if (promptIdShown) {
      // Default focus is always the safe Decline / Keep watching action. A
      // PIN pad keeps focus on the last pressed digit inside the prompt.
      if (focusKey && focusKey.indexOf("pin-") === 0) {
        const pinIndex = focusables.findIndex((entry, index) =>
          index >= promptFocusStart && entry.key === focusKey);
        if (pinIndex >= 0) {
          applyFocus(pinIndex);
          return;
        }
      }
      applyFocus(promptFocusStart || 0);
      return;
    }
    let index = focusables.findIndex((entry) => entry.key === focusKey);
    if (index < 0) index = 0;
    applyFocus(index);
  }

  function buttonParent() {
    return screenEl;
  }

  function renderHeader(parent, title, subtitle) {
    const header = el(doc, "div", { className: "nv-header" });
    header.appendChild(el(doc, "div", { className: "nv-brand" }, "Rooster TV Connect"));
    header.appendChild(el(doc, "h1", { className: "nv-title" }, title));
    if (subtitle) header.appendChild(el(doc, "p", { className: "nv-subtitle" }, subtitle));
    parent.appendChild(header);
  }

  function connectionText(current) {
    if (current.connection === "online") return "Connected";
    if (current.connection === "offline") return "Reconnecting…";
    return "Connecting…";
  }

  function renderOffline(current) {
    const wrap = el(doc, "div", { className: "nv-screen nv-screen-offline" });
    renderHeader(wrap, "Ready to play", current.tvName);
    wrap.appendChild(el(doc, "p", { className: "nv-status nv-status-warn" },
      current.error && current.error.message ? current.error.message : "Open Rooster TV on this TV. Connecting to the service…"));
    wrap.appendChild(el(doc, "p", { className: "nv-muted" }, "The TV is offline. Local playback controls stay ready when media is already open."));
    const actions = el(doc, "div", { className: "nv-actions" });
    addButton(actions, "Try again", "retry", () => {
      if (typeof receiver.retryStart === "function") receiver.retryStart();
      else receiver.resume();
    }, { primary: true });
    if (fullAvailable) {
      addButton(actions, "Open full Rooster TV", "open-full", () => openFullWithConfirm("offline"), {});
    }
    wrap.appendChild(actions);
    wrap.appendChild(el(doc, "p", { className: "nv-hint" }, "Use the TV remote to choose. Back returns to the TV."));
    screenEl.appendChild(wrap);
  }

  function renderRemoved(current) {
    const wrap = el(doc, "div", { className: "nv-screen nv-screen-removed" });
    renderHeader(wrap, "This TV was removed", current.tvName);
    wrap.appendChild(el(doc, "p", { className: "nv-status" }, "This TV is no longer connected to the account. Pair it again from the Rooster TV app."));
    const actions = el(doc, "div", { className: "nv-actions" });
    addButton(actions, "Start again", "restart", () => {
      if (win.location && typeof win.location.reload === "function") win.location.reload();
    }, { primary: true });
    wrap.appendChild(actions);
    screenEl.appendChild(wrap);
  }

  function renderGuestGate(current) {
    const wrap = el(doc, "div", { className: "nv-screen nv-screen-guest-gate" });
    wrap.appendChild(el(doc, "div", { className: "nv-brand" }, "Rooster TV Connect"));
    wrap.appendChild(el(doc, "h1", { className: "nv-title nv-guest-title" }, "Guest"));
    wrap.appendChild(el(doc, "p", { className: "nv-subtitle" }, "Watch history from the guest session is cleared. Choose a profile on this TV to return to household viewing."));
    if (current.account && current.account.error) {
      wrap.appendChild(el(doc, "p", { className: "nv-status nv-status-warn" }, current.account.error));
    }
    const actions = el(doc, "div", { className: "nv-actions" });
    addButton(actions, "Choose profile", "choose-profile", () => {
      if (typeof receiver.openProfileChooser === "function") receiver.openProfileChooser();
      else if (onChooseProfile) onChooseProfile();
      else receiver.requestFullApp("profileSelection");
    }, { primary: true });
    addButton(actions, "Pair a guest", "pair-guest", () => receiver.startPairing());
    if (!current.accountSignedIn) {
      addButton(actions, "Sign in", "sign-in", () => {
        if (typeof receiver.openSignIn === "function") receiver.openSignIn();
        else if (onSignIn) onSignIn();
        else receiver.requestFullApp("signIn");
      });
    }
    if (fullAvailable) {
      addButton(actions, "Open full Rooster TV", "open-full", () => openFullWithConfirm("guestGate"));
    }
    wrap.appendChild(actions);
    wrap.appendChild(el(doc, "p", { className: "nv-hint" }, "A new guest needs a new code. The old guest phone cannot control this TV."));
    screenEl.appendChild(wrap);
  }

  function renderReady(current) {
    const wrap = el(doc, "div", { className: "nv-screen nv-screen-ready" });
    wrap.appendChild(el(doc, "div", { className: "nv-brand" }, "Rooster TV Connect"));
    wrap.appendChild(el(doc, "h1", { className: "nv-title nv-ready-title" }, "Ready to play"));
    wrap.appendChild(el(doc, "p", { className: "nv-tv-name" }, current.tvName));
    wrap.appendChild(el(doc, "p", { className: "nv-status" },
      current.accountSignedIn ? "Signed in · this TV appears on account phones" : "Not signed in · guest pairing only"));
    wrap.appendChild(el(doc, "p", { className: "nv-muted" }, `Connection: ${connectionText(current)}`));
    if (!current.accountSignedIn && current.pairing && current.pairing.code) {
      wrap.appendChild(el(doc, "p", { className: "nv-muted" }, "Guest code: enter this on the phone or remote under Connect with code."));
      const groups = current.pairing.codeGroups || groupPairCode(current.pairing.code);
      const codeRow = el(doc, "div", {
        className: "nv-pair-code",
        role: "text",
        "aria-label": `Pairing code ${String(current.pairing.code).split("").join(" ")}`
      });
      for (const group of groups) codeRow.appendChild(el(doc, "span", { className: "nv-pair-group" }, group));
      wrap.appendChild(codeRow);
    }
    if (current.notice) wrap.appendChild(el(doc, "p", { className: "nv-status" }, current.notice.message));
    if (current.account && current.account.error) {
      wrap.appendChild(el(doc, "p", { className: "nv-status nv-status-warn" }, current.account.error));
    }
    const actions = el(doc, "div", { className: "nv-actions" });
    addButton(actions, "Pair a guest", "pair-guest", () => receiver.startPairing(), { primary: true });
    if (!current.accountSignedIn) {
      addButton(actions, "Sign in", "ready-sign-in", () => receiver.openSignIn());
    }
    addButton(actions, "Connected devices", "devices", () => { confirmDialog = null; state.screen = "devices"; renderCurrent(); });
    addButton(actions, "Settings", "settings", () => { confirmDialog = null; state.screen = "settings"; renderCurrent(); });
    if (fullAvailable) {
      addButton(actions, "Open full Rooster TV", "open-full", () => openFullWithConfirm("ready"));
    }
    wrap.appendChild(actions);
    screenEl.appendChild(wrap);
  }

  function ensureQrLibrary() {
    if (qrLoaded || qrLoading) return;
    if (win && typeof win.qrcode === "function") {
      qrLoaded = true;
      return;
    }
    qrLoading = true;
    const script = doc.createElement("script");
    script.src = "assets/libs/qrcode-generator.js";
    script.async = true;
    script.onload = () => {
      qrLoading = false;
      qrLoaded = typeof win.qrcode === "function";
      if (qrLoaded && ((state.screen === "pairing" && state.pairing) ||
          (state.screen === "sign_in" && state.account && state.account.signIn))) renderCurrent();
    };
    script.onerror = () => {
      qrLoading = false;
    };
    (doc.head || doc.body || doc.documentElement).appendChild(script);
  }

  function renderQrContent(container, qrText, fallbackText) {
    if (!qrText) {
      container.appendChild(el(doc, "p", { className: "nv-muted" }, fallbackText));
      return;
    }
    if (win && typeof win.qrcode === "function") {
      try {
        const qr = win.qrcode(0, "M");
        qr.addData(qrText);
        qr.make();
        const holder = el(doc, "div", { className: "nv-qr", role: "img", "aria-label": "QR code for the pairing code shown on screen" });
        if (typeof qr.createSvgTag === "function") {
          holder.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
        } else if (typeof qr.createTableTag === "function") {
          holder.innerHTML = qr.createTableTag(6, 2);
        } else {
          throw new Error("no qr renderer");
        }
        container.appendChild(holder);
        return;
      } catch (_) {
        // Fall through to the text alternative.
      }
    }
    ensureQrLibrary();
    container.appendChild(el(doc, "p", { className: "nv-muted" }, fallbackText));
  }

  function renderQr(container, pairing) {
    if (!pairing || !pairing.qrHandle) {
      container.appendChild(el(doc, "p", { className: "nv-muted" }, "Enter the code on your phone."));
      return;
    }
    renderQrContent(
      container,
      `https://roostertv.app/connect/pair#h=${encodeURIComponent(pairing.qrHandle)}`,
      "QR unavailable. Enter the code on your phone."
    );
  }

  function renderPairing(current) {
    const pairing = current.pairing || {};
    const wrap = el(doc, "div", { className: "nv-screen nv-screen-pairing" });
    wrap.appendChild(el(doc, "div", { className: "nv-brand" }, "Rooster TV Connect"));
    wrap.appendChild(el(doc, "h1", { className: "nv-title" }, "Connect a phone or remote"));
    wrap.appendChild(el(doc, "p", { className: "nv-subtitle" }, "On the phone or remote, choose Connect with code and enter this code."));
    const groups = pairing.codeGroups || groupPairCode(pairing.code);
    const codeRow = el(doc, "div", {
      className: "nv-pair-code",
      role: "text",
      "aria-label": `Pairing code ${String(pairing.code || "").split("").join(" ")}`
    });
    for (const group of groups) {
      codeRow.appendChild(el(doc, "span", { className: "nv-pair-group" }, group));
    }
    wrap.appendChild(codeRow);
    wrap.appendChild(el(doc, "p", {
      className: "nv-countdown",
      dataset: { countdown: "pairing" },
      "aria-live": "polite"
    }, "Code expires soon"));
    const qrBox = el(doc, "div", { className: "nv-qr-box" });
    renderQr(qrBox, pairing);
    wrap.appendChild(qrBox);
    const actions = el(doc, "div", { className: "nv-actions" });
    addButton(actions, "New code", "new-code", () => receiver.refreshPairing(), { primary: true });
    addButton(actions, "Cancel", "cancel-pairing", () => receiver.cancelPairing());
    wrap.appendChild(actions);
    wrap.appendChild(el(doc, "p", { className: "nv-hint" }, "The code works once and expires in two minutes. A guest still needs your approval to use TV sources."));
    screenEl.appendChild(wrap);
  }

  function renderPlayer(current, wrap) {
    const session = current.session;
    const media = current.media || {};
    const top = el(doc, "div", { className: "nv-player-top" });
    const titleBox = el(doc, "div", { className: "nv-player-titlebox" });
    titleBox.appendChild(el(doc, "h1", { className: "nv-title nv-player-title" }, contentTitle(session)));
    const sub = contentSubtitle(session);
    if (sub) titleBox.appendChild(el(doc, "p", { className: "nv-subtitle" }, sub));
    top.appendChild(titleBox);
    top.appendChild(el(doc, "span", { className: "nv-badge" }, connectionText(current)));
    wrap.appendChild(top);

    wrap.appendChild(el(doc, "div", { className: "nv-player-state", dataset: { role: "state-label" } },
      current.phase === "paused" ? "Paused" : current.phase === "buffering" ? "Buffering…" :
        current.phase === "opening" ? "Loading…" : current.phase === "ended" ? "Finished" :
          current.phase === "error" ? "Cannot play" : current.phase === "playing" ? "Playing" : ""));
    if (current.error) {
      wrap.appendChild(el(doc, "p", { className: "nv-status nv-status-warn" }, current.error.message));
    }
    const progress = el(doc, "div", { className: "nv-progress" });
    const bar = el(doc, "div", { className: "nv-progress-bar", dataset: { role: "progress-bar" } });
    progress.appendChild(bar);
    wrap.appendChild(progress);
    const timeRow = el(doc, "div", { className: "nv-time-row" });
    timeRow.appendChild(el(doc, "span", { dataset: { role: "time" } }, formatTimeMs(media.positionMs || 0)));
    timeRow.appendChild(el(doc, "span", { dataset: { role: "duration" } },
      media.durationMs ? formatTimeMs(media.durationMs) : (media.seekable === false ? "Live" : "")));
    wrap.appendChild(timeRow);

    if (current.upNext) {
      const up = current.upNext;
      wrap.appendChild(el(doc, "p", { className: "nv-upnext-title" }, `Up Next: ${up.title}`));
      if (up.subtitle) wrap.appendChild(el(doc, "p", { className: "nv-subtitle" }, up.subtitle));
      if (up.requiresConfirmation) {
        wrap.appendChild(el(doc, "p", { className: "nv-hint" }, "Choose Play next on this TV to confirm."));
      }
      wrap.appendChild(el(doc, "p", { className: "nv-countdown", dataset: { countdown: "upnext" } }, ""));
    }

    const actions = el(doc, "div", { className: "nv-actions nv-player-actions" });
    const playing = current.phase === "playing";
    addButton(actions, playing ? "Pause" : "Play", "play-pause", () => receiver.togglePlayPause(), { primary: true });
    if (media.seekable !== false) {
      addButton(actions, "Back 10 seconds", "seek-back", () => receiver.seekBy(-10000), { ariaLabel: "Seek backward 10 seconds" });
      addButton(actions, "Forward 10 seconds", "seek-forward", () => receiver.seekBy(10000), { ariaLabel: "Seek forward 10 seconds" });
    }
    if ((current.tracks.audio || []).length > 1) {
      addButton(actions, "Audio track", "audio-track", () => { receiver.cycleAudioTrack(); });
    }
    if ((current.tracks.subtitles || []).length > 1) {
      addButton(actions, "Captions", "captions", () => { receiver.cycleSubtitleTrack(); });
    }
    addButton(actions, "Details", "info", () => receiver.toggleInfo());
    if (current.upNext) {
      addButton(actions, "Play next", "play-next", () => receiver.playNext(), { primary: true });
      addButton(actions, "Keep watching", "keep-watching", () => receiver.dismissUpNext());
      addButton(actions, "Cancel next", "cancel-next", () => receiver.cancelUpNext());
    }
    addButton(actions, "Stop", "stop", () => { confirmDialog = null; receiver.stopPlayback(); }, { danger: true });
    wrap.appendChild(actions);

    if (current.infoVisible) {
      const info = current.info || media.info || {};
      const panel = el(doc, "div", { className: "nv-info-panel", role: "region", "aria-label": "Stream information" });
      panel.appendChild(el(doc, "h2", { className: "nv-info-heading" }, "Stream information"));
      const rows = [];
      if (info.videoWidth && info.videoHeight) rows.push(["Resolution", `${info.videoWidth} × ${info.videoHeight}`]);
      if (info.frameRate) rows.push(["Frame rate", `${info.frameRate} fps`]);
      if (info.videoCodec) rows.push(["Video codec", String(info.videoCodec).slice(0, 40)]);
      if (info.audioLabel || info.audioLanguage) rows.push(["Audio", [info.audioLanguage, info.audioLabel].filter(Boolean).join(" · ")]);
      if (info.audioCodec) rows.push(["Audio codec", String(info.audioCodec).slice(0, 40)]);
      if (info.bitrate) rows.push(["Bitrate", `${Math.round(info.bitrate / 1000)} kbps`]);
      rows.push(["Player", current.phase === "playing" ? "Playing" : current.phase || "Unknown"]);
      if (media.seekable === false) rows.push(["Timeline", "Live"]);
      for (const [label, value] of rows) {
        const row = el(doc, "div", { className: "nv-info-row" });
        row.appendChild(el(doc, "span", { className: "nv-info-label" }, label));
        row.appendChild(el(doc, "span", { className: "nv-info-value" }, String(value).slice(0, 80)));
        panel.appendChild(row);
      }
      panel.appendChild(el(doc, "p", { className: "nv-hint" }, "Stream addresses, host names and credentials are never shown."));
      wrap.appendChild(panel);
    }
  }

  function promptText(prompt) {
    const title = String(prompt.title || "Selected item").slice(0, 256);
    const requesterLabel = String((prompt.requester && prompt.requester.label) || "Another phone").slice(0, 64);
    if (prompt.purpose === "replacePlayback") {
      return {
        heading: "Replace what's playing?",
        lines: [
          `${requesterLabel} wants to play this item: ${title}.`,
          "The current program keeps playing until you allow the change."
        ],
        declineLabel: "Keep watching",
        approveLabel: "Allow"
      };
    }
    if (prompt.purpose === "hostSource") {
      const destination = prompt.historyDestination === "guest" ? "the guest" : "the household profile";
      return {
        heading: "Allow this guest to use your TV source for this item?",
        lines: [
          `${requesterLabel} wants to use your TV source for: ${title}.`,
          `Scope: ${prompt.scope === "stream" ? "this stream only" : "this TV source item only"}.`,
          `Watch history stays with ${destination}.`
        ],
        declineLabel: "Decline",
        approveLabel: "Allow"
      };
    }
    if (prompt.purpose === "profileUnlock") {
      const canUnlock = Boolean(prompt.profileId && state.account && state.account.signedIn);
      if (canUnlock) {
        return {
          heading: `Unlock profile ${Number(prompt.profileId)} on the TV`,
          lines: [
            `${requesterLabel} wants to use a profile that has a PIN.`,
            "Enter the profile PIN on this TV. PIN digits never travel over the remote control."
          ],
          declineLabel: "Keep watching",
          approveLabel: null
        };
      }
      return {
        heading: "Unlock this profile on the TV",
        lines: [
          `${requesterLabel} wants to use a profile that has a PIN.`,
          "Local PIN entry is not available here. Decline this request, choose the profile on this TV, then send it again."
        ],
        declineLabel: "Decline",
        approveLabel: null
      };
    }
    if (prompt.purpose === "transferControl") {
      return {
        heading: "Give control to another phone?",
        lines: [
          `${requesterLabel} wants to control this TV.`,
          "The current controller keeps control until you allow the change."
        ],
        declineLabel: "Keep control",
        approveLabel: "Allow"
      };
    }
    return {
      heading: "Allow this request?",
      lines: [`${requesterLabel} sent a request.`],
      declineLabel: "Decline",
      approveLabel: "Allow"
    };
  }

  function renderPrompt(prompt, host = screenEl) {
    const text = promptText(prompt);
    const overlay = el(doc, "div", { className: "nv-prompt-overlay", role: "dialog", "aria-modal": "true", "aria-label": text.heading });
    const dialog = el(doc, "div", { className: "nv-prompt-dialog" });
    dialog.appendChild(el(doc, "h2", { className: "nv-prompt-heading" }, text.heading));
    for (const line of text.lines) {
      dialog.appendChild(el(doc, "p", { className: "nv-prompt-line" }, line));
    }
    if (prompt.purpose === "hostSource" && prompt.title) {
      dialog.appendChild(el(doc, "p", { className: "nv-prompt-note" }, "This approval covers only this item. Replacement needs a separate local decision."));
    }
    dialog.appendChild(el(doc, "p", { className: "nv-countdown", dataset: { countdown: "prompt" } }, ""));
    const canUnlock = prompt.purpose === "profileUnlock" &&
      Boolean(prompt.profileId && state.account && state.account.signedIn);
    if (canUnlock) {
      if (pinEntry.purpose !== "prompt" || pinEntry.promptId !== prompt.promptId) {
        pinEntry = { purpose: "prompt", promptId: prompt.promptId, profileId: prompt.profileId,
          profileName: `Profile ${prompt.profileId}`, digits: "", error: "", busy: false };
      }
      renderPinPad(dialog, "Unlock and allow");
    }
    const actions = el(doc, "div", { className: "nv-actions nv-prompt-actions" });
    addButton(actions, text.declineLabel, "prompt-decline", () => {
      if (pinEntry.purpose === "prompt") clearPinEntry();
      receiver.decidePrompt(prompt.promptId, "decline");
    }, { primary: true });
    if (text.approveLabel) {
      addButton(actions, text.approveLabel, "prompt-approve", () => {
        if (Date.now() - promptShownAt < 250) return;
        receiver.decidePrompt(prompt.promptId, "approve");
      }, {});
    }
    dialog.appendChild(actions);
    dialog.appendChild(el(doc, "p", { className: "nv-hint" }, "Only the TV remote or pointer can answer this prompt. A phone cannot approve it."));
    overlay.appendChild(dialog);
    (host || screenEl).appendChild(overlay);
  }

  function renderDevices(current) {
    const wrap = el(doc, "div", { className: "nv-screen nv-screen-devices" });
    renderHeader(wrap, "Connected devices", current.tvName);
    wrap.appendChild(el(doc, "p", { className: "nv-status" },
      current.session
        ? (current.guestOwned ? "A guest is watching on this TV." : "A household phone is controlling this TV.")
        : "No phone is controlling this TV right now."));
    wrap.appendChild(el(doc, "p", { className: "nv-muted" },
      "Closing the remote on a phone releases control after a short lease. Playback continues on the TV."));
    if (current.notice) wrap.appendChild(el(doc, "p", { className: "nv-status nv-status-warn" }, current.notice.message));
    if (current.remoteSnapshot && current.remoteSnapshot.pendingCount > 0) {
      wrap.appendChild(el(doc, "p", { className: "nv-muted" }, `${current.remoteSnapshot.pendingCount} request waiting for a local decision.`));
    }
    const actions = el(doc, "div", { className: "nv-actions" });
    addButton(actions, "End guest session", "end-guest", () => {
      confirmDialog = {
        heading: "End the guest session?",
        message: "This clears the guest screen and stops the guest from controlling the TV. The guest must pair again with a new code.",
        confirmLabel: "End guest session",
        onConfirm: () => receiver.endGuestSession()
      };
      renderCurrent();
    }, { primary: true });
    addButton(actions, "Remove this TV", "remove-tv", () => {
      confirmDialog = {
        heading: "Remove this TV?",
        message: "This TV leaves the account and all connected phones lose access. You must set it up again.",
        confirmLabel: "Remove this TV",
        onConfirm: () => receiver.removeDevice()
      };
      renderCurrent();
    }, { danger: true });
    addButton(actions, "Back", "devices-back", () => { state.screen = state.session ? "player" : "ready"; renderCurrent(); });
    wrap.appendChild(actions);
    screenEl.appendChild(wrap);
  }

  function renderSettings(current) {
    const wrap = el(doc, "div", { className: "nv-screen nv-screen-settings" });
    renderHeader(wrap, "Settings", current.tvName);
    wrap.appendChild(el(doc, "p", { className: "nv-status" }, `Edition: ${fullAvailable ? "Connect + Full" : "Connect only"}`));
    wrap.appendChild(el(doc, "p", { className: "nv-status" }, current.accountSignedIn ? "Account: Signed in" : "Account: Not signed in"));
    wrap.appendChild(el(doc, "p", { className: "nv-status" }, `Connection: ${connectionText(current)}`));
    wrap.appendChild(el(doc, "p", { className: "nv-muted" }, "This TV name is set when the TV signs in or pairs."));
    if (current.account && current.account.error) {
      wrap.appendChild(el(doc, "p", { className: "nv-status nv-status-warn" }, current.account.error));
    }
    const actions = el(doc, "div", { className: "nv-actions" });
    if (current.accountSignedIn) {
      addButton(actions, "Choose profile", "settings-profile", () => receiver.openProfileChooser(), {});
      addButton(actions, "Sign out", "settings-signout", () => {
        confirmDialog = {
          heading: "Sign out of this TV?",
          message: "Account phones lose access to this TV and its guest sessions end. This TV stays available for guest pairing.",
          confirmLabel: "Sign out",
          onConfirm: () => { receiver.signOutAccount(); }
        };
        renderCurrent();
      }, { primary: true });
    } else {
      addButton(actions, "Sign in", "settings-signin", () => receiver.openSignIn(), { primary: true });
    }
    addButton(actions, "Pair a guest", "settings-pair", () => receiver.startPairing());
    addButton(actions, "Connected devices", "settings-devices", () => { state.screen = "devices"; renderCurrent(); });
    addButton(actions, "Remove this TV", "settings-remove", () => {
      confirmDialog = {
        heading: "Remove this TV?",
        message: "This TV leaves the account and all connected phones lose access. You must set it up again.",
        confirmLabel: "Remove this TV",
        onConfirm: () => receiver.removeDevice()
      };
      renderCurrent();
    }, { danger: true });
    if (fullAvailable) {
      addButton(actions, "Open full Rooster TV", "settings-full", () => openFullWithConfirm("settings"));
    }
    addButton(actions, "Back", "settings-back", () => { state.screen = state.session ? "player" : "ready"; renderCurrent(); });
    wrap.appendChild(actions);
    screenEl.appendChild(wrap);
  }

  function appendPinDigit(digit) {
    if (pinEntry.busy) return;
    if (pinEntry.digits.length >= 12) return;
    pinEntry.digits += String(digit);
    pinEntry.error = "";
    renderCurrent();
  }

  function backspacePinDigit() {
    if (pinEntry.busy || !pinEntry.digits) return;
    pinEntry.digits = pinEntry.digits.slice(0, -1);
    pinEntry.error = "";
    renderCurrent();
  }

  function clearPinEntry() {
    pinEntry = { purpose: null, promptId: null, profileId: null, profileName: "", digits: "", error: "", busy: false };
  }

  async function submitPinEntry() {
    if (pinEntry.busy || !pinEntry.digits) return;
    const entry = { ...pinEntry };
    pinEntry.busy = true;
    pinEntry.error = "";
    renderCurrent();
    let result;
    if (entry.purpose === "prompt") {
      result = await receiver.approveProfileUnlock(entry.promptId, entry.digits);
    } else if (entry.purpose === "profile") {
      result = await receiver.selectProfile(entry.profileId, entry.digits);
    } else {
      result = { status: "applied" };
    }
    if (result && result.status === "applied") {
      clearPinEntry();
    } else {
      pinEntry.busy = false;
      pinEntry.digits = "";
      pinEntry.error = (result && result.error && result.error.message) || "PIN was not accepted.";
    }
    renderCurrent();
  }

  function renderPinPad(parent, submitLabel) {
    const boxes = el(doc, "div", { className: "nv-pin-boxes", "aria-label": "PIN entry" });
    const count = Math.max(1, pinEntry.digits.length + 1);
    for (let index = 0; index < count; index += 1) {
      boxes.appendChild(el(doc, "span", { className: `nv-pin-box${index < pinEntry.digits.length ? " is-filled" : ""}` },
        index < pinEntry.digits.length ? "•" : ""));
    }
    parent.appendChild(boxes);
    if (pinEntry.error) {
      parent.appendChild(el(doc, "p", { className: "nv-status nv-status-warn nv-pin-error", role: "alert" }, pinEntry.error));
    }
    const pad = el(doc, "div", { className: "nv-pin-pad" });
    for (const digit of ["1", "2", "3", "4", "5", "6", "7", "8", "9"]) {
      addButton(pad, digit, `pin-${digit}`, () => appendPinDigit(digit), { disabled: pinEntry.busy });
    }
    addButton(pad, "Clear", "pin-clear", () => {
      pinEntry.digits = "";
      pinEntry.error = "";
      renderCurrent();
    }, { disabled: pinEntry.busy || !pinEntry.digits });
    addButton(pad, "0", "pin-0", () => appendPinDigit("0"), { disabled: pinEntry.busy });
    addButton(pad, "Backspace", "pin-backspace", () => backspacePinDigit(), { disabled: pinEntry.busy || !pinEntry.digits });
    parent.appendChild(pad);
    const actions = el(doc, "div", { className: "nv-actions" });
    addButton(actions, submitLabel || "Unlock", "pin-submit", () => { submitPinEntry(); }, {
      primary: true, disabled: pinEntry.busy || !pinEntry.digits
    });
    parent.appendChild(actions);
  }

  function renderSignIn(current) {
    const wrap = el(doc, "div", { className: "nv-screen nv-screen-signin" });
    renderHeader(wrap, "Sign in on this TV", current.tvName);
    const account = current.account || {};
    if (current.accountSignedIn) {
      wrap.appendChild(el(doc, "p", { className: "nv-status" },
        account.label ? `Signed in as ${account.label}` : "Signed in on this TV"));
      if (account.activeProfileId) {
        const active = (account.profiles || []).find((entry) => entry.profileId === account.activeProfileId);
        wrap.appendChild(el(doc, "p", { className: "nv-muted" },
          `Device profile: ${active ? active.name : `Profile ${account.activeProfileId}`}`));
      }
      const actions = el(doc, "div", { className: "nv-actions" });
      addButton(actions, "Choose profile", "signin-profile", () => receiver.openProfileChooser(), { primary: true });
      addButton(actions, "Sign out", "signin-signout", () => {
        confirmDialog = {
          heading: "Sign out of this TV?",
          message: "Account phones lose access to this TV and its guest sessions end. This TV stays available for guest pairing.",
          confirmLabel: "Sign out",
          onConfirm: () => { receiver.signOutAccount(); }
        };
        renderCurrent();
      }, { danger: true });
      addButton(actions, "Back", "signin-back", () => { receiver.closeAccountScreen(); }, {});
      wrap.appendChild(actions);
      screenEl.appendChild(wrap);
      return;
    }
    const signIn = account.signIn;
    if (account.busy && !signIn) {
      wrap.appendChild(el(doc, "p", { className: "nv-status" }, "Starting TV sign-in…"));
    } else if (signIn) {
      wrap.appendChild(el(doc, "p", { className: "nv-subtitle" }, "Scan the QR code or open the link on your phone, then enter this code."));
      wrap.appendChild(el(doc, "div", { className: "nv-signin-code", role: "text",
        "aria-label": `Sign-in code ${String(signIn.userCode || "").split("").join(" ")}` }, String(signIn.userCode || "")));
      const qrBox = el(doc, "div", { className: "nv-qr-box" });
      renderQrContent(qrBox, signIn.loginUrl || "", "Open the sign-in link on your phone and enter the code above.");
      wrap.appendChild(qrBox);
      wrap.appendChild(el(doc, "p", { className: "nv-countdown", dataset: { countdown: "signin" }, "aria-live": "polite" }, "Code expires soon"));
      if (account.busy) {
        wrap.appendChild(el(doc, "p", { className: "nv-status" }, "Finishing sign-in…"));
      }
    } else {
      wrap.appendChild(el(doc, "p", { className: "nv-subtitle" }, "Sign in with a household account to show this TV on account phones and choose a TV profile."));
      wrap.appendChild(el(doc, "p", { className: "nv-muted" }, "Guest pairing works without signing in."));
    }
    if (account.error) {
      wrap.appendChild(el(doc, "p", { className: "nv-status nv-status-warn" }, account.error));
    }
    const actions = el(doc, "div", { className: "nv-actions" });
    if (signIn) {
      addButton(actions, "New code", "signin-new-code", () => { receiver.startAccountSignIn(); }, { primary: true, disabled: account.busy });
      addButton(actions, "Back", "signin-back", () => { receiver.closeAccountScreen(); }, {});
    } else {
      addButton(actions, "Get sign-in code", "signin-start", () => { receiver.startAccountSignIn(); }, { primary: true, disabled: account.busy });
      addButton(actions, "Back", "signin-back", () => { receiver.closeAccountScreen(); }, {});
    }
    wrap.appendChild(actions);
    wrap.appendChild(el(doc, "p", { className: "nv-hint" }, "Never enter your account password on this screen. The code only connects your own account phone to this TV."));
    screenEl.appendChild(wrap);
  }

  function renderProfiles(current) {
    const wrap = el(doc, "div", { className: "nv-screen nv-screen-profiles" });
    const account = current.account || {};
    renderHeader(wrap, "Choose a profile", current.guestGate
      ? "Pick a profile for household viewing. The TV stays on the neutral Guest screen until you choose."
      : "Pick the device-local profile for this TV.");
    if (pinEntry.purpose === "profile") {
      wrap.appendChild(el(doc, "p", { className: "nv-subtitle" }, `Enter the PIN for ${pinEntry.profileName || "this profile"} on the TV remote.`));
      renderPinPad(wrap, "Unlock profile");
      const cancelActions = el(doc, "div", { className: "nv-actions" });
      addButton(cancelActions, "Cancel", "profile-pin-cancel", () => {
        clearPinEntry();
        renderCurrent();
      }, {});
      wrap.appendChild(cancelActions);
      screenEl.appendChild(wrap);
      return;
    }
    if (account.profilesLoading) {
      wrap.appendChild(el(doc, "p", { className: "nv-status" }, "Loading profiles…"));
    }
    if (account.error) {
      wrap.appendChild(el(doc, "p", { className: "nv-status nv-status-warn" }, account.error));
    }
    const profiles = account.profiles || [];
    if (!account.profilesLoading && !profiles.length) {
      wrap.appendChild(el(doc, "p", { className: "nv-status" }, "No profiles found for this account."));
    }
    const list = el(doc, "div", { className: "nv-profile-list" });
    for (const profile of profiles) {
      const label = `${profile.name}${profile.pinEnabled ? " · PIN" : ""}${profile.profileId === account.activeProfileId ? " · Current" : ""}`;
      addButton(list, label, `profile-${profile.profileId}`, () => {
        if (profile.pinEnabled) {
          pinEntry = { purpose: "profile", promptId: null, profileId: profile.profileId,
            profileName: profile.name, digits: "", error: "", busy: false };
          renderCurrent();
        } else {
          receiver.selectProfile(profile.profileId, null).then((result) => {
            if (result && result.status !== "applied" && result.error) {
              account.error = result.error.message;
              renderCurrent();
            }
          });
        }
      }, { primary: profile.profileId === account.activeProfileId });
    }
    wrap.appendChild(list);
    const actions = el(doc, "div", { className: "nv-actions" });
    if (account.signedIn) {
      addButton(actions, "Refresh", "profiles-refresh", () => { receiver.refreshAccountProfiles(); }, {});
      if (fullAvailable) {
        addButton(actions, "Open full Rooster TV", "profiles-full", () => openFullWithConfirm("profileSelection"), {});
      }
    } else {
      addButton(actions, "Sign in", "profiles-signin", () => receiver.openSignIn(), { primary: true });
    }
    addButton(actions, "Back", "profiles-back", () => { receiver.closeAccountScreen(); }, {});
    wrap.appendChild(actions);
    wrap.appendChild(el(doc, "p", { className: "nv-hint" }, "A profile choice is local to this TV. Guest history never writes into a household profile."));
    screenEl.appendChild(wrap);
  }

  function renderConfirm() {
    const overlay = el(doc, "div", { className: "nv-prompt-overlay", role: "dialog", "aria-modal": "true", "aria-label": confirmDialog.heading });
    const dialog = el(doc, "div", { className: "nv-prompt-dialog" });
    dialog.appendChild(el(doc, "h2", { className: "nv-prompt-heading" }, confirmDialog.heading));
    dialog.appendChild(el(doc, "p", { className: "nv-prompt-line" }, confirmDialog.message));
    const actions = el(doc, "div", { className: "nv-actions nv-prompt-actions" });
    addButton(actions, "Cancel", "confirm-cancel", () => {
      confirmDialog = null;
      renderCurrent();
    }, { primary: true });
    addButton(actions, confirmDialog.confirmLabel, "confirm-ok", () => {
      const callback = confirmDialog.onConfirm;
      confirmDialog = null;
      if (callback) callback();
      renderCurrent();
    }, { danger: true });
    dialog.appendChild(actions);
    overlay.appendChild(dialog);
    screenEl.appendChild(overlay);
  }

  function renderTvUpNext(current) {
    const up = current.upNext;
    const card = el(doc, "div", { className: "nv-tv-upnext-overlay" });
    const box = el(doc, "div", { className: "nv-tv-upnext-card", role: "region", "aria-label": "Up Next" });
    box.appendChild(el(doc, "p", { className: "nv-tv-upnext-kicker" }, "Up Next"));
    box.appendChild(el(doc, "h2", { className: "nv-upnext-title" }, up.title || "Next episode"));
    if (up.subtitle) box.appendChild(el(doc, "p", { className: "nv-subtitle" }, up.subtitle));
    box.appendChild(el(doc, "p", { className: "nv-countdown", dataset: { countdown: "upnext" }, "aria-live": "polite" }, ""));
    if (up.requiresConfirmation) {
      box.appendChild(el(doc, "p", { className: "nv-hint" }, "Choose Play next on this TV to confirm."));
    }
    const actions = el(doc, "div", { className: "nv-actions nv-player-actions" });
    addButton(actions, "Play next", "play-next", () => { receiver.playNext({ localInput: true }); }, { primary: true });
    addButton(actions, "Keep watching", "keep-watching", () => { receiver.dismissUpNext(); });
    addButton(actions, "Cancel next", "cancel-next", () => { receiver.cancelUpNext(); });
    box.appendChild(actions);
    card.appendChild(box);
    overlayEl.appendChild(card);
    if (!focusables.some((entry) => entry.key === focusKey)) focusKey = "play-next";
  }

  function renderTvOverlay(current) {
    if (!overlayEl) return;
    clearNode(overlayEl);
    const prompts = current.prompts || [];
    const activePrompt = prompts[0] || null;
    if (activePrompt) {
      promptIdShown = activePrompt.promptId;
      if (activePrompt.promptId !== lastPromptId) {
        promptShownAt = Date.now();
        lastPromptId = activePrompt.promptId;
        if (pinEntry.purpose === "prompt") clearPinEntry();
      }
      promptFocusStart = focusables.length;
      renderPrompt(activePrompt, overlayEl);
      return;
    }
    if (lastPromptId !== null) {
      lastPromptId = null;
      if (pinEntry.purpose === "prompt") clearPinEntry();
    }
    if (!current.session || !current.upNext) {
      focusKey = "";
      return;
    }
    renderTvUpNext(current);
  }

  function queryCountdownAndStatus(selector) {
    const out = [];
    for (const host of [screenEl, overlayEl]) {
      if (!host || typeof host.querySelectorAll !== "function") continue;
      const found = host.querySelectorAll(selector);
      for (let i = 0; i < found.length; i += 1) out.push(found[i]);
    }
    return out;
  }

  function renderCurrent() {
    if (!screenEl) return;
    focusables = [];
    promptIdShown = null;
    clearNode(screenEl);
    const current = state;
    const screen = current.screen || "ready";
    if (playerOverlay && current.session) {
      videoHost.style.display = "none";
      videoHost.setAttribute("aria-hidden", "true");
      root.setAttribute("data-screen", screen);
      lastRenderedScreen = screen;
      renderTvOverlay(current);
      restoreFocus();
      updateCountdownText();
      updateProgressUi();
      return;
    }
    videoHost.style.display = screen === "player" ? "block" : "none";
    videoHost.setAttribute("aria-hidden", screen === "player" ? "false" : "true");
    root.setAttribute("data-screen", screen);
    const prompts = current.prompts || [];
    const activePrompt = prompts[0] || null;
    if (activePrompt) {
      promptIdShown = activePrompt.promptId;
      if (activePrompt.promptId !== lastPromptId) {
        promptShownAt = Date.now();
        lastPromptId = activePrompt.promptId;
        if (pinEntry.purpose === "prompt") clearPinEntry();
      }
    } else {
      lastPromptId = null;
      if (pinEntry.purpose === "prompt") clearPinEntry();
    }
    if (pinEntry.purpose === "profile" && screen !== "profiles") clearPinEntry();
    lastRenderedScreen = screen;

    if (screen === "player" && current.session) {
      const wrap = el(doc, "div", { className: "nv-screen nv-screen-player" });
      renderPlayer(current, wrap);
      screenEl.appendChild(wrap);
    } else if (screen === "pairing") {
      renderPairing(current);
    } else if (screen === "guest_gate") {
      renderGuestGate(current);
    } else if (screen === "sign_in") {
      renderSignIn(current);
    } else if (screen === "profiles") {
      renderProfiles(current);
    } else if (screen === "devices") {
      renderDevices(current);
    } else if (screen === "settings") {
      renderSettings(current);
    } else if (screen === "offline" || screen === "idle") {
      renderOffline(current);
    } else if (screen === "removed") {
      renderRemoved(current);
    } else {
      renderReady(current);
    }
    if (activePrompt) {
      promptFocusStart = focusables.length;
      renderPrompt(activePrompt);
    }
    if (confirmDialog) {
      confirmFocusStart = focusables.length;
      renderConfirm();
    }
    restoreFocus();
    updateCountdownText();
    updateProgressUi();
  }

  let lastPromptId = null;

  function render(nextState) {
    state = nextState;
    if (state.screen === "player" && state.session && !confirmDialog) {
      // Keep local screen changes (devices/settings) when the receiver state updates.
      if (lastRenderedScreen === "player" || lastRenderedScreen === "ready") {
        // no-op: player is the receiver's screen
      }
    }
    if (confirmDialog && !state.session && !state.prompts.length) {
      // dialog can stay for removal/guest end; fine
    }
    if (lastRenderedScreen === "devices" && !confirmDialog && state.screen === "ready" && state.session === null) {
      // device screen was an overlay on ready; keep it until Back unless removed
      state = { ...state, screen: "devices" };
    }
    if (lastRenderedScreen === "settings" && state.screen === "ready" && !state.session) {
      state = { ...state, screen: "settings" };
    }
    renderCurrent();
  }

  function updateProgressUi() {
    if (!screenEl) return;
    const media = state.media || {};
    const position = Number(media.positionMs) || 0;
    const duration = Number(media.durationMs) || 0;
    const timeNodes = queryCountdownAndStatus('[data-role="time"]');
    for (let i = 0; i < timeNodes.length; i += 1) timeNodes[i].textContent = formatTimeMs(position);
    const durationNodes = queryCountdownAndStatus('[data-role="duration"]');
    for (let i = 0; i < durationNodes.length; i += 1) {
      durationNodes[i].textContent = duration > 0 ? formatTimeMs(duration) : (media.seekable === false ? "Live" : "");
    }
    const bars = queryCountdownAndStatus('[data-role="progress-bar"]');
    const width = duration > 0 ? Math.max(0, Math.min(100, (position / duration) * 100)) : 0;
    for (let i = 0; i < bars.length; i += 1) bars[i].style.width = `${width}%`;
    const labels = queryCountdownAndStatus('[data-role="state-label"]');
    const label = state.phase === "paused" ? "Paused" : state.phase === "buffering" ? "Buffering…" :
      state.phase === "opening" ? "Loading…" : state.phase === "ended" ? "Finished" :
        state.phase === "error" ? "Cannot play" : state.phase === "playing" ? "Playing" : "";
    for (let i = 0; i < labels.length; i += 1) labels[i].textContent = label;
  }

  function updateCountdownText() {
    if (!screenEl) return;
    const currentMs = Date.now();
    const pairingNode = queryCountdownAndStatus('[data-countdown="pairing"]')[0];
    if (pairingNode && state.pairing) {
      const remaining = Math.max(0, Math.ceil((state.pairing.expiresAtMs - currentMs) / 1000));
      pairingNode.textContent = remaining > 0 ? `Code expires in ${remaining} seconds` : "Code expired. Make a new code.";
    }
    const promptNode = queryCountdownAndStatus('[data-countdown="prompt"]')[0];
    if (promptNode && state.prompts && state.prompts[0]) {
      const remaining = Math.max(0, Math.ceil((state.prompts[0].expiresAtMs - currentMs) / 1000));
      promptNode.textContent = remaining > 0 ? `This prompt closes in ${remaining} seconds` : "This prompt is closing…";
    }
    const upNextNode = queryCountdownAndStatus('[data-countdown="upnext"]')[0];
    if (upNextNode && state.upNext) {
      const remaining = Math.max(0, Math.ceil((state.upNext.deadlineMs - currentMs) / 1000));
      upNextNode.textContent = state.upNext.autoAdvance
        ? `Next episode starts in ${remaining} seconds`
          : (state.upNext.deadlineMs > 0 ? `Play next or keep watching · ${remaining} seconds` : "Play next or keep watching");
    }
    const signInNode = queryCountdownAndStatus('[data-countdown="signin"]')[0];
    if (signInNode && state.account && state.account.signIn) {
      const remaining = Math.max(0, Math.ceil((state.account.signIn.expiresAtMs - currentMs) / 1000));
      signInNode.textContent = remaining > 0
        ? `Code expires in ${remaining} seconds`
        : "Code expired. Make a new code.";
    }
  }

  function openFullWithConfirm(reason) {
    if (!fullAvailable) return;
    if (state.session) {
      confirmDialog = {
        heading: "Leave playback and open the full app?",
        message: "Playback on this TV stops and the last confirmed position is saved. The full app opens for this run only.",
        confirmLabel: "Leave and open",
        onConfirm: () => {
          receiver.stopPlayback().then(() => {
            if (onOpenFull) onOpenFull(reason);
          });
        }
      };
      renderCurrent();
      return;
    }
    if (onOpenFull) onOpenFull(reason);
  }

  function handleBack() {
    if (confirmDialog) {
      confirmDialog = null;
      renderCurrent();
      return true;
    }
    if (state.prompts && state.prompts.length > 0) {
      const prompt = state.prompts[0];
      receiver.decidePrompt(prompt.promptId, "decline");
      return true;
    }
    if (playerOverlay && state.session && state.upNext) {
      receiver.dismissUpNext();
      return true;
    }
    if (state.infoVisible) {
      receiver.toggleInfo();
      return true;
    }
    if (lastRenderedScreen === "profiles" && pinEntry.purpose === "profile") {
      clearPinEntry();
      renderCurrent();
      return true;
    }
    if (lastRenderedScreen === "sign_in") {
      receiver.closeAccountScreen();
      return true;
    }
    if (lastRenderedScreen === "profiles") {
      receiver.closeAccountScreen();
      return true;
    }
    if (confirmDialog === null && lastRenderedScreen === "devices") {
      state.screen = state.session ? "player" : "ready";
      renderCurrent();
      return true;
    }
    if (confirmDialog === null && lastRenderedScreen === "settings") {
      state.screen = state.session ? "player" : "ready";
      renderCurrent();
      return true;
    }
    if (lastRenderedScreen === "pairing") {
      receiver.cancelPairing();
      return true;
    }
    return false;
  }

  function handleKeyDown(event) {
    const action = KEY_ACTIONS[event.keyCode];
    if (!action) return;
    if (action === "back") {
      if (handleBack()) {
        event.preventDefault();
        if (event.stopPropagation) event.stopPropagation();
      }
      return;
    }
    if (action === "play" || action === "pause" || action === "playpause") {
      if (state.session && !(state.prompts && state.prompts.length)) {
        if (action === "play" && state.phase === "playing") return;
        if (action === "pause" && state.phase !== "playing") return;
        if (event.repeat) return;
        receiver.togglePlayPause();
        event.preventDefault();
      }
      return;
    }
    if (action === "stop") {
      if (state.session) {
        receiver.stopPlayback();
        event.preventDefault();
      }
      return;
    }
    if (action === "info") {
      if (state.session && lastRenderedScreen === "player" && !confirmDialog &&
          !(state.prompts && state.prompts.length)) {
        receiver.toggleInfo();
        event.preventDefault();
      }
      return;
    }
    if (action === "rewind" || action === "forward") {
      if (state.session) {
        receiver.seekBy(action === "rewind" ? -10000 : 10000);
        event.preventDefault();
      }
      return;
    }
    const isDirection = action === "up" || action === "down" || action === "left" || action === "right";
    if (isDirection || action === "enter") {
      if (!focusables.length) return;
      event.preventDefault();
      if (event.stopPropagation) event.stopPropagation();
      if (action === "enter") {
        if (event.repeat) return;
        if (promptIdShown && Date.now() - promptShownAt < 250) return;
        const focused = focusables[focusIndex];
        if (focused && focused.el && typeof focused.el.click === "function") {
          focused.el.click();
        } else if (focused && focused.el && focused.el.onclick) {
          focused.el.onclick();
        }
        return;
      }
      const isVertical = action === "up" || action === "down";
      if (isVertical) {
        applyFocus(focusIndex + (action === "down" ? 1 : -1));
      } else {
        applyFocus(focusIndex + (action === "right" ? 1 : -1));
      }
    }
  }

  function handleRemoteNavigation(action) {
    const map = { up: 38, down: 40, left: 37, right: 39, select: 13, back: 27, appHome: 36 };
    if (action === "appHome") {
      if (state.session) return false;
      state.screen = "ready";
      renderCurrent();
      return true;
    }
    if (action === "back") return handleBack();
    if (!map[action]) return false;
    const event = { keyCode: map[action], repeat: false, preventDefault() {}, stopPropagation() {} };
    const before = focusKey;
    handleKeyDown(event);
    return Boolean(focusKey !== before || action === "select");
  }

  function handleKeyUp(event) {
    const action = KEY_ACTIONS[event.keyCode];
    if (action === "enter" && promptIdShown) {
      // Require a fresh press after key release once the prompt is visible.
      promptShownAt = Math.min(promptShownAt, Date.now() - 250);
    }
  }

  function overlayKeysActive() {
    return Boolean(overlayEl && state.session && ((state.prompts && state.prompts.length > 0) || state.upNext));
  }

  function swallowKey(event) {
    if (event && typeof event.preventDefault === "function") event.preventDefault();
    if (event && typeof event.stopPropagation === "function") event.stopPropagation();
    if (event && typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
  }

  // Capture phase: while an approval prompt or the Up Next card is on screen,
  // the remote answers only that overlay. The Nuvio player beneath must not
  // also seek or toggle playback from the same key. Without a Connect session
  // the normal Connect UI screens keep their usual keys.
  function handleOverlayKeyDown(event) {
    if (state.session) {
      if (!overlayKeysActive()) return;
      const action = KEY_ACTIONS[event.keyCode];
      if (!action) return;
      const passthrough = action === "up" || action === "down" || action === "left" || action === "right" ||
        action === "enter" || action === "back";
      if (passthrough) handleKeyDown(event);
      swallowKey(event);
      return;
    }
    handleKeyDown(event);
  }

  function handleOverlayKeyUp(event) {
    if (state.session) {
      if (!overlayKeysActive()) return;
      const action = KEY_ACTIONS[event.keyCode];
      if (action === "enter") handleKeyUp(event);
      swallowKey(event);
      return;
    }
    handleKeyUp(event);
  }

  function mount() {
    buildShell();
    renderCurrent();
    if (playerOverlay) {
      doc.addEventListener("keydown", handleOverlayKeyDown, true);
      doc.addEventListener("keyup", handleOverlayKeyUp, true);
    } else {
      doc.addEventListener("keydown", handleKeyDown);
      doc.addEventListener("keyup", handleKeyUp);
    }
    ticker = win.setInterval(() => {
      if (typeof receiver.pruneExpiredPrompts === "function") receiver.pruneExpiredPrompts();
      updateCountdownText();
    }, 500);
    return api;
  }

  function updateTick(nextState) {
    if (!nextState) return;
    state = { ...state, media: nextState.media ? { ...nextState.media } : state.media };
    updateProgressUi();
    updateCountdownText();
  }

  function destroy() {
    if (ticker) win.clearInterval(ticker);
    ticker = 0;
    if (playerOverlay) {
      doc.removeEventListener("keydown", handleOverlayKeyDown, true);
      doc.removeEventListener("keyup", handleOverlayKeyUp, true);
    } else {
      doc.removeEventListener("keydown", handleKeyDown);
      doc.removeEventListener("keyup", handleKeyUp);
    }
    if (overlayEl && overlayEl.parentNode) overlayEl.parentNode.removeChild(overlayEl);
    overlayEl = null;
    clearNode(root);
  }

  // Fullscreen player UI is always the active Connect surface. onOpenFull
  // from the ready/settings/guest screens uses confirmation when playing.
  const api = {
    mount,
    destroy,
    render,
    renderCurrent,
    updateTick,
    handleKeyDown,
    handleKeyUp,
    requestOpenFullWithConfirm: openFullWithConfirm,
    handleRemoteNavigation,
    _internal: { getFocusables: () => focusables.slice(), handleBack }
  };

  return api;
}
