import {LiveGuideSources} from './liveGuideSources.js';
import {visibilityForState} from '../../../core/profile/liveGuideVisibility.js';
import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {XtreamChannelPages,CHANNEL_PAGE_SIZE} from "./xtreamChannelPages.js";
import {M3uChannelPages,m3uCategories} from "./m3uChannelPages.js";
import {importM3u} from "../../../liveTvParsers.js";
import {readLocalCatalog,readBoundedCatalogText} from "../sports/localChannelDiscovery.js";

const source=(await readFile(new URL('./liveChannelLoading.js',import.meta.url),'utf8')).replace(/^import .*;\r?\n/gm,'').replace('export const LiveChannelLoading','const LiveChannelLoading');
const auth={sessionGeneration:1},profile={getActiveProfileId:()=>"1"};
const document={activeElement:{dataset:{liveAction:'play-channel',id:'80:64'}}};
const methods=Function('CHANNEL_PAGE_SIZE','visibilityForState','XtreamChannelPages','M3uChannelPages','m3uCategories','importM3u','AuthManager','ProfileManager','calendarScopeKey','readLocalCatalog','readBoundedCatalogText','document',source+'\nreturn LiveChannelLoading;')(
  CHANNEL_PAGE_SIZE,visibilityForState,XtreamChannelPages,M3uChannelPages,m3uCategories,importM3u,auth,profile,()=>"account_p1",readLocalCatalog,readBoundedCatalogText,document);
const state=()=>({profile:"1",session:1,sourceId:'fixture',sources:[{id:'fixture',type:'xtream',enabled:true}],hiddenGroups:new Set(),hiddenChannels:new Set(),
  liveCategories:[{id:'80',name:'Local'}],liveCategoryOrder:['80'],channelPage:{categoryId:'80',start:60,total:75,channels:Array.from({length:15},(_,i)=>({id:'80:'+(60+i)}))},
  channels:Array.from({length:15},(_,i)=>({id:'80:'+(60+i)})),category:'80',guideCategoryId:'80',tab:'guide',guide:new Map([['80:64',[{title:'Programme'}]]]),guideChannelCache:new Map(),guideLoaded:true,
  authToken:'secret-never-snapshot'});
const host=()=>({...methods,state:state(),loadToken:1,renderContent(){this.renders=(this.renders||0)+1},container:{querySelectorAll:()=>[]}});

test('source cleanup aborts favorite requests and removes the old source programme before another can load',()=>{
 const value=host();value.state.selectedProgramme={channel:{id:'old'},favoriteBusy:true};
 const controller=new AbortController();value.favoriteController=controller;
 const categoryController=new AbortController();value.categoryPreferencesController=categoryController;value.state.categorySaving=true;
 value.clearChannelPages();
 assert.equal(controller.signal.aborted,true);assert.equal(value.state.selectedProgramme,null);
 assert.equal(categoryController.signal.aborted,true);assert.equal(value.state.categorySaving,false);
 assert.equal(value.state.channelPage,null);
});

test('Guide owner checks include source generation, profile and auth session',()=>{
 const value=host(),owner=value.state;
 assert.equal(value.channelOwnerCurrent(owner,1),true);
 assert.equal(value.channelOwnerCurrent(owner,2),false);
 owner.profile='2';assert.equal(value.channelOwnerCurrent(owner,1),false);owner.profile='1';
 owner.session=0;assert.equal(value.channelOwnerCurrent(owner,1),false);owner.session=1;
 assert.equal(value.channelOwnerCurrent({...owner},1),false);
});

test('Guide return keeps one compact page and survives cleanup without retaining auth fields',()=>{
 const value=host();value.channelPages=value.createChannelPages(value.state.sources[0],value.state,1);
 value.channelPages.counts.set('80',75);
 const saved=value.captureRouteState();
 assert.equal(saved.data.channels.length,15);assert.equal(saved.data.authToken,undefined);assert.equal(saved.data.session,undefined);
 value.state.guide.clear();value.clearChannelPages();value.state=state();
 assert.equal(saved.data.guide.size,1);
 assert.equal(value.restoreChannelRoute({isBackNavigation:true,previousRoute:'player',restoredState:saved}),true);
 assert.equal(value.state.channelPage.start,60);assert.equal(value.channelPages.cache.size,1);
 assert.equal(value.channelPages.cache.values().next().value.page.channels.length,15);
 assert.equal(value.channelPages.counts.get('80'),75);assert.equal(value.renders,1);
});

