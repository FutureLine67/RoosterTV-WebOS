import test from 'node:test';
import assert from 'node:assert/strict';
import {SavedGuideChannels} from './savedGuideChannels.js';

test('mixed-source saved pages preserve saved order and exact M3U duplicate identities',async()=>{
 const sources=[{id:'x',type:'xtream'},{id:'m',type:'m3u'},{id:'off',type:'m3u',enabled:false}],calls=[];
 const reader=new SavedGuideChannels({sources,loadCategories:async()=>[{category_id:'a',category_name:'Local'}],
  loadChannels:async()=>[{stream_id:42,category_id:'a',epg_channel_id:'ID',name:'News|Local'}],
  loadM3u:async source=>{calls.push(source.id);return '#EXTINF:-1 tvg-id="ID",News|Local\nhttps://test/first.ts\n#EXTINF:-1 tvg-id="ID",News|Local\nhttps://test/second.ts\n';}});
 const keys=['m|ID|News|Local#2','off||Hidden','x|ID|News|Local'];const page=await reader.read(keys);
 assert.deepEqual(page.channels.map(c=>c.id),[keys[0],keys[2]]);assert.equal(page.channels[0].url,'https://test/second.ts');
 assert.equal(page.channels[1].providerId,'42');assert.equal(page.channels[1].sourceId,'x');assert.deepEqual(page.missing,[keys[1]]);assert.deepEqual(calls,['m']);
 await reader.read(keys);assert.equal(calls.length,1);
});

test('serial category discovery retains only requested channels and at most four pages',async()=>{
 let active=0,peak=0,calls=0;
 const reader=new SavedGuideChannels({sources:[{id:'x',type:'xtream'}],loadCategories:async()=>Array.from({length:8},(_,i)=>({id:String(i)})),loadChannels:async(_source,id)=>{
  peak=Math.max(peak,++active);calls++;await Promise.resolve();active--;
  return Array.from({length:500},(_,i)=>({stream_id:id+':'+i,name:'Channel '+id+':'+i,epg_channel_id:'ID'}));
 }});
 const keys=Array.from({length:180},(_,i)=>'x|ID|Channel 7:'+i);
 for(let page=0;page<6;page++){
  const result=await reader.read(keys,page*30);assert.equal(result.channels.length,30);assert.equal(result.channels[0].providerId,'7:'+page*30);
 }
 assert.equal(peak,1);assert.equal(calls,48);assert.equal(reader.cache.size,4);
 assert.equal([...reader.cache.values()].reduce((n,v)=>n+v.page.channels.length,0),120);
 reader.clear();assert.equal(reader.cache.size,0);
});

test('ambiguous Xtream names never tune an arbitrary duplicate or literal suffix collision',async()=>{
 const reader=new SavedGuideChannels({sources:[{id:'x',type:'xtream'}],loadCategories:async()=>[{id:'1'},{id:'2'}],loadChannels:async(_source,id)=>[
  {stream_id:id,epg_channel_id:'ID',name:'News'},...(id==='2'?[{stream_id:'3',epg_channel_id:'ID',name:'News#2'}]:[])
 ]});
 const page=await reader.read(['x|ID|News','x|ID|News#2']);assert.equal(page.channels.length,0);assert.equal(page.ambiguous.length,2);
});

test('cancelled discovery rejects late responses without starting another category',async()=>{
 let release,calls=0;const reader=new SavedGuideChannels({sources:[{id:'x',type:'xtream'}],loadCategories:async()=>[{id:'1'},{id:'2'}],loadChannels:async()=>{calls++;return new Promise(resolve=>release=resolve)}});
 const pending=reader.read(['x|ID|News']);await new Promise(resolve=>setTimeout(resolve,0));reader.clear();
 await assert.rejects(pending,{name:'AbortError'});release([{stream_id:1,epg_channel_id:'ID',name:'News'}]);await Promise.resolve();
 assert.equal(calls,1);assert.equal(reader.cache.size,0);
});

test('timeouts release a serial queue even when a provider ignores cancellation',async()=>{
 let stuck=true;const reader=new SavedGuideChannels({sources:[{id:'x',type:'xtream'}],timeoutMs:5,loadCategories:async()=>[{id:'1'}],loadChannels:async()=>stuck?new Promise(()=>{}):[{stream_id:1,epg_channel_id:'ID',name:'News'}]});
 await assert.rejects(reader.read(['x|ID|News']),/timed out/);stuck=false;
 assert.equal((await reader.read(['x|ID|News'])).channels.length,1);
});
