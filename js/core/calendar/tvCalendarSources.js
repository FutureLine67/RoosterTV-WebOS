// The Live TV Calendar uses TVmaze episode dates, as Android's CalendarSources does.
// Requests are fixed metadata endpoints; no manifests, providers or executable add-ons.
const DAY=86_400_000;
const BASE="https://api.tvmaze.com";
const MAX_BYTES=512*1024;

export function calendarSeasons(rows=[], now=Date.now()) {
  const from=new Date(now-40*DAY).toISOString().slice(0,10);
  const to=new Date(now+130*DAY).toISOString().slice(0,10);
  return (Array.isArray(rows)?rows:[]).filter(row=>Number(row.id)>0 &&
    (!row.endDate || row.endDate>=from) && (!row.premiereDate || row.premiereDate<=to) &&
    (row.premiereDate || !row.endDate)).slice(-2);
}

export function calendarEpisode(row, show, contentId, seasonOrder) {
  const season=Number(row.season),episode=Number(row.number);
  const instant=Date.parse(row.airstamp || "");
  const released=Number.isFinite(instant)?new Date(instant).toISOString():String(row.airdate||"");
  if(!(season>0) || !(episode>0) || !/^\d{4}-\d{2}-\d{2}/.test(released))return null;
  const tags=[];
  if(episode===1)tags.push(season===1?"Series premiere":"Season premiere");
  if(Number(seasonOrder)>0 && episode===Number(seasonOrder))tags.push("Season finale");
  return {videoId:`${contentId}:${season}:${episode}`,season,episode,released,title:row.name||null,
    thumbnail:row.image?.medium||null,network:show.network?.name||show.webChannel?.name||"",
    streaming:Boolean(show.webChannel),runtime:Number(row.runtime)||null,tags,
    summary:String(row.summary||"").replace(/<[^>]*>/g,"").replace(/&amp;/g,"&")};
}

export function createTvCalendarSources({fetchImpl=(...args)=>fetch(...args),now=()=>Date.now(),
  pause=ms=>new Promise(resolve=>setTimeout(resolve,ms)),interval=520}={}) {
  let queue=Promise.resolve(),last=-Infinity;
  const dailyCache=new Map();
  async function request(path,signal) {
    const perform=async()=>{
      if(signal?.aborted)throw new DOMException("Cancelled","AbortError");
      const delay=last+interval-now();if(delay>0)await pause(delay);
      if(signal?.aborted)throw new DOMException("Cancelled","AbortError");
      last=now();const controller=new AbortController();
      const cancel=()=>controller.abort();signal?.addEventListener("abort",cancel,{once:true});
      const timeout=setTimeout(cancel,20_000);
      try {
        const response=await fetchImpl(BASE+path,{signal:controller.signal,credentials:"omit",redirect:"follow"});
        if(response.status===404)return null;
        if(!response.ok)throw new Error("Episode dates unavailable ("+response.status+")");
        if(Number(response.headers?.get("content-length"))>MAX_BYTES)throw new Error("Episode response too large");
        if(!response.body?.getReader){const text=await response.text();if(text.length>MAX_BYTES)throw new Error("Episode response too large");return JSON.parse(text)}
        const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0,text="";
        try {
          for(;;){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.byteLength;
            if(bytes>MAX_BYTES)throw new Error("Episode response too large");text+=decoder.decode(chunk.value,{stream:true});}
          return JSON.parse(text+decoder.decode());
        }finally{await reader.cancel().catch(()=>{})}
      }finally{clearTimeout(timeout);signal?.removeEventListener("abort",cancel)}
    };
    const result=queue.then(perform);queue=result.catch(()=>{});return result;
  }
  return {
    async airingOn(date,country="US",{signal,force=false}={}) {
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^[A-Z]{2}$/.test(country))throw new Error("Invalid calendar date or country");
      const key=date+country,cached=dailyCache.get(key);
      if(!force && cached && now()-cached.at<2*60*60*1000)return cached.series;
      const grouped=new Map();
      for(const path of [`/schedule?country=${country}&date=${date}`,`/schedule/web?country=${country}&date=${date}`,`/schedule/web?country=&date=${date}`]){
        const rows=await request(path,signal);
        for(const row of Array.isArray(rows)?rows:[]){
          const show=row.show||row._embedded?.show;if(!show?.id)continue;
          const contentId=show.externals?.imdb||"tvmaze:"+show.id;
          const episode=calendarEpisode(row,show,contentId,null);if(!episode)continue;
          if(!grouped.has(contentId))grouped.set(contentId,{contentId,contentType:"series",name:show.name,
            poster:show.image?.medium||null,background:null,episodes:[]});
          const series=grouped.get(contentId);
          if(!series.episodes.some(old=>old.videoId===episode.videoId))series.episodes.push(episode);
        }
      }
      const series=Array.from(grouped.values());dailyCache.set(key,{at:now(),series});
      while(dailyCache.size>4)dailyCache.delete(dailyCache.keys().next().value);
      return series;
    },
    async episodeSchedule(target,{signal}={}) {
      const id=String(target.imdb||target.imdbId||target.contentId||target.id||"");
      const match=id.match(/^tt\d+$/);
      if(!match)return null;
      try {
        const show=await request("/lookup/shows?imdb="+id,signal);
        if(!show?.id || show.externals?.imdb!==id)return {status:"missing",source:"TVmaze"};
        const seasons=calendarSeasons(await request(`/shows/${Number(show.id)}/seasons`,signal),now());
        const episodes=[];
        for(const season of seasons){
          const rows=await request(`/seasons/${Number(season.id)}/episodes`,signal);
          for(const row of Array.isArray(rows)?rows:[]){const episode=calendarEpisode(row,show,target.contentId,season.episodeOrder);if(episode)episodes.push(episode)}
        }
        return {status:"found",schedule:{name:show.name||target.name,poster:show.image?.medium||target.poster,
          background:target.background||null,episodes,source:"TVmaze",sourceUrl:show.url||"https://www.tvmaze.com"}};
      }catch(error){if(signal?.aborted)throw error;return {status:"failed"}}
    }
  };
}

export const TvCalendarSources=createTvCalendarSources();
