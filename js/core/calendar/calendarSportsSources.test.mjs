import test from "node:test";
import assert from "node:assert/strict";
import {calendarTeams,calendarSportGame,calendarGameItem,mergeCalendarGames,createCalendarSportsSources} from "./calendarSportsSources.js";

const now=Date.parse("2026-12-18T18:00:00Z");
const leagues=[{id:"hockey/nhl",espnPath:"hockey/nhl",sport:"Ice Hockey",name:"National Hockey League",short:"NHL"}];
const teams=calendarTeams([{l:"hockey/nhl",id:"7",n:"Blues"},{l:"hockey/nhl",id:"8",n:"Rivals"}],leagues);
const event={id:"fixture",date:"2026-12-19T02:00:00Z",status:{type:{state:"pre"}},competitions:[{broadcasts:[{names:["FOX"]}],competitors:[
  {team:{id:"7",displayName:"St Louis Blues",shortDisplayName:"Blues",abbreviation:"STL",color:"002f87"},homeAway:"away",score:{displayValue:"2"}},
  {team:{id:"8",displayName:"Rivals",shortDisplayName:"Rivals"},homeAway:"home",score:"3"}]}]};
const reply=data=>new Response(JSON.stringify(data),{headers:{"content-type":"application/json"}});

test("Calendar teams use only known ESPN leagues, deduplicate and cap at 32",()=>{
  const input=[{l:"https://bad",id:"7",n:"Invalid"},{l:"hockey/nhl",id:"../bad",n:"Invalid"},...Array.from({length:80},(_,i)=>({l:"hockey/nhl",id:String(i),n:"Team "+i}))];
  const result=calendarTeams([...input,JSON.stringify(input[3])],leagues);
  assert.equal(result.length,32);assert.equal(result[0].id,"0");assert.equal(result[0].contentType,"game");
});
test("Calendar games reject unrelated/malformed events, preserve broadcast and ordering",()=>{
  assert.equal(calendarSportGame({...event,competitions:[{competitors:{}}]},teams[0]),null);
  assert.equal(calendarSportGame(event,{...teams[0],id:"99"}),null);
  const game=calendarSportGame(event,teams[0]),item=calendarGameItem(game);
  assert.equal(item.name,"Blues at Rivals");assert.equal(item.kind,"game");assert.equal(item.network,"FOX");
  assert.equal(game.home.score,"3");assert.equal(game.away.score,"2");assert.equal(game.away.color,"#002f87");
  assert.equal(calendarGameItem({...game,sport:"Football"}).name,"Rivals v Blues");
  const days=mergeCalendarGames([],[game]);assert.equal(days.length,1);assert.equal(days[0].items[0].contentId,"game|hockey/nhl|fixture");
});
test("Minute-precision season dates and competition statuses match the public feed",()=>{
  const season={...event,date:"2026-12-19T02:00Z"};delete season.status;
  season.competitions=[{...event.competitions[0],status:{type:{state:"post"}}}];
  const game=calendarSportGame(season,teams[0]);
  assert.equal(game.start,"2026-12-19T02:00:00.000Z");assert.equal(game.state,"post");
  assert.equal(calendarGameItem(game).hasAired,true);
  season.status={type:{state:"in"}};assert.equal(calendarSportGame(season,teams[0]).state,"in");
});
test("Team history and fixture endpoints are serial, deduplicate shared games and cache",async()=>{
  const calls=[];let active=0,max=0;
  const source=createCalendarSportsSources({now:()=>now,fetchImpl:async(url,options)=>{
    calls.push(url);assert.equal(options.credentials,"omit");assert.equal(options.headers,undefined);max=Math.max(max,++active);
    await Promise.resolve();active--;return reply({events:[event,{...event,id:"old",date:"2020-01-01T00:00:00Z"}]});
  }});
  const updates=[];const result=await source.load(teams,{onGames:games=>updates.push(games.length)});
  assert.equal(result.games.length,1);assert.equal(result.failures,0);assert.equal(calls.length,4);assert.equal(max,1);
  assert.ok(calls[0].endsWith("/hockey/nhl/teams/7/schedule"));assert.ok(calls[1].endsWith("?fixture=true"));
  assert.deepEqual(updates,[1,1]);await source.load(teams);assert.equal(calls.length,4);
  await source.load(teams,{force:true});assert.equal(calls.length,8);
});
test("Partial schedule failure keeps useful games and remains retryable",async()=>{
  let calls=0;const source=createCalendarSportsSources({now:()=>now,fetchImpl:async url=>{calls++;return url.endsWith("?fixture=true")?new Response("bad",{status:503}):reply({events:[event]})}});
  const result=await source.load([teams[0]]);assert.equal(result.failures,1);assert.equal(result.games.length,1);
  await source.load([teams[0]]);assert.equal(calls,4);
});
test("Completed baseball-sized schedules retain only compact game models",async()=>{
  let calls=0;
  const source=createCalendarSportsSources({now:()=>now,fetchImpl:async()=>{calls++;return reply({events:[event],unusedStats:"x".repeat(3*1024*1024)})}});
  const result=await source.load([teams[0]]);
  assert.equal(result.failures,0);assert.equal(result.games.length,1);
  assert.ok(JSON.stringify(result).length<10000,"Unused season statistics are not retained in the Calendar");
  await source.load([teams[0]]);assert.equal(calls,2,"Compact cached games avoid rereading large seasons");
});

test("Cancelled or oversized schedules stop without caching",async()=>{
  const abort=new AbortController();abort.abort();let calls=0;
  const source=createCalendarSportsSources({fetchImpl:async()=>{calls++;return new Response("{}",{headers:{"content-length":String(5*1024*1024)}})}});
  await assert.rejects(source.load(teams,{signal:abort.signal}),{name:"AbortError"});assert.equal(calls,0);
  const result=await source.load([teams[0]]);assert.equal(result.failures,1);assert.deepEqual(result.games,[]);
});
