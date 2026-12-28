const key = "roostertv-hls-buffer";
export const bufferOptions = [5, 15, 30, 60, 90, 150].map(id => ({ id, label: id + " seconds" }));
let sessionValue;
export function playbackBuffer() {
  if (sessionValue) return sessionValue;
  try {
    const id = Number(globalThis.localStorage.getItem(key));
    if (bufferOptions.some(option => option.id === id)) return id;
  } catch (_) {}
  return 30;
}
export function chooseBuffer(option) {
  const id = Number(option.id);
  if (!bufferOptions.some(entry => entry.id === id)) return;
  sessionValue = id;
  try { globalThis.localStorage.setItem(key, String(id)); } catch (_) {}
}
