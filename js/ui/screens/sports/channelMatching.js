import { sportsNetworks } from "./sportsNetworks.js";

const GENERIC_CHANNEL_WORDS = new Set([
  "the", "and", "live", "sport", "sports", "channel", "network", "plus", "video",
  "tv", "hd", "uhd", "4k", "event", "events", "game", "games"
]);

function normalize(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function channelTokens(channel) {
  return normalize(`${channel.name} ${channel.group} ${channel.sourceName}`)
    .split(" ")
    .filter(Boolean);
}

function gameTokens(game) {
  const tokens = new Set();
  for (const name of game.broadcast) {
    if (normalize(name)) tokens.add(normalize(name));
    normalize(name)
      .split(" ")
      .filter((word) => word.length >= 3 && !GENERIC_CHANNEL_WORDS.has(word))
      .forEach((word) => tokens.add(word));
  }
  [game.leagueShort, game.leagueName].filter(Boolean).forEach((name) => {
    if (normalize(name)) tokens.add(normalize(name));
    normalize(name)
      .split(" ")
      .filter((word) => word.length >= 3 && !GENERIC_CHANNEL_WORDS.has(word))
      .forEach((word) => tokens.add(word));
  });
  for (const team of game.teams) {
    if (normalize(team.name)) tokens.add(normalize(team.name));
    if (team.abbr) tokens.add(normalize(team.abbr));
    normalize(team.shortName)
      .split(" ")
      .filter((word) => word.length >= 4)
      .forEach((word) => tokens.add(word));
  }
  return tokens;
}

// Preserve the plus sign as a word, as Android does for ESPN+ and Paramount+.
function networkName(value) {
  return normalize(String(value ?? "").replace(/\+/g, " plus "));
}
function hasPhrase(name, phrase) {
  return name.includes(` ${phrase} `);
}
const GENERIC_NETWORK_WORDS = new Set(["sports", "network", "tv", "channel", "the", "regional", "home", "plus"]);
const NOT_LIVE = /(?:^| )(?:replay|replays|classic|vault|encore|highlights)(?: |$)/;
function isBanner(value) {
  return /([#=*~_▬━─•■◆★|\-])\1{2,}/.test(value) ||
    (value.length >= 6 && (value.match(/[a-z0-9]/gi) || []).length * 10 < value.length * 4);
}

// Compile once for the selected game, rather than parsing rules for each channel.
function networkRule(value) {
  const key = networkName(value);
  if (!key) return null;
  const aliases = sportsNetworks.aliases[key];
  const distinct = key.split(" ").filter(word => word.length >= 3 && !GENERIC_NETWORK_WORDS.has(word));
  const phrases = aliases || (distinct.length ? distinct : key.length >= 3 ? [key] : []);
  if (!phrases.length) return null;
  const excluded = sportsNetworks.excluded[key] || [];
  return name => (aliases ? phrases.some(phrase => hasPhrase(name, phrase)) : phrases.every(phrase => hasPhrase(name, phrase))) &&
    !excluded.some(phrase => hasPhrase(name, phrase));
}

export function matchSportsChannels(game, channels) {
  const broadcasts = (game.broadcast || []).map(networkName).filter(Boolean);
  const rules = broadcasts.map(networkRule).filter(Boolean);
  const fallback = broadcasts.length ? [] : [...gameTokens(game)];
  const scored = [];
  for (const channel of channels) {
    const name = ` ${networkName(channel.name)} `;
    if (isBanner(String(channel.name || "")) || NOT_LIVE.test(name)) continue;
    let score = rules.filter(rule => rule(name)).length * 20;
    if (!broadcasts.length) {
      const haystack = ` ${channelTokens(channel).join(" ")} `;
      for (const token of fallback) {
        if (!token || token.length < 3) continue;
        if (haystack.includes(` ${token} `)) score += 4;
        else if (haystack.includes(token)) score += 2;
      }
    }
    if (score) scored.push({channel, score});
  }
  return scored.sort((a,b) => b.score-a.score || a.channel.name.localeCompare(b.channel.name))
    .slice(0,4).map(entry => entry.channel);
}
