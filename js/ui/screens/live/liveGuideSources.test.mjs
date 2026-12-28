import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveGuideSources} from './liveGuideSources.js';
const sources=[{id:'a',name:'First'},{id:'off',enabled:false},{id:'hidden'},{id:'vod',importLive:false},{id:'b',name:'Second'}];
function screen(){const value={...LiveGuideSources,state:{sources,hiddenPlaylists:new Set(['hidden']),sourceId:'a',channels:[]},loadToken:1};value.channelOwnerCurrent=(state,generation)=>value.state===state&&value.loadToken===generation;return value;}
test('source rails exclude hidden/disabled/VOD-only sources and render only selected categories',()=>{
 const value=screen();assert.deepEqual(value.visibleGuideSources().map(source=>source.id),['a','b']);assert.equal(value.nextGuideSource(1).id,'b');
 const html=value.renderGuideSources([{id:'1',name:'News'}],String);assert.equal((html.match(/data-live-action="category"/g)||[]).length,1);assert.equal((html.match(/aria-expanded="true"/g)||[]).length,1);
 value.state.sourceGroupCollapsed=true;assert.equal(value.renderGuideSources([{id:'1',name:'News'}],String).includes('data-category="1"'),false);
});
test('All channels skips empty playlists serially and retains only the active page',async()=>{
 const value=screen(),calls=[];value.loadSource=async options=>{calls.push(value.state.sourceId);assert.equal(options.skipFirstPage,true);value.loadToken++;value.state.channels=[];};
 value.categories=()=>value.state.sourceId==='a'?[]:[{id:'last'}];value.loadChannelPage=async()=>{value.state.channels=value.state.sourceId==='b'?[{id:'b1'}]:[]};
 await value.selectGuideSource('a',{all:true});assert.deepEqual(calls,['a','b']);assert.equal(value.state.sourceId,'b');assert.deepEqual(value.state.channels,[{id:'b1'}]);
});
test('a newer source load prevents stale All channels traversal',async()=>{
 const value=screen();let release,calls=0;value.loadSource=()=>{value.loadToken++;return new Promise(resolve=>release=resolve)};value.categories=()=>[];value.loadChannelPage=()=>{calls++};
 const pending=value.selectGuideSource('a',{all:true});value.loadToken++;release();await pending;assert.equal(calls,0);
});
