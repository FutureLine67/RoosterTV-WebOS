import {localStations} from "../../../localStations.js";

export const LOCAL_MATCH_LIMIT = 3000;
export const LOCAL_SEARCH_LIMIT = 150;
const channelKey = channel => JSON.stringify([channel.sourceId, channel.id]);
export const localSearchText = channel => [channel.name,channel.epgId,channel.tvgName,channel.group].filter(Boolean).join(" ").toUpperCase();

// Read one provider category at a time. Only matching, compact channel models
// survive the next request; searches never need a second full lineup in memory.
export async function discoverLocalChannels({sources,market,query="",request,parsePlaylist,current,hidden=()=>false}) {
  const term=query.trim().toUpperCase(), limit=term?LOCAL_SEARCH_LIMIT:LOCAL_MATCH_LIMIT;
  let retained=[];let limited=false;
  const keep = batch => {
    if (!current()) return;
    const candidates=new Map(retained.map(channel=>[channelKey(channel),channel]));
    if(term) {
      for(const channel of batch) if(!hidden(channel)&&localSearchText(channel).includes(term)&&candidates.size<limit) candidates.set(channelKey(channel),channel);
    } else {
      const visible=batch.filter(channel=>!hidden(channel));
      const unique=new Map([...retained,...visible].map(channel=>[channelKey(channel),channel]));
      const matches=localStations(market,[...unique.values()]);
      candidates.clear();
      for(const station of matches) {
        if(station.hits.length>150)limited=true;
        for(const channel of station.hits.slice(0,150)) {
          if(candidates.size>=limit&&!candidates.has(channelKey(channel))){limited=true;continue;}
          candidates.set(channelKey(channel),channel);
        }
      }
    }
    retained=[...candidates.values()];
  };
  const {failures}=await visitChannelCategories({sources,request,parsePlaylist,current,hidden,keep,done:()=>Boolean(term)&&retained.length>=limit});
  return {channels:current()?retained:[],failures,limited:limited||(Boolean(term)&&retained.length>=limit)};
}

export async function visitChannelCategories({sources,request,parsePlaylist,current,hidden=()=>false,keep,done=()=>false}) {
  let failures=0;
  for(const source of sources.filter(source=>source&&source.enabled!==false&&source.importLive!==false)) {
    if(!current()||done())break;
    try {
      if(source.type==="m3u") {
        const data=await request(`/catalog?playlistId=${encodeURIComponent(source.id)}&kind=m3u`);
        if(!current())break;
        const accept = channels => {
          if(!current()||done())return false;
          keep(channels.map(channel=>({...channel,id:String(channel.id||channel.url||""),sourceId:source.id,sourceType:"m3u",sourceName:source.name||"Playlist"})).filter(channel=>!hidden(channel)));
          return current()&&!done();
        };
        const parsed=await parsePlaylist(data.text||"",current,true,accept);
        // Legacy injected readers may return a collection instead of batches.
        if(parsed.channels.length)accept(parsed.channels);
        continue;
      }
      const base=`/catalog?playlistId=${encodeURIComponent(source.id)}&kind=live`;
      const categories=await request(base+"&action=get_live_categories");
      if(!current())break;
      if(!Array.isArray(categories)||!categories.length){failures++;continue;}
      const seen=new Set();
      for(const category of categories) {
        if(!current()||done())break;
        const id=String(category?.category_id??"");
        if(!id||seen.has(id))continue;
        seen.add(id);
        if(hidden({sourceId:source.id,groupId:id,group:category.category_name||""}))continue;
        try {
          const streams=await request(base+"&action=get_live_streams&category_id="+encodeURIComponent(id));
          if(!current())break;
          if(!Array.isArray(streams))throw new Error("Invalid channel category");
          keep(streams.filter(stream=>stream&&stream.stream_id!=null&&(!stream.category_id||String(stream.category_id)===id)).map(stream=>({
            id:String(stream.stream_id),name:stream.name||"Channel",logo:stream.stream_icon||"",
            group:category.category_name||"Uncategorized",groupId:id,epgId:stream.epg_channel_id||"",
            sourceId:source.id,sourceType:"xtream",sourceName:source.name||"Provider"
          })).filter(channel=>!hidden(channel)));
        } catch {if(!current())break;failures++;}
      }
    } catch {if(!current())break;failures++;}
  }
  return {failures};
}

// Bound even chunked replies from providers that ignore category_id.
export async function readLocalCatalog(response,maxBytes=4*1024*1024) {
  return JSON.parse(await readBoundedCatalogText(response,maxBytes));
}

export async function readBoundedCatalogText(response,maxBytes=4*1024*1024) {
  if(Number(response.headers.get("content-length"))>maxBytes){await response.body?.cancel().catch(()=>{});throw new Error("Channel category is too large");}
  if(!response.body?.getReader) {
    const text=await response.text();
    if(new TextEncoder().encode(text).length>maxBytes)throw new Error("Channel category is too large");
    return text;
  }
  const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0,text="";
  try {
    while(true) {
      const part=await reader.read();if(part.done)break;
      bytes+=part.value.byteLength;
      if(bytes>maxBytes)throw new Error("Channel category is too large");
      text+=decoder.decode(part.value,{stream:true});
    }
    return text+decoder.decode();
  } catch(error) {await reader.cancel().catch(()=>{});throw error;}
  finally {reader.releaseLock();}
}
