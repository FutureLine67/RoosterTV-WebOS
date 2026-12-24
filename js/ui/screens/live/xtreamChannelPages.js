export const CHANNEL_PAGE_SIZE = 30;
const CACHE_PAGES = 4;

function cancelled() {
  const error = new Error("Channel load cancelled.");
  error.name = "AbortError";
  return error;
}

// The bounded wire reader owns the temporary provider array. Retain only the
// requested visible page; provider fields and the complete lineup do not escape.
function* visibleChannels(streams, category, hidden) {
  if (!Array.isArray(streams)) throw new Error("The provider did not send this channel category.");
  const seen = new Set();
  for (const stream of streams) {
    if (!stream || stream.stream_id == null) continue;
    if (stream.category_id != null && String(stream.category_id) !== "" && String(stream.category_id) !== category.id) continue;
    const id = String(stream.stream_id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const channel = {
      id, name: String(stream.name || "Channel"), logo: String(stream.stream_icon || ""),
      epgId: String(stream.epg_channel_id || ""), group: category.name || "Uncategorized",
      groupId: category.id, kind: "live"
    };
    if (hidden(channel)) continue;
    yield channel;
  }
}

export function xtreamChannelPage(streams, category, {start = 0, last = false, hidden = () => false, locate = null} = {}) {
  if (locate) {
    let index = 0, found = -1, locatedId = "";
    for (const channel of visibleChannels(streams, category, hidden)) {
      if (found < 0 && (locate.id != null ? channel.id === String(locate.id) : channel.epgId === locate.epgId && channel.name === locate.name)) {
        found = index; locatedId = channel.id;
      }
      index++;
    }
    if (found < 0) return {categoryId:category.id, start:0, total:index, channels:[], notFound:true};
    return {...xtreamChannelPage(streams, category, {start:found, hidden}), locatedId};
  }
  const requested = Math.max(0, Math.floor((Number(start) || 0) / CHANNEL_PAGE_SIZE) * CHANNEL_PAGE_SIZE);
  let total = 0;
  const channels = [];
  // A last-page request keeps a rolling page, then trims to the final boundary.
  for (const channel of visibleChannels(streams, category, hidden)) {
    if (last) {
      if (total % CHANNEL_PAGE_SIZE === 0) channels.length = 0;
      channels.push(channel);
    } else if (total >= requested && total < requested + CHANNEL_PAGE_SIZE) channels.push(channel);
    total++;
  }
  const finalStart = Math.max(0, Math.floor((total - 1) / CHANNEL_PAGE_SIZE) * CHANNEL_PAGE_SIZE);
  if (!last && requested > finalStart) return xtreamChannelPage(streams, category, {start: finalStart, hidden});
  return {categoryId: category.id, start: last ? finalStart : requested, total, channels};
}

// One serial category request and four compact pages per source/profile owner.
// Selecting a newer page cancels the previous request; stale requests never
// enter the cache or start the next queued network operation.
export class XtreamChannelPages {
  constructor({categories, load, hidden = () => false, current = () => true, timeoutMs = 20000, makePage = xtreamChannelPage}) {
    this.categories = new Map(categories.map(category => [category.id, category]));
    this.load = load;
    this.hidden = hidden;
    this.current = current;
    this.timeoutMs = timeoutMs;
    this.makePage = makePage;
    this.cache = new Map();
    this.counts = new Map();
    this.sequence = 0;
    this.controller = null;
    this.pending = null;
  }

  clear() {
    this.sequence++;
    this.controller?.abort();
    this.cache.clear();
    this.counts.clear();
  }

  async read(id, start = 0, {last = false, force = false, locate = null} = {}) {
    const sequence = ++this.sequence;
    this.controller?.abort();
    const category = this.categories.get(String(id));
    if (!category) throw new Error("This channel category is unavailable.");
    const active = () => sequence === this.sequence && this.current();
    if (!active()) throw cancelled();
    const count = this.counts.get(category.id);
    let offset = Math.max(0, Math.floor((Number(start) || 0) / CHANNEL_PAGE_SIZE) * CHANNEL_PAGE_SIZE);
    if (last && count != null) offset = Math.max(0, Math.floor((count - 1) / CHANNEL_PAGE_SIZE) * CHANNEL_PAGE_SIZE);
    const key = JSON.stringify([category.id, offset]);
    const cached = this.cache.get(key);
    if (!locate && !force && cached && Date.now() - cached.at < 300000 && (!last || count != null)) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached.page;
    }
    const previous = this.pending;
    const operation = (async () => {
      await previous?.catch(() => {});
      if (!active()) throw cancelled();
      const controller = new AbortController();
      this.controller = controller;
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.timeoutMs);
      try {
        const streams = await this.load(category.id, controller.signal, {force});
        if (!active()) throw cancelled();
        const page = await this.makePage(streams, category, {start: offset, last, hidden: this.hidden, locate,
          current: () => active() && !controller.signal.aborted});
        if (!active()) throw cancelled();
        if (timedOut) throw new Error("Channel load timed out.");
        this.counts.set(page.categoryId, page.total);
        const savedKey = JSON.stringify([page.categoryId, page.start]);
        if (!page.notFound) {
          this.cache.delete(savedKey);
          this.cache.set(savedKey, {at: Date.now(), page});
        }
        while (this.cache.size > CACHE_PAGES) this.cache.delete(this.cache.keys().next().value);
        return page;
      } catch (error) {
        if (!active()) throw cancelled();
        if (timedOut) throw new Error("This channel category timed out. Try again.", {cause:error});
        throw error;
      } finally {
        clearTimeout(timer);
        if (this.controller === controller) this.controller = null;
      }
    })();
    this.pending = operation.then(() => undefined, () => undefined);
    return operation;
  }
}
