import test from "node:test";
import assert from "node:assert/strict";
import {liveCalendarDays,liveCalendarPage,liveCalendarWeek} from "./liveCalendarModel.js";
const now=new Date(2026,11,18,14),item=(date,type="series")=>({contentType:type,sortTimestamp:date.getTime()});
test("Upcoming keeps today's new releases; Recently aired excludes future instants",()=>{
 const days=[{date:new Date(2026,11,18),items:[item(new Date(2026,11,18,9)),item(new Date(2026,11,18,21))]},
  {date:new Date(2026,11,19),items:[item(new Date(2026,11,19,9))]},
  {date:new Date(2026,10,1),items:[item(new Date(2026,10,1,9))]}];
 assert.deepEqual(liveCalendarDays(days,{now}).map(day=>day.items.length),[2,1]);
 assert.equal(liveCalendarDays(days,{now,tab:"recent"})[0].items.length,1);
 assert.equal(liveCalendarDays(days,{now,tab:"airing"}).length,1);
});
test("Kinds preserve saved TV airings and require an actual TV match for On my TV",()=>{
 const day={date:now,items:[item(now),item(now,"movie"),{...item(now,"game"),kind:"game"},{...item(now,"airing"),channelKey:"source|id|name"}]};
 assert.equal(liveCalendarDays([day],{now,kind:"movies"})[0].items.length,2);
 assert.equal(liveCalendarDays([day],{now,kind:"sports"})[0].items.length,1);
 assert.equal(liveCalendarDays([day],{now,kind:"on-tv"})[0].items.length,1);
});
test("A single day with 65 releases has three bounded pages without losing the final entry",()=>{
 const days=[{date:now,items:Array.from({length:65},(_,id)=>({id}))}];
 assert.equal(liveCalendarPage(days,0).groups[0].items.length,30);
 assert.equal(liveCalendarPage(days,1).groups[0].items.length,30);
 const last=liveCalendarPage(days,9);assert.equal(last.page,2);assert.equal(last.groups[0].items.at(-1).id,64);
 assert.equal(last.total,65);
});
test("Week starts follow locale and cross December/January using civil dates",()=>{
 const day=new Date(2027,0,1,12),sunday=liveCalendarWeek(day,0),monday=liveCalendarWeek(day,1);
 assert.deepEqual([sunday.getFullYear(),sunday.getMonth(),sunday.getDate()],[2026,11,27]);
 assert.equal(monday.getDate(),28);
});
