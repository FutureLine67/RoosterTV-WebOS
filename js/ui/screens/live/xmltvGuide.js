import sax from "sax";
import {guideArtwork,guideEpisode} from "./guideMetadata.js";

function parseXmltvDate(value) {
  const match = String(value || "").match(
    /^(\d{4})(\d{2})(\d{2})[T ]?(\d{2})(\d{2})(\d{2})?\s*([+-]\d{2}:?\d{2}|Z)?/
  );
  if (!match) return null;
  const [, year, month, day, hour, minute, second = "00", zone] = match;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}${zone && zone !== "Z" ? zone.replace(/^([+-]\d{2})(\d{2})$/, "$1:$2") : "Z"}`;
  const time = Date.parse(iso);
  return Number.isFinite(time) ? new Date(time) : null;
}

export async function readXmltvGuide(response, current, now = Date.now(), channels = null) {
  const guide = new Map();
  guide.aliases = new Map();
  guide.programCount = 0;
  const ids = channels && new Set();
  const names = channels && new Set();
  for (const item of channels || []) {
    if (item.epgId) ids.add(String(item.epgId));
    if (item.id) ids.add(String(item.id));
    if (item.name) names.add(item.name.trim().toLowerCase());
  }
  const retention = 30 * 3600000;
  guide.retainedStart = now - retention;
  guide.retainedEnd = now + retention;

  let channel = "", programme = null, field = "", value = "", episodeSystem = "", onscreen = false;
  const parser = sax.parser(true);
  parser.onopentag = ({ name, attributes }) => {
    if (name === "channel") channel = attributes.id || "";
    if (name === "programme" && (!ids || ids.has(attributes.channel))) {
      const start = parseXmltvDate(attributes.start);
      const stop = parseXmltvDate(attributes.stop);
      if (attributes.channel && start && stop && stop > start && stop > guide.retainedStart && start < guide.retainedEnd) {
        onscreen = false;
        programme = { channel: attributes.channel, start, stop, title: "", description: "", category: "", episode: "", poster: "" };
      }
    }
    if ((name === "display-name" && channel) || (programme && ["title","desc","category","episode-num"].includes(name))) {
      if(name === "episode-num") episodeSystem=attributes.system||"";
      field = name;
      value = "";
    }
    if(programme && name === "icon" && !programme.poster) programme.poster=guideArtwork(attributes.src);
  };
  parser.ontext = parser.oncdata = (text) => {
    if (field) { const limit=field === "desc" ? 4096 : field === "category" ? 128 : field === "episode-num" ? 80 : 512; value += text.slice(0,Math.max(0,limit-value.length)); }
  };
  parser.onclosetag = (name) => {
    if (field && name === field) {
      const content = value.trim();
      if (field === "display-name" && content && (!names || names.has(content.toLowerCase()))) {
        guide.aliases.set(content.toLowerCase(), channel);
        if (ids) ids.add(channel);
      }
      if (field === "title" && !programme.title) programme.title = content;
      if (field === "desc" && !programme.description) programme.description = content;
      if (field === "category" && !programme.category) programme.category = content;
      if (field === "episode-num") {
        const episode=guideEpisode(content,episodeSystem);
        if(episode && (!programme.episode || (episodeSystem === "onscreen" && !onscreen))) { programme.episode=episode;onscreen=episodeSystem === "onscreen"; }
      }
      field = ""; value = "";
    }
    if (name === "channel") channel = "";
    if (name === "programme" && programme) {
      if (!guide.has(programme.channel)) guide.set(programme.channel, []);
      guide.get(programme.channel).push(programme);
      guide.programCount++;
      programme = null;
    }
  };

  const step = 32768;
  async function consume(text) {
    for (let start = 0; start < text.length; start += step) {
      if (!current()) throw new Error("Guide load cancelled");
      parser.write(text.slice(start, start + step));
      if (start + step < text.length) await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  if (response.body?.getReader && typeof TextDecoder === "function") {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (current()) {
        const chunk = await reader.read();
        if (chunk.done) break;
        await consume(decoder.decode(chunk.value, { stream: true }));
      }
      await consume(decoder.decode());
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  } else {
    await consume(await response.text());
  }
  if (!current()) throw new Error("Guide load cancelled");
  parser.close();
  for (const entries of guide.values()) entries.sort((left, right) => left.start - right.start);
  return guide;
}
