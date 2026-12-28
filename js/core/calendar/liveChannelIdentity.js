// Android keeps original case and delimiters, and appends #2, #3, ... when
// a complete identity is already used. Number before filtering hidden entries.
export function createChannelIdentityTail() {
  const used = new Set();
  const next = new Map();
  return channel => {
    const base = [channel.epgId || "", channel.name].join("|");
    let key = base, suffix = next.get(base) || 2;
    while (used.has(key)) key = base + "#" + suffix++;
    used.add(key);
    if (suffix > 2) next.set(base, suffix);
    return key;
  };
}

export function liveChannelIdentity(source, channel) {
  return source + "|" + (channel.canonicalTail ?? [channel.epgId || "", channel.name].join("|"));
}
