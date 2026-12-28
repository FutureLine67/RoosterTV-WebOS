import test from 'node:test';
import assert from 'node:assert/strict';
import {createGuideVisibility,visibilityForState} from './liveGuideVisibility.js';
test('Android double-colon group keys isolate sources and include shared locks',()=>{
 const visible=createGuideVisibility({hidden_groups:['a::News'],locked_groups:['b::Adult']});
 assert.equal(visible.groupHidden('a',{group:'News',groupId:'1'}),true);
 assert.equal(visible.groupHidden('b',{group:'News',groupId:'1'}),false);
 assert.equal(visible.groupHidden('b',{group:'Adult',groupId:'2'}),true);
 assert.equal(visible.groupHidden('a',{group:'Adult',groupId:'2'}),false);
});
test('canonical M3U duplicates are exact; unnumbered Xtream duplicates remain conservatively hidden',()=>{
 const visible=createGuideVisibility({hidden_channels:['a|ID|News#2'],hidden_playlists:['off']});
 assert.equal(visible.channelHidden('a',{id:'1',epgId:'ID',name:'News',canonicalTail:'ID|News'}),false);
 assert.equal(visible.channelHidden('a',{id:'2',epgId:'ID',name:'News',canonicalTail:'ID|News#2'}),true);
 assert.equal(visible.channelHidden('a',{id:'3',epgId:'ID',name:'News'}),true);
 assert.equal(visible.channelHidden('off',{id:'1',name:'Any'}),true);
});
test('visibility caching changes with preference snapshots without retaining old state globally',()=>{
 const state={hiddenGroups:new Set(['a::News']),hiddenChannels:new Set()};
 const first=visibilityForState(state);assert.equal(visibilityForState(state),first);
 state.hiddenGroups=new Set();const next=visibilityForState(state);assert.notEqual(next,first);assert.equal(next.groupHidden('a',{group:'News'}),false);
});
