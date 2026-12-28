import assert from "node:assert/strict";
import test from "node:test";
import {M3uChannelPages,m3uCategories,m3uChannelPage} from "./m3uChannelPages.js";

const entry=(i,group="Local",name=`Station ${i}`)=>`#EXTINF:-1 tvg-id="Guide${i}" group-title="${group}",${name}\nhttps://provider.test/live/${i}.ts\n`;
const current=()=>true;

test("Android duplicate identities select the exact M3U feed across categories and hidden originals",async()=>{
 const row=(name,group,id)=>`#EXTINF:-1 tvg-id="Guide" group-title="${group}",${name}\nhttps://provider.test/live/${id}.ts\n`;
 const text=row('News|Local','First',1)+row('News|Local','Second',2)+row('News|Local#2','Third',3)+row('News|Local','Fourth',4);
 const reader=new M3uChannelPages({categories:await m3uCategories(text,current),current,initialText:text,hidden:c=>c.groupId==='First',loadText:async()=>text});
 for(const [tail,group,id] of [['Guide|News|Local#2','Second',2],['Guide|News|Local#2#2','Third',3],['Guide|News|Local#3','Fourth',4]]){
  const page=await reader.locate({tail});
  assert.equal(page.categoryId,group);assert.equal(page.locatedId,`https://provider.test/live/${id}.ts`);
  assert.equal(page.channels[0].canonicalTail,tail);
 }
 assert.equal((await reader.locate({tail:'Guide|News|Local'})).notFound,true);
});

test("20,000 M3U entries retain only the selected page and preserve category, case and pipe identities",async()=>{
 const text=Array.from({length:20000},(_,i)=>entry(i,i<10000?'Local':'News|TV',i===19994?'News|Local':`Station ${i}`)).join('');
 assert.deepEqual(await m3uCategories(text,current),[{id:'Local',name:'Local'},{id:'News|TV',name:'News|TV'}]);
 const page=await m3uChannelPage(text,{id:'News|TV'},{locate:{epgId:'Guide19994',name:'News|Local'}});
 assert.equal(page.total,10000);assert.equal(page.start,9990);assert.equal(page.channels.length,10);
 assert.equal(page.locatedId,'https://provider.test/live/19994.ts');
 assert.equal(page.channels[4].name,'News|Local');
});

test("M3U pages handle hidden entries, final/clamped pages and exact category selection",async()=>{
 const text=Array.from({length:65},(_,i)=>entry(i)).join('')+entry(100,'Other');
 const options={hidden:channel=>channel.id.endsWith('/0.ts')};
 const page=await m3uChannelPage(text,{id:'Local'},{...options,start:30});
 assert.equal(page.total,64);assert.equal(page.channels.length,30);assert.equal(page.channels[0].name,'Station 31');
 for(const params of [{last:true},{start:999}]){
  const tail=await m3uChannelPage(text,{id:'Local'},{...options,...params});
  assert.equal(tail.start,60);assert.deepEqual(tail.channels.map(c=>c.name),['Station 61','Station 62','Station 63','Station 64']);
 }
 const missing=await m3uChannelPage(text,{id:'Local'},{locate:{epgId:'guide1',name:'Station 1'}});
 assert.equal(missing.notFound,true);
});

test("M3U reader reuses one text, caps the page cache, locates across groups and clears retained text",async()=>{
 const text=Array.from({length:190},(_,i)=>entry(i)).join('')+entry(999,'Late','News|Local');
 let loads=0;
 const reader=new M3uChannelPages({categories:await m3uCategories(text,current),current,initialText:text,loadText:async()=>{loads++;return text}});
 for(let i=0;i<6;i++)await reader.read('Local',i*30);
 assert.equal(loads,0);assert.equal(reader.cache.size,4);
 assert.equal([...reader.cache.values()].reduce((n,v)=>n+v.page.channels.length,0),120);
 const found=await reader.locate({epgId:'Guide999',name:'News|Local'});
 assert.equal(found.categoryId,'Late');assert.equal(found.locatedId,'https://provider.test/live/999.ts');
 assert.equal(reader.cache.size,4);
 await reader.read('Late',0,{force:true});assert.equal(loads,1);
 reader.clear();assert.equal(reader.text,null);assert.equal(reader.cache.size,0);
});

test("cancelled M3U parse cannot publish a page, and a failed refresh leaves the prior text usable",async()=>{
 const text=entry(1).repeat(1000);let valid=true,fail=false;
 const reader=new M3uChannelPages({categories:[{id:'Local',name:'Local'}],current:()=>valid,initialText:text,loadText:async()=>{if(fail)throw Error('offline');return text}});
 const pending=reader.read('Local',0);await new Promise(resolve=>setTimeout(resolve,5));valid=false;
 await assert.rejects(pending,/cancelled/i);assert.equal(reader.cache.size,0);
 valid=true;await reader.read('Local',0);fail=true;
 await assert.rejects(reader.read('Local',30,{force:true}),/offline/);
 assert.equal((await reader.read('Local',0)).channels.length,30);
 assert.equal(reader.text,text);
});
