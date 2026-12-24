import test from "node:test";
import assert from "node:assert/strict";
import {discoverSportsChannels,sportsChannelKey} from "./sportsChannelDiscovery.js";
const sources=[{id:"provider",type:"xtream"}];
const game=broadcast=>({broadcast:[broadcast],teams:[],leagueShort:"NFL",leagueName:"Football"});
test("Sports retains four matching feeds across unopened categories with ESPN plus exclusions",async()=>{
  let reads=0,active=0,peak=0;
  const games=[game("ESPN+"),game("FOX")];
  const result=await discoverSportsChannels({sources,games,current:()=>true,request:async path=>{
    const u=new URL(path,"https://fixture");
    if(u.searchParams.get("action")==="get_live_categories")return Array.from({length:80},(_,i)=>({category_id:String(i+1),category_name:"Group"}));
    const category=u.searchParams.get("category_id");assert.ok(category);reads++;peak=Math.max(peak,++active);await new Promise(resolve=>setTimeout(resolve,1));active--;
    const names=category==="80"?["ESPN Plus HD","FOX HD","FOX News","ESPN HD","ESPN Plus Replay"]:Array.from({length:1000},(_,i)=>"Other channel "+i);
    return names.map((name,i)=>({stream_id:category+":"+i,category_id:category,name}));
  }});
  assert.equal(reads,80);assert.equal(peak,1);assert.equal(result.channels.length,2);
  assert.equal(result.matches.get(sportsChannelKey(games[0]))[0].name,"ESPN Plus HD");
  assert.equal(result.matches.get(sportsChannelKey(games[1]))[0].name,"FOX HD");
});
test("initial channel rules stay bounded; a later game can be resolved independently",async()=>{
  const games=Array.from({length:65},(_,i)=>game("FixtureBroadcaster"+i));
  const request=async path=>path.includes("categories")?[{category_id:"1",category_name:"Live"}]:games.flatMap((g,i)=>Array.from({length:10},(_,j)=>({stream_id:i+":"+j,category_id:"1",name:g.broadcast[0]+" feed "+j})));
  const initial=await discoverSportsChannels({sources,games,current:()=>true,request});
  assert.equal(initial.matches.size,64);assert.ok(initial.channels.length<=256);assert.equal(initial.matches.has(sportsChannelKey(games[64])),false);
  const selected=await discoverSportsChannels({sources,games:[games[64]],current:()=>true,request});
  assert.equal(selected.channels.length,4);assert.ok(selected.channels.every(channel=>channel.name.includes("FixtureBroadcaster64")));
});
test("network rows are bounded and respect hidden feeds and replay exclusion",async()=>{
  const result=await discoverSportsChannels({sources,networks:[{id:"nfl",words:["nfl network"],exclude:[]}],current:()=>true,hidden:channel=>channel.id==="0",request:async path=>path.includes("categories")?[{category_id:"1"}]:Array.from({length:1000},(_,i)=>({stream_id:i,category_id:"1",name:i===1?"NFL Network Replay":"NFL Network "+i}))});
  assert.equal(result.channels.length,4);assert.ok(result.channels.every(channel=>channel.id!=="0"&&channel.id!=="1"));
});
test("closing a game discards late replies and prevents the next category",async()=>{
  let current=true,reads=0;
  const result=await discoverSportsChannels({sources,games:[game("FOX")],current:()=>current,request:async path=>{
    if(path.includes("categories"))return [{category_id:"1"},{category_id:"2"}];
    reads++;current=false;return [{stream_id:1,name:"FOX HD"}];
  }});
  assert.equal(reads,1);assert.equal(result.channels.length,0);assert.equal(result.matches.size,0);
});
