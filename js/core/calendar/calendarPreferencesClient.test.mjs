import test from "node:test";
import assert from "node:assert/strict";
import {createCalendarPreferencesClient} from "./calendarPreferencesClient.js";

function fixture() {
  let current={authenticated:true,user:"fixture",session:1,profile:2,token:"fixture-token"};
  let setup={revision:7,data:{unrelated:{t:"str",v:"keep"},calendar_follows:{t:"str",v:'[{"id":"other-profile"}]'},
    calendar_hidden_shows_p2:{t:"str",v:'[{"id":"tt1","name":"One"}]'}}};
  const calls=[],values=new Map();let reader=null,putStatus=200;
  const client=createCalendarPreferencesClient({context:()=>current,storage:{getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)},
    url:"https://example.com/setup",anonKey:"fixture-anon",fetchImpl:async(url,options)=>{
      calls.push(options);if(reader&&!options.method)await reader();
      if(options.method){if(putStatus===200){const body=JSON.parse(options.body);assert.equal(body.baseRevision,setup.revision);setup={revision:setup.revision+1,data:body.data}}return new Response(null,{status:putStatus})}
      return new Response(JSON.stringify(setup));
    }});
  return {client,calls,values,setContext:value=>current={...current,...value},setReader:value=>reader=value,setPutStatus:value=>putStatus=value,setup:()=>setup};
}
const bell={type:"toggleFollow",target:{id:"tt1",type:"series",name:"One"}};

test("Profile-scoped bell edits preserve setup data/revision and unhide atomically",async()=>{
  const f=fixture();const result=await f.client.change(bell);
  assert.equal(result.follows[0].id,"tt1");assert.deepEqual(result.hidden,[]);
  assert.deepEqual(f.setup().data.unrelated,{t:"str",v:"keep"});assert.equal(f.setup().data.calendar_follows.v,'[{"id":"other-profile"}]');
  assert.equal(f.setup().data.calendar_hidden_shows_p2.v,"[]");
  assert.deepEqual(f.calls.map(c=>c.method||"GET"),["GET","PUT"]);
  for(const call of f.calls){assert.equal(call.credentials,"omit");assert.equal(call.redirect,"error");assert.equal(call.headers.apikey,"fixture-anon")}
});

test("Concurrent edits read fresh revisions and a conflict can be retried",async()=>{
  const f=fixture();await Promise.all([f.client.change(bell),f.client.change({type:"hide",target:{id:"tt2",name:"Two"}})]);
  assert.equal(f.setup().revision,9);assert.equal(JSON.parse(f.setup().data.calendar_follows_p2.v)[0].id,"tt1");
  assert.deepEqual(JSON.parse(f.setup().data.calendar_hidden_shows_p2.v),[{id:"tt2",name:"Two"}]);
  f.setPutStatus(409);await assert.rejects(f.client.change({type:"hideWatched",value:true}),/Could not save/);
  assert.equal(f.setup().data.calendar_hide_watched_p2,undefined);
  f.setPutStatus(200);await f.client.change({type:"hideWatched",value:true});assert.equal(f.setup().data.calendar_hide_watched_p2.v,true);
});

test("Profile changes during a read prevent writes and queued edits keep their original owner",async()=>{
  const f=fixture();let release;
  f.setReader(()=>new Promise(resolve=>{release=resolve}));
  const first=f.client.change(bell),second=f.client.change({type:"hideWatched",value:true});
  const checked=Promise.allSettled([first,second]);
  await new Promise(resolve=>setImmediate(resolve));f.setContext({profile:3});release();
  const results=await checked;
  assert.ok(results.every(row=>row.status==="rejected"&&/Profile changed/.test(row.reason.message)));
  assert.equal(f.calls.length,1);assert.equal(f.setup().revision,7);
});

test("Guest edits retain existing keyless guide airings and isolate profiles",async()=>{
  const f=fixture();f.setContext({authenticated:false,profile:1});
  const airing={id:"air|station|123",type:"airing",start:123};f.values.set("roostertv:guest:calendar:1",JSON.stringify([airing]));
  let state=await f.client.change(bell);assert.deepEqual(state.follows[0],airing);assert.equal(f.calls.length,0);
  state=await f.client.change({type:"hide",target:{id:"tt1",name:"One"}});assert.equal(state.hidden[0].id,"tt1");
  f.setContext({profile:2});assert.deepEqual((await f.client.load()).follows,[]);
  f.setContext({profile:1});assert.equal((await f.client.load()).follows.length,2);
});

test("Cancelled edits do not send requests",async()=>{
  const f=fixture(),controller=new AbortController();controller.abort();
  await assert.rejects(f.client.change(bell,{signal:controller.signal}),{name:"AbortError"});assert.equal(f.calls.length,0);
});


test("Saved airing removal writes only the active profile and works for guests",async()=>{
  const f=fixture(),airing={id:"air|station|123",type:"airing"},series={id:"tt1",type:"series"};
  f.setup().data.calendar_follows_p2={t:"str",v:JSON.stringify([airing,series])};
  const action={type:"removeAiring",target:{contentId:airing.id,contentType:"airing"}};
  assert.deepEqual((await f.client.change(action)).follows,[series]);
  assert.equal(f.setup().data.calendar_follows.v,'[{"id":"other-profile"}]');
  assert.deepEqual(f.setup().data.unrelated,{t:"str",v:"keep"});
  f.setContext({authenticated:false,profile:1});
  f.values.set("roostertv:guest:calendar:1",JSON.stringify([airing,series]));
  const count=f.calls.length;
  assert.deepEqual((await f.client.change(action)).follows,[series]);
  assert.equal(f.calls.length,count);
  assert.deepEqual(JSON.parse(f.values.get("roostertv:guest:calendar:1")),[series]);
});
