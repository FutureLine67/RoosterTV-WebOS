import test from "node:test";
import assert from "node:assert/strict";
const storage=new Map();
globalThis.localStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,String(value)),removeItem:key=>storage.delete(key)};
const {WatchProgressStore}=await import("./watchProgressStore.js");
const item=(profileId,episode)=>({profileId,contentId:"tt12345",contentType:"series",season:2,episode,positionMs:100,durationMs:1000,updatedAt:1234});

test("A restored progress snapshot replaces stale profile memos without mixing profiles",()=>{
  assert.deepEqual(WatchProgressStore.listForProfile("1"),[]);
  localStorage.setItem("watchProgressItems",JSON.stringify([item("1",2),item("2",9)]));
  assert.equal(WatchProgressStore.listForProfile("1")[0].episode,2);
  assert.equal(WatchProgressStore.listForProfile("2")[0].episode,9);
  const cached=WatchProgressStore.listForProfile("1");
  assert.equal(WatchProgressStore.listForProfile("1"),cached,"Unchanged storage reuses normalized profile rows");
  localStorage.setItem("watchProgressItems",JSON.stringify([item("1",5),item("2",9)]));
  assert.equal(WatchProgressStore.listForProfile("1")[0].episode,5);
  assert.equal(WatchProgressStore.listForProfile("2")[0].episode,9);
  localStorage.removeItem("watchProgressItems");
  assert.deepEqual(WatchProgressStore.listForProfile("1"),[]);
  assert.deepEqual(WatchProgressStore.listForProfile("2"),[]);
});
