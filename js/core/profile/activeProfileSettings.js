import { AuthManager } from "../auth/authManager.js";
import { ProfileManager } from "./profileManager.js";
import { ProfileSyncService } from "./profileSyncService.js";
import { AvatarRepository } from "../../data/remote/supabase/avatarRepository.js";
import { SupabaseApi } from "../../data/remote/supabase/supabaseApi.js";
import { QrCodeGenerator } from "../qr/qrCodeGenerator.js";

export async function openProfileSettings(onChange) {
  if (!AuthManager.isAuthenticated || document.querySelector(".rooster-profile")) return;
  const previous = document.activeElement;
  const active = String(ProfileManager.getActiveProfileId());
  const generation = AuthManager.sessionGeneration;
  const dialog = document.createElement("div");
  dialog.className = "rooster-profile";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", "Profile Settings");
  dialog.innerHTML = `<style>
    .rooster-profile { position:fixed; top:0; left:0; right:0; bottom:0; z-index:2147483646; display:flex; align-items:center; justify-content:center; background:rgba(8,9,12,.9); color:#fff; font-size:22px; font-size:clamp(16px,1.5vw,30px) }
    .rooster-profile section { box-sizing:border-box; width:92vw; max-width:36em; max-height:90vh; overflow:auto; padding:1.3em; background:#1d1e25; border-radius:1em }
    .rooster-profile h2 { font-size:1.4em; margin:0 0 .5em }
    .rooster-profile button,.rooster-profile input { font:inherit; color:#fff; padding:.55em; margin:.2em; border-radius:.45em; background:#353740; border:2px solid transparent; max-width:95%; cursor:pointer }
    .rooster-profile button:focus,.rooster-profile input:focus { outline:3px solid white }
    .rooster-profile input { width:96%; background:#14151a }
    .rooster-profile label { display:block; margin-top:.55em }
    .rooster-profile [aria-pressed=true] { border-color:#ff8840; background:#573421 }
    .rooster-profile [role=status] { position:sticky; top:0; z-index:1; background:#1d1e25; min-height:1.5em; color:#ffbe89 }
    .rooster-profile img { object-fit:contain; width:3em; height:3em; vertical-align:middle }
    .rooster-profile .choices { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); padding:.25em }
    .rooster-profile .choices button { padding:.2em; min-width:0 }
    .rooster-profile .choices img { max-width:100% }
    .rooster-profile canvas { background:white; width:8em; height:8em; display:block; margin:.45em auto }
    .rooster-profile p { overflow-wrap:anywhere; margin:.35em 0 }
  </style><section>
    <h2>Profile Settings</h2>
    <button data-close>Back</button><button data-refresh>Refresh</button>
    <p role="status" aria-live="polite">Loading your profile…</p>
    <div data-form hidden>
      <label>Display name<input maxlength="32" data-name></label>
      <button data-save>Save name</button>
      <h3>Profile icon</h3><img data-photo alt="Current icon" hidden>
      <button data-clear>Remove icon</button>
      <div class="choices"></div>
      <p>Scan with your phone to upload a picture. Sign in with this account, save, then select Refresh above.</p><canvas></canvas><p data-url></p>
      <h3>Profile PIN</h3>
      <label>Current PIN, if set<input data-current type="password" inputmode="numeric" maxlength="4" autocomplete="off"></label>
      <label>New four-digit PIN<input data-new type="password" inputmode="numeric" maxlength="4" autocomplete="new-password"></label>
      <label>Confirm new PIN<input data-confirm type="password" inputmode="numeric" maxlength="4" autocomplete="new-password"></label>
      <button data-pin>Save PIN</button><button data-remove>Remove PIN</button>
    </div></section>`;
  document.body.appendChild(dialog);
  const find = selector => dialog.querySelector(selector);
  const status = find("[role=status]");
  let busy = false;
  let changed = false;
  const valid = () => dialog.isConnected && AuthManager.isAuthenticated &&
    generation === AuthManager.sessionGeneration && active === String(ProfileManager.getActiveProfileId());
  const index = Number(active);
  const close = () => {
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("keyup", swallow, true);
    document.removeEventListener("nuvio:ambient-shown", close);
    dialog.remove();
    previous?.focus?.();
    if (changed) onChange();
  };
  const swallow = event => event.stopImmediatePropagation();
  function key(event) {
    swallow(event);
    if (["Escape","GoBack","BrowserBack"].includes(event.key) || event.keyCode === 461 ||
        (event.key === "Backspace" && event.target.tagName !== "INPUT")) {
      event.preventDefault();
      close();
      return;
    }
    const el = document.activeElement;
    const arrows = {ArrowDown:1,ArrowUp:-1,ArrowLeft:-1,ArrowRight:1,Tab:event.shiftKey?-1:1};
    if (el.tagName === "INPUT" && ["ArrowLeft","ArrowRight"].includes(event.key)) return;
    if (event.key === "Enter" && el.tagName === "BUTTON") {
      event.preventDefault();
      if (!event.repeat) el.click();
      return;
    }
    if (!(event.key in arrows)) return;
    event.preventDefault();
    const nodes = [...dialog.querySelectorAll("button,input")].filter(node => node.offsetWidth);
    const current = nodes.indexOf(el);
    let step = arrows[event.key];
    if (el.parentElement?.classList.contains("choices") && ["ArrowDown","ArrowUp"].includes(event.key)) {
      step *= 5;
      if (!nodes[current + step]?.parentElement?.classList.contains("choices")) {
        const buttons = [...find(".choices").children];
        step = nodes.indexOf(step > 0 ? buttons[buttons.length-1] : buttons[0]) - current + arrows[event.key];
      }
    }
    nodes[(current + step + nodes.length) % nodes.length]?.focus();
  }
  window.addEventListener("keydown", key, true);
  window.addEventListener("keyup", swallow, true);
  document.addEventListener("nuvio:ambient-shown", close);
  find("[data-close]").onclick = close;
  find("[data-close]").focus();

  async function perform(job, message = "Updated") {
    if (busy || !valid()) return;
    busy = true;
    status.textContent = "Please wait…";
    try {
      await job();
      status.textContent = message;
    } catch (err) {
      status.textContent = err instanceof ProfileInputError ? err.message : "Could not sync. Check your connection and refresh.";
    } finally {
      busy = false;
      if (status.textContent && document.activeElement?.tagName !== "BUTTON") status.scrollIntoView({ block: "nearest" });
    }
  }
  async function refresh() {
    const profiles = await ProfileSyncService.pull(true);
    const profile = profiles.find(item => String(item.id) === active);
    if (!valid() || !profile) throw new Error("Profile unavailable");
    find("[data-name]").value = profile.name;
    find("[data-form]").hidden = false;
    const photo = find("[data-photo]");
    const catalog = await AvatarRepository.getAvatarCatalog();
    if (!valid()) return;
    const current = profile.avatarUrl || AvatarRepository.getAvatarImageUrl(profile.avatarId, catalog);
    photo.hidden = !current;
    if (current) photo.src = current;
    const choices = find(".choices");
    choices.textContent = "";
    for (const item of catalog) {
      const button = document.createElement("button");
      const image = document.createElement("img");
      image.src = AvatarRepository.getAvatarImageUrl(item.id, catalog) || item.imageUrl;
      image.alt = button.title = item.displayName;
      image.loading = "lazy";
      button.setAttribute("aria-pressed", String(!profile.avatarUrl && profile.avatarId === item.id));
      button.appendChild(image);
      button.onclick = () => perform(async () => {
        await icon(item.id, null);
        choices.children[catalog.indexOf(item)]?.focus();
      }, item.displayName + " selected");
      choices.appendChild(button);
    }
  }
  async function patch(fields) {
    if (!valid()) throw new Error("Profile changed");
    await SupabaseApi.rpc("sync_patch_profile", { p_profile_id:index, ...fields }, true);
    changed = true;
    await refresh();
  }
  const icon = (id, url) => patch({
    p_avatar_id:id, p_avatar_id_provided:true, p_avatar_url:url, p_avatar_url_provided:true
  });
  find("[data-save]").onclick = () => perform(() => {
    const name = find("[data-name]").value.trim();
    if (!name) throw new ProfileInputError("Enter a name.");
    return patch({p_name:name});
  });
  find("[data-clear]").onclick = () => perform(() => icon(null, null));
  find("[data-refresh]").onclick = () => perform(async () => { await refresh(); changed = true; }, "Profile refreshed");
  async function pin(remove) {
    const current = find("[data-current]").value;
    const next = find("[data-new]").value;
    if (!remove && (!/^\d{4}$/.test(next) || next !== find("[data-confirm]").value))
      throw new ProfileInputError("Enter the same four digits twice.");
    if (remove && !/^\d{4}$/.test(current)) throw new ProfileInputError("Enter your current PIN.");
    const ok = remove ? await ProfileSyncService.clearProfilePin(index, current)
      : await ProfileSyncService.setProfilePin(index, next, current);
    if (!ok) throw new ProfileInputError("Check the current PIN and try again.");
    for (const field of dialog.querySelectorAll("input[type=password]")) field.value = "";
    changed = true;
  }
  find("[data-pin]").onclick = () => perform(() => pin(false), "PIN saved");
  find("[data-remove]").onclick = () => perform(() => pin(true), "PIN removed");
  const link = "https://roostertv.nolanslab.cc/account/#avatar-" + index;
  find("[data-url]").textContent = link;
  QrCodeGenerator.generate(find("canvas"), link, 320);
  await perform(refresh, "");
}

class ProfileInputError extends Error {}
