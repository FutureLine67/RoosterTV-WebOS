import test from 'node:test';
import assert from 'node:assert/strict';
import {createMySportsSources} from './mySportsSources.js';
import {createCalendarSportsSources} from '../../../core/calendar/calendarSportsSources.js';

const now=Date.parse('2026-12-20T12:00:00Z');
const leagues=[{id:'baseball/mlb',espnPath:'baseball/mlb',sport:'Baseball',name:'MLB',short:'MLB'}];
const follows=[{leagueId:'baseball/mlb',teamId:'24',name:'Cardinals',abbr:'STL'}];
function event(id,offset){return {id,date:new Date(now+offset*86400000).toISOString(),competitions:[{
  status:{type:{state:'pre'}},broadcasts:[{media:{shortName:'FOX'}}],competitors:[
    {homeAway:'home',team:{id:'24',displayName:'Cardinals',logos:[{href:'https://fixture.invalid/team.png'}]}},
    {homeAway:'away',team:{id:'17',displayName:'Reds'}}]}]};}
test('My Sports includes next-season team games instead of stopping after two days',async()=>{
  const calls=[];
  const source=createCalendarSportsSources({now:()=>now,fetchImpl:async(url,options)=>{
    calls.push({url,options});return new Response(JSON.stringify({events:[event('opening',95),event('next',96)]}));
  }});
  const my=createMySportsSources({leagues,source});
  const result=await my.load(follows);
  assert.deepEqual(result.games.map(x=>x.id),['baseball/mlb:opening','baseball/mlb:next']);
  assert.deepEqual(result.games[0].broadcast,['FOX']);assert.equal(result.games[0].home.logo,'https://fixture.invalid/team.png');
  assert.equal(calls.length,2);assert.ok(calls.every(x=>x.url.includes('/teams/24/schedule') && x.options.credentials==='omit'));
  await my.load(follows);assert.equal(calls.length,2);
  await my.load(follows,{force:true});assert.equal(calls.length,4);
});
test('My Sports rejects old-owner results and cancels the remaining team queue',async()=>{
  const controller=new AbortController();let calls=0,current=true;
  const source=createCalendarSportsSources({now:()=>now,fetchImpl:async()=>{
    calls++;current=false;controller.abort();return new Response(JSON.stringify({events:[event('old',5)]}));
  }});
  const my=createMySportsSources({leagues,source});
  await assert.rejects(my.load(follows,{signal:controller.signal,current:()=>current}),{name:'AbortError'});
  assert.equal(calls,1);
});
test('My Sports reports unavailable schedules and only requests recognized teams',async()=>{
  let calls=0;
  const source=createCalendarSportsSources({fetchImpl:async()=>{calls++;return new Response('{}',{status:503});}});
  const my=createMySportsSources({leagues,source});
  const result=await my.load([...follows,{leagueId:'https://unknown.invalid',teamId:'bad',name:'Unknown'}]);
  assert.equal(result.failures,1);assert.equal(result.games.length,0);assert.equal(calls,2);
});

test('Full team pages reach all 162 games beyond the Calendar window without retaining a season',async()=>{
 let calls=0;
 const source=createCalendarSportsSources({now:()=>now,fetchImpl:async()=>{
  calls++;return new Response(JSON.stringify({events:Array.from({length:162},(_,i)=>event(String(i),95+i))}));
 }});
 const my=createMySportsSources({leagues,source});
 const page=await my.loadTeamPage(follows[0],{start:156});
 assert.equal(page.total,162);assert.equal(page.items.length,6);assert.equal(page.items.at(-1).id,'baseball/mlb:161');
 assert.equal(page.fullSchedule,true);assert.equal(calls,2);
 await my.loadTeamPage(follows[0],{start:156});assert.equal(calls,2);
 for(let start=0;start<102;start+=6)await my.loadTeamPage(follows[0],{start});
 const before=calls;await my.loadTeamPage(follows[0],{start:156});assert.equal(calls,before+2,'Only 16 compact pages are cached');
 await my.loadTeamPage(follows[0],{start:156,force:true});assert.equal(calls,before+4);
});
test('Full schedule rejects stale owners and retries failures without caching partial results',async()=>{
 let current=true,calls=0,fail=true;
 const source=createCalendarSportsSources({now:()=>now,fetchImpl:async()=>{
  calls++;if(fail)return new Response('{}',{status:503});
  current=false;return new Response(JSON.stringify({events:[event('later',200)]}));
 }});
 const my=createMySportsSources({leagues,source});
 await assert.rejects(my.loadTeamPage(follows[0]));assert.equal(calls,1);
 fail=false;await assert.rejects(my.loadTeamPage(follows[0],{current:()=>current}),{name:'AbortError'});
 assert.equal(calls,2,'Owner change stops the second schedule request');
});

test('Full team pages retain the entire completed season while Calendar keeps its window',async()=>{
 const history=Array.from({length:162},(_,i)=>({...event('old-'+i,-60-i),status:{type:{state:'post'}}}));
 const source=createCalendarSportsSources({now:()=>now,fetchImpl:async()=>new Response(JSON.stringify({events:[event('next',5),...history]}))});
 const my=createMySportsSources({leagues,source}),seen=[];
 for(let start=0;start<163;start+=6){
  const page=await my.loadTeamPage(follows[0],{start});
  assert.equal(page.total,163);assert.ok(page.items.length<=6);
  seen.push(...page.items.map(game=>game.id));
 }
 assert.equal(new Set(seen).size,163);
 assert.equal(seen[0],'baseball/mlb:next');
 assert.equal(seen.at(-1),'baseball/mlb:old-161');
 const calendar=await my.load(follows);
 assert.deepEqual(calendar.games.map(game=>game.id),['baseball/mlb:next']);
});
