const aliases = {
  eng: "en", fra: "fr", fre: "fr", spa: "es", ger: "de", deu: "de",
  ita: "it", pol: "pl", por: "pt", rus: "ru", jpn: "ja", kor: "ko",
  zho: "zh", chi: "zh", ara: "ar", nld: "nl", dut: "nl"
};

function baseLanguage(value) {
  const code = String(value || "").trim().toLowerCase().split(/[-_]/)[0];
  return aliases[code] || code;
}

export function matchesDeviceVodLanguage(value, device = globalThis.navigator?.language) {
  const audio = baseLanguage(value);
  return Boolean(audio && audio !== "und" && audio === baseLanguage(device));
}

export function canAutoPlayIptvVod(stream) {
  const vod = stream?.streamOrigin?.iptvVod || stream?.raw?.streamOrigin?.iptvVod;
  return !vod || matchesDeviceVodLanguage(vod.audioLanguage);
}
