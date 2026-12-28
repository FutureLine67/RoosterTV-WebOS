import { ProfileManager } from "../../../core/profile/profileManager.js";
import { AmbientModeStore, AMBIENT_TIMEOUT_OPTIONS } from "../../../data/local/ambientModeStore.js";
import { I18n } from "../../../i18n/index.js";
const t = (key, params = []) => I18n.t(key, params, { fallback: key });
export function renderAmbientSection() {
  const settings = AmbientModeStore.get();
  const pid = ProfileManager.getActiveProfileId();
  const mount = this.settingsMountToken;
  const current = () =>
    this.isMounted &&
    this.activeSection === "appearance" &&
    this.settingsMountToken === mount &&
    ProfileManager.getActiveProfileId() === pid;
  this.actionMap.set(
    "ambient:enabled",
    () => current() && AmbientModeStore.set({ enabled: !AmbientModeStore.get().enabled })
  );
  this.actionMap.set("ambient:timeout", () =>
    this.openOptionDialog({
      title: t("ambient_mode_timeout"),
      options: AMBIENT_TIMEOUT_OPTIONS.map((minutes) => ({
        id: String(minutes),
        label: I18n.getQuantityString("ambient_mode_timeout_minutes", minutes, [minutes])
      })),
      selectedId: String(settings.timeoutMinutes),
      returnFocusKey: "ambient:timeout",
      onSelect: (option) => current() && AmbientModeStore.set({ timeoutMinutes: Number(option.id) })
    })
  );
  return `<div class="settings-stack">${this.renderToggleRow({ focusKey: "ambient:enabled", title: t("ambient_mode_title"), subtitle: "Dim the screen and show a faint RoosterTV logo when idle.", checked: settings.enabled })}${settings.enabled ? this.renderActionRow({ focusKey: "ambient:timeout", title: t("ambient_mode_timeout"), subtitle: t("ambient_mode_timeout_subtitle"), value: I18n.getQuantityString("ambient_mode_timeout_minutes", settings.timeoutMinutes, [settings.timeoutMinutes]) }) : ""}</div>`;
}
