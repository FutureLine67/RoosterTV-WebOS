import { LayoutPreferences } from "../../data/local/layoutPreferences.js";
import { Router } from "../navigation/routerState.js";
import { ScreenUtils } from "../navigation/screen.js";
import { activateLegacySidebarAction, renderLegacySidebar } from "./sidebarNavigation.js";

const controls = "button:not(:disabled), select:not(:disabled), input:not(:disabled), a[href], [tabindex='0']";

export function renderBroadcastNavigation({ selectedRoute }) {
  return renderLegacySidebar({ selectedRoute, layout: LayoutPreferences.get(), expanded: true });
}

export function bindBroadcastNavigation(container) {
  const sidebar = container.querySelector(".home-sidebar");
  let pointerDown = false;
  const updateExpansion = () => {
    if (pointerDown || !sidebar.isConnected) return;
    const expanded = sidebar.contains(document.activeElement);
    sidebar.classList.toggle("expanded", expanded);
    sidebar.classList.toggle("content-expanded", expanded);
  };
  sidebar.addEventListener("focusin", updateExpansion);
  sidebar.addEventListener("focusout", () => Promise.resolve().then(updateExpansion));
  // Keep targets stationary between mousedown, focus and click. Keyboard
  // focus still expands/collapses immediately; pointer focus waits for click.
  container.onmousedown = () => {
    pointerDown = true;
    document.addEventListener("mouseup", () => setTimeout(() => {
      pointerDown = false;
      updateExpansion();
    }, 0), { once: true });
  };
  sidebar.addEventListener("click", (event) => {
    const target = event.target.closest("[data-action]");
    if (target) activateLegacySidebarAction(target.dataset.action, Router.getCurrent());
  });
  const initial = sidebar.querySelector(".selected");
  initial?.classList.add("focused");
  initial?.focus();
}

export function broadcastKeyDown(event) {
  const scope = this.container?.querySelector(".live-tv-manager:not([hidden])") || this.container?.querySelector('.live-guide-options[role="dialog"][aria-hidden="false"]') || this.container;
  if (!scope) return;
  const current = document.activeElement;
  if (scope.contains(current) && current.matches(controls)) {
    if (current.matches("input") && [37, 39].includes(event.keyCode)) return;
    if (current.matches("select") && [38, 40].includes(event.keyCode) && current.dataset.editing) return;
    if (current.matches("select") && event.keyCode === 13) {
      if (current.dataset.editing) delete current.dataset.editing;
      else current.dataset.editing = "true";
      return;
    }
    scope.querySelector(".focused")?.classList.remove("focused");
    current.classList.add("focused");
    if (event.keyCode === 13 && current.matches("button, a")) {
      event.preventDefault();
      current.click();
      return;
    }
  }
  if (ScreenUtils.handleDpadNavigation(event, scope, controls)) {
    scope.querySelector(".focused")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    return;
  }
  if (event.keyCode === 37 && scope === this.container) {
    const sidebar = this.container.querySelector(".home-sidebar");
    if (sidebar && !sidebar.contains(current)) {
      event.preventDefault();
      sidebar.querySelector(".selected")?.focus();
    }
  }
}
