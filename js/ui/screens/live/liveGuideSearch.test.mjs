import {createGuideVisibility} from '../../../core/profile/liveGuideVisibility.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {discoverLocalChannels,readLocalCatalog} from '../sports/localChannelDiscovery.js';
import {importM3u} from '../../../liveTvParsers.js';
import {liveChannelIdentity} from '../../../core/calendar/liveChannelIdentity.js';
const source=(await readFile(new URL('./liveGuideSearch.js',import.meta.url),'utf8')).replace(/^import .*;\r?\n/gm,'').replace('export const LiveGuideSearch','const LiveGuideSearch');
const preferences=()=>({hidden_groups:[],locked_groups:[],hidden_channels:[],hidden_playlists:[]});
function screen(prefs=preferences(),timeout=false){
 const methods=Function('createGuideVisibility','discoverLocalChannels','readLocalCatalog','importM3u','LiveGuidePreferences','liveChannelIdentity','setTimeout',source+'\nreturn LiveGuideSearch;')(
  createGuideVisibility,discoverLocalChannels,readLocalCatalog,importM3u,{load:async()=>prefs},liveChannelIdentity,timeout?(fn)=>setTimeout(fn,5):setTimeout);
 const state={sources:[{id:'a',type:'xtream'}],hiddenGroups:new Set(),guideSearch:{query:'',channels:[],loading:false,page:0}};
 const context={...methods,state,loadToken:1,renders:0,channelOwnerCurrent:(value,generation)=>context.state===value&&context.loadToken===generation,
  renderGuideSearch(){this.renders++},api:async path=>new Response(JSON.stringify(path.includes('get_live_categories')?[{category_id:'1',category_name:'News'}]:[
   {stream_id:1,epg_channel_id:'id',name:'News'}, {stream_id:2,epg_channel_id:'private',name:'Private news'}]))};
 return context;
}
test('Guide search applies profile-owned hidden channels, source and locked group preferences',async()=>{
 const context=screen({...preferences(),hidden_channels:['a|private|Private news']});
 await context.searchGuideChannels('news');assert.deepEqual(context.state.guideSearch.channels.map(c=>c.id),['1']);
 const locked=screen({...preferences(),locked_groups:['News']});await locked.searchGuideChannels('news');assert.equal(locked.state.guideSearch.channels.length,0);
 const hidden=screen({...preferences(),hidden_playlists:['a']});let calls=0;hidden.api=()=>{calls++;throw Error('Must not load')};await hidden.searchGuideChannels('news');assert.equal(calls,0);
});
test('closing search aborts pending work and rejects a late provider response',async()=>{
 const context=screen();let release,calls=0;context.api=async()=>{calls++;return new Promise(resolve=>release=resolve)};
 const pending=context.searchGuideChannels('news');await new Promise(resolve=>setTimeout(resolve,0));context.closeGuideSearch();await pending;
 release(new Response('[{"category_id":"1"}]'));await Promise.resolve();assert.equal(calls,1);assert.equal(context.renders,1);assert.equal(context.state.guideSearch,null);
});
test('search timeouts finish with a retryable partial-result message even if fetch ignores abort',async()=>{
 const context=screen(preferences(),true);context.api=()=>new Promise(()=>{});await context.searchGuideChannels('news');
 assert.equal(context.state.guideSearch.loading,false);assert.match(context.state.guideSearch.status,/could not load/);
});
test('a newer source selection prevents a delayed search result from changing the Guide page',async()=>{
 const context=screen();let release,pages=0;context.state.guideSearch.channels=[{sourceId:'a',sourceType:'xtream',groupId:'1',id:'64'}];
 context.cancelSavedGuide=()=>{};context.stopGuidePreview=()=>{};context.loadSource=async()=>{context.loadToken++};
 context.channelPages={read:()=>new Promise(resolve=>release=resolve)};context.loadChannelPage=()=>{pages++};
 const pending=context.revealGuideSearchChannel(0);await new Promise(resolve=>setTimeout(resolve,0));context.loadToken++;
 release({locatedId:'64',categoryId:'1',start:60});await pending;assert.equal(pages,0);
});
