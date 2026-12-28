import test from 'node:test';
import assert from 'node:assert/strict';
import {createGuideDisplayClient} from './guideDisplayClient.js';
import {displayScope,readDisplay,patchDisplay,setDisplayPolicy} from './guideDisplayModel.js';

function fixture(){
  let ctx={authenticated:true,user:'a',session:1,profile:2,token:'fixture'},setup={revision:1,data:{unknown:{t:'str',v:'keep'},clock_24h:{t:'b',v:true,extra:'keep'}}};
  const memory=new Map(),calls=[];let conflict=false,fail=false,hold;
  const client=createGuideDisplayClient({context:()=>ctx,storage:{getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v)},url:'https://test/setup',anonKey:'test',fetchImpl:async(_url,options)=>{
    calls.push(options);if(hold)await hold;
    if(options.method){
      if(fail)return new Response('',{status:503});
      if(conflict){conflict=false;setup.revision++;setup.data.concurrent={t:'b',v:true};return new Response('',{status:409});}
      const body=JSON.parse(options.body);assert.equal(body.baseRevision,setup.revision);setup={revision:setup.revision+1,data:body.data};return new Response('{}');
    }
    return new Response(JSON.stringify(setup));
  }});
  return {client,memory,calls,get setup(){return setup},setContext:value=>ctx={...ctx,...value},conflict:()=>conflict=true,fail:value=>fail=value,hold:value=>hold=value};
}
test('Android display defaults, typed values, individual precedence and wrapper preservation',()=>{
  assert.equal(readDisplay().show_preview,true);assert.equal(readDisplay().small_header,false);
  assert.equal(readDisplay({clock_24h:{v:1}}).clock_24h,false);
  const policy={version:1,all:['live/clock_24h'],individual:['live/clock_24h@2']};
  assert.equal(displayScope('clock_24h',2,policy).slot,'clock_24h_p2');
  assert.equal(displayScope('clock_24h',3,policy).slot,'clock_24h_all');
  assert.equal(patchDisplay({clock_24h:{v:false,extra:7}},'clock_24h',true,1,{}).clock_24h.extra,7);
  assert.throws(()=>patchDisplay({},'clock_24h','true',1,{}),/Invalid/);
  const next=setDisplayPolicy({version:1,unknown:9},'show_preview',2,{all:false});
  assert.equal(next.unknown,9);assert.equal(displayScope('show_preview',2,next).sync,false);
});
test('display load and edits preserve unrelated setup, retry conflicts, and keep preview local',async()=>{
  const f=fixture();assert.equal((await f.client.load()).values.clock_24h,true);
  const before=f.calls.length;await f.client.change({field:'show_preview',value:false});assert.equal(f.calls.length,before);
  f.conflict();const result=await f.client.change({field:'clock_24h',value:false});
  assert.equal(result.values.clock_24h,false);assert.equal(f.setup.data.concurrent.v,true);
  assert.equal(f.setup.data.unknown.v,'keep');assert.equal(f.setup.data.clock_24h.extra,'keep');
  assert.equal((await f.client.load()).values.show_preview,false);
});
test('scope and sync choices use the correct Android slots and isolate accounts',async()=>{
  const f=fixture();await f.client.load();
  await f.client.change({field:'clock_24h',all:false});await f.client.change({field:'clock_24h',value:false});
  assert.equal(f.setup.data.clock_24h_p2.v,false);assert.equal(f.setup.data.clock_24h.v,true);
  await f.client.change({field:'show_preview',value:false});f.setContext({user:'b',session:2});
  assert.equal((await f.client.load()).values.show_preview,true);
});
test('failed saves do not alter persisted settings or poison retry',async()=>{
  const f=fixture();await f.client.load();f.fail(true);
  await assert.rejects(f.client.change({field:'clock_24h',value:false}),/save/);assert.equal(f.memory.size,0);
  f.fail(false);assert.equal((await f.client.change({field:'clock_24h',value:false})).values.clock_24h,false);
});
test('owner changes and abort during load prevent PUT and local publication',async()=>{
  for(const kind of ['owner','abort']){
    const f=fixture();await f.client.load();let release;f.hold(new Promise(resolve=>release=resolve));const controller=new AbortController();
    const promise=f.client.change({field:'clock_24h',value:false},{signal:controller.signal});
    await new Promise(resolve=>setTimeout(resolve,0));if(kind==='owner')f.setContext({profile:3});else controller.abort();release();
    await assert.rejects(promise);assert.equal(f.calls.filter(c=>c.method).length,0);assert.equal(f.memory.size,0);
  }
});
test('guest settings persist without HTTP and private profile values stay separate',async()=>{
  const f=fixture();f.setContext({authenticated:false});await f.client.load();
  await f.client.change({field:'clock_24h',all:false});await f.client.change({field:'clock_24h',value:true});
  assert.equal((await f.client.load()).values.clock_24h,true);f.setContext({profile:3});
  assert.equal((await f.client.load()).values.clock_24h,false);assert.equal(f.calls.length,0);
});
