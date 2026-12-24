import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { activeEventLeagues, deviceSportsRegion, leagueShown, setLeagueShown, eventPage, loadEventSchedule, dueEventLeagues } from "./eventSchedule.js";

const leagues = JSON.parse(await readFile(new URL("./sportsLeagues.json", import.meta.url)));
test("foreground cadence refreshes only due selected leagues, including kickoff windows", () => {
  const now=Date.UTC(2026,11,18,18), date="20261218";
  const selected=Array.from({length:6},(_,i)=>({id:String(i),espnPath:String(i)}));
  const checked=new Map(selected.map(l=>[date+":"+l.id,now-31000]));
  const events=[{leagueId:"0",state:"in"},{leagueId:"1",state:"pre",start:new Date(now+600000).toISOString()},
    {leagueId:"2",state:"pre",start:new Date(now-900000).toISOString()},
    {leagueId:"3",state:"pre",start:new Date(now+600001).toISOString()},{leagueId:"4",state:"post"}];
  assert.deepEqual(dueEventLeagues(selected,events,checked,date,now).map(l=>l.id),["0","1","2"]);
  assert.equal(dueEventLeagues(selected,events,checked,date,now-2000).length,0);
  checked.set(date+":5",now-300000);
  assert.deepEqual(dueEventLeagues(selected.slice(3),events,checked,date,now).map(l=>l.id),["5"]);
});
test("quiet refresh replaces a league atomically and keeps failed and untouched leagues", async () => {
  let result;
  const checked=new Map();
  const initialEvents=[{id:"old",leagueId:"live"},{id:"retain",leagueId:"failed"},{id:"other",leagueId:"untouched"}];
  await loadEventSchedule({leagues:[{id:"live",espnPath:"live"},{id:"failed",espnPath:"failed"}],date:"20261218",current:()=>true,
    checked,initialEvents,force:true,mapEvent:(e,l)=>({...e,leagueId:l.id}),
    fetchImpl:async url=>({ok:!url.includes('/failed/'),json:async()=>({events:[{id:"new"}]})}),onUpdate:value=>{result=value;}});
  assert.equal(result.failures,1);
  assert.deepEqual(result.events.map(e=>e.id).sort(),["new","other","retain"]);
  assert.equal(checked.size,2);
  assert.equal(initialEvents[0].id,"old");
});
test("successful empty refresh removes obsolete games and focus follows its game across pages", async () => {
  let result;
  await loadEventSchedule({leagues:[{id:"live",espnPath:"live"}],date:"20261218",current:()=>true,initialEvents:[{id:"old",leagueId:"live"}],force:true,mapEvent:e=>e,
    fetchImpl:async()=>({ok:true,json:async()=>({events:[]})}),onUpdate:value=>{result=value;}});
  assert.equal(result.events.length,0);
  const events=Array.from({length:65},(_,i)=>({id:String(i),state:"pre",start:new Date(2026,11,18,18,i).toISOString()}));
  assert.equal(eventPage(events,{page:0,focusId:"61"}).start,60);
});
test("Android region defaults and followed leagues remain visible", () => {
  const settings = {region:"US", hiddenLeagues:[]};
  assert.equal(activeEventLeagues(leagues, settings).length, 46);
  assert.equal(deviceSportsRegion("en-GB"), "UK");
  assert.equal(deviceSportsRegion("en-NZ"), "AU");
  const nfl = leagues.find(league => league.id === "football/nfl");
  const hidden = setLeagueShown(nfl, settings, false);
  assert.equal(leagueShown(nfl, hidden), false);
  assert.ok(activeEventLeagues(leagues, hidden, [{leagueId:nfl.id}]).includes(nfl));
  const uk = {region:"UK", hiddenLeagues:[]};
  assert.equal(leagueShown(nfl, uk), false);
  assert.equal(leagueShown(nfl, setLeagueShown(nfl, uk, true)), true);
});
test("aggregate day fetch uses two workers, keeps college query and reuses compact cache", async () => {
  let active = 0, peak = 0, calls = 0;
  const urls = [], cache = new Map();
  const selected = leagues.filter(league => ["football/nfl", "basketball/nba", "basketball/mens-college-basketball"].includes(league.id));
  const run = () => loadEventSchedule({leagues:selected, date:"20261218", current:()=>true, cache,
    mapEvent:(event, league)=>({id:event.id, leagueId:league.id}),
    fetchImpl:async url => { calls++; urls.push(url); peak=Math.max(peak,++active); await new Promise(resolve=>setTimeout(resolve,5)); active--; return {ok:true,json:async()=>({events:[{id:"same-feed-id"}]})}; },
    onUpdate:value => { if(value.completed===3) assert.equal(value.events.length,3); }
  });
  await run(); await run();
  assert.equal(peak,2); assert.equal(calls,3);
  assert.ok(urls.some(url => url.includes("groups=50")));
});
test("leaving the view stops new feeds and discards an in-flight response", async () => {
  let current = true, updates = 0, calls = 0;
  const checked=new Map();
  const feeds = leagues.filter(league=>league.espnPath).slice(0,10);
  await loadEventSchedule({leagues:feeds,date:"20261218",current:()=>current,checked,mapEvent:e=>e,onUpdate:()=>updates++,fetchImpl:async()=>{calls++;current=false;return{ok:true,json:async()=>({events:[{id:"stale"}]})};}});
  assert.equal(calls,1); assert.equal(updates,0);
  assert.equal(checked.size,0,"An interrupted request must remain due when the screen returns");
});
test("all sport and league filters page 65 games without accumulating rows", () => {
  const games = Array.from({length:65},(_,i)=>({id:String(i),sport:"Basketball",leagueId:"nba",state:"pre",start:new Date(2026,11,18,0,i).toISOString()}));
  assert.equal(eventPage(games).items.length,30);
  assert.equal(eventPage(games,{page:2}).items.length,5);
  assert.equal(eventPage(games,{sport:"Football"}).items.length,0);
  assert.equal(eventPage(games,{league:"other"}).total,0);
});
test("one failed league keeps other results and reports the partial failure", async () => {
  let result;
  const selected=leagues.filter(league=>league.espnPath).slice(0,3);
  await loadEventSchedule({leagues:selected,date:"20261218",current:()=>true,mapEvent:e=>e,
    fetchImpl:async url=>({ok:!url.includes(selected[1].espnPath),json:async()=>({events:[{id:"fixture"}]})}),
    onUpdate:value=>{result=value;}
  });
  assert.equal(result.failures,1); assert.equal(result.events.length,2); assert.equal(result.completed,3);
});
test("compact cache evicts old feeds and cached schedules avoid repeated DOM notifications", async () => {
  const cache=new Map(), selected=leagues.filter(league=>league.espnPath).slice(0,10);
  const options={leagues:selected,date:"20261218",current:()=>true,mapEvent:e=>e,cache,
    fetchImpl:async()=>({ok:true,json:async()=>({events:Array.from({length:200},(_,i)=>({id:String(i)}))})})};
  await loadEventSchedule(options);
  assert.ok([...cache.values()].reduce((sum,entry)=>sum+entry.items.length,0)<=1500);
  const warm=selected.slice(-3);
  let notifications=0, fetches=0;
  await loadEventSchedule({...options,leagues:warm,fetchImpl:()=>{fetches++;throw new Error("Cached feeds should not fetch");},onUpdate:()=>notifications++});
  assert.equal(fetches,0);
  assert.ok(notifications<=2);
});
