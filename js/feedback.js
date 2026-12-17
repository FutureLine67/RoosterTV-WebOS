import { SessionStore } from "./core/storage/sessionStore.js";

export function feedbackSettings(screen, platform) {
  const returnFocusKey = "playback:feedback";
  screen.actionMap.set(returnFocusKey, () => screen.openOptionDialog({
    title: "Suggestions & Bugs",
    options: ["Bug","Suggestion"].map(id => ({id,label:id})),
    selectedId: "Bug",
    returnFocusKey,
    onSelect({id}) {
      screen.openTextDialog({
        title: id + " · Private GitHub issue",
        placeholder: "8–2000 characters. Leave out personal details, passwords and links.",
        multiline: true,
        saveLabel: "Send",
        returnFocusKey,
        async onSubmit(value) {
          const dialog = screen.textDialog;
          if (!dialog || dialog.sending) return false;
          const message = value.trim();
          if (message.length < 8 || message.length > 2000) {
            dialog.statusMessage = "Enter 8–2000 characters.";
            return false;
          }
          if (!SessionStore.accessToken) {
            dialog.statusMessage = "Sign in to RoosterTV first.";
            return false;
          }
          dialog.sending = true;
          try {
            const response = await fetch("https://roostertv.nolanslab.cc/api/feedback", {
              method:"POST", redirect:"error",
              headers: { Authorization:"Bearer " + SessionStore.accessToken, "Content-Type":"application/json" },
              body: JSON.stringify({kind:id, message, platform})
            });
            if (response.status === 202) {
              dialog.statusKind = "success";
              dialog.statusMessage = "Queued for hourly delivery. Close to return to Settings.";
              dialog.saveLabel = "Done";
              dialog.onSubmit = () => true;
            } else {
              dialog.statusMessage = response.status === 400 ? "Remove private information and links." :
                response.status === 429 ? "Limit reached. Try again next hour." : "Sign in again and retry.";
            }
          } catch (_) { dialog.statusMessage = "Could not send. Try again."; }
          finally { dialog.sending = false; }
          return false;
        }
      });
      return false;
    }
  }));
}
