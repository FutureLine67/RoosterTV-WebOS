import {importM3u} from "../../../liveTvParsers.js";
import {XtreamChannelPages, CHANNEL_PAGE_SIZE} from "./xtreamChannelPages.js";

const matches = (channel, locate) => locate.tail != null
  ? channel.canonicalTail === locate.tail
  : channel.epgId === locate.epgId && channel.name === locate.name;

export async function m3uCategories(text, current) {
  const groups = new Map();
  await importM3u(text, current, true, batch => {
    for (const channel of batch) if (!groups.has(channel.groupId)) {
      groups.set(channel.groupId, {id:channel.groupId, name:channel.group});
    }
  });
  return [...groups.values()];
}

// Only the requested page and a rolling last page survive each 128-entry batch.
// Playback URLs and original case/guide IDs remain untouched.
export async function m3uChannelPage(text, category, {start=0, last=false, hidden=()=>false, locate=null, current=()=>true}={}) {
  if (locate?.across) {
    let found = null;
    await importM3u(text, current, true, batch => {
      for (const channel of batch) if (!hidden(channel) && matches(channel, locate)) {
        found = {id:channel.groupId, name:channel.group};
        return false;
      }
    });
    if (!found) return {categoryId:category.id,start:0,total:0,channels:[],notFound:true};
    return m3uChannelPage(text, found, {hidden, locate:{...locate,across:false}, current});
  }
  let total = 0, locatedId = "", selectedStart = Math.max(0, Math.floor((Number(start)||0)/CHANNEL_PAGE_SIZE)*CHANNEL_PAGE_SIZE);
  let channels = [], tail = [];
  await importM3u(text, current, true, batch => {
    for (const channel of batch) {
      if (channel.groupId !== category.id || hidden(channel)) continue;
      if (total % CHANNEL_PAGE_SIZE === 0) tail = [];
      tail.push(channel);
      if (locate && !locatedId && matches(channel, locate)) {
        locatedId = channel.id;
        selectedStart = total - total % CHANNEL_PAGE_SIZE;
        channels = tail.slice(0,-1);
      }
      if ((!locate || locatedId) && total >= selectedStart && total < selectedStart+CHANNEL_PAGE_SIZE) channels.push(channel);
      total++;
    }
  });
  if (locate && !locatedId) return {categoryId:category.id,start:0,total,channels:[],notFound:true};
  const finalStart = Math.max(0, Math.floor((total-1)/CHANNEL_PAGE_SIZE)*CHANNEL_PAGE_SIZE);
  if (last || selectedStart > finalStart) { selectedStart = finalStart; channels = tail; }
  return {categoryId:category.id,start:selectedStart,total,channels,...(locatedId?{locatedId}:{})};
}

export class M3uChannelPages extends XtreamChannelPages {
  constructor({loadText, initialText, ...options}) {
    super({...options, load:(_id,signal,request)=>this.readText(signal,request), makePage:m3uChannelPage});
    this.loadText = loadText;
    // One bounded wire text, never a second full collection of channel models.
    // Route snapshots deliberately exclude this text and the reader itself.
    this.text = initialText ?? null;
    this.textAt = Date.now();
  }

  async readText(signal, {force=false}={}) {
    if (!force && this.text !== null && Date.now()-this.textAt < 300000) return this.text;
    const sequence = this.sequence;
    const text = await this.loadText(signal);
    if (!this.current() || signal?.aborted || sequence !== this.sequence) throw new Error("Playlist import cancelled");
    this.text = text;
    this.textAt = Date.now();
    return text;
  }

  locate(target) {
    const first = this.categories.keys().next().value;
    return first == null ? Promise.resolve(null) : this.read(first,0,{locate:{...target,across:true}});
  }

  clear() {
    super.clear();
    this.text = null;
  }
}
