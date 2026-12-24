import test from "node:test";
import assert from "node:assert/strict";
import {calendarPreferenceSlot,decodeCalendarPreferences,encodeCalendarPreferences,changeCalendarPreferences} from "./calendarPreferencesModel.js";

test("Calendar preferences use Android's profile slots, wrappers and defaults",()=>{
  assert.equal(calendarPreferenceSlot("hidden",3),"calendar_hidden_shows_p3");
  assert.deepEqual(decodeCalendarPreferences(),{follows:[],hidden:[],hideSpoilers:true,hideWatched:false});
  const source={calendar_follows:{t:"str",v:'[{"id":"other"}]'},calendar_follows_p3:{t:"str",v:'[{"id":"tt1"}]'},calendar_hide_watched_p3:{t:"b",v:true}};
  const state=decodeCalendarPreferences(source,3);
  assert.deepEqual(state.follows,[{id:"tt1"}]);assert.equal(state.hideWatched,true);
  const next=encodeCalendarPreferences(source,{...state,hideSpoilers:false},3,["hideSpoilers"]);
  assert.equal(next.calendar_hide_spoilers_p3.v,false);assert.equal(next.calendar_follows,source.calendar_follows);
  assert.equal(next.calendar_follows_p3,source.calendar_follows_p3);
  assert.throws(()=>decodeCalendarPreferences({calendar_hidden_shows:{t:"str",v:"broken"}}));
});

test("Ringing a bell unhides exactly that content and preserves saved guide airings",()=>{
  const airing={id:"air|station|123",type:"airing",start:123};
  const state={...decodeCalendarPreferences(),follows:[airing],hidden:[{id:"tt1",name:"One"},{id:"tt2",name:"Two"}]};
  const target={contentId:"tt1",contentType:"series",name:"One",poster:"poster"};
  const on=changeCalendarPreferences(state,{type:"toggleFollow",target},1234);
  assert.deepEqual(on.state.hidden,[{id:"tt2",name:"Two"}]);assert.equal(on.state.follows[0],airing);
  assert.deepEqual(on.state.follows[1],{id:"tt1",type:"series",name:"One",poster:"poster",background:"",imdb:"tt1",at:1234});
  const off=changeCalendarPreferences(on.state,{type:"toggleFollow",target});
  assert.deepEqual(off.state.follows,[airing]);assert.deepEqual(off.changed,["follows"]);
  assert.deepEqual(state.hidden,[{id:"tt1",name:"One"},{id:"tt2",name:"Two"}]);
});

test("Hide replaces duplicate identity, unhide preserves bells and movie follows are allowed",()=>{
  let state=decodeCalendarPreferences();
  state=changeCalendarPreferences(state,{type:"toggleFollow",target:{id:"movie1",type:"movie",name:"Film"}}).state;
  state=changeCalendarPreferences(state,{type:"hide",target:{id:"movie1",name:"Old name"}}).state;
  state=changeCalendarPreferences(state,{type:"hide",target:{id:"movie1",name:"Film"}}).state;
  assert.deepEqual(state.hidden,[{id:"movie1",name:"Film"}]);assert.equal(state.follows.length,1);
  state=changeCalendarPreferences(state,{type:"unhide",target:{id:"movie1"}}).state;
  assert.deepEqual(state.hidden,[]);assert.equal(state.follows.length,1);
  assert.throws(()=>changeCalendarPreferences(state,{type:"toggleFollow",target:{id:"game1",type:"game"}}));
});


test("Saved airing removal is exact, idempotent and preserves other follows",()=>{
  const airing={id:"air|station|123",type:"airing",start:123};
  const series={id:"tt1",type:"series"};
  const state={...decodeCalendarPreferences(),follows:[airing,series],hidden:[{id:"hidden"}]};
  const action={type:"removeAiring",target:{contentId:airing.id,contentType:"airing"}};
  const removed=changeCalendarPreferences(state,action);
  assert.deepEqual(removed.changed,["follows"]);
  assert.deepEqual(removed.state.follows,[series]);
  assert.equal(removed.state.hidden,state.hidden);
  assert.deepEqual(state.follows,[airing,series]);
  assert.deepEqual(changeCalendarPreferences(removed.state,action).state.follows,[series]);
  assert.throws(()=>changeCalendarPreferences(state,{type:"removeAiring",target:{id:"tt1",type:"airing"}}));
  assert.throws(()=>changeCalendarPreferences(state,{type:"removeAiring",target:{id:airing.id,type:"movie"}}));
});


test("Guide airing save preserves other follows and rejects expired or mismatched identities",()=>{
  const state={...decodeCalendarPreferences(),follows:[{id:"series",type:"series"}],hidden:[{id:"hidden"}]};
  const target={id:"air|channel|100",type:"airing",ch:"channel",chName:"Station",name:"Film",start:100,stop:300};
  const saved=changeCalendarPreferences(state,{type:"saveAiring",target},200).state;
  assert.deepEqual(saved.follows,[state.follows[0],{...target,at:200}]);
  assert.deepEqual(saved.hidden,state.hidden);
  assert.equal(changeCalendarPreferences(saved,{type:"saveAiring",target},201).state.follows.length,2);
  assert.throws(()=>changeCalendarPreferences(state,{type:"saveAiring",target},300));
  assert.throws(()=>changeCalendarPreferences(state,{type:"saveAiring",target:{...target,id:"series"}},200));
  const removed=changeCalendarPreferences(saved,{type:"removeAiring",target},400).state;
  assert.deepEqual(removed.follows,state.follows);
});
