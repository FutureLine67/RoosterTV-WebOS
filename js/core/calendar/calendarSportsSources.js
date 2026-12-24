import {addLocalDays,localDateKey} from "../util/episodeReleaseDate.js";

const BASE="https://site.api.espn.com/apis/site/v2/sports/";
const HOME_FIRST=new Set(["Football","Rugby","Cricket","Aussie Rules","Handball"]);
const clean=(value,max=80)=>String(value??"").slice(0,max);
const image=value=>/^https:\/\//i.test(String(value||""))?clean(value,500):"";

export function calendarTeams(raw=[],leagues=[]) {
  const allowed=new Map(leagues.filter(row=>row.espnPath).map(row=>[row.id,row]));
  const seen=new Set(),teams=[];
  for(let row of Array.isArray(raw)?raw:[]){
    if(typeof row==="string"){try{row=JSON.parse(row)}catch{continue}}
    const league=allowed.get(row?.l),id=String(row?.id||row?.a||"");
    if(!league||!/^[a-z0-9_-]{1,20}$/i.test(id)||!row?.n)continue;
    const key=league.id+":"+id;if(seen.has(key))continue;seen.add(key);
    teams.push({key,id,name:clean(row.n,60),poster:image(row.logo),leagueId:league.id,
      sport:league.sport,leagueName:league.name,leagueShort:league.short,contentType:"game",contentId:"team|"+key,reason:"team"});
    if(teams.length===32)break;
  }
  return teams;
}

