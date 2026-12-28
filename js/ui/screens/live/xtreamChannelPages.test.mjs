import assert from "node:assert/strict";
import test from "node:test";
import {xtreamChannelPage, XtreamChannelPages} from "./xtreamChannelPages.js";

const categories = [{id:"80",name:"Local"},{id:"1",name:"Sports"}];
const rows = count => Array.from({length:count},(_,id)=>({stream_id:id,name:`Channel ${id}`,category_id:"80",unusedPayload:"not retained"}));

test("large categories retain only thirty rows and preserve exact source IDs", () => {
  const all=rows(20000);
  const page=xtreamChannelPage(all,categories[0],{start:19980});
  assert.equal(page.total,20000);assert.equal(page.channels.length,20);
  assert.equal(page.channels[0].id,"19980");assert.equal(page.channels.at(-1).id,"19999");
  assert.ok(page.channels.every(channel=>channel.groupId==="80"&&!('unusedPayload' in channel)));
  assert.deepEqual(xtreamChannelPage(all,categories[0],{last:true}),page);
  assert.deepEqual(xtreamChannelPage(all,categories[0],{start:90000}),page);
});

test("category ownership, hidden channels, duplicate IDs and case survive paging", () => {
  const page=xtreamChannelPage([
    {stream_id:"AA",name:"Upper",category_id:"80"},{stream_id:"aa",name:"Lower",category_id:"80"},
    {stream_id:"AA",name:"Duplicate",category_id:"80"},{stream_id:"foreign",category_id:"1"},
    {stream_id:"private",category_id:"80"},{name:"Missing ID"},null
  ],categories[0],{hidden:channel=>channel.id==="private"});
  assert.equal(page.total,2);assert.deepEqual(page.channels.map(channel=>channel.id),["AA","aa"]);
});

test("Calendar lookup retains the matching page and exact guide/name identity", () => {
  const all=rows(20000);all[19991].name='news|local';all[19991].epg_channel_id='station';
  const found=xtreamChannelPage(all,categories[0],{locate:{epgId:'station',name:'news|local'}});
  assert.equal(found.locatedId,'19991');assert.equal(found.start,19980);assert.equal(found.channels.length,20);
  assert.equal(xtreamChannelPage(all,categories[0],{locate:{epgId:'station',name:'News|Local'}}).notFound,true);
  assert.equal(xtreamChannelPage(all,categories[1],{locate:{epgId:'station',name:'news|local'}}).notFound,true);
});

test("four cached pages are retained and a warm page does not fetch", async () => {
  let calls=0;
  const pages=new XtreamChannelPages({categories,load:async()=>{calls++;return rows(200);}});
  for(let page=0;page<6;page++)await pages.read("80",page*30);
  assert.equal(pages.cache.size,4);assert.equal(calls,6);
  await pages.read("80",150);assert.equal(calls,6);
  assert.equal([...pages.cache.values()].reduce((sum,item)=>sum+item.page.channels.length,0),120);
  await pages.read("80",0);assert.equal(calls,7);
  pages.clear();assert.equal(pages.cache.size,0);assert.equal(pages.counts.size,0);
});

test("new navigation cancels a held request and only the last queued page fetches", async () => {
  let calls=0,release;
  const pages=new XtreamChannelPages({categories,load:async()=>{
    calls++;if(calls===1)await new Promise(resolve=>release=resolve);return rows(100);
  }});
  const first=pages.read("80");const firstRejected=assert.rejects(first,/cancelled/);
  await new Promise(resolve=>setImmediate(resolve));
  const second=pages.read("80",30);const secondRejected=assert.rejects(second,/cancelled/);
  const third=pages.read("80",60);
  release();await Promise.all([firstRejected,secondRejected]);
  assert.equal((await third).start,60);assert.equal(calls,2);assert.equal(pages.cache.size,1);
});

test("profile changes and explicit cancellation reject late results without caching", async () => {
  let active=true,release;
  const pages=new XtreamChannelPages({categories,current:()=>active,load:()=>new Promise(resolve=>release=()=>resolve(rows(40)))});
  const pending=pages.read("80");const rejected=assert.rejects(pending,/cancelled/);
  await new Promise(resolve=>setImmediate(resolve));active=false;pages.clear();release();await rejected;
  assert.equal(pages.cache.size,0);await assert.rejects(pages.read("80"),/cancelled/);
});

test("failures and timeouts stay retryable and never replace completed cached pages", async () => {
  let fail=false;
  const pages=new XtreamChannelPages({categories,timeoutMs:5,load:async(_id,signal)=>{
    if(fail)await new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('abort')),{once:true}));
    return rows(40);
  }});
  await pages.read("80");fail=true;await assert.rejects(pages.read("80",0,{force:true}),/timed out/);
  assert.equal(pages.cache.size,1);fail=false;assert.equal((await pages.read("80",30)).channels.length,10);
  await assert.rejects(pages.read("unknown"),/unavailable/);
});

test('search locations use exact provider IDs even when names and guide IDs collide',()=>{
 const all=Array.from({length:75},(_,i)=>({stream_id:String(i),category_id:'80',epg_channel_id:'same',name:'Same channel'}));
 const page=xtreamChannelPage(all,categories[0],{locate:{id:'64'}});
 assert.equal(page.locatedId,'64');assert.equal(page.start,60);assert.equal(page.channels.length,15);
 assert.equal(xtreamChannelPage(all,categories[0],{locate:{id:'missing'}}).notFound,true);
});
