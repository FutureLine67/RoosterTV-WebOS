import {guideText,guideArtwork} from "./guideMetadata.js";
function decoded(value) {
  const text = String(value || "");
  try {
    const bytes = Uint8Array.from(atob(text), char => char.charCodeAt(0));
    if (typeof TextDecoder === "function") return new TextDecoder("utf-8", {fatal:true}).decode(bytes);
    return decodeURIComponent(Array.from(bytes, byte => "%" + byte.toString(16).padStart(2,"0")).join(""));
  } catch { return text; }
}

export function xtreamProgrammes(data, now = Date.now()) {
  if (!Array.isArray(data?.epg_listings)) throw new Error("Channel guide unavailable");
  return data.epg_listings.map(row => {
    const start = Number(row.start_timestamp) * 1000;
    const stop = Number(row.stop_timestamp || row.end_timestamp) * 1000;
    if (!Number.isFinite(start) || !Number.isFinite(stop) || stop <= start || stop <= now - 30 * 3600000 || start >= now + 30 * 3600000) return null;
    return {start:new Date(start), stop:new Date(stop), title:guideText(decoded(row.title),512), description:guideText(decoded(row.description),4096), category:guideText(row.category,128), episode:guideText(row.episode,80), poster:guideArtwork(row.cover,row.icon,row.poster,row.image)};
  }).filter(Boolean).sort((left,right) => left.start - right.start);
}

export async function channelGuidePage(channels, cache, load, current, now = Date.now()) {
  let failed = false;
  for (let index = 0; index < channels.length; index += 2) {
    if (!current()) throw new Error("Guide load cancelled");
    await Promise.all(channels.slice(index,index+2).map(async channel => {
      const key = String(channel.id);
      const cached = cache.get(key);
      if (cached && now - cached.at < 300000) return;
      try {
        const data = await load(channel);
        if (!current()) return;
        const programmes = xtreamProgrammes(data,now);
        cache.delete(key);
        cache.set(key,{at:now, programmes});
        while (cache.size > 120) cache.delete(cache.keys().next().value);
      } catch { failed = true; }
    }));
  }
  if (!current()) throw new Error("Guide load cancelled");
  const guide = new Map();
  guide.programCount = 0;
  for (const channel of channels) {
    const programmes = cache.get(String(channel.id))?.programmes || [];
    guide.set(String(channel.epgId || channel.id),programmes);
    guide.set(String(channel.id),programmes);
    guide.programCount += programmes.length;
  }
  return {guide, failed};
}