function sideOf(row) {
  const team=row?.team||{};
  const color=String(team.color||"").replace(/^#/,"");
  return {id:clean(team.id,20),name:clean(team.displayName||team.name||"Team",64),
    shortName:clean(team.shortDisplayName||team.name||"Team",40),abbr:clean(team.abbreviation,6).toUpperCase(),
    logo:image(team.logo||team.logos?.[0]?.href),color:/^[a-f0-9]{6}$/i.test(color)?"#"+color:"",
    home:row?.homeAway==="home",score:clean(typeof row?.score==="object"?row.score.displayValue:row?.score,8),
    winner:row?.winner===true,record:clean(row?.records?.[0]?.summary,24)};
}

export function calendarSportGame(event,team) {
  const competition=event?.competitions?.[0];
  const sides=(Array.isArray(competition?.competitors)?competition.competitors:[]).map(sideOf),home=sides.find(row=>row.home),away=sides.find(row=>!row.home);
  const start=event?.date||competition?.date,stamp=Date.parse(start||"");
  if(!home||!away||!event?.id||!Number.isFinite(stamp))return null;
  const followed=sides.some(row=>row.id===team.id||row.abbr===team.id.toUpperCase());
  if(!followed)return null;
  const status=event.status?.type||competition.status?.type||{};
  const broadcast=[...new Set((competition.broadcasts||[]).flatMap(row=>row.names||[row.media?.shortName]).filter(Boolean))].slice(0,8).map(value=>clean(value,60));
  return {id:clean(event.id,50),leagueId:team.leagueId,leagueName:team.leagueName,leagueShort:team.leagueShort,
    sport:team.sport,start:new Date(stamp).toISOString(),state:clean(status.state||"pre",8),
    status:clean(status.shortDetail||status.detail,100),broadcast,venue:clean(competition.venue?.fullName),home,away,teams:[home,away]};
}

export function calendarGameItem(game) {
  const sides=HOME_FIRST.has(game.sport)?[game.home,game.away]:[game.away,game.home];
  const date=new Date(game.start),id="game|"+game.leagueId+"|"+game.id;
  return {contentId:id,videoId:id,contentType:"game",kind:"game",name:sides.map(row=>row.shortName).join(HOME_FIRST.has(game.sport)?" v ":" at "),
    date,releaseDate:date,sortTimestamp:date.getTime(),releaseTimestamp:date.getTime(),hasAired:game.state==="post",
    episodeTitle:date.toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"}),network:game.broadcast.join(", "),
    tags:[game.leagueShort||game.leagueName],poster:sides[0].logo,game};
}

export function mergeCalendarGames(days,games) {
  const result=days.map(day=>({...day,items:[...day.items]})),byDate=new Map(result.map(day=>[localDateKey(day.date),day]));
  for(const game of games){
    const item=calendarGameItem(game),key=localDateKey(item.date);
    if(!byDate.has(key)){const date=new Date(item.date);date.setHours(0,0,0,0);const day={date,items:[]};byDate.set(key,day);result.push(day)}
    byDate.get(key).items.push(item);
  }
  result.sort((a,b)=>a.date-b.date);for(const day of result)day.items.sort((a,b)=>a.sortTimestamp-b.sortTimestamp);
  return result;
}

export function createCalendarSportsSources({fetchImpl=(...args)=>fetch(...args),now=()=>Date.now()}={}) {
  const cache=new Map(),pages=new Map();
  async function read(path,signal){
    if(signal?.aborted)throw new DOMException("Cancelled","AbortError");
    const controller=new AbortController(),cancel=()=>controller.abort();
    signal?.addEventListener("abort",cancel,{once:true});const timeout=setTimeout(cancel,20_000);
    try {
      const response=await fetchImpl(BASE+path,{signal:controller.signal,credentials:"omit",redirect:"error"});
      if(!response.ok)throw new Error("Sports schedule unavailable");
      // Completed baseball seasons include statistics and exceed 2 MiB.
      // Only compact, date-window games survive this serial request.
      const max=4*1024*1024;
      if(Number(response.headers?.get("content-length"))>max)throw new Error("Sports schedule too large");
      if(!response.body?.getReader){const text=await response.text();if(text.length>max)throw new Error("Sports schedule too large");return JSON.parse(text)}
      const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0,text="";
      try{for(;;){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.byteLength;if(bytes>max)throw new Error("Sports schedule too large");text+=decoder.decode(chunk.value,{stream:true})}return JSON.parse(text+decoder.decode())}
      finally{await reader.cancel().catch(()=>{})}
    }finally{clearTimeout(timeout);signal?.removeEventListener("abort",cancel)}
  }
  return {
    async loadTeamPage(team,{start=0,signal,force=false,current=()=>true}={}) {
      const check=()=>{if(signal?.aborted||!current())throw new DOMException("Cancelled","AbortError");};
      check();start=Math.max(0,Math.floor((Number(start)||0)/6)*6);
      const key=team.key+"|"+start;
      if(force)for(const cached of pages.keys())if(cached.startsWith(team.key+"|"))pages.delete(cached);
      const cached=pages.get(key);
      if(cached&&now()-cached.at<10*60_000){pages.delete(key);pages.set(key,cached);return cached.page;}
      // Team pages expose the returned season; Calendar's date window applies
      // only to the aggregate feed below. Retain just six games in the cache.
      const found=new Map();
      for(const suffix of ["","?fixture=true"]){
        check();
        const data=await read(`${team.leagueId}/teams/${encodeURIComponent(team.id)}/schedule${suffix}`,signal);
        check();
        for(const row of Array.isArray(data?.events)?data.events:[]){
          const game=calendarSportGame(row,team);
          if(game)found.set(game.id,game);
        }
      }
      const order={in:0,pre:1,post:2};
      const games=[...found.values()].sort((a,b)=>(order[a.state]??3)-(order[b.state]??3)||
        (a.state==='post'?Date.parse(b.start)-Date.parse(a.start):Date.parse(a.start)-Date.parse(b.start)));
      start=Math.min(start,Math.max(0,Math.floor((games.length-1)/6)*6));
      const page={start,total:games.length,items:games.slice(start,start+6)};
      check();pages.set(key,{at:now(),page});while(pages.size>16)pages.delete(pages.keys().next().value);
      return page;
    },
    async load(teams,{signal,force=false,onGames=()=>{}}={}) {
      const games=new Map(),from=addLocalDays(new Date(now()),-30).getTime(),to=addLocalDays(new Date(now()),120).getTime();let failures=0;
      for(const team of teams.slice(0,32)){
        if(signal?.aborted)throw new DOMException("Cancelled","AbortError");
        let result=cache.get(team.key);
        if(force||!result||now()-result.at>10*60_000){
          const found=new Map();let failed=false;
          for(const suffix of ["","?fixture=true"]){
            try{
              const data=await read(`${team.leagueId}/teams/${encodeURIComponent(team.id)}/schedule${suffix}`,signal);
              for(const row of Array.isArray(data?.events)?data.events:[]){const game=calendarSportGame(row,team);if(game)found.set(game.id,game)}
            }catch(error){if(signal?.aborted)throw error;failed=true}
          }
          result={at:now(),games:[...found.values()].filter(game=>Date.parse(game.start)>=from&&Date.parse(game.start)<=to).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start)).slice(0,150)};
          if(failed)failures++;
          else{cache.delete(team.key);cache.set(team.key,result);while(cache.size>16)cache.delete(cache.keys().next().value)}
        }
        for(const game of result.games)games.set(game.leagueId+":"+game.id,game);
        const all=[...games.values()].sort((a,b)=>Date.parse(a.start)-Date.parse(b.start)).slice(0,500);
        onGames(all);if(games.size>500){games.clear();for(const game of all)games.set(game.leagueId+":"+game.id,game)}
      }
      return {games:[...games.values()],failures};
    }
  };
}

export const CalendarSportsSources=createCalendarSportsSources();
