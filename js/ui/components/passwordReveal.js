/* An eye button for password fields in the web app. Each field opts in with
   the data-password-reveal attribute; data-password-reveal-name overrides the
   name derived from the field's label. The button is inserted beside the field
   so it is not part of the input's accessible name and never submits a form. */

const ICONS = `
  <svg class="password-toggle-icon password-toggle-icon--show" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"></path>
    <circle cx="12" cy="12" r="3"></circle>
  </svg>
  <svg class="password-toggle-icon password-toggle-icon--hide" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"></path>
    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"></path>
    <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"></path>
    <path d="M1 1l22 22"></path>
  </svg>`;

function fieldName(input) {
  const labels = input.labels ? Array.from(input.labels) : [];
  for (const label of labels) {
    const text = label.textContent.replace(/\s+/g, " ").trim();
    if (text) return text;
  }
  return "Password";
}

function currentName(input) {
  const explicit = (input.getAttribute("data-password-reveal-name") || "").trim();
  return explicit || fieldName(input);
}

function applyToggleState(toggle, input) {
  const revealed = toggle.getAttribute("data-revealed") === "true";
  toggle.setAttribute("aria-label", `${revealed ? "Hide" : "Show"} ${currentName(input)}`);
  toggle.setAttribute("aria-pressed", revealed ? "true" : "false");
}

export function refreshPasswordRevealNames(root = document) {
  for (const field of root.querySelectorAll(".password-field")) {
    const input = field.querySelector("input[data-password-reveal]");
    const toggle = field.querySelector(".password-toggle");
    if (input && toggle) applyToggleState(toggle, input);
  }
}

export function initPasswordReveals(root = document) {
  if (!root || typeof root.querySelectorAll !== "function") return;
  const doc = root.ownerDocument || root;
  for (const input of root.querySelectorAll("input[data-password-reveal]")) {
    if (input.closest(".password-field")) continue;
    const host = input.closest("label") || input;
    if (!host || !host.parentNode) continue;
    const holder = doc.createElement("div");
    holder.className = "password-field";
    host.parentNode.insertBefore(holder, host);
    holder.appendChild(host);

    const toggle = doc.createElement("button");
    toggle.type = "button";
    toggle.className = "password-toggle";
    toggle.innerHTML = ICONS;
    toggle.setAttribute("data-revealed", "false");
    applyToggleState(toggle, input);
    if (input.id) toggle.setAttribute("aria-controls", input.id);
    toggle.addEventListener("click", () => {
      const revealing = input.type === "password";
      const start = input.selectionStart;
      const end = input.selectionEnd;
      input.type = revealing ? "text" : "password";
      toggle.setAttribute("data-revealed", revealing ? "true" : "false");
      applyToggleState(toggle, input);
      input.focus({ preventScroll: true });
      if (start !== null && end !== null) {
        try {
          input.setSelectionRange(start, end);
        } catch {
          // Some browsers drop the caret when the input type changes; focus is enough.
        }
      }
    });
    holder.appendChild(toggle);
  }
}
