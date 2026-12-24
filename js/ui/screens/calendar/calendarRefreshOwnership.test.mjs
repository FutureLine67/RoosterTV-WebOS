import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const source=readFileSync(new URL("./calendarScreenMethods-02-data.js",import.meta.url),"utf8")
  .replace(/^import .*;\r?\n/gm,"").replace("export function createCalendarScreenMethods02","function createCalendarScreenMethods02");
const factory=new Function("internals","calendarAirings",source+"\nreturn createCalendarScreenMethods02();");
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done});return {promise,resolve}};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function fixture(repository={}) {
  const airings=[];
  const methods=factory({CalendarRepository:{getTargets:async()=>[],refresh:async()=>{},getCachedSnapshot:()=>({series:[]}),...repository}},()=>{
    const request=deferred();airings.push(request);return request.promise;
  });
  const view={calendarMountToken:1,isCalendarMounted:()=>true,liveAirings:[],autoFocusPending:false,
    captureFocusDescriptor:()=>null,computeCalendarModel(){},render(){},updateCalendarUpdatingLabel(){},scheduleCalendarRender(){}};
  return {view,airings,load:()=>methods.loadCalendarData.call(view)};
}

test("Late saved-airing response cannot overwrite a newer refresh",async()=>{
  const f=fixture();await f.load();await f.load();
  f.airings[1].resolve([{id:"kept"}]);await tick();
  f.airings[0].resolve([{id:"removed"},{id:"kept"}]);await tick();
  assert.deepEqual(f.view.liveAirings,[{id:"kept"}]);
});

test("Older target fetch cannot replace targets or start obsolete refresh work",async()=>{
  const targets=[deferred(),deferred()],refreshed=[];let index=0;
  const f=fixture({getTargets:()=>targets[index++].promise,refresh:async options=>{refreshed.push(options.targets)}});
  const old=f.load(),current=f.load();
  targets[1].resolve([{contentId:"current"}]);await current;
  targets[0].resolve([{contentId:"obsolete"}]);await old;
  assert.deepEqual(f.view.targets,[{contentId:"current"}]);
  assert.deepEqual(refreshed,[[{contentId:"current"}]]);
});

test("Older snapshot callbacks and completion cannot finish the current refresh",async()=>{
  const pending=[];
  const f=fixture({refresh:options=>{const task=deferred();pending.push({...task,options});return task.promise},getCachedSnapshot:()=>({series:["cache"]})});
  const old=f.load();await tick();const current=f.load();await tick();
  pending[1].options.onSnapshot({series:["current"]});
  pending[0].options.onSnapshot({series:["obsolete"]});pending[0].resolve();await old;
  assert.deepEqual(f.view.snapshot,{series:["current"]});assert.equal(f.view.isRefreshing,true);
  pending[1].resolve();await current;assert.equal(f.view.isRefreshing,false);
});

test("A response from a previous mount remains discarded",async()=>{
  const f=fixture();await f.load();f.view.calendarMountToken=2;
  f.airings[0].resolve([{id:"old-mount"}]);await tick();assert.deepEqual(f.view.liveAirings,[]);
});
