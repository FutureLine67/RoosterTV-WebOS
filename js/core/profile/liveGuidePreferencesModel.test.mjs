import test from 'node:test';
import assert from 'node:assert/strict';
import {guidePreferenceSlot,readGuidePreferences,changeGuidePreferences} from './liveGuidePreferencesModel.js';
const list=rows=>({t:'str',v:JSON.stringify(rows)});

test('matched profiles share favorites while their recent and last channels stay private',()=>{
 const data={profile_match_groups:{t:'s',v:['2,3']},favorites:list(['first']),favorites_p2:list(['shared']),recent_p2:list(['other']),recent_p3:list(['mine'])};
 assert.deepEqual(readGuidePreferences(data,3).favorites,['shared']);assert.deepEqual(readGuidePreferences(data,3).recent,['mine']);
 const next=changeGuidePreferences(data,3,{type:'favorite',key:'source|ID|News#2',value:true}).data;
 assert.deepEqual(JSON.parse(next.favorites_p2.v),['shared','source|ID|News#2']);assert.equal(next.favorites,data.favorites);assert.equal(next.recent_p2,data.recent_p2);
 assert.equal(data.favorites_p2.v,'["shared"]');
});

test('saved lists read matched hidden choices and shared parental locks without another profile fallback',()=>{
 const data={profile_match_groups:{t:'s',v:['2,3']},hidden_groups:{t:'s',v:['first-profile']},hidden_groups_p2:{t:'s',v:['matched']},hidden_channels_p2:{t:'s',v:['channel']},hidden_playlists_p2:{t:'s',v:['source']},locked_groups:{t:'s',v:['locked']}};
 const prefs=readGuidePreferences(data,3);assert.deepEqual(prefs.hidden_groups,['matched']);assert.deepEqual(prefs.hidden_channels,['channel']);assert.deepEqual(prefs.hidden_playlists,['source']);assert.deepEqual(prefs.locked_groups,['locked']);
 assert.deepEqual(readGuidePreferences(data,4).hidden_groups,[]);
});

test('explicit sharing slots override matched groups; individual overrides all including profile one',()=>{
 const data={profile_match_groups:{t:'s',v:['1,2']}};
 const rules={version:1,all:['live/favorites','live/recent'],individual:['live/favorites@2']};
 assert.equal(guidePreferenceSlot(data,'favorites',1,rules),'favorites_all');
 assert.equal(guidePreferenceSlot(data,'favorites',2,rules),'favorites_p2');
 assert.equal(guidePreferenceSlot(data,'recent',2,rules),'recent_p2');
 assert.equal(guidePreferenceSlot(data,'favorites',1,{version:1,individual:['live/favorites@1']}),'favorites_p1');
});

test('favorite edits preserve placement identities, other slots and unknown setup data',()=>{
 const key='source|ID|Name\ncopy:custom',data={favorites:list([key,'keep']),unknown:{nested:true}};
 const next=changeGuidePreferences(data,1,{type:'favorite',key,value:false});
 assert.deepEqual(next.state.favorites,['keep']);assert.equal(next.data.unknown,data.unknown);
 assert.throws(()=>changeGuidePreferences({favorites:{v:'invalid'}},1,{type:'favorite',key,value:true}));
});

test('history uses original identity, caps recents at thirty and omits adult channels',()=>{
 const data={recent_p2:list(Array.from({length:35},(_,i)=>'channel'+i)),last_channel_p2:{t:'str',v:'last'}};
 const next=changeGuidePreferences(data,2,{type:'watched',key:'source|ID|Name\ncopy:custom'});
 assert.equal(next.state.recent.length,30);assert.equal(next.state.recent[0],'source|ID|Name');assert.equal(next.state.previous_channel,'last');
 const adult=changeGuidePreferences(next.data,2,{type:'watched',key:'adult',addToRecent:false});
 assert.deepEqual(adult.state.recent,next.state.recent);assert.equal(adult.state.last_channel,'adult');
});

test('category edits use the matched profile string-set slot and preserve other source choices',()=>{
 const data={profile_match_groups:{t:'s',v:['2,3']},hidden_groups_p2:{t:'s',v:['News','b::Sports','a::Keep']},hidden_groups:{t:'s',v:['first']},locked_groups:{t:'s',v:['a::Locked']},unknown:{v:'keep'}};
 const next=changeGuidePreferences(data,3,{type:'groups',sourceId:'a',sources:['a','b'],groups:[{id:'1',name:'News',hidden:false},{id:'2',name:'Movies',hidden:true}]});
 assert.deepEqual(new Set(next.data.hidden_groups_p2.v),new Set(['b::News','b::Sports','a::Keep','a::Movies']));
 assert.equal(next.data.hidden_groups_p2.t,'s');assert.equal(next.data.hidden_groups,data.hidden_groups);assert.equal(next.data.locked_groups,data.locked_groups);assert.equal(next.data.unknown,data.unknown);
 assert.deepEqual(data.hidden_groups_p2.v,['News','b::Sports','a::Keep']);
});
test('single-source category edits retain Android unqualified keys and explicit sharing ownership',()=>{
 const result=changeGuidePreferences({},1,{type:'groups',sourceId:'a',sources:['a'],groups:[{id:'1',name:'News',hidden:true}]},{version:1,all:['live/hidden_groups']});
 assert.deepEqual(result.data.hidden_groups_all,{t:'s',v:['News']});
 assert.throws(()=>changeGuidePreferences({},1,{type:'groups',sourceId:'a',sources:['a'],groups:[{name:'News',hidden:'yes'}]}),/Invalid/);
});
