const {chromium}=require("playwright");
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
async function test(browser,dir,width) {
 const page=await browser.newPage({userAgent:"Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 Chrome/108.0.0.0 Safari/537.36", viewport:{width,height:width===1280?720:1080},serviceWorkers:"block",reducedMotion:"reduce"});
 page.setDefaultTimeout(5000);
 if(process.env.SPORTS_POLL_CHECK) await page.clock.install({time:new Date()});
 const root=process.env.SPORTS_PACKAGE_ROOT || process.env.STORE_EVENTS_ROOT || path.resolve(__dirname,"../dist");
 let holdCalendarSetup=false,releaseCalendarSetup,calendarSetupReleased=false;
 const errors=[],calls=[];let calendarSetup=null,calendarPuts=0,calendarConflict=false;let slowCalendar=false,slowCalendarSports=false,slowCalendarMovies=false,releaseCalendarMovies;
 const localCatalogCalls=[];let localActive=0,localPeak=0,holdLocal=false,releaseLocal;
 const sportsCatalogCalls=[];let holdSports=false,releaseSports;
 let failPreviewTicket=false;
 const sportsTickets=[];let playbackSetup={revision:1,data:{unrelated:{t:'str',v:'keep'},recent_p2:{t:'str',v:'["other-profile"]'}}},playbackPuts=0;
 const guideFixture=process.env.GUIDE_PAGES_CHECK?require(process.env.M3U_GUIDE_CHECK?'./m3u-guide-fixture.cjs':'./guide-pages-fixture.cjs')():null;
 const profile={profile_index:1,name:"Smoke",avatar_id:"avatar_rooster_love",color:"3185F5"};
 const account={id:"12345678-aaaa-4444-aaaa-111111111111",email:"fixture@example.test"};
 const jwt="eyJhbGciOiJIUzI1NiJ9."+Buffer.from(JSON.stringify({sub:account.id,role:"authenticated",email:account.email,exp:Math.floor(Date.now()/1000)+5000})).toString("base64url")+".fixture";
 await page.addInitScript(j=>{if(sessionStorage.getItem("reloading"))return;localStorage.setItem("access_token",j);localStorage.setItem("refresh_token","fixture");},jwt);
 if(process.env.CALENDAR_SPORTS_CHECK)await page.addInitScript(()=>localStorage.setItem("roostertv:sports:hideScores:1","true"));
 await page.routeWebSocket("**/*",ws=>ws.close());
 page.on("pageerror",e=>errors.push(e.message));
 await page.route("**/*",route=>{
  const u=new URL(route.request().url());
  if(u.origin!=="https://app.test"){
   const endpoint=u.pathname.split("/").pop();
   const headers={"access-control-allow-origin":"*","access-control-allow-headers":"*","access-control-allow-methods":"GET, POST, OPTIONS, PATCH, PUT, DELETE"};
   if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers});
   calls.push(endpoint);
   if(guideFixture){const handled=guideFixture.respond(route,u,headers);if(handled)return handled;}
   if((process.env.SPORTS_DISCOVERY_CHECK||process.env.LOCAL_DISCOVERY_CHECK)&&endpoint==='setup'){
     if(route.request().method()==='PUT'){
       const body=route.request().postDataJSON();assert.equal(body.baseRevision,playbackSetup.revision);
       assert.deepEqual(body.data.unrelated,{t:'str',v:'keep'});assert.deepEqual(body.data.recent_p2,{t:'str',v:'["other-profile"]'});
       playbackSetup={revision:playbackSetup.revision+1,data:body.data};playbackPuts++;
     }
     return route.fulfill({json:playbackSetup,headers});
   }
   if((process.env.SPORTS_DISCOVERY_CHECK||process.env.LOCAL_DISCOVERY_CHECK)&&endpoint==="stream-ticket"){
     if(failPreviewTicket)return route.fulfill({status:503,json:{error:"Fixture ticket failure"},headers});
     sportsTickets.push({source:u.searchParams.get("playlistId"),id:u.searchParams.get("id")});return route.fulfill({json:{ticket:"approved-fixture"},headers});
   }
   if((process.env.SPORTS_DISCOVERY_CHECK||process.env.LOCAL_DISCOVERY_CHECK)&&(endpoint==="hls"||/^clip\d+\.ts$/.test(endpoint))){
     const video=path.resolve(__dirname,"../../Roku/tools/fixtures/calendar-video");
     return route.fulfill({body:fs.readFileSync(path.join(video,endpoint==="hls"?"watch.m3u8":endpoint)),contentType:endpoint==="hls"?"application/vnd.apple.mpegurl":"video/mp2t",headers});
   }
   if(process.env.CALENDAR_SOURCES_CHECK){
    if(process.env.CALENDAR_PRIVACY_CHECK&&endpoint==="sync_pull_watch_progress")return route.fulfill({json:[{profile_id:1,content_id:"tt12345",content_type:"series",video_id:"tt12345:2:2",season:2,episode:2,position_ms:100,duration_ms:1000,updated_at:new Date().toISOString()}],headers});
    if(process.env.CALENDAR_MOVIES_CHECK&&u.hostname==="api.themoviedb.org"){
     const day=offset=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
     const json=u.pathname==="/3/find/tt12346"?{movie_results:[{id:43}]}:u.pathname==="/3/movie/43/release_dates"?{results:[{iso_3166_1:"US",release_dates:[{type:3,release_date:day(2)},{type:4,release_date:day(4)},{type:5,release_date:day(6)}]}]}:u.pathname==="/3/movie/43"?{id:43,imdb_id:"tt12346",title:"Movie Fixture",runtime:110,overview:"Fixture movie release dates"}:{};
     const fulfill=()=>route.fulfill({json,headers}).catch(()=>{});
     return slowCalendarMovies&&u.pathname.endsWith('/release_dates')?new Promise(resolve=>{releaseCalendarMovies=resolve}).then(fulfill):fulfill();
    }
    if(process.env.CALENDAR_SPORTS_CHECK&&u.pathname==="/api/sports/follows")return route.fulfill({json:{teams:[{l:"hockey/nhl",id:"19",n:"Blues",a:"STL",s:"Ice Hockey",k:"NHL"}]},headers});
    if(process.env.CALENDAR_SPORTS_CHECK&&u.hostname==="site.api.espn.com"&&u.pathname.endsWith("/teams/19/schedule")){
     const game=(id,date,state)=>({id,date:new Date(date).toISOString(),status:{type:{state}},competitions:[{broadcasts:[{names:["FOX"]}],competitors:[{homeAway:"away",team:{id:"19",displayName:"St Louis Blues",shortDisplayName:"Blues",color:"002f87"},score:"12"},{homeAway:"home",team:{id:"23",displayName:"Washington Capitals",shortDisplayName:"Capitals",color:"c8102e"},score:"34"}]}]});
     const fulfill=()=>route.fulfill({json:{events:[game("live-calendar",Date.now()-60000,"in"),game("future-calendar",Date.now()+60*86400000,"pre")],...(process.env.CALENDAR_LARGE_SCHEDULE_CHECK?{unusedStats:"x".repeat(3*1024*1024)}:{})},headers}).catch(()=>{});
     return slowCalendarSports?new Promise(resolve=>setTimeout(resolve,700)).then(fulfill):fulfill();
    }
    const follow={id:"tt12345",type:"series",name:"Calendar Fixture"};
    const airings=process.env.CALENDAR_UI_CHECK&&!process.env.CALENDAR_MOVIES_CHECK?Array.from({length:65},(_,i)=>({id:"air|fixture|"+i,type:"airing",name:"Saved programme "+i,ch:"fixture|id|channel",chName:"Fixture TV",start:Date.now()+3600000+i*60000,stop:Date.now()+7200000+i*60000})):[];
    const moreFollows=process.env.CALENDAR_UI_CHECK?Array.from({length:34},(_,i)=>({id:'fixture-follow-'+i,type:'series',name:'Followed show '+i})):[];
    const movieFollows=process.env.CALENDAR_MOVIES_CHECK?[{id:"tt12346",type:"movie",name:"Movie Fixture"}]:[];
    if(endpoint==="setup"){
     if(!calendarSetup)calendarSetup={revision:1,data:{unrelated:{t:"str",v:"keep"},calendar_follows:{t:"str",v:JSON.stringify([follow,...airings,...moreFollows,...movieFollows])}}};
     if(route.request().method()==="PUT"){
      calendarPuts++;if(calendarConflict)return route.fulfill({status:409,json:{error:"Conflict"},headers});
      const body=route.request().postDataJSON();assert.equal(body.baseRevision,calendarSetup.revision);assert.deepEqual(body.data.unrelated,{t:"str",v:"keep"});
      calendarSetup={revision:calendarSetup.revision+1,data:body.data};
     }
     if(holdCalendarSetup&&route.request().method()==="GET"){
      holdCalendarSetup=false;const snapshot=JSON.parse(JSON.stringify(calendarSetup));
      return new Promise(resolve=>{releaseCalendarSetup=resolve}).then(()=>route.fulfill({json:snapshot,headers})).then(()=>{calendarSetupReleased=true});
     }
     return route.fulfill({json:calendarSetup,headers});
    }
    if(u.hostname==="api.tvmaze.com"){
     if(process.env.CALENDAR_MOVIES_CHECK&&u.pathname==="/lookup/shows")assert.equal(u.searchParams.get('imdb'),follow.id,'Movie dates never use the episode API');
     const privacyEpisodes=[
      [2,1,"Earlier watched",-6],[2,2,"Current episode",-5],[2,3,"Next episode",-4],
      [2,4,"Later reveal",1],[3,1,"Season start",2],[3,2,"Season secret",3]
     ].map(([season,number,name,hours])=>({season,number,name,airstamp:new Date(Date.now()+hours*3600000).toISOString(),summary:"<p>Secret for "+name+"</p>",image:{medium:"https://art.test/still-"+season+"-"+number+".png"}}));
     const json=u.pathname==="/lookup/shows"?{id:42,name:follow.name,externals:{imdb:follow.id},image:{medium:"https://art.test/show.png"}}:
      u.pathname==="/shows/42/seasons"?[{id:10,premiereDate:"2026-10-01",episodeOrder:8}]:
      u.pathname.startsWith("/schedule")?[{season:1,number:1,name:"Today's release",airstamp:new Date().toISOString(),show:{id:99,name:"Airing Fixture",externals:{imdb:"tt67890"},network:{name:"Fixture Network"}}}]:
      u.pathname==="/seasons/10/episodes"?process.env.CALENDAR_PRIVACY_CHECK?privacyEpisodes:[{season:2,number:7,name:"Recent episode",airstamp:new Date(Date.now()-3600000).toISOString()},
        {season:2,number:8,name:"Upcoming episode",airstamp:new Date(Date.now()+3600000).toISOString()}]:null;
     assert.ok(json,"Only bounded episode metadata endpoints are used");
     if(slowCalendar&&u.pathname.startsWith('/schedule'))return new Promise(resolve=>setTimeout(resolve,700)).then(()=>route.fulfill({json,headers})).catch(()=>{});
     return route.fulfill({json,headers});
    }
   }
   if(endpoint==="sync_patch_profile"){
    const fields=route.request().postDataJSON();
    assert.equal(fields.p_profile_id,1);
    if(fields.p_name) profile.name=fields.p_name;
    if(fields.p_avatar_id_provided)profile.avatar_id=fields.p_avatar_id;
   }
   if(process.env.LOCAL_PANEL_CHECK && endpoint==="local-channels")return route.fulfill({json:{zip:"62232",area:"Caseyville, IL",stations:[{callsign:"KMOV",channel:"4",network:"CBS",location:"St. Louis, MO",distance:"about 17 miles away"},{callsign:"KSDK",channel:"5",network:"NBC",location:"St. Louis, MO"},...Array.from({length:33},(_,i)=>({callsign:"KZZ"+String(i),channel:String(i+10),network:"Independent",location:"Other city"}))]},headers});
   if(process.env.LOCAL_DISCOVERY_CHECK&&endpoint==="catalog") {
     if(u.searchParams.get("action")==="get_live_categories")return route.fulfill({json:Array.from({length:80},(_,i)=>({category_id:String(i+1),category_name:"Category "+i})),headers});
     const category=u.searchParams.get("category_id");localCatalogCalls.push(category);assert.ok(category,"Every stream read must select a category");
     localPeak=Math.max(localPeak,++localActive);
     const held=holdLocal;holdLocal=false;
     const ready=held?new Promise(resolve=>{releaseLocal=resolve}):Promise.resolve();
     const names=category==="80"?["KMOV HD","KMOV SD","KSDK HD"]:category==="79"?Array.from({length:151},(_,i)=>"Search feed "+i):Array.from({length:1000},(_,i)=>"Unrelated "+i);
     return ready.then(()=>route.fulfill({json:names.map((name,index)=>({stream_id:category+":"+index,name,category_id:category})),headers}).catch(()=>{})).finally(()=>localActive--);
   }
   if(process.env.LOCAL_PANEL_CHECK && endpoint==="catalog")return route.fulfill({json:u.searchParams.get("action")==="get_live_categories"?[{category_id:"1",category_name:"St Louis"}]:["KMOV HD","KMOV SD","KSDK HD",...Array.from({length:151},(_,i)=>"Search feed "+i)].map((name,index)=>({stream_id:String(index),name,category_id:"1"})),headers});
   if(endpoint==="catalog") {
     const many=Boolean(process.env.SPORTS_DISCOVERY_CHECK),category=u.searchParams.get("category_id");
     if(u.searchParams.get("action")==="get_live_categories")return route.fulfill({json:Array.from({length:many?80:1},(_,i)=>({category_id:String(i+1),category_name:"ESPN+ FOX Sports"})),headers});
     if(many){assert.ok(category,"Sports must select a category");sportsCatalogCalls.push(category);}
     const names=many&&category!=="80"?Array.from({length:1000},(_,i)=>"Other channel "+i):["ESPN", "ESPN+", "ESPN 2", "FOX News", "FOX Sports 1", "KTVI FOX HD", "NFL Network Replay"];
     const held=holdSports;holdSports=false;
     return (held?new Promise(resolve=>{releaseSports=resolve}):Promise.resolve()).then(()=>route.fulfill({json:names.map((name,index)=>({stream_id:String(index),name,category_id:category||"1"})),headers}).catch(()=>{}));
   }
   const json=({get_sync_owner:account.id,user:account,sync_pull_profiles:[profile],sync_pull_profile_locks:[{profile_index:1,pin_enabled:false}],playlists:{playlists:[{id:"fixture",type:"xtream",name:"FOX ESPN+ provider",enabled:true}]},get_avatar_catalog:["happy","love","nervous","hyped","laughing","dizzy","shocked","confused","angry","sad","sleepy","unimpressed"].map(key=>({id:"avatar_rooster_"+key,storage_path:"rooster_"+key+".png",display_name:key}))})[endpoint]||[];
   return route.fulfill({json,headers});
  }
  const p=path.resolve(root,"."+(u.pathname==="/"?"/index.html":u.pathname));
  if(process.env.CALENDAR_MOVIES_CHECK&&u.pathname==="/nuvio.env.js"&&fs.existsSync(p))return route.fulfill({contentType:"text/javascript",body:fs.readFileSync(p,"utf8")+'\nwindow.__NUVIO_ENV__=Object.assign({},window.__NUVIO_ENV__,{TMDB_API_KEY:"fixture"});'});
  if(p.startsWith(root+path.sep)&&fs.existsSync(p))return route.fulfill({path:p});
  return route.abort();
 });
 try {
 await page.goto("https://app.test/");
 await page.getByText("Smoke",{exact:true}).first().click({timeout:2400}).catch(()=>{});
 await Promise.race([
   page.getByText("Skip for now",{exact:true}).waitFor(),
   page.locator('[data-mode="ADVANCED"]:visible').waitFor(),
   page.locator('[data-action="gotoSports"]:visible').first().waitFor()
 ]);
 if(await page.locator('[data-mode="ADVANCED"]').isVisible()) {
   if(process.env.STORE_EVENTS_ROOT) assert.doesNotMatch(await page.locator('#experienceModeSelection').innerText(),/add-ons|plug-ins/i);
   await page.locator('[data-mode="ADVANCED"]').click();
   await page.locator('[data-layout="modern"]').click();
 }
 if(await page.getByText("Skip for now",{exact:true}).isVisible()) await page.getByText("Skip for now",{exact:true}).click();
 if(guideFixture){await guideFixture.run(page,errors,width);return;}
 if(process.env.CALENDAR_SOURCES_CHECK){
   if(process.env.CALENDAR_PRIVACY_CHECK)await page.evaluate(()=>localStorage.setItem('watchProgressItems',JSON.stringify([{profileId:'1',contentId:'tt12345',contentType:'series',videoId:'tt12345:2:2',season:2,episode:2,positionMs:100,durationMs:1000,updatedAt:Date.now()}])));
   await page.locator('[data-action="gotoCalendar"]:visible').first().click();
   await page.getByRole("tab",{name:"Agenda",exact:true}).click();
   if(process.env.CALENDAR_PRIVACY_CHECK){
     const item=(s,e)=>page.locator('#calendar [data-calendar-key="tt12345|tt12345:'+s+':'+e+'"]');
     const options=()=>page.locator('#calendar [data-live-calendar="calendar-options"]').click();
     const close=()=>page.getByRole('button',{name:'Close',exact:true}).click();
     await page.locator('#calendar [data-live-calendar="kind:shows"]').click();
     await item(2,4).waitFor({timeout:15000});
     await page.waitForFunction(()=>document.querySelector('#calendar .calendar-content')?.textContent.includes('Next episode'));
     assert.match(await item(2,2).innerText(),/Current episode/);assert.match(await item(3,1).innerText(),/Season start/);
     for(const [s,e] of [[2,4],[3,2]]){
       await item(s,e).focus();
       assert.doesNotMatch(await page.locator('#calendar').innerText(),/Later reveal|Season secret|Secret for Later|Secret for Season secret/);
       assert.equal(await page.locator('#calendar img[src*="still-'+s+'-'+e+'"]').count(),0);
     }
     await page.screenshot({path:path.join(process.env.TEMP,'rooster-calendar-spoilers-'+width+'.png')});
     for(const view of ['Week','Month']){
       await page.getByRole('tab',{name:view,exact:true}).click();
       assert.doesNotMatch(await page.locator('#calendar').innerText(),/Later reveal|Season secret/);
       assert.equal(await page.locator('#calendar img[src*="still-2-4"],#calendar img[src*="still-3-2"]').count(),0);
     }
     await page.getByRole('tab',{name:'Agenda',exact:true}).click();
     const metadataBefore=calls.filter(call=>call==='episodes').length;
     await options();await page.getByRole('button',{name:'Hide spoilers · On',exact:true}).click();
     await page.getByRole('button',{name:'Hide spoilers · Off',exact:true}).waitFor();
     assert.equal(calendarSetup.data.calendar_hide_spoilers.v,false);await close();
     await item(2,4).focus();assert.match(await item(2,4).innerText(),/Later reveal/);
     assert.match(await page.locator('.calendar-live-summary').innerText(),/Secret for Later reveal/);
     assert.ok(await page.locator('#calendar img[src*="still-2-4"]').count()>0);
     await page.getByRole('tab',{name:'Recently aired',exact:true}).click();
     assert.equal(await page.locator('#calendar .calendar-live-card').count(),3);
     await options();await page.getByRole('button',{name:'Unwatched only · Off',exact:true}).click();
     await page.getByRole('button',{name:'Unwatched only · On',exact:true}).waitFor();
     assert.equal(calendarSetup.data.calendar_hide_watched.v,true);await close();
     assert.equal(await page.locator('#calendar .calendar-live-card').count(),2);
     assert.equal(await item(2,1).count(),0);await item(2,2).waitFor();await item(2,3).waitFor();
     await page.getByRole('tab',{name:'Upcoming',exact:true}).click();await item(2,1).waitFor();
     await options();await page.getByRole('button',{name:'Hide spoilers · Off',exact:true}).click();
     await page.getByRole('button',{name:'Hide spoilers · On',exact:true}).waitFor();await close();
     assert.doesNotMatch(await page.locator('#calendar').innerText(),/Later reveal|Season secret/);
     assert.equal(calls.filter(call=>call==='episodes').length,metadataBefore,'Privacy changes reuse date caches');
     assert.equal(JSON.parse(calendarSetup.data.calendar_follows.v).filter(row=>row.type==='airing').length,65);
     assert.deepEqual(errors,[]);console.log('Android spoiler/next-episode rules, all views, unwatched recent filter, setup booleans and cache reuse passed',width);return;
   }
   if(process.env.CALENDAR_REMOVE_AIRING_CHECK){
     const first=page.locator('#calendar [data-calendar-key="air|fixture|0|air|fixture|0"]');
     await first.waitFor({timeout:15000});
     if(process.env.CALENDAR_REFRESH_RACE_CHECK){
       holdCalendarSetup=true;await page.getByRole('button',{name:'Refresh calendar',exact:true}).click();
       for(let i=0;i<100&&!releaseCalendarSetup;i++)await page.waitForTimeout(50);
       assert.ok(releaseCalendarSetup,'An old airing request is held');
     }
     await first.focus();
     await page.keyboard.down('Enter');await page.waitForTimeout(600);await page.keyboard.up('Enter');
     await page.getByRole('button',{name:'Remove from Calendar',exact:true}).waitFor();
     assert.equal(await page.getByRole('button',{name:'Ring bell',exact:true}).count(),0);
     const before=JSON.parse(calendarSetup.data.calendar_follows.v);
     await page.screenshot({path:path.join(process.env.TEMP,'rooster-calendar-remove-before-'+width+'.png')});
     calendarConflict=true;await page.keyboard.press('Enter');
     await page.getByRole('alert').waitFor();assert.deepEqual(JSON.parse(calendarSetup.data.calendar_follows.v),before);
     calendarConflict=false;await page.getByRole('button',{name:'Remove from Calendar',exact:true}).focus();await page.keyboard.press('Enter');
     await page.waitForFunction(()=>!document.querySelector('[data-calendar-pref="removeAiring"]'));
     assert.deepEqual(JSON.parse(calendarSetup.data.calendar_follows.v),before.filter(row=>row.id!=='air|fixture|0'));
     await page.keyboard.press('Escape');
     await page.waitForFunction(()=>!document.querySelector('#calendar [data-calendar-key="air|fixture|0|air|fixture|0"]'));
     assert.equal(await page.getByRole('dialog').count(),0);
     assert.ok(await page.locator('#calendar :focus').count(),'Focus returned to Calendar');
     if(process.env.CALENDAR_REFRESH_RACE_CHECK){
       releaseCalendarSetup();
       for(let i=0;i<100&&!calendarSetupReleased;i++)await page.waitForTimeout(50);
       assert.ok(calendarSetupReleased,'The stale response completed');
       await page.waitForTimeout(700);
       assert.equal(await first.count(),0,'A stale refresh must not restore the removed airing');
       console.log('Late setup response discarded after saved airing removal',width);
     }
     await page.screenshot({path:path.join(process.env.TEMP,'rooster-calendar-remove-after-'+width+'.png')});
     assert.deepEqual(errors,[]);console.log('Saved airing hold menu, conflict retry, exact removal and Calendar focus return passed',width);return;
   }
   if(process.env.CALENDAR_PREFS_CHECK){
     await page.locator('#calendar [data-calendar-key="tt12345|tt12345:2:8"]').waitFor({timeout:15000});
     await page.getByRole('tab',{name:'Following',exact:true}).click();
     await page.locator('#calendar [data-live-calendar="follow:tt12345"]').focus();
     await page.keyboard.down('Enter');await page.waitForTimeout(600);await page.keyboard.up('Enter');
     await page.getByRole('button',{name:'Remove bell',exact:true}).waitFor();
     await page.keyboard.press('Escape');await page.waitForTimeout(300);
     await page.evaluate(()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'ContextMenu',keyCode:457,bubbles:true})));
     await page.getByRole('dialog').waitFor();
     await page.getByRole('button',{name:'Remove bell',exact:true}).waitFor();
     await page.screenshot({path:path.join(process.env.TEMP,'rooster-calendar-preferences-'+width+'.png')});
     await page.keyboard.press('ArrowDown');
     assert.equal(await page.locator(':focus').getAttribute('data-calendar-pref'),'hide');
     await page.keyboard.press('Enter');
     await page.getByRole('button',{name:'Unhide · Calendar Fixture',exact:true}).waitFor();
     assert.equal(await page.locator('#calendar .calendar-live-follow[data-live-calendar="follow:tt12345"]').count(),0);
     assert.equal(JSON.parse(calendarSetup.data.calendar_follows.v).filter(row=>row.type==='airing').length,65);
     assert.deepEqual(JSON.parse(calendarSetup.data.calendar_hidden_shows.v),[{id:'tt12345',name:'Calendar Fixture'}]);
     await page.keyboard.press('Escape');
     assert.equal(await page.getByRole('dialog').count(),0);
     await page.locator('#calendar [data-live-calendar="calendar-options"]').click();
     await page.getByRole('button',{name:'Hidden shows and movies · 1',exact:true}).click();
     calendarConflict=true;await page.getByRole('button',{name:'Unhide · Calendar Fixture',exact:true}).click();
     await page.getByRole('alert').waitFor();assert.equal(JSON.parse(calendarSetup.data.calendar_hidden_shows.v).length,1);
     calendarConflict=false;await page.getByRole('button',{name:'Unhide · Calendar Fixture',exact:true}).click();
     await page.getByText('No hidden shows or movies.',{exact:true}).waitFor();
     await page.waitForTimeout(300);await page.keyboard.press('Escape');
     await page.waitForFunction(()=>!document.querySelector('#calendar [role="dialog"]'));
     await page.locator('#calendar [data-live-calendar="follow:tt12345"]').waitFor();
     await page.locator('#calendar [data-live-calendar="follow:tt12345"]').focus();
     await page.locator('#calendar [data-live-calendar="calendar-options"]').click();
     await page.getByRole('button',{name:'Remove bell',exact:true}).click();
     await page.getByRole('button',{name:'Ring bell',exact:true}).waitFor();
     calendarSetup.data.calendar_hidden_shows={t:'str',v:JSON.stringify([...Array.from({length:25},(_,i)=>({id:'hidden-'+i,name:'Hidden show '+i})),{id:'tt12345',name:'Calendar Fixture'}])};
     await page.getByRole('button',{name:'Ring bell',exact:true}).click();
     await page.getByRole('button',{name:'Remove bell',exact:true}).waitFor();
     assert.equal(JSON.parse(calendarSetup.data.calendar_hidden_shows.v).length,25,'Ringing the bell unhides exactly its target');
     await page.getByRole('button',{name:'Hidden shows and movies · 25',exact:true}).click();
     assert.equal(await page.locator('[data-calendar-pref^="unhide:"]').count(),20,'Hidden list is bounded');
     await page.getByRole('button',{name:'More hidden items',exact:true}).click();
     assert.equal(await page.locator('[data-calendar-pref^="unhide:"]').count(),5);
     await page.locator('[data-calendar-pref="unhide:24"]').focus();
     await page.screenshot({path:path.join(process.env.TEMP,'rooster-calendar-hidden-'+width+'.png')});
     await page.getByRole('button',{name:'Close',exact:true}).click();
     for(let i=0;i<3&&await page.locator('#calendar [data-live-calendar="follow:tt12345"]').count()===0;i++)await page.getByRole('button',{name:'More entries',exact:true}).click();
     await page.locator('#calendar [data-live-calendar="follow:tt12345"]').focus();await page.keyboard.press('Enter');
     await page.locator('#detail:visible').waitFor();await page.waitForTimeout(350);await page.keyboard.press('Escape');
     await page.locator('#calendar:visible').waitFor();
     await page.waitForFunction(()=>document.activeElement?.dataset.liveCalendar==='follow:tt12345');
     const rows=await page.locator('.calendar-live-follow').evaluateAll(nodes=>nodes.map(node=>{
       const rect=node.getBoundingClientRect();return {height:rect.height,top:rect.top,bottom:rect.bottom,
         labels:[...node.querySelectorAll('strong,small')].map(child=>({top:child.getBoundingClientRect().top,bottom:child.getBoundingClientRect().bottom}))};
     }));
     assert.ok(rows.every(row=>row.height>0&&row.labels.every(label=>label.top>=row.top-1&&label.bottom<=row.bottom+1)),'Following labels stay within their actual card bounds '+JSON.stringify(rows));
     assert.equal(JSON.parse(calendarSetup.data.calendar_follows.v).filter(row=>row.id==='tt12345').length,1);
     assert.ok(calendarPuts>=5);assert.deepEqual(errors,[]);
     console.log('Calendar follow/hide/unhide, remote menu, saved airings, revision conflict retry and focus return passed',width);return;
   }
   if(process.env.CALENDAR_MOVIES_CHECK){
     await page.locator('#calendar [data-live-calendar="kind:movies"]').click();
     const theater=page.locator('#calendar [data-calendar-key="tt12346|mv|tt12346|theater"]');
     await theater.waitFor({timeout:15000});
     assert.equal(await page.locator('#calendar .calendar-live-card').count(),2);
     assert.match(await page.locator('#calendar .calendar-content').innerText(),/In theaters.*At home/s);
     assert.doesNotMatch(await page.locator('#calendar .calendar-content').innerText(),/On disc/);
     await theater.focus();await page.keyboard.press('Enter');
     await page.locator('#detail:visible').waitFor();
     await page.keyboard.press('Escape');
     await theater.waitFor();await page.waitForFunction(()=>document.activeElement?.dataset.calendarKey==='tt12346|mv|tt12346|theater');
     assert.equal(calls.filter(call=>call==='release_dates').length,1,'Movie dates survive detail navigation');
     await page.screenshot({path:path.join(process.env.TEMP,`rooster-calendar-movies-${width}.png`)});
     await page.getByRole('tab',{name:'Following',exact:true}).click();assert.equal(await page.locator('#calendar .calendar-live-follow').count(),1);
     await page.getByRole('tab',{name:'Airing today',exact:true}).click();await page.locator('#calendar [data-live-calendar="kind:all"]').click();await page.getByText('Airing Fixture',{exact:true}).first().waitFor();
     const beforeMovies=calls.filter(call=>call==='release_dates').length,beforeEpisodes=calls.filter(call=>call==='episodes').length;
     await page.getByRole('button',{name:'Refresh calendar',exact:true}).click();await page.waitForTimeout(1700);
     assert.equal(calls.filter(call=>call==='release_dates').length,beforeMovies,'Airing Today refresh does not fetch movie follows');
     assert.equal(calls.filter(call=>call==='episodes').length,beforeEpisodes,'Airing Today refresh does not fetch series follows');
     await page.getByRole('tab',{name:'Upcoming',exact:true}).click();
     slowCalendarMovies=true;const before=calls.filter(call=>call==='release_dates').length;
     await page.getByRole('button',{name:'Refresh calendar',exact:true}).click();
     for(let i=0;i<40&&calls.filter(call=>call==='release_dates').length===before;i++)await page.waitForTimeout(100);
     assert.equal(calls.filter(call=>call==='release_dates').length,before+1);
     const beforeDetails=calls.filter(call=>call==='43').length;
     await page.locator('[data-action="gotoHome"]:visible').first().click();releaseCalendarMovies();await page.waitForTimeout(900);
     assert.equal(calls.filter(call=>call==='43').length,beforeDetails,'Leaving Calendar cancels remaining movie metadata');
     assert.deepEqual(errors,[]);console.log('Calendar movie theaters/home dates, movie filter/follows, exact detail Back, cache reuse, independent Airing refresh and cancellation passed');return;
   }
   if(process.env.CALENDAR_SPORTS_CHECK){
     await page.locator('#calendar [data-live-calendar="kind:sports"]').click();
     await page.locator('#calendar .calendar-live-game').first().waitFor({timeout:15000});
     assert.equal(await page.locator('#calendar .calendar-live-game').count(),2);
     assert.equal(await page.locator('#calendar .calendar-live-game-side b').count(),0,'Calendar respects hidden Sports scores');
     await page.screenshot({path:path.join(process.env.TEMP,`rooster-calendar-games-${width}.png`)});
     await page.getByRole('button',{name:'All',exact:true}).click();
     await page.getByRole('button',{name:'More entries',exact:true}).click();await page.getByRole('button',{name:'More entries',exact:true}).click();
     const game=page.locator('#calendar [data-calendar-key="game|hockey/nhl|future-calendar|game|hockey/nhl|future-calendar"]');
     await game.focus();await page.keyboard.press('Enter');
     await page.locator('#sports-game-dialog').waitFor({timeout:15000});
     assert.match(await page.locator('#sports-game-dialog').innerText(),/Blues.*Capitals/s);
     await page.keyboard.press('Escape');
     await page.locator('#calendar .calendar-live-pages').filter({hasText:'3 / 3'}).waitFor();
     await page.waitForFunction(()=>document.activeElement?.dataset.calendarKey==='game|hockey/nhl|future-calendar|game|hockey/nhl|future-calendar');
     assert.equal(calls.filter(call=>call==='schedule').length,2,'Navigation reuses team schedule metadata');
     await page.getByRole('tab',{name:'Following',exact:true}).click();await page.locator('#calendar [data-live-calendar="kind:sports"]').click();
     assert.equal(await page.locator('#calendar .calendar-live-follow').count(),1);
     assert.match(await page.locator('#calendar .calendar-live-follow').innerText(),/Blues/);
     slowCalendarSports=true;const before=calls.filter(call=>call==='schedule').length;
     await page.getByRole('button',{name:'Refresh calendar',exact:true}).click();
     for(let i=0;i<30&&calls.filter(call=>call==='schedule').length===before;i++)await page.waitForTimeout(100);
     assert.equal(calls.filter(call=>call==='schedule').length,before+1);
     await page.locator('[data-action="gotoHome"]:visible').first().click();await page.waitForTimeout(1000);
     assert.equal(calls.filter(call=>call==='schedule').length,before+1,'Calendar exit cancels the second team request');
     assert.deepEqual(errors,[]);console.log('Calendar team feeds, score privacy, game details, page/card Back restoration, metadata caching and cancellation passed');return;
   }
   if(process.env.CALENDAR_UI_CHECK){
     await page.locator('#calendar [data-calendar-key="tt12345|tt12345:2:8"]').waitFor({timeout:20000});
     await page.waitForFunction(()=>document.querySelector('.calendar-live-pages')?.textContent.includes('1 / 3'));
     assert.equal(await page.locator('#calendar .calendar-live-card').count(),30);
     const bounds=await page.locator('#calendar .calendar-live-picture').first().boundingBox(),scale=1920/width;
     if(Math.abs(bounds.y*scale-569)>=8)console.log('Calendar layout metrics',await page.evaluate(()=>({width:innerWidth,height:innerHeight,rootHeight:getComputedStyle(document.documentElement).getPropertyValue('--app-screen-height'),nodes:['.calendar-main','.calendar-live-hero','.calendar-live-header','.calendar-content','.calendar-agenda'].map(selector=>{const node=document.querySelector('#calendar '+selector),css=getComputedStyle(node),rect=node.getBoundingClientRect();return {selector,y:rect.y,h:rect.height,cssHeight:css.height,flex:css.flex,padding:css.padding,transform:css.transform}})})));
     assert.ok(Math.abs(bounds.x*scale-352)<6&&Math.abs(bounds.y*scale-569)<8&&Math.abs(bounds.width*scale-416)<3,'First Calendar card tracks the Android reference anchor: '+JSON.stringify({width,bounds,scale}));
     const first=page.locator('#calendar .calendar-live-card').first();await first.focus();await page.keyboard.press('ArrowRight');
     assert.equal(await page.evaluate(()=>document.activeElement===document.querySelectorAll('#calendar .calendar-live-card')[1]),true,'Right remains in the release row');
     await page.screenshot({path:path.join(process.env.TEMP,'rooster-calendar-parity-agenda.png')});
     await page.getByRole('button',{name:'More entries',exact:true}).click();await page.getByRole('button',{name:'More entries',exact:true}).click();
     assert.equal(await page.locator('#calendar .calendar-live-card').count(),7);
     assert.match(await page.locator('#calendar .calendar-live-card').last().innerText(),/Saved programme 64/);
     const lastCard=page.locator('#calendar .calendar-live-card').last(),returnKey=await lastCard.getAttribute('data-calendar-key');
     await lastCard.click();await page.locator('#live:visible').waitFor();await page.waitForTimeout(500);await page.keyboard.press('Escape');
     await page.locator('#calendar:visible').waitFor();
     await page.waitForFunction(key=>document.activeElement?.dataset.calendarKey===key,returnKey);
     assert.ok((await page.locator('.calendar-live-pages').innerText()).includes('3 / 3'),'Back from Guide restores the final Calendar page and exact card');
     await page.getByRole('tab',{name:'Recently aired',exact:true}).click();assert.equal(await page.locator('#calendar .calendar-live-card').count(),1);
     await page.getByRole('tab',{name:'Following',exact:true}).click();assert.equal(await page.locator('#calendar .calendar-live-follow').count(),30);
     await page.getByRole('tab',{name:'Week',exact:true}).click();await page.getByRole('button',{name:'More entries',exact:true}).click();
     assert.equal(await page.locator('#calendar .calendar-live-follow').count(),5,'Following pagination remains usable while Week is selected');
     await page.getByRole('tab',{name:'Agenda',exact:true}).click();
     await page.getByRole('tab',{name:'Upcoming',exact:true}).click();
     await page.getByRole('button',{name:'On my TV',exact:true}).click();assert.equal(await page.locator('#calendar .calendar-live-card').count(),30);
     await page.getByRole('button',{name:'Shows',exact:true}).click();assert.equal(await page.locator('#calendar .calendar-live-card').count(),2);
     await page.getByRole('button',{name:'Movies',exact:true}).click();assert.equal(await page.locator('#calendar .calendar-live-card').count(),30);
     await page.getByRole('button',{name:'More entries',exact:true}).click();await page.getByRole('button',{name:'More entries',exact:true}).click();
     assert.equal(await page.locator('#calendar .calendar-live-card').count(),5,'All 65 saved guide airings appear under Movies without extra metadata');
     assert.equal(calls.filter(call=>call==='release_dates').length,0,'Guide airings need no TMDB request');
     await page.getByRole('button',{name:'All',exact:true}).click();
     await page.getByRole('tab',{name:'Week',exact:true}).click();assert.equal(await page.locator('.calendar-live-column').count(),7);
     assert.ok(await page.locator('#calendar .calendar-live-card').count()<=28);
     const weekTitle=await page.locator('.calendar-live-week-nav strong').innerText();
     await page.getByRole('button',{name:'Next week',exact:true}).click();assert.notEqual(await page.locator('.calendar-live-week-nav strong').innerText(),weekTitle);
     await page.getByRole('button',{name:'This week',exact:true}).click();assert.equal(await page.locator('.calendar-live-week-nav strong').innerText(),weekTitle);
     await page.getByRole('tab',{name:'Month',exact:true}).click();assert.equal(await page.locator('.calendar-cell').count(),42);
     assert.equal(await page.locator('.calendar-day-list .calendar-episode-row').count(),6);
     await page.getByRole('tab',{name:'Agenda',exact:true}).click();
     await page.getByRole('tab',{name:'Airing today',exact:true}).click();await page.getByText('Airing Fixture',{exact:true}).first().waitFor();
     assert.equal(await page.locator('#calendar .calendar-live-card').count(),1);
     assert.equal(calls.filter(call=>call==='schedule'||call==='web').length,3,'Country TV, country streaming and global streaming load separately');
     await page.screenshot({path:path.join(process.env.TEMP,'rooster-calendar-parity-airing.png')});
     slowCalendar=true;const beforeCancel=calls.filter(call=>call==='schedule'||call==='web').length;
     await page.getByRole('button',{name:'Refresh calendar',exact:true}).click();
     for(let i=0;i<30&&calls.filter(call=>call==='schedule'||call==='web').length===beforeCancel;i++)await page.waitForTimeout(100);
     assert.ok(calls.filter(call=>call==='schedule'||call==='web').length>beforeCancel,'Airing Today refresh request started');
     await page.locator('[data-action="gotoHome"]:visible').first().click();await page.waitForTimeout(900);
     assert.ok(calls.filter(call=>call==='schedule'||call==='web').length-beforeCancel<=1,'Leaving Calendar cancels the remaining Airing Today queue');
     assert.deepEqual(errors,[]);console.log('Calendar hero/tabs, 67-entry paging, remote row navigation, Following, kind filters, locale week navigation, bounded Month panel and independent Airing Today passed');return;
   }
   await page.locator('#calendar [data-calendar-key="tt12345|tt12345:2:8"]').waitFor({timeout:20000});
   assert.equal(await page.locator('#calendar [data-action="openCalendarEpisode"]').count(),2);
   assert.equal(await page.locator('#calendar .calendar-attribution a').first().getAttribute('href'),'https://www.tvmaze.com');
   assert.equal(calls.filter(call=>call==='shows').length,1);
   assert.equal(calls.filter(call=>call==='seasons').length,1);
   assert.equal(calls.filter(call=>call==='episodes').length,1);
   await page.screenshot({path:path.join(process.env.TEMP,'rooster-calendar-sources.png')});
   await page.locator('[data-action="gotoHome"]:visible').first().click();
   await page.locator('[data-action="gotoCalendar"]:visible').first().click();
   await page.getByRole("tab",{name:"Agenda",exact:true}).click();
   await page.locator('#calendar [data-calendar-key="tt12345|tt12345:2:8"]').waitFor();
   assert.equal(calls.filter(call=>call==='episodes').length,1,'Dates survive navigation without refetching');
   assert.deepEqual(errors,[]);console.log('Calendar bells resolve real episode metadata, render recent/upcoming dates, credit TVmaze and reuse the profile cache');return;
 }
 if(process.env.LOCAL_PANEL_CHECK) {
   await page.locator('[data-action="gotoLocal"]:visible').first().click();
   await page.locator(".local-station-row").first().waitFor();
   assert.equal(await page.locator(".local-station-row").count(),30);
   assert.match(await page.locator(".local-station-row").first().innerText(),/CBS.*KMOV/s);
   assert.match(await page.locator(".local-station-row").first().innerText(),/2 feeds/);
   assert.match(await page.locator(".local-station-row").first().innerText(),/17 miles/);
   if(process.env.LOCAL_DISCOVERY_CHECK){assert.equal(localCatalogCalls.length,80);assert.equal(localPeak,1);}
   const first=page.locator(".local-station-row").first();await first.focus();
   assert.equal(await first.evaluate(el=>getComputedStyle(el).borderTopColor),"rgb(255, 171, 84)");
   const rect=await first.boundingBox();
   if(width===1920) { assert.ok(Math.abs(rect.x-180)<=2); assert.ok(Math.abs(rect.width-1668)<=4); assert.ok(Math.abs(rect.y-333)<=8); }
   await page.screenshot({path:path.join(process.env.TEMP,`rooster-local-panel-rows-${width}.png`)});
   await page.keyboard.press("Enter");
   await page.getByRole("textbox",{name:"Search all my channels"}).waitFor();
   assert.equal(await page.locator(".local-station-row").count(),2);
   if(process.env.LOCAL_DISCOVERY_CHECK){
     const before=localCatalogCalls.length;
     await page.locator('.local-station-row').first().click();
     await page.waitForFunction(()=>[...document.querySelectorAll('video')].some(video=>video.currentTime>1&&!video.paused),null,{timeout:20000});
     assert.deepEqual(sportsTickets.at(-1),{source:"fixture",id:"80:0"});
     for(let i=0;i<100&&!playbackPuts;i++)await page.waitForTimeout(25);
     assert.equal(playbackPuts,1);assert.deepEqual(JSON.parse(playbackSetup.data.recent.v),['fixture||KMOV HD']);
     assert.equal(playbackSetup.data.last_channel.v,'fixture||KMOV HD');
     console.log('Local playing event saved profile-owned channel history once',width);
     await page.keyboard.press("Escape");await page.waitForTimeout(350);await page.keyboard.press("Escape");
     await page.getByRole("textbox",{name:"Search all my channels"}).waitFor({timeout:15000});
     assert.equal(await page.locator('.local-station-row').count(),2);
     assert.equal(await page.evaluate(()=>document.activeElement.dataset.channel),"80:0");
     assert.equal(localCatalogCalls.length,before,"Local playback Back restores the picker without rescanning");
     console.log("Local HLS playback used the exact source/channel and Back restored the focused picker without rescanning");
   }
   if(process.env.LOCAL_DISCOVERY_CHECK){
     holdLocal=true;await page.getByRole("textbox",{name:"Search all my channels"}).fill("stale query");
     await page.waitForFunction(()=>document.querySelector('[role="status"]')?.textContent.includes("Searching"));
     while(!releaseLocal)await page.waitForTimeout(25);
   }
   await page.getByRole("textbox",{name:"Search all my channels"}).fill("Search feed");
   if(process.env.LOCAL_DISCOVERY_CHECK){
     const before=localCatalogCalls.length;releaseLocal();await page.waitForTimeout(100);
     assert.equal(localCatalogCalls.length,before,"The superseded scan must not request its next category");
   }
   await page.waitForFunction(()=>document.querySelectorAll(".local-station-row").length===30);
   assert.equal(await page.evaluate(()=>document.activeElement.id),"local-feed-search");
   assert.equal(await page.locator(".local-station-row").count(),30);
   await page.getByRole("button",{name:"More channels",exact:true}).click();
   assert.equal(await page.locator(".local-station-row").count(),30);
   await page.waitForTimeout(300); // A distinct Back, outside the app's repeat guard.
   await page.keyboard.press("Escape");
   await page.waitForFunction(()=>document.activeElement?.dataset.localStation?.startsWith("KMOV|"));
   assert.equal(await page.locator(".local-station-row").count(),30);
   assert.ok((await page.evaluate(()=>document.activeElement.dataset.localStation)).startsWith("KMOV|"));
   await page.getByRole("button",{name:"More channels",exact:true}).click();
   assert.equal(await page.locator(".local-station-row").count(),5);
   await page.locator(".local-station-row").last().click();
   assert.equal(await page.locator(".local-station-row").count(),0);
   await page.getByRole("textbox",{name:"Search all my channels"}).fill("KSDK");
   await page.waitForFunction(()=>document.querySelectorAll(".local-station-row").length===1);
   assert.equal(await page.locator(".local-station-row").count(),1);
   if(process.env.LOCAL_DISCOVERY_CHECK){
     const before=localCatalogCalls.length;await page.getByRole("textbox",{name:"Search all my channels"}).fill("");
     await page.waitForTimeout(300);assert.equal(await page.evaluate(()=>document.activeElement.id),"local-feed-search");
     assert.equal(localCatalogCalls.length,before,"Clearing search reuses the station matches");
   }
   // Distinct Back presses must be outside the app's 250 ms repeat guard.
   await page.waitForTimeout(300);
   await page.keyboard.press("Escape");
   assert.equal(await page.locator(".local-station-row").count(),5);
   const requests=calls.filter(call=>call==="local-channels").length;
   await page.getByRole("button",{name:"Edit ZIP",exact:true}).click();
   await page.getByRole("textbox",{name:"ZIP code",exact:true}).fill("12");
   await page.getByRole("button",{name:"Save ZIP",exact:true}).click();
   await page.getByText("Enter a five-digit ZIP.",{exact:true}).waitFor();
   assert.equal(calls.filter(call=>call==="local-channels").length,requests);
   if(process.env.LOCAL_DISCOVERY_CHECK){
     const before=localCatalogCalls.length;
     await page.locator('[data-sports-action="local-retry"]:visible').click();
     while(localCatalogCalls.length<before+80)await page.waitForTimeout(25);
     await page.locator('.local-station-row').first().waitFor();await page.waitForTimeout(300);
     assert.equal(localCatalogCalls.length,before+80,"Refresh scans each category once");
   }
   assert.deepEqual(errors,[]);
   if(process.env.LOCAL_DISCOVERY_CHECK)assert.ok(localCatalogCalls.every(Boolean));
   await page.screenshot({path:path.join(process.env.TEMP,"rooster-local-panel.png")});
   console.log("Local station ranking, vertical rows, orange focus, bounded feed/search paging, Back focus and ZIP validation passed");return;
 }
 if(process.env.MY_SPORTS_CHECK){await require('./my-sports-fixture.cjs')(page,width);assert.deepEqual(errors,[]);return;}
 await page.route("**/api/sports/follows?**",r=>r.fulfill({json:{teams:[{id:"1",l:"football/nfl",n:"Team One",a:"ONE",k:"NFL"}]}}));
 const definitions=JSON.parse(fs.readFileSync(path.resolve(__dirname,"../js/ui/screens/sports/sportsLeagues.json"),"utf8"));
 const feeds=definitions.filter(l=>l.regions.includes("US") && l.espnPath);
 let pending=0,peak=0,slow=false,liveNfl=false,pollScore="7",failNfl=false;
 const requests=[];
 await page.route("**/scoreboard?**",async route=>{
   const url=new URL(route.request().url()),id=url.pathname.split("/sports/")[1].replace("/scoreboard","");
   const all=url.searchParams.get("limit")==="1000";
   if(all){requests.push({id,date:url.searchParams.get("dates")});peak=Math.max(peak,++pending);}
   await new Promise(resolve=>setTimeout(resolve,slow?500:10));
   const count=id==="basketball/nba"?65:1;
   const events=Array.from({length:count},(_,i)=>({id:String(i),date:new Date(Date.now()+i*60000+3600000).toISOString(),status:{type:{state:id.startsWith("soccer/")||(id==="football/nfl"&&liveNfl)?"in":"pre"}},competitions:[{broadcasts:[{names:[i===0?"ESPN+":i===2?"FS1":"FOX"]}],competitors:[{homeAway:"home",score:"3",records:[{type:"total",summary:"8-2"}],team:{id:"1",displayName:"Home "+i}},{homeAway:"away",score:id==="football/nfl"?pollScore:"1",records:[{type:"total",summary:"4-6"}],team:{id:"2",displayName:"Away "+i}}]}]}));
   if(all)pending--;
   await route.fulfill({status:id==="football/nfl"&&failNfl?503:200,json:{events}}).catch(()=>{});
 });
 await page.locator('[data-action="gotoSports"]:visible').first().click();
 await page.locator('[data-sports-action="all-events"]').click();
 await page.locator("#sports-event-results [data-game]").first().waitFor({timeout:15000});
 await page.waitForFunction(()=>document.querySelector("#sports-event-progress")?.textContent==="");
 assert.equal(requests.length,feeds.length);
 assert.equal(peak,2);
 assert.equal(await page.locator("#sports-event-results [data-game]").count(),30);
 await page.getByRole("button",{name:/Showing 46 leagues/}).waitFor();
 const navIcons = await page.locator("#sports .home-nav-icon-wrap").evaluateAll(nodes=>nodes.map(node=>({width:node.getBoundingClientRect().width,height:node.getBoundingClientRect().height})));
 assert.ok(navIcons.length>0 && navIcons.every(icon=>icon.width<=44.1 && icon.height<=44.1),"Broadcast pages must inherit the Android sidebar icon sizing tokens");
 assert.ok(await page.locator("#sports-event-results").innerText().then(t=>t.includes(String(65+feeds.length-1)+" games")));
 await page.screenshot({path:path.join(process.env.TEMP,"rooster-events-aggregate.png")});
 await page.locator('[data-sports-action="event-sport"][data-value="Football"]').click();
 const footballRow=page.locator("#sports-event-results [data-game]").first();
 assert.deepEqual(await footballRow.locator(".sports-match-copy strong").allTextContents(),["Home 0","Away 0"]);
 assert.equal(await footballRow.locator(".sports-match-at").innerText(),"v");
 assert.deepEqual(await footballRow.locator(".sports-match-score").allTextContents(),["3","1"]);
 assert.deepEqual(await footballRow.locator(".sports-match-copy small").allTextContents(),["8-2","4-6"]);
 await footballRow.click();
 assert.equal(await page.locator("#sports-game-dialog h2").innerText(),"Home 0 v Away 0");
 assert.deepEqual(await page.locator("#sports-game-dialog .sports-game-team-copy strong").allTextContents(),["Home 0","Away 0"]);
 assert.deepEqual(await page.locator("#sports-game-dialog .sports-game-score").allTextContents(),["3","1"]);
 assert.ok((await page.locator("#sports-game-dialog .sports-game-team-copy small").first().innerText()).startsWith("Home"));
 await page.locator('[data-sports-action="close-game"]').click();
 await page.locator('[data-sports-action="event-sport"][data-value="Basketball"]').click();
 await page.locator('[data-sports-action="event-league"][data-value="basketball/nba"]').click();
 assert.deepEqual(await page.locator("#sports-event-results [data-game]").first().locator(".sports-match-copy strong").allTextContents(),["Away 0","Home 0"]);
 assert.equal(await page.locator("#sports-event-results .sports-match-at").first().innerText(),"@");
 for(const [index,expected] of [[0,["ESPN+"]],[1,["KTVI FOX HD"]],[2,["FOX Sports 1"]]]) {
   if(process.env.SPORTS_DISCOVERY_CHECK&&index===1){
     holdSports=true;
     if(process.env.SPORTS_HOLD_CHECK){
       await page.locator('#sports-event-results [data-game]').nth(index).focus();
       await page.keyboard.down('Enter');await page.waitForTimeout(600);await page.keyboard.up('Enter');
     }else await page.locator("#sports-event-results [data-game]").nth(index).click();
     while(!releaseSports)await page.waitForTimeout(25);
     await page.locator('#sports-game-dialog [data-sports-action="close-game"]').click();
     const before=sportsCatalogCalls.length;releaseSports();await page.waitForTimeout(100);
     assert.equal(sportsCatalogCalls.length,before,"Closing a matchup cancels its remaining category queue");
     if(process.env.SPORTS_HOLD_CHECK){assert.equal(await page.locator('.sports-preview-host').count(),0);assert.equal(sportsTickets.length,0);console.log('Cancelled held-OK channel search without playback',width);}
   }
   await page.locator("#sports-event-results [data-game]").nth(index).click();
   await page.locator("#sports-game-dialog:visible").waitFor();
   await page.waitForFunction(()=>!document.querySelector('#sports-game-dialog [role="status"]'));
   assert.deepEqual(await page.locator('#sports-game-dialog [data-sports-action="play"] span:last-child').allTextContents(),expected);
   if(process.env.SPORTS_DISCOVERY_CHECK&&index===1){
     const requestCount=sportsCatalogCalls.length;
     if(process.env.SPORTS_PREVIEW_CHECK){
       await page.locator('#sports-game-dialog [data-sports-action="preview"]').first().click();
       await page.waitForFunction(()=>document.querySelector('.sports-preview-host video')?.currentTime>1&&!document.querySelector('.sports-preview-host video')?.paused,null,{timeout:20000});
       assert.equal(playbackPuts,0,'Window preview never writes Recent/last channel');
       assert.deepEqual(sportsTickets.at(-1),{source:'fixture',id:'5'});
       assert.equal(await page.locator('[data-sports-action="preview-retry"]').isVisible(),false);
       await page.locator('[data-sports-action="preview-stop"]').click();
       assert.equal(await page.locator('.sports-preview-host').count(),0);
       assert.equal(playbackPuts,0);
       assert.equal(await page.evaluate(()=>document.activeElement.dataset.game),await page.locator('#sports-event-results [data-game]').nth(index).getAttribute('data-game'));
       await page.locator('#sports-event-results [data-game]').nth(index).click();
       failPreviewTicket=true;
       await page.locator('#sports-game-dialog [data-sports-action="preview"]').first().click();
       await page.locator('[data-sports-action="preview-retry"]:visible').waitFor();
       assert.equal(await page.locator('[data-sports-action="preview-fullscreen"]').isDisabled(),true);
       failPreviewTicket=false;
       await page.locator('[data-sports-action="preview-retry"]').click();
       await page.waitForFunction(()=>document.querySelector('.sports-preview-host video')?.currentTime>1&&!document.querySelector('.sports-preview-host video')?.paused,null,{timeout:20000});
       assert.equal(playbackPuts,0);
       const previewTickets=sportsTickets.length;
       await page.locator('[data-sports-action="hide"]').click();
       await page.waitForFunction(()=>document.querySelector('.sports-preview-host video')?.currentTime>1&&!document.querySelector('.sports-preview-host video')?.paused);
       await page.screenshot({path:path.join(process.env.TEMP,'rooster-sports-window-'+width+'.png')});
       await page.locator('[data-sports-action="preview-fullscreen"]').click();
       assert.equal(sportsTickets.length,previewTickets,'Fullscreen reuses the resolved ticket');
       console.log('Sports window HLS, zero preview history, Stop focus, failed-ticket retry and exact fullscreen handoff passed',width);
     }else{
     await page.locator('#sports-game-dialog [data-sports-action="play"]').first().click();
     }
     await page.waitForFunction(()=>[...document.querySelectorAll('video')].some(video=>video.currentTime>1&&!video.paused),null,{timeout:20000});
     assert.deepEqual(sportsTickets.at(-1),{source:"fixture",id:"5"});
     for(let i=0;i<100&&!playbackPuts;i++)await page.waitForTimeout(25);
     assert.equal(playbackPuts,1);assert.deepEqual(JSON.parse(playbackSetup.data.recent.v),['fixture||KTVI FOX HD']);
     assert.equal(playbackSetup.data.last_channel.v,'fixture||KTVI FOX HD');
     console.log('Sports playing event saved channel history instead of matchup title once',width);
     await page.keyboard.press("Escape");
     // Android's first Back hides visible player controls; the next exits.
     await page.waitForTimeout(350);await page.keyboard.press("Escape");
     await page.locator('#sports-game-dialog:visible').waitFor({timeout:15000});
     assert.deepEqual(await page.locator('#sports-game-dialog [data-sports-action="play"] span:last-child').allTextContents(),expected);
     assert.equal(await page.evaluate(()=>document.activeElement.dataset.channel),"5");
     assert.equal(sportsCatalogCalls.length,requestCount,"Playback Back reuses the bounded route snapshot");
     console.log("Sports HLS playback used the exact source/channel and Back restored the focused matchup without rescanning");
     await page.waitForTimeout(600); // Let the previous sidebar's exit layer finish.
     await page.screenshot({path:path.join(process.env.TEMP,'rooster-sports-discovery-playback-back.png')});
   }
   await page.locator('#sports-game-dialog [data-sports-action="close-game"]').click();
   await page.locator("#sports-game-dialog").waitFor({state:"detached"});
 }
 console.log("Game details matched ESPN+, local FOX and the FS1 alias, excluding other networks and misleading source/group names");
 if(process.env.SPORTS_DISCOVERY_CHECK)console.log("Sports discovered late-category feeds, rejected unfiltered lineup reads and cancelled the closed game's queue");
 await page.getByRole("button",{name:"Next games",exact:true}).click();
 await page.getByRole("button",{name:"Next games",exact:true}).click();
 assert.equal(await page.locator("#sports-event-results [data-game]").count(),5);
 await page.locator("#sports-event-results [data-game]").first().click();
 await page.locator("#sports-game-dialog:visible").waitFor();
 await page.keyboard.press("Escape");
 await page.locator("#sports-game-dialog").waitFor({state:"detached"});
 assert.equal(await page.evaluate(()=>document.activeElement.dataset.sportsAction),"game");
 console.log("Combined regional schedule, two feed workers, sport/league filtering, 30-row paging and matchup Back passed");
 const countBefore=requests.length;
 await page.locator('[data-sports-action="event-edit"]').click();
 assert.ok(await page.locator(".sports-event-editor-list button").count()<=30);
 await page.screenshot({path:path.join(process.env.TEMP,"rooster-events-editor.png")});
 await page.locator('[data-sports-action="event-edit-sport"][data-value="Basketball"]').click();
 await page.locator('[data-sports-action="event-edit-toggle"][data-value="basketball/nba"]').click();
 assert.equal(await page.locator('[data-sports-action="event-edit-toggle"][data-value="basketball/nba"]').getAttribute("aria-pressed"),"false");
 await page.locator('[data-sports-action="event-edit-done"]').click();
 await page.waitForFunction(()=>document.querySelector("#sports-event-progress")?.textContent==="");
 await page.getByRole("button",{name:/Showing 45 leagues/}).waitFor();
 assert.equal(requests.length,countBefore,"Changing filters and hiding a cached league must not redownload feeds");
 assert.ok(await page.evaluate(()=>JSON.parse(localStorage.getItem("roostertv:sports:leagues:1")).hiddenLeagues.includes("basketball/nba")));
 await page.locator('[data-sports-action="event-day"][data-value="1"]').click();
 await page.waitForFunction(()=>document.querySelector("#sports-event-progress")?.textContent==="");
 const tomorrow=requests.slice(countBefore);
 assert.equal(tomorrow.length,feeds.length-1);
 assert.ok(tomorrow.every(r=>r.id!=="basketball/nba"));
 console.log("League edits persist per profile, cached days reuse data, hidden leagues are not downloaded");
 await page.locator('[data-sports-action="event-sport"][data-value="Baseball"]').click();
 await page.locator('[data-sports-action="event-edit"]').click();
 await page.locator('[data-events="region"]').selectOption("UK");
 await page.keyboard.press("Escape");
 await page.waitForFunction(()=>document.querySelector("#sports-event-progress")?.textContent==="");
 assert.equal(await page.locator('[data-sports-action="event-sport"][data-value="all"]').getAttribute("aria-pressed"),"true");
 console.log("Back from a region edit resets filters that could hide the new region schedule");
 if(process.env.SPORTS_POLL_CHECK) {
   await page.locator('[data-sports-action="event-edit"]').click();
   await page.locator('[data-sports-action="event-edit-sport"][data-value="Basketball"]').click();
   await page.locator('[data-events="region"]').selectOption("US");
   await page.locator('[data-sports-action="event-edit-off"]').click();
   await page.locator('[data-sports-action="event-edit-done"]').click();
   await page.locator('[data-sports-action="event-day"][data-value="0"]').click();
   liveNfl=true;await page.locator('[data-sports-action="refresh"]').click();
   await page.waitForFunction(()=>document.querySelector("#sports-event-progress")?.textContent==="");
   const row=page.locator("#sports-event-results [data-game]").first();
   await row.focus();const id=await row.getAttribute("data-game");
   let before=requests.length;pollScore="9";
   await page.clock.fastForward(31000);
   await page.waitForFunction(()=>document.querySelector(".sports-match-score")?.textContent==="9");
   assert.equal(requests.length,before+1);assert.equal(requests.at(-1).id,"football/nfl");
   assert.equal(await page.evaluate(()=>document.activeElement.dataset.game),id);
   failNfl=true;before=requests.length;await page.clock.fastForward(31000);
   await page.getByText("Some scores could not update. Retrying automatically.").waitFor();
   assert.equal(requests.length,before+1);assert.equal(await page.locator(".sports-match-score").first().innerText(),"9");
   await page.locator('[data-sports-action="event-edit"]').click();before=requests.length;
   await page.clock.fastForward(60000);assert.equal(requests.length,before,"Editor pauses polling");
   failNfl=false;pollScore="11";await page.keyboard.press("Escape");await page.clock.fastForward(11000);
   await page.waitForFunction(()=>document.querySelector(".sports-match-score")?.textContent==="11");
   await page.evaluate(()=>{Object.defineProperty(document,"hidden",{configurable:true,get:()=>true});document.dispatchEvent(new Event("visibilitychange"));});
   before=requests.length;pollScore="13";await page.clock.fastForward(33000);assert.equal(requests.length,before,"Hidden app pauses polling");
   await page.evaluate(()=>{Object.defineProperty(document,"hidden",{configurable:true,get:()=>false});document.dispatchEvent(new Event("visibilitychange"));});
   await page.clock.fastForward(11000);await page.waitForFunction(()=>document.querySelector(".sports-match-score")?.textContent==="13");
   await page.locator("#sports-event-results [data-game]").first().click();before=requests.length;
   await page.clock.fastForward(33000);assert.equal(requests.length,before,"Game dialog pauses schedule downloads");
   await page.locator('[data-sports-action="close-game"]').click();pollScore="15";await page.clock.fastForward(11000);
   await page.waitForFunction(()=>document.querySelector(".sports-match-score")?.textContent==="15");
   await page.locator('[data-sports-action="my"]').click();before=requests.length;
   await page.clock.fastForward(300000);assert.equal(requests.length,before,"Leaving All Events stops polling");
   assert.deepEqual(errors,[]);
   console.log("Foreground scores refresh only due feeds, retain failed data and focus, and pause in editor/details/hidden app/My Sports");
   return;
 }
 const cancelStart=requests.length;slow=true;
 await page.locator('[data-sports-action="event-day"][data-value="2"]').click();
 await page.locator('[data-sports-action="my"]').click();
 await page.waitForTimeout(700);
 assert.ok(requests.length-cancelStart<=2);
 assert.equal(await page.locator("#sports-event-results").count(),0);
 assert.deepEqual(errors,[]);
 console.log("Leaving All Events cancels its feed queue without repainting My Sports");
 await page.screenshot({path:path.join(process.env.TEMP,"rooster-events-browser.png")});
 }catch(error){
   await page.screenshot({path:path.join(process.env.TEMP,"rooster-events-failure.png")});
   console.error((await page.locator("body").innerText()).slice(0,3000));
   console.error("Page errors:",errors);
   throw error;
 }finally {await page.close();}
}
(async()=>{const browser=await chromium.launch({headless:true,channel:"msedge"});try{if(process.env.GUIDE_TEST_WIDTH){await test(browser,"WebOS",Number(process.env.GUIDE_TEST_WIDTH));return;}await test(browser,"WebOS",1920);if(process.env.MY_SPORTS_CHECK||process.env.LOCAL_PANEL_CHECK||process.env.CALENDAR_UI_CHECK||process.env.SPORTS_DISCOVERY_CHECK||process.env.GUIDE_PAGES_CHECK)await test(browser,"WebOS",1280);}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
