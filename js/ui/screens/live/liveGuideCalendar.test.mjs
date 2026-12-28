import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {changeCalendarPreferences,decodeCalendarPreferences} from "../../../core/calendar/calendarPreferencesModel.js";
const source=readFileSync(new URL("./liveGuideCalendar.js",import.meta.url),"utf8").replace(/^import .*;\r?\n/gm,"").replace("export const LiveGuideCalendar","const LiveGuideCalendar");
function host(client){
  const methods=Function("CalendarPreferences","liveChannelIdentity",source+";return LiveGuideCalendar;")(client,()=>"station");
  return {...methods,state:{selectedProgramme:{channel:{name:"Station"},programme:{title:"Film",start:new Date(Date.now()+100000),stop:new Date(Date.now()+200000)}}},channelOwnerCurrent:()=>true,paintGuideCalendar(){}};
}
test("Guide reads its airing, saves it and removes it without touching other follows",async()=>{
  let prefs={...decodeCalendarPreferences(),follows:[{id:"series",type:"series"}]};
  const h=host({load:async()=>prefs,change:async action=>(prefs=changeCalendarPreferences(prefs,action).state)});
  await h.updateGuideCalendar();assert.equal(h.state.selectedProgramme.calendarSaved,false);
  await h.updateGuideCalendar(true);assert.equal(h.state.selectedProgramme.calendarSaved,true);assert.equal(prefs.follows.length,2);
  await h.updateGuideCalendar(true);assert.equal(h.state.selectedProgramme.calendarSaved,false);assert.deepEqual(prefs.follows,[{id:"series",type:"series"}]);
});
test("Failed writes preserve the saved state and permit retry",async()=>{
  let fail=true;
  const h=host({load:async()=>({follows:[]}),change:async action=>{if(fail)throw Error("Conflict");return {follows:[action.target]};}});
  await h.updateGuideCalendar();await h.updateGuideCalendar(true);
  assert.equal(h.state.selectedProgramme.calendarSaved,false);assert.equal(h.state.selectedProgramme.status,"Conflict");assert.equal(h.state.selectedProgramme.calendarBusy,false);
  fail=false;await h.updateGuideCalendar(true);assert.equal(h.state.selectedProgramme.calendarSaved,true);
});
test("Late reads cannot update a replaced programme",async()=>{
  let finish;const h=host({load:()=>new Promise(resolve=>finish=resolve)});
  const old=h.state.selectedProgramme;const pending=h.updateGuideCalendar();
  h.state.selectedProgramme={};finish({follows:[]});await pending;assert.equal(old.calendarSaved,undefined);assert.equal(h.state.selectedProgramme.calendarSaved,undefined);
});
