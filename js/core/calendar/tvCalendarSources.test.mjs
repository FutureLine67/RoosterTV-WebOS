import test from "node:test";
import assert from "node:assert/strict";
import {calendarSeasons,calendarEpisode,createTvCalendarSources} from "./tvCalendarSources.js";
const now=Date.parse("2026-12-18T12:00:00Z");
test("Live Calendar reads only the two seasons overlapping Android's date window",()=>{
 assert.deepEqual(calendarSeasons([{id:1,premiereDate:"2010-01-01",endDate:"2010-12-01"},
  {id:2,premiereDate:"2026-10-01",endDate:"2026-12-20"},{id:3,premiereDate:"2027-01-01"},
  {id:4,premiereDate:"2028-01-01"}],now).map(s=>s.id),[2,3]);
});
test("Episode stamps retain their instant, and specials never invent an episode number",()=>{
 const show={network:{name:"Network"}};
 const episode=calendarEpisode({season:2,number:1,name:"Return",airstamp:"2026-12-19T01:00:00+09:00",runtime:42},show,"tt123",8);
 assert.equal(episode.released,"2026-12-18T16:00:00.000Z");assert.equal(episode.videoId,"tt123:2:1");
 assert.deepEqual(episode.tags,["Season premiere"]);assert.equal(episode.network,"Network");
 assert.equal(calendarEpisode({season:2,number:null,airdate:"2026-12-18"},show,"tt123",8),null);
});
test("Provider-independent episode dates use fixed metadata endpoints and serialize calls",async()=>{
 const calls=[];let active=0,peak=0,clock=now;
 const source=createTvCalendarSources({now:()=>clock,pause:async ms=>{clock+=ms},fetchImpl:async url=>{
  peak=Math.max(peak,++active);calls.push({url,time:clock});await Promise.resolve();active--;
  const payload=url.includes("lookup")?{id:42,name:"Show",externals:{imdb:"tt123"}}:url.includes("/shows/")?
   [{id:7,premiereDate:"2026-10-01",episodeOrder:1}]:[{season:1,number:1,airstamp:"2026-12-20T00:00:00Z"}];
  return new Response(JSON.stringify(payload));}});
 const results=await Promise.all([source.episodeSchedule({contentId:"tt123"}),source.episodeSchedule({contentId:"tt123"})]);
 assert.equal(peak,1);assert.ok(calls.every((call,i)=>!i||call.time-calls[i-1].time>=520));
 assert.ok(calls.every(call=>call.url.startsWith("https://api.tvmaze.com/")));
 assert.equal(results[0].schedule.episodes[0].videoId,"tt123:1:1");assert.equal(results[1].status,"found");
});
test("Unrelated identities, HTTP failures, oversized metadata and cancellation do not become dates",async()=>{
 let calls=0;const source=createTvCalendarSources({interval:0,fetchImpl:async()=>{calls++;return new Response('{"id":42,"externals":{"imdb":"tt999"}}')}});
 assert.equal(await source.episodeSchedule({contentId:"server:7"}),null);assert.equal(calls,0);
 assert.equal((await source.episodeSchedule({contentId:"tt123"})).status,"missing");
 const failed=createTvCalendarSources({fetchImpl:async()=>new Response("",{status:503})});
 assert.equal((await failed.episodeSchedule({contentId:"tt123"})).status,"failed");
 const large=createTvCalendarSources({fetchImpl:async()=>new Response("{}",{headers:{"content-length":"999999"}})});
 assert.equal((await large.episodeSchedule({contentId:"tt123"})).status,"failed");
 const controller=new AbortController();controller.abort();
 await assert.rejects(()=>source.episodeSchedule({contentId:"tt123"},{signal:controller.signal}),/Cancelled/);
});

test("Airing Today combines country TV, country streaming and global streaming once and caches compact dates",async()=>{
 const paths=[];const source=createTvCalendarSources({interval:0,now:()=>now,fetchImpl:async url=>{
  paths.push(new URL(url).pathname+new URL(url).search);
  return new Response(JSON.stringify([{season:1,number:1,airstamp:"2026-12-18T12:00:00Z",name:"New episode",show:{id:42,name:"Show",externals:{imdb:"tt123"},webChannel:{name:"Streaming"}}}]));}});
 const series=await source.airingOn("2026-12-18","US");assert.equal(series.length,1);assert.equal(series[0].episodes.length,1);
 assert.equal(series[0].episodes[0].streaming,true);assert.equal(paths.length,3);
 assert.ok(paths.includes('/schedule/web?country=&date=2026-12-18'));
 await source.airingOn("2026-12-18","US");assert.equal(paths.length,3);
 await source.airingOn("2026-12-18","US",{force:true});assert.equal(paths.length,6);
 await assert.rejects(()=>source.airingOn("invalid","US"),/Invalid/);
});
