const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
module.exports=function(){
 const common=require('./guide-pages-fixture.cjs')();
 common.seedSetup({hidden_groups:{t:'s',v:['fixture::Category 2']}});
 let reads=0,failed=false,oversized=false,held=false,release=null;
 const played=[];let mixed=false;const mixedTickets=[];
 const id=(category,i)=>`https://media.test/live/${category}-${i}.m3u8`;
 const rows=Array.from({length:80},(_,index)=>{
  const category=index+1,count=category===1?65:category===80?75:10;
  return Array.from({length:count},(_,i)=>({category,i,name:category===80&&i===64?'News|Local':`Channel ${category}:${i}`,epg:`Guide${category}-${i}`}));
 }).flat();
 // Android numbers identities before hiding groups. The selected later feed
 // must remain #2 even though the original belongs to a hidden category.
 Object.assign(rows.find(row=>row.category===2&&row.i===0),{name:'News|Local',epg:'Guide80-64'});
 const text='#EXTM3U x-tvg-url="https://media.test/guide.xml"\n'+rows.map(row=>`#EXTINF:-1 tvg-id="${row.epg}" group-title="Category ${row.category}",${row.name}\n${id(row.category,row.i)}\n`).join('')+
  Array.from({length:123},(_,i)=>`#EXTINF:-1 group-title="Movies",Fixture Film ${i}\nhttps://media.test/movie/${i}.mp4\n`).join('');
 const xmlDate=ms=>new Date(ms).toISOString().replace(/[-:]/g,'').replace('T','').slice(0,14)+' +0000';
 const respond=(route,u,headers)=>{
  const endpoint=u.pathname.split('/').pop();
  if(endpoint==='preferences'&&route.request().method()==='PUT')throw Error('Signed-in category edits must use the owning setup slot');
  if(endpoint==='setup'&&route.request().method()==='PUT'){
   const data=route.request().postDataJSON().data;
   const airings=JSON.parse(data.calendar_follows?.v||'[]').filter(row=>row.type==='airing');
   for(const airing of airings)assert.equal(airing.ch,'fixture|Guide80-64|News|Local#2','Saved duplicate uses Android identity');
  }
  if(endpoint==='playlists')return route.fulfill({json:{playlists:[{id:'fixture',name:'M3U fixture',type:'m3u',enabled:true},{id:'remote',name:'Other playlist',type:'m3u',enabled:true},...(mixed?[{id:'mixed',name:'Xtream extra',type:'xtream',enabled:true}]:[])],hiddenGroups:['Category 2','Category 3']},headers});
  if(endpoint==='stream-ticket'){
   if(u.searchParams.get('playlistId')!=='mixed')throw Error('M3U playback must preserve its direct URL');
   mixedTickets.push({source:u.searchParams.get('playlistId'),id:u.searchParams.get('id')});return route.fulfill({json:{ticket:'mixed-ticket'},headers});
  }
  if(endpoint==='catalog'&&u.searchParams.get('playlistId')==='mixed'){
   if(u.searchParams.get('kind')==='epg')return route.fulfill({body:'<?xml version="1.0"?><tv></tv>',contentType:'application/xml',headers});
   const action=u.searchParams.get('action');assert.equal(u.searchParams.get('kind'),'live');
   const json=action==='get_live_categories'?[{category_id:'1',category_name:'Mixed'}]:action==='get_live_streams'?[{stream_id:'900',category_id:'1',epg_channel_id:'mixed',name:'Mixed Station'}]:action==='get_simple_data_table'?{epg_listings:[]}:null;
   assert.ok(json);return route.fulfill({json,headers});
  }
  if(u.hostname==='media.test'){
   assert.equal(route.request().headers().authorization,undefined);
   if(endpoint==='remote-guide.xml')return route.fulfill({body:`<?xml version="1.0"?><tv><channel id="Guide80-64"><display-name>Remote Station</display-name></channel><programme channel="Guide80-64" start="${xmlDate(Date.now()+600000)}" stop="${xmlDate(Date.now()+3600000)}"><title>Remote programme</title></programme></tv>`,contentType:'application/xml',headers});
   if(endpoint==='guide.xml')return route.fulfill({body:'<?xml version="1.0"?><tv>'+rows.filter(row=>!(row.category===2&&row.i===0)).map(row=>`<channel id="${row.epg}"><display-name>${row.name}</display-name></channel><programme channel="${row.epg}" start="${xmlDate(Date.now()+600000)}" stop="${xmlDate(Date.now()+3600000)}"><title>Fixture programme ${row.category}:${row.i}</title></programme>`).join('')+'</tv>',contentType:'application/xml',headers});
   const video=path.resolve(__dirname,'../../Roku/tools/fixtures/calendar-video');
   if(endpoint.endsWith('.m3u8')){played.push(u.href);return route.fulfill({body:fs.readFileSync(path.join(video,'watch.m3u8')),contentType:'application/vnd.apple.mpegurl',headers});}
   if(/^clip\d+\.ts$/.test(endpoint))return route.fulfill({body:fs.readFileSync(path.join(video,endpoint)),contentType:'video/mp2t',headers});
   return route.abort();
  }
  if(endpoint!=='catalog')return common.respond(route,u,headers);
  assert.equal(u.searchParams.get('kind'),'m3u');assert.match(route.request().headers().authorization,/^Bearer /);
  reads++;
  const hold=held;held=false;
  return (hold?new Promise(resolve=>release=resolve):Promise.resolve()).then(()=>{
   if(failed)return route.fulfill({status:503,json:{error:'Playlist temporarily unavailable'},headers});
   const sourceText=u.searchParams.get('playlistId')==='remote'?'#EXTM3U x-tvg-url="https://media.test/remote-guide.xml"\n#EXTINF:-1 tvg-id="Guide80-64" group-title="Remote",Remote Station\nhttps://media.test/live/remote.m3u8\n':text;
   return route.fulfill({json:{text:oversized?'x'.repeat(4*1024*1024):sourceText},headers});
  }).catch(error=>{if(!hold)throw error;});
 };
 const run=async(page,errors,width)=>{
  const category=n=>page.locator(`#live [data-live-action="category"][data-category="Category ${n}"]`);
  const ready=()=>page.locator('#live .live-guide-channel').first().waitFor({timeout:15000});
  const ids=()=>page.locator('#live .live-guide-channel').evaluateAll(nodes=>nodes.map(node=>node.dataset.id));
  await page.locator('[data-action="gotoLive"]:visible').first().click();await ready();
  assert.equal(reads,1);assert.equal((await ids()).length,30);assert.equal((await ids())[0],id(1,0));
  assert.equal(await category(2).count(),0);assert.equal(await category(80).count(),1);
  await page.locator('#live [data-live-action="more-guide"]').click();await ready();assert.equal((await ids())[0],id(1,30));
  await page.locator('#live [data-live-action="more-guide"]').click();await ready();assert.equal((await ids()).length,5);
  await page.locator('#live [data-live-action="more-guide"]').click();await ready();assert.equal((await ids())[0],id(3,0));
  await page.locator('#live [data-live-action="previous-guide"]').click();await ready();assert.equal((await ids())[0],id(1,60));assert.equal(reads,1);
  await page.getByRole('button',{name:'Guide options',exact:true}).click();
  await page.locator('#live [data-live-action="tab"][data-tab="movies"]').click();
  await page.locator('#live [data-live-action="play-movie"]').first().waitFor();
  assert.equal(await page.locator('#live [data-live-action="play-movie"]').count(),60);
  await page.locator('#live [data-live-action="more-movies"]').click();
  await page.waitForFunction(()=>document.querySelector('#live .live-vod-more')?.textContent.includes('61–120 of 123'));
  assert.equal(await page.locator('#live [data-live-action="play-movie"]').count(),60);
  assert.equal(await page.locator('#live [data-live-action="play-movie"]').first().getAttribute('data-id'),'https://media.test/movie/60.mp4');
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset.id),'https://media.test/movie/60.mp4');
  await page.locator('#live [data-live-action="more-movies"]').click();
  await page.waitForFunction(()=>document.querySelector('#live .live-vod-more')?.textContent.includes('121–123 of 123'));
  assert.equal(await page.locator('#live [data-live-action="play-movie"]').count(),3);
  assert.equal(await page.locator('#live [data-live-action="more-movies"]').count(),0);
  await page.locator('#live [data-live-action="previous-movies"]').click();
  await page.waitForFunction(()=>document.querySelector('#live .live-vod-more')?.textContent.includes('61–120 of 123'));
  assert.equal(await page.locator('#live [data-live-action="play-movie"]').count(),60);
  await page.locator('#live [data-live-action="previous-movies"]').click();
  await page.waitForFunction(()=>document.querySelector('#live .live-vod-more')?.textContent.includes('1–60 of 123'));
  assert.equal(await page.locator('#live [data-live-action="play-movie"]').first().getAttribute('data-id'),'https://media.test/movie/0.mp4');
  await page.locator('#live [data-live-action="tab"][data-tab="guide"]').click();await ready();assert.equal(reads,1);
  console.log('M3U Guide page boundaries, hidden categories, one wire-text cache and bounded Movies navigation/focus passed',width);

  for(const kind of ['failed','oversized']){
   failed=kind==='failed';oversized=kind==='oversized';
   await page.getByRole('button',{name:'Guide options',exact:true}).click();
   await page.locator('#live [data-live-action="refresh"]').click();
   await page.getByText(kind==='failed'?'Playlist temporarily unavailable':'Channel category is too large',{exact:true}).waitFor();
   assert.equal((await ids()).length,0);failed=false;oversized=false;
   await page.getByRole('button',{name:'Try again',exact:true}).click();await ready();
  }
  held=true;await page.getByRole('button',{name:'Guide options',exact:true}).click();await page.locator('#live [data-live-action="refresh"]').click();
  for(let i=0;i<100&&!release;i++)await page.waitForTimeout(20);assert.ok(release);
  await page.locator('#live [data-action="gotoHome"]').click();const cancelled=reads;release();release=null;await page.waitForTimeout(500);assert.equal(reads,cancelled);
  await page.locator('[data-action="gotoLive"]:visible').first().click();await ready();
  console.log('M3U failed/oversized responses retry, and route changes cancel loading without late writes',width);

  await category(80).click();await ready();
  await page.locator('#live [data-live-action="more-guide"]').click();await ready();
  await page.locator('#live [data-live-action="more-guide"]').click();await ready();
  const selected=id(80,64),selector=`[data-id="${selected}"]`;
  await page.locator('#live [data-live-action="programme"]'+selector).first().waitFor();
  await page.locator('#live [data-live-action="programme"]'+selector).first().click();
  await page.locator('#live [data-live-action="save-programme"]').click();await page.getByText('Added to Calendar',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Add to favorites',exact:true}).focus();await page.keyboard.press('Enter');
  await page.getByRole('button',{name:'Remove from favorites',exact:true}).waitFor();
  await page.waitForFunction(()=>getComputedStyle(document.activeElement).borderTopColor==='rgb(255, 171, 84)');
  console.log('Guide favorite visible orange remote focus passed',width);
  await page.screenshot({path:path.join(process.env.TEMP,`rooster-guide-favorites-${width}.png`)});
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset.liveAction),'favorite-programme');
  await page.locator('#live [data-live-action="close-programme"]').click();
  await page.locator('#live [data-live-action="programme"]'+selector).first().click();
  await page.getByRole('button',{name:'Remove from favorites',exact:true}).focus();await page.keyboard.press('Enter');
  await page.getByRole('button',{name:'Add to favorites',exact:true}).waitFor();
  console.log('Guide favorite add, persisted reopen, remove and remote focus passed',width);
  console.log('Guide favorite remote OK activation passed',width);
  await page.locator('#live [data-live-action="close-programme"]').click();
  await page.locator('#live [data-action="gotoCalendar"]').click();await page.getByRole('tab',{name:'Agenda',exact:true}).click();
  await page.locator('#calendar .calendar-live-card').filter({hasText:'Fixture programme 80:64'}).click({timeout:15000});
  await page.locator('#live .live-guide-channel'+selector).waitFor({timeout:15000});
  await page.waitForFunction(expected=>document.activeElement?.dataset.id===expected,selected);
  assert.equal((await ids())[0],id(80,60));assert.equal((await ids()).length,15);
  const before=reads;await page.locator('#live .live-guide-channel'+selector).click();
  await page.waitForFunction(()=>document.querySelector('#live video')?.currentTime>1,null,{timeout:20000});
  assert.equal(common.getSetup().data.recent,undefined,'Preview alone never creates Recently watched');
  assert.equal(await page.locator('#live-guide-header-channel').innerText(),'News|Local');
  await page.locator('#live .live-guide-channel'+selector).click();
  await page.locator('#player').waitFor({state:'visible'});
  await page.waitForFunction(()=>[...document.querySelectorAll('video')].some(v=>v.currentTime>1&&!v.paused),null,{timeout:20000});
  assert.ok(played.includes(selected));
  for(let i=0;i<50&&!common.getSetup().data.recent;i++)await page.waitForTimeout(20);
  assert.deepEqual(JSON.parse(common.getSetup().data.recent.v),['fixture|Guide80-64|News|Local#2']);
  await page.keyboard.press('Escape');await page.waitForTimeout(350);await page.keyboard.press('Escape');
  await page.locator('#live .live-guide-channel'+selector).waitFor({timeout:15000});
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset.id),selected);assert.equal(reads,before);
  assert.deepEqual(errors,[]);await page.waitForTimeout(600);
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset.id),selected,'Back focus survives route entry and EPG paints');
  await page.screenshot({path:path.join(process.env.TEMP,'rooster-smart-m3u-guide-'+width+'.png')});
  console.log('M3U saved Calendar late-channel lookup, exact direct HLS and focused Back without playlist reload passed',width);
  console.log('Android duplicate M3U identity survives hidden original, Calendar save and exact HLS return',width);
  const remoteKey='remote|Guide80-64|Remote Station',localKey='fixture|Guide80-64|News|Local#2';
  const favoriteKeys=[remoteKey,localKey,...Array.from({length:63},(_,i)=>`fixture|Guide1-${i}|Channel 1:${i}`)];
  common.seedSetup({favorites:{t:'str',v:JSON.stringify(favoriteKeys)},hidden_groups:{t:'s',v:['Category 2']}});
  const favorite=page.locator('#live [data-live-action="saved-group"][data-group="favorites"]');
  await favorite.focus();await page.keyboard.press('Enter');await ready();
  assert.equal((await ids()).length,30);assert.deepEqual((await ids()).slice(0,2),[remoteKey,localKey]);
  await page.locator('#live [data-live-action="programme"]').filter({hasText:'Remote programme'}).waitFor();
  const sourceRows=await page.locator('#live .live-guide-row').evaluateAll(nodes=>nodes.slice(0,2).map(node=>node.innerText));
  assert.match(sourceRows[0],/Remote programme/);assert.match(sourceRows[1],/Fixture programme 80:64/);
  await page.locator('#live [data-live-action="more-guide"]').click();await ready();assert.equal((await ids()).length,30);
  await page.locator('#live [data-live-action="more-guide"]').click();await ready();assert.equal((await ids()).length,5);
  const afterPages=reads;await page.locator('#live [data-live-action="previous-guide"]').click();await ready();
  await page.locator('#live [data-live-action="previous-guide"]').click();await ready();assert.equal(reads,afterPages,'Saved pages reuse the compact cache');
  const remote=page.locator('#live .live-guide-channel').filter({hasText:'Remote Station'});
  await remote.click();await page.waitForFunction(()=>document.querySelector('#live video')?.currentTime>1,null,{timeout:20000});
  await remote.click();await page.locator('#player:visible').waitFor();await page.waitForFunction(()=>document.getElementById('videoPlayer')?.currentTime>1,null,{timeout:20000});
  assert.equal(played.at(-1),'https://media.test/live/remote.m3u8');
  await page.keyboard.press('Escape');await page.waitForTimeout(350);await page.keyboard.press('Escape');
  await remote.waitFor();await page.waitForFunction(key=>document.activeElement?.dataset.id===key,remoteKey);
  await page.locator('#live [data-live-action="saved-group"][data-group="recent"]').click();await ready();
  assert.deepEqual((await ids()).slice(0,2),[remoteKey,localKey]);
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset.group),'recent','EPG paint retains the selected saved-list focus');
  assert.match(await page.evaluate(()=>getComputedStyle(document.activeElement).boxShadow),/255, 255, 255/);
  const ticks=await page.locator('#live .live-guide-times span').evaluateAll(nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return {left:r.left,right:r.right}}));
  assert.equal(ticks.length,4);
  for(let i=1;i<ticks.length;i++)assert.ok(ticks[i].left>=ticks[i-1].right,'Guide time labels must not overlap');
  await page.screenshot({path:path.join(process.env.TEMP,`rooster-saved-guide-${width}.png`)});
  assert.deepEqual(errors,[]);
  console.log('Cross-source Favorites paging, isolated programme data, exact HLS/Back and Recently watched order passed',width);
  common.seedSetup({favorites:{t:'str',v:JSON.stringify([remoteKey,localKey])},hidden_playlists:{t:'s',v:['remote']},hidden_channels:{t:'s',v:[localKey]}});
  await favorite.click();await page.getByText('No channels in this category',{exact:true}).waitFor();
  assert.equal(await page.locator('#live .live-guide-channel').count(),0,'Hidden playlists and channels stay out of Favorites');
  common.seedSetup({favorites:{t:'str',v:'[]'},recent:{t:'str',v:'[]'}});
  await page.locator('#live [data-live-action="saved-group"][data-group="recent"]').click();
  await page.getByText('No channels in this category',{exact:true}).waitFor();
  assert.equal(await page.locator('#live .live-guide-channel').count(),0,'Empty history does not retain the prior page');
  console.log('Saved Guide respects hidden sources/channels and empty history',width);
  common.seedSetup({hidden_playlists:{t:'s',v:[]},hidden_channels:{t:'s',v:[]}});
  await page.getByRole('button',{name:'Guide options',exact:true}).focus();await page.keyboard.press('Enter');
  await page.getByRole('dialog',{name:'Guide options',exact:true}).waitFor();await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset.liveAction),'guide-options');
  await page.locator('#live [data-live-action="search-guide"]').click();
  await page.getByRole('textbox',{name:'Channel name or group'}).fill('Remote Station');
  await page.getByRole('dialog',{name:'Search channels',exact:true}).getByRole('button',{name:'Search',exact:true}).click();
  await page.getByRole('button',{name:/Remote Station.*Other playlist/}).waitFor({timeout:20000});
  assert.equal(await page.locator('[data-live-action="search-channel"]').count(),1);
  await page.getByRole('button',{name:/Remote Station.*Other playlist/}).click();
  await page.waitForFunction(()=>document.activeElement?.classList.contains('live-guide-channel')&&document.activeElement.textContent.includes('Remote Station'),null,{timeout:20000});
  assert.equal(await page.locator('#live-source-select').inputValue(),'remote');
  await page.keyboard.press('Enter');await page.waitForFunction(()=>document.querySelector('#live video')?.currentTime>1,null,{timeout:20000});
  assert.equal(played.at(-1),'https://media.test/live/remote.m3u8');
  await page.locator('#live [data-live-action="stop-preview"]').click();
  await page.waitForTimeout(600);
  const header=await page.locator('#live-guide-header').boundingBox(),favoriteRect=await page.locator('#live [data-group="favorites"]').boundingBox(),row=await page.locator('#live .live-guide-row').first().boundingBox();
  assert.ok(Math.abs(header.x-220*width/1920)<3&&Math.abs(header.y-42*width/1920)<3,'Guide header follows Android reference placement');
  assert.ok(Math.abs(favoriteRect.y-row.y)<4,'Category and channel rows align under Search and Today');
  assert.equal(await page.evaluate(()=>document.activeElement?.classList.contains('live-guide-channel')),true,'Stopping preview returns remote focus to the channel');
  await page.screenshot({path:path.join(process.env.TEMP,`rooster-android-guide-${width}.png`)});
  await page.locator('#live [data-live-action="search-guide"]').click();
  await page.getByRole('textbox',{name:'Channel name or group'}).fill('Channel');
  await page.getByRole('dialog',{name:'Search channels',exact:true}).getByRole('button',{name:'Search',exact:true}).click();
  await page.getByText(/150 channels found/).waitFor({timeout:20000});
  assert.equal(await page.locator('[data-live-action="search-channel"]').count(),30);
  await page.getByRole('button',{name:'Next results',exact:true}).click();
  assert.equal(await page.locator('[data-live-action="search-channel"]').first().getAttribute('data-index'),'30');
  await page.keyboard.press('Escape');
  held=true;await page.locator('#live [data-live-action="search-guide"]').click();
  await page.getByRole('textbox',{name:'Channel name or group'}).fill('Remote Station');
  await page.getByRole('dialog',{name:'Search channels',exact:true}).getByRole('button',{name:'Search',exact:true}).click();
  for(let i=0;i<100&&!release;i++)await page.waitForTimeout(20);assert.ok(release);
  await page.keyboard.press('Escape');const cancelledSearch=reads;release();release=null;
  await page.waitForTimeout(300);assert.equal(reads,cancelledSearch);assert.equal(await page.getByRole('dialog',{name:'Search channels'}).count(),0);
  assert.deepEqual(errors,[]);
  console.log('Android Guide options, cross-playlist search, exact M3U reveal/preview, bounded results and cancellation passed',width);
  const openManager=async()=>{await page.getByRole('button',{name:'Guide options',exact:true}).click();await page.getByRole('button',{name:'Manage sources',exact:true}).click();await page.getByRole('dialog',{name:'Manage Live TV sources'}).waitFor();};
  common.seedSetup({hidden_groups:{t:'s',v:['fixture::Category 2','remote::Remote']},hidden_groups_p3:{t:'s',v:['keep-private']},unknown:{t:'str',v:'keep'}});
  await page.getByRole('button',{name:'Guide options',exact:true}).click();await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.getByText('No channels in this category',{exact:true}).waitFor();
  await openManager();const remoteCheck=page.locator('[data-live-category-name="Remote"]');assert.equal(await remoteCheck.isChecked(),false);
  await remoteCheck.check();common.setConflict(true);await page.getByRole('button',{name:'Save categories',exact:true}).click();
  await page.getByText('Guide choices changed on another device. Try again.',{exact:true}).first().waitFor();
  assert.equal(await remoteCheck.isChecked(),true,'Failed writes retain the draft for retry');
  assert.equal(await page.evaluate(()=>document.activeElement?.dataset.liveAction),'save-categories');
  common.setConflict(false);await page.getByRole('button',{name:'Save categories',exact:true}).click();await ready();
  assert.equal(common.getSetup().data.hidden_groups.t,'s');assert.deepEqual(common.getSetup().data.hidden_groups.v,['fixture::Category 2']);
  assert.deepEqual(common.getSetup().data.hidden_groups_p3,{t:'s',v:['keep-private']});assert.deepEqual(common.getSetup().data.unknown,{t:'str',v:'keep'});
  await openManager();assert.equal(await remoteCheck.isChecked(),true);await remoteCheck.uncheck();await page.getByRole('button',{name:'Save categories',exact:true}).click();
  await page.getByText('No channels in this category',{exact:true}).waitFor();
  await page.locator('[data-live-action="guide-source"][data-source="fixture"]').click();await ready();
  assert.equal(await category(2).count(),0);assert.equal(await category(3).count(),1,'Generic unscoped playlist projection does not hide another profile category');
  const beforeCollapse=reads;await page.locator('[data-live-action="guide-source"][data-source="fixture"]').click();
  assert.equal(await page.locator('[data-live-action="category"]:not([data-category="all"])').count(),0);
  await page.locator('[data-live-action="guide-source"][data-source="fixture"]').click();assert.equal(reads,beforeCollapse);
  common.seedSetup({hidden_groups:{t:'s',v:['fixture::Category 2']},locked_groups:{t:'s',v:['fixture::Category 3']}});
  await page.getByRole('button',{name:'Guide options',exact:true}).click();await page.getByRole('button',{name:'Refresh',exact:true}).click();await ready();
  assert.equal(await category(3).count(),0);await openManager();assert.equal(await page.locator('[data-live-category-name="Category 3"]').isDisabled(),true);
  await page.keyboard.press('Escape');
  common.seedSetup({hidden_groups:{t:'s',v:Array.from({length:79},(_,i)=>'fixture::Category '+(i+1))}});
  await page.getByRole('button',{name:'Guide options',exact:true}).click();await page.getByRole('button',{name:'Refresh',exact:true}).click();await ready();
  await page.locator('[data-live-action="category"][data-category="all"]').click();await ready();
  for(let i=0;i<5&&await page.locator('#live-source-select').inputValue()!=='remote';i++){await page.locator('[data-live-action="more-guide"]').click();await ready();}
  assert.equal(await page.locator('#live-source-select').inputValue(),'remote','All channels advances to the next playlist');
  await page.locator('[data-live-action="previous-guide"]').click();await ready();assert.equal(await page.locator('#live-source-select').inputValue(),'fixture');
  assert.equal((await ids())[0],id(80,60),'Backward source traversal restores the last category page');
  await page.waitForTimeout(400);await page.screenshot({path:path.join(process.env.TEMP,`rooster-guide-groups-${width}.png`)});
  assert.deepEqual(errors,[]);console.log('Profile-owned category writes, conflict retry, Android locks, expandable sources and cross-playlist All channels passed',width);
  mixed=true;await page.getByRole('button',{name:'Guide options',exact:true}).click();await page.getByRole('button',{name:'Refresh',exact:true}).click();await ready();
  await page.locator('[data-live-action="category"][data-category="all"]').click();await ready();
  for(let i=0;i<6&&await page.locator('#live-source-select').inputValue()!=='mixed';i++){await page.locator('[data-live-action="more-guide"]').click();await ready();}
  assert.equal(await page.locator('#live-source-select').inputValue(),'mixed');
  const mixedChannel=page.locator('#live .live-guide-channel').filter({hasText:'Mixed Station'});
  await mixedChannel.click();await page.waitForFunction(()=>document.querySelector('#live video')?.currentTime>1,null,{timeout:20000});
  assert.deepEqual(mixedTickets.at(-1),{source:'mixed',id:'900'});
  await mixedChannel.click();await page.locator('#player:visible').waitFor();await page.waitForFunction(()=>document.getElementById('videoPlayer')?.currentTime>1,null,{timeout:20000});
  await page.keyboard.press('Escape');await page.waitForTimeout(350);await page.keyboard.press('Escape');
  await mixedChannel.waitFor();await page.waitForFunction(()=>document.activeElement?.dataset.id==='900');
  await page.locator('[data-live-action="previous-guide"]').click();await ready();assert.equal(await page.locator('#live-source-select').inputValue(),'remote');
  assert.deepEqual(errors,[]);console.log('All channels crosses M3U/Xtream providers with exact ticket HLS and focused Back',width);




 };
 return {respond,run};
};
