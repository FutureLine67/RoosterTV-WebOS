import {addLocalDays,localDateKey} from "../util/episodeReleaseDate.js";

function civilDate(value) {
  const key=String(value||"").slice(0,10);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(key))return null;
  const [y,m,d]=key.split("-").map(Number),date=new Date(y,m-1,d);
  return localDateKey(date)===key?date:null;
}
const image=(path,size)=>/^\/[a-z0-9_./-]+$/i.test(String(path||""))?"https://image.tmdb.org/t/p/"+size+path:null;

export function calendarMovieDates(releases={},detail={},country="US") {
  const dates={theater:null,digital:null,disc:null};
  function read(code){
    for(const region of Array.isArray(releases.results)?releases.results:[]){
      if(String(region.iso_3166_1).toUpperCase()!==code)continue;
      for(const row of Array.isArray(region.release_dates)?region.release_dates:[]){
        const date=civilDate(row.release_date),kind=({2:"theater",3:"theater",4:"digital",5:"disc"})[Number(row.type)];
        if(date&&kind&&(!dates[kind]||date<dates[kind]))dates[kind]=date;
      }
    }
  }
  read(country);
  if(!dates.theater&&!dates.digital&&country!=="US")read("US");
  if(!dates.theater)dates.theater=civilDate(detail.release_date);
  return {...dates,name:String(detail.title||"").slice(0,200),poster:image(detail.poster_path,"w342"),
    background:image(detail.backdrop_path,"w1280"),description:String(detail.overview||"").slice(0,2500),runtime:Number(detail.runtime)||0};
}

export function calendarMovieItems(target,dates,now=Date.now()) {
  const from=localDateKey(addLocalDays(new Date(now),-14)),to=localDateKey(addLocalDays(new Date(now),130));
  const kinds=[["theater","In theaters"],["digital","At home"],...(dates.digital?[]:[["disc","On disc"]])];
  const contentId=target.contentId||target.id;
  return kinds.flatMap(([kind,label])=>{
    const date=dates[kind],key=date&&localDateKey(date);if(!date||key<from||key>to)return [];
    const id="mv|"+contentId+"|"+kind;
    return [{contentId,videoId:id,contentType:"movie",kind:"movie",name:target.name||dates.name,
      poster:target.poster||dates.poster,background:target.background||dates.background,
      description:dates.description,episodeDescription:dates.description,date:new Date(date),releaseDate:new Date(date),
      sortTimestamp:date.getTime(),releaseTimestamp:date.getTime(),hasAired:date.getTime()<=now,
      episodeTitle:label,releaseLabel:label,tags:[label],runtimeMinutes:dates.runtime,streaming:kind==="digital"}];
  });
}

export function mergeCalendarMovies(days,items) {
  const result=days.map(day=>({...day,items:[...day.items]})),byDate=new Map(result.map(day=>[localDateKey(day.date),day]));
  for(const item of items){
    const key=localDateKey(item.date);
    if(!byDate.has(key)){const day={date:new Date(item.date),items:[]};byDate.set(key,day);result.push(day)}
    byDate.get(key).items.push(item);
  }
  result.sort((a,b)=>a.date-b.date);for(const day of result)day.items.sort((a,b)=>a.sortTimestamp-b.sortTimestamp);
  return result;
}

export function createCalendarMovieSources({apiKey="",fetchImpl=(...args)=>fetch(...args),now=()=>Date.now()}={}) {
  const cache=new Map();let queue=Promise.resolve();
  async function read(path,signal){
    const run=async()=>{
      if(signal?.aborted)throw new DOMException("Cancelled","AbortError");
      const key=typeof apiKey==="function"?apiKey():apiKey;
      if(!key)return null;
      const controller=new AbortController(),cancel=()=>controller.abort();signal?.addEventListener("abort",cancel,{once:true});
      const timer=setTimeout(cancel,20_000);
      try{
        const response=await fetchImpl("https://api.themoviedb.org/3"+path+(path.includes("?")?"&":"?")+"api_key="+encodeURIComponent(key),{signal:controller.signal,credentials:"omit",redirect:"error"});
        if(response.status===404)return null;
        if(!response.ok)throw new Error("Movie release dates unavailable");
        const max=512*1024;if(Number(response.headers?.get("content-length"))>max)throw new Error("Movie metadata too large");
        if(!response.body?.getReader){const text=await response.text();if(text.length>max)throw new Error("Movie metadata too large");return JSON.parse(text)}
        const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0,text="";
        try{for(;;){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.byteLength;if(bytes>max)throw new Error("Movie metadata too large");text+=decoder.decode(chunk.value,{stream:true})}return JSON.parse(text+decoder.decode())}
        finally{await reader.cancel().catch(()=>{})}
      }finally{clearTimeout(timer);signal?.removeEventListener("abort",cancel)}
    };
    const result=queue.then(run);queue=result.catch(()=>{});return result;
  }
  return {
    async dates(target,country="US",{signal,force=false}={}){
      if(!/^[A-Z]{2}$/.test(country))throw new Error("Invalid movie release country");
      const contentId=String(target.imdb||target.imdbId||target.contentId||target.id||"");
      let id=Number(target.tmdbId||target.tmdb||contentId.match(/^tmdb:(\d+)$/)?.[1]);
      const imdb=/^tt\d+$/.test(contentId)?contentId:null;
      if(!(id>0)&&!imdb)return null;
      const cacheKey=(imdb||"tmdb:"+id)+"|"+country,saved=cache.get(cacheKey);
      if(!force&&saved&&now()<saved.until)return saved.data;
      if(!(id>0))id=Number((await read("/find/"+imdb+"?external_source=imdb_id",signal))?.movie_results?.[0]?.id);
      let data=null;
      if(id>0){
        const releases=await read("/movie/"+id+"/release_dates",signal),detail=await read("/movie/"+id,signal);
        if(detail&&(!imdb||!detail.imdb_id||detail.imdb_id===imdb))data=calendarMovieDates(releases||{},detail,country);
      }
      if(signal?.aborted)throw new DOMException("Cancelled","AbortError");
      const settled=data?.digital&&data.digital.getTime()<now()-60*86400000;
      cache.delete(cacheKey);cache.set(cacheKey,{data,until:now()+(settled?30:1)*86400000});
      while(cache.size>150)cache.delete(cache.keys().next().value);
      return data;
    }
  };
}
