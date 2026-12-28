import test from 'node:test';
import assert from 'node:assert/strict';
import {createLiveGuidePreferences} from './liveGuidePreferencesClient.js';

function fixture(){
 let ctx={authenticated:true,user:'a',session:1,profile:3,token:'fixture'},setup={revision:4,data:{profile_match_groups:{t:'s',v:['2,3']},favorites_p2:{t:'str',v:'["keep"]'},calendar_follows:{t:'str',v:'[]'}}};
 const memory=new Map(),calls=[];let conflict=false,hold=null;
 const client=createLiveGuidePreferences({context:()=>ctx,storage:{getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v)},url:'https://test/setup',anonKey:'test',fetchImpl:async(url,options)=>{
  calls.push(options);assert.equal(options.credentials,'omit');
  if(hold)await hold;
  if(options.method){if(conflict)return new Response('',{status:409});const body=JSON.parse(options.body);assert.equal(body.baseRevision,setup.revision);setup={revision:setup.revision+1,data:body.data};return new Response('{}');}
  return new Response(JSON.stringify(setup));
 }});
 return {client,memory,calls,get setup(){return setup},setContext:v=>{ctx={...ctx,...v}},conflict:v=>{conflict=v},hold:v=>{hold=v}};
}

test('favorite writes retain unrelated setup data, matched profile ownership and order on retry',async()=>{
 const f=fixture();assert.deepEqual((await f.client.load()).favorites,['keep']);
 await f.client.change({type:'favorite',key:'duplicate#2',value:true});
 await f.client.change({type:'favorite',key:'keep',value:true});
 assert.deepEqual(JSON.parse(f.setup.data.favorites_p2.v),['keep','duplicate#2']);assert.equal(f.setup.data.calendar_follows.v,'[]');assert.equal(f.setup.data.favorites_p3,undefined);
});

test('revision conflict is visible and does not poison subsequent explicit retry',async()=>{
 const f=fixture();f.conflict(true);
 await assert.rejects(f.client.change({type:'favorite',key:'new',value:true}),/another device/);
 assert.equal(f.setup.data.favorites_p2.v,'["keep"]');
 f.setup.revision++;f.setup.data.favorites_p2={t:'str',v:'["keep","remote"]'};f.setup.data.remote_setting={t:'b',v:true};
 f.conflict(false);
 assert.deepEqual((await f.client.change({type:'favorite',key:'new',value:true})).favorites,['keep','remote','new']);
 assert.equal(f.setup.data.remote_setting.v,true);
});

test('profile changes and cancellation after GET prevent any PUT',async()=>{
 for(const mode of ['profile','cancel']){
  const f=fixture();let release;f.hold(new Promise(resolve=>release=resolve));const abort=new AbortController();
  const pending=f.client.change({type:'favorite',key:'new',value:true},{signal:abort.signal});
  await new Promise(resolve=>setTimeout(resolve,0));
  if(mode==='profile')f.setContext({profile:1});else abort.abort();release();
  await assert.rejects(pending);assert.equal(f.calls.filter(c=>c.method).length,0);
 }
});

test('guest favorites remain local and isolated between profiles',async()=>{
 const f=fixture();f.setContext({authenticated:false,profile:1});
 await f.client.change({type:'favorite',key:'guest-one',value:true});f.setContext({profile:2});
 assert.deepEqual((await f.client.load()).favorites,[]);await f.client.change({type:'favorite',key:'guest-two',value:true});
 f.setContext({profile:1});assert.deepEqual((await f.client.load()).favorites,['guest-one']);assert.equal(f.calls.length,0);
});

test('malformed, oversized and unauthenticated setup responses never cause a write',async()=>{
 for(const response of [new Response('{'),new Response(JSON.stringify({revision:1,data:[]})),new Response('{}',{headers:{'content-length':String(4*1024*1024+1)}}),new Response('',{status:401})]){
  let puts=0;const client=createLiveGuidePreferences({context:()=>({authenticated:true,user:'a',profile:1,session:1}),url:'https://test/setup',anonKey:'test',fetchImpl:async(_url,options)=>{if(options.method)puts++;return response;}});
  await assert.rejects(client.change({type:'favorite',key:'new',value:true}));assert.equal(puts,0);
 }
});

test('request timeout aborts the fetch and the next retry still succeeds',async()=>{
 let fail=true;
 const client=createLiveGuidePreferences({context:()=>({authenticated:true,user:'a',profile:1,session:1}),url:'https://test/setup',anonKey:'test',timeoutMs:5,fetchImpl:async(_url,options)=>{
  if(fail)return new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new DOMException('Timed out','AbortError')),{once:true}));
  return new Response(JSON.stringify({revision:0,data:{}}));
 }});
 await assert.rejects(client.load(),/timed out/);fail=false;assert.deepEqual((await client.load()).favorites,[]);
});

test('queued changes retain their original owner and cannot follow a profile switch',async()=>{
 const f=fixture();let release;f.hold(new Promise(resolve=>release=resolve));
 const first=f.client.change({type:'favorite',key:'first',value:true});
 const second=f.client.change({type:'favorite',key:'second',value:true});
 const results=Promise.allSettled([first,second]);await new Promise(resolve=>setTimeout(resolve,0));
 f.setContext({profile:1});release();
 assert.ok((await results).every(row=>row.status==='rejected'));assert.equal(f.calls.length,1);
});
