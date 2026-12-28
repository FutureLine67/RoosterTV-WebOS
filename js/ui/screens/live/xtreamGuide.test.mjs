import assert from "node:assert/strict";
import test from "node:test";
import {channelGuidePage, xtreamProgrammes} from "./xtreamGuide.js";

const now = Date.UTC(2026,0,1);
const data = {epg_listings:[{start_timestamp:now / 1000, stop_timestamp:now / 1000 + 3600, title:btoa("News")}]};

test("channel guide limits concurrency and reuses the current cache", async () => {
  const channels = Array.from({length:30},(_,id)=>({id:String(id)}));
  const cache = new Map();
  let active = 0, peak = 0, calls = 0;
  const load = async () => {
    calls++; active++; peak = Math.max(peak,active);
    await new Promise(resolve=>setTimeout(resolve,1));
    active--;
    return data;
  };
  const first = await channelGuidePage(channels,cache,load,()=>true,now);
  await channelGuidePage(channels,cache,load,()=>true,now);
  assert.equal(calls,30);
  assert.equal(peak,2);
  assert.equal(first.guide.programCount,30);
  assert.equal(first.guide.get("0")[0].title,"News");
});

test("guide cache evicts older channels and reports unsupported provider responses", async () => {
  const cache = new Map();
  await channelGuidePage(Array.from({length:150},(_,id)=>({id:String(id)})),cache,async()=>data,()=>true,now);
  assert.equal(cache.size,120);
  assert.equal(cache.has("0"),false);
  const result = await channelGuidePage([{id:"unsupported"}],cache,async()=>({}),()=>true,now);
  assert.equal(result.failed,true);
  assert.equal(cache.has("unsupported"),false);
});

test("old source responses are discarded after navigation", async () => {
  let current = true;
  const cache = new Map();
  await assert.rejects(channelGuidePage([{id:"old"}],cache,async()=>{current=false; return data;},()=>current,now),/cancelled/);
  assert.equal(cache.size,0);
  assert.equal(xtreamProgrammes({epg_listings:[{start_timestamp:1,stop_timestamp:2,title:"Old"}]},now).length,0);
});
