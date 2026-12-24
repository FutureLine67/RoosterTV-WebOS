import test from "node:test";
import assert from "node:assert/strict";
import {discoverLocalChannels,LOCAL_MATCH_LIMIT,readLocalCatalog} from "./localChannelDiscovery.js";
import {importM3u} from "../../../liveTvParsers.js";

const market={stations:[{callsign:"KMOV",channel:"4",network:"CBS",location:"St Louis, MO"}]};
const sources=[{id:"provider",name:"Source",type:"xtream"}];

test("real M3U discovery finds late stations and stops a completed search between batches",async()=>{
  const text=Array.from({length:2500},(_,i)=>`#EXTINF:-1,${i===2499?"KMOV HD":"Search feed "+i}\nhttps://provider.test/live/${i}.ts\n`).join("");
  const options={sources:[{id:"list",type:"m3u"}],market,current:()=>true,request:async()=>({text}),parsePlaylist:importM3u};
  const local=await discoverLocalChannels(options);
  assert.equal(local.channels.length,1);
  assert.equal(local.channels[0].url,"https://provider.test/live/2499.ts");
  assert.equal(local.channels[0].sourceId,"list");
  let visited=0;
  const search=await discoverLocalChannels({...options,query:"Search feed",parsePlaylist:(text,current,liveOnly,accept)=>importM3u(text,current,liveOnly,batch=>{visited+=batch.length;return accept(batch);})});
  assert.equal(search.channels.length,150);
  assert.equal(visited,256);
  assert.equal(search.limited,true);
});
test("finds unopened category feeds serially without fetching the full lineup",async()=>{
  let active=0,peak=0,reads=0;
  const result=await discoverLocalChannels({sources,market,current:()=>true,request:async path=>{
    const u=new URL(path,"https://fixture");const id=u.searchParams.get("category_id");
    if(u.searchParams.get("action")==="get_live_categories")return Array.from({length:80},(_,i)=>({category_id:String(i+1),category_name:"Category "+i}));
    assert.ok(id,"No unfiltered get_live_streams request");reads++;peak=Math.max(peak,++active);
    await new Promise(resolve=>setTimeout(resolve,1));active--;
    return Array.from({length:1000},(_,i)=>({stream_id:id+":"+i,category_id:id,name:id==="80"&&i===999?"KMOV CBS HD":"Unrelated "+i}));
  }});
  assert.equal(reads,80);assert.equal(peak,1);assert.equal(result.channels.length,1);
  assert.equal(result.channels[0].id,"80:999");assert.equal(result.channels[0].sourceId,"provider");
});
test("search stops at 150 compact unique results and enforces category ownership",async()=>{
  let reads=0;
  const result=await discoverLocalChannels({sources,market,query:"search feed",current:()=>true,request:async path=>{
    const u=new URL(path,"https://fixture");if(u.searchParams.get("action")==="get_live_categories")return [1,2,3].map(id=>({category_id:id,category_name:"Local"}));
    reads++;const category_id=u.searchParams.get("category_id");
    return [{stream_id:"foreign",category_id:"other",name:"Search feed wrong"},...Array.from({length:100},(_,i)=>({stream_id:category_id+":"+i,category_id,name:"Search feed "+i,unused:"large provider metadata"}))];
  }});
  assert.equal(reads,2);assert.equal(result.channels.length,150);assert.equal(result.limited,true);
  assert.ok(result.channels.every(channel=>channel.id!=="foreign"&&!("unused" in channel)));
});
test("cancelled account or route discards late rows and makes no following requests",async()=>{
  let live=true,reads=0;
  const result=await discoverLocalChannels({sources,market,current:()=>live,request:async path=>{
    if(path.includes("categories"))return [{category_id:"1"},{category_id:"2"}];
    reads++;live=false;return [{stream_id:1,name:"KMOV"}];
  }});
  assert.equal(reads,1);assert.deepEqual(result.channels,[]);
});
test("M3U direct playback identities and hidden or disabled sources survive discovery",async()=>{
  const reads=[];
  const result=await discoverLocalChannels({sources:[{id:"disabled",enabled:false},{id:"vod",importLive:false},{id:"list",type:"m3u"}],market,current:()=>true,
    hidden:channel=>channel.id==="private",request:async path=>{reads.push(path);return {text:"fixture"};},
    parsePlaylist:async()=>({channels:[{id:"direct",name:"KMOV HD",url:"https://provider.test/live.m3u8"},{id:"private",name:"KMOV SD"}]})});
  assert.equal(reads.length,1);assert.match(reads[0],/playlistId=list/);
  assert.equal(result.channels.length,1);assert.equal(result.channels[0].url,"https://provider.test/live.m3u8");assert.equal(result.channels[0].sourceId,"list");
});
test("retained station matches stay bounded and partial source failures remain visible",async()=>{
  const stations=Array.from({length:40},(_,i)=>({callsign:"KTEST"+i,channel:"4",network:"CBS"}));
  const result=await discoverLocalChannels({sources,market:{stations},current:()=>true,request:async path=>{
    if(path.includes("categories"))return [{category_id:"1"},{category_id:"2"}];
    if(path.includes("category_id=2"))throw new Error("offline");
    return stations.flatMap((station,i)=>Array.from({length:151},(_,j)=>({stream_id:i+":"+j,name:station.callsign+" CBS HD",category_id:"1"})));
  }});
  assert.ok(result.channels.length<=LOCAL_MATCH_LIMIT);assert.equal(result.limited,true);assert.equal(result.failures,1);
});
test("oversized chunked and declared replies are rejected, cancelling the stream",async()=>{
  let cancelled=false;
  const body=new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('["123456789"]'));},cancel(){cancelled=true;}});
  await assert.rejects(readLocalCatalog(new Response(body),8),/too large/);assert.equal(cancelled,true);
  await assert.rejects(readLocalCatalog(new Response('[]',{headers:{"content-length":"999"}}),8),/too large/);
  assert.deepEqual(await readLocalCatalog(new Response('[{"name":"été"}]')), [{name:"été"}]);
});