test('Expired, foreign-account/session and unrelated-route snapshots cannot restore Guide state',()=>{
 const value=host();value.channelPages=value.createChannelPages(value.state.sources[0],value.state,1);
 const saved=value.captureRouteState(),context={isBackNavigation:true,previousRoute:'player',restoredState:saved};
 for(const altered of [{...saved,scope:'other_p1'},{...saved,session:0},{...saved,savedAt:Date.now()-121000},{...saved,savedAt:NaN},{...saved,savedAt:Date.now()+10000}]){
  assert.equal(value.restoreChannelRoute({...context,restoredState:altered}),false);
 }
 assert.equal(value.restoreChannelRoute({...context,isBackNavigation:false}),false);
 assert.equal(value.restoreChannelRoute({...context,previousRoute:'calendar'}),false);
 assert.equal(value.renders,undefined);
});

test('M3U player return retains the page and guide URL but no playlist text',()=>{
 const value=host();value.state.sources[0].type='m3u';value.state.guideUrl='https://guide.test/epg.xml';
 value.channelPages=value.createChannelPages(value.state.sources[0],value.state,1,'#EXTM3U\nprivate playlist text');
 const saved=value.captureRouteState();value.clearChannelPages();value.state=state();
 assert.equal(value.restoreChannelRoute({isBackNavigation:true,previousRoute:'player',restoredState:saved}),true);
 assert.equal(value.state.guideUrl,'https://guide.test/epg.xml');
 assert.equal(value.channelPages.text,null);
 assert.equal(value.channelPages.cache.size,1);
 assert.ok(!JSON.stringify(saved).includes('private playlist text'));
});

test('Fullscreen from the preview control restores a channel rather than an empty preview',()=>{
 const value=host();value.state.guideFocusedId='80:64';value.channelPages=value.createChannelPages(value.state.sources[0],value.state,1);
 const previous=document.activeElement;document.activeElement={dataset:{liveAction:'preview-fullscreen'}};
 try {const saved=value.captureRouteState();assert.deepEqual(saved.focus,{action:'play-channel',id:'80:64'});assert.equal(saved.data.guideFocusedId,'80:64');}
 finally {document.activeElement=previous;}
});

test('Account and guest M3U initialization use bounded raw reads and defer movie models',async()=>{
 const text='#EXTM3U x-tvg-url="https://guide.test/epg.xml"\n#EXTINF:-1 group-title="Local",News|TV\nhttps://media.test/live.m3u8\n#EXTINF:-1 group-title="Movies",Film\nhttps://media.test/movie.mp4\n';
 for(const guest of [null,{}]){
  const value=host();value.state.sources[0].type='m3u';value.state.guest=guest;value.state.movies=[];
  value.api=async(path,options)=>{assert.ok(path.includes('kind=m3u'));assert.equal(options.raw,true);assert.ok(options.signal instanceof AbortSignal);return new Response(guest?text:JSON.stringify({text}));};
  assert.equal(await value.initChannelPages(value.state.sources[0],1),true);
  assert.deepEqual(value.state.liveCategories,[{id:'Local',name:'Local'}]);assert.deepEqual(value.state.movies,[]);
  assert.equal(value.state.guideUrl,'https://guide.test/epg.xml');
  await value.loadM3uMovies();assert.equal(value.state.movies.length,1);assert.equal(value.state.movies[0].name,'Film');
  value.api=async()=>new Response('x',{headers:{'content-length':String(4*1024*1024+1)}});
  await assert.rejects(value.readM3uCatalog('fixture',new AbortController().signal),/too large/);
 }
});

test('All channels page boundaries hand off to the next playlist or the previous last page',async()=>{
 const current=state();Object.assign(current,{sources:[{id:'a'},{id:'b'}],sourceId:'a',guideAllSources:true,category:'all',guideCategoryId:'80'});
 const calls=[],context={...methods,...LiveGuideSources,state:current,categories:()=>[{id:'80'}],selectGuideSource:async(id,options)=>calls.push({id,options})};
 assert.equal(context.channelPageBoundary(1),true);await context.moveChannelPage(1);assert.deepEqual(calls[0],{id:'b',options:{all:true,last:false,direction:1}});
 current.sourceId='b';current.channelPage={...current.channelPage,start:0};assert.equal(context.channelPageBoundary(-1),true);await context.moveChannelPage(-1);
 assert.deepEqual(calls[1],{id:'a',options:{all:true,last:true,direction:-1}});
});

test('restoring a Calendar-origin player route consumes its old lookup target before later refreshes',()=>{
 const original=host();original.channelPages={counts:new Map()};const saved=original.captureRouteState();
 const restored=host();restored.state.calendarTarget='fixture|guide|old';restored.createChannelPages=()=>({cache:new Map()});
 assert.equal(restored.restoreChannelRoute({isBackNavigation:true,previousRoute:'player',restoredState:saved}),true);
 assert.equal(restored.state.calendarTarget,'');
});
