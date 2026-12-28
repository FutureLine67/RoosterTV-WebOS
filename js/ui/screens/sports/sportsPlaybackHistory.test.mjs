import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {liveChannelIdentity} from '../../../core/calendar/liveChannelIdentity.js';
import {createLiveGuideHistory} from '../../../core/profile/liveGuideHistoryModel.js';

const source=readFileSync(new URL('./sportsScreen.js',import.meta.url),'utf8');
const method=source.slice(source.indexOf('  async playChannel('),source.indexOf('\n  onClick(event)',source.indexOf('  async playChannel(')));
function fixture(channel,localMode=false){
 const routes=[],writes=[];let scope='original';
 const owner={authenticated:true,user:'account',session:1,profile:2};
 const screen={state:{channels:[channel],localMode},api:async()=>({ticket:'ticket'}),renderContent(){}};
 screen.playChannel=Function('calendarScopeKey','liveGuideHistoryOwner','liveChannelIdentity','Router','liveHlsProxyUrl','SUPABASE_URL',
  `return ({${method}}).playChannel`)(()=>scope,()=>({...owner}),liveChannelIdentity,{navigate:(route,params)=>routes.push({route,params})},()=> 'https://fixture.test/live.m3u8','https://fixture.test');
 const playing=createLiveGuideHistory({context:()=>owner,change:async action=>writes.push(action)});
 return {screen,routes,writes,playing,changeScope:()=>{scope='changed';owner.profile=3;}};
}

test('Local and Sports hand off original channel identity; only playing records private history',async()=>{
 for(const local of [true,false]){
  const channel={sourceId:'list',id:'wire',name:'News|HD',epgId:'KMOV',canonicalTail:'KMOV|News|HD#2',url:'https://fixture.test/direct.m3u8',sourceType:'m3u'};
  const f=fixture(channel,local);
  await f.screen.playChannel('list','wire','Matchup or station title');
  assert.equal(f.writes.length,0);
  assert.equal(f.routes.length,1);
  const {params}=f.routes[0];
  assert.equal(params.liveChannelKey,'list|KMOV|News|HD#2');
  assert.equal(params.liveReturnRoute,local?'local':'sports');
  assert.equal(params.liveHistoryOwner.profile,2);
  await f.playing({params});await f.playing({params});
  assert.deepEqual(f.writes,[{type:'watched',key:'list|KMOV|News|HD#2',addToRecent:true}]);
 }
});

test('ticket completion cannot launch or record under a different account/profile scope',async()=>{
 const f=fixture({sourceId:'list',id:'12',name:'News',sourceType:'xtream'});
 let release;f.screen.api=()=>new Promise(resolve=>{release=resolve});
 const pending=f.screen.playChannel('list','12');f.changeScope();release({ticket:'ticket'});await pending;
 assert.equal(f.routes.length,0);assert.equal(f.writes.length,0);
});

test('adult feeds keep last/previous history without adding to Recently watched',async()=>{
 const f=fixture({sourceId:'list',id:'12',name:'Late programme',group:'Adult',url:'https://fixture.test/live.m3u8'});
 await f.screen.playChannel('list','12');await f.playing({params:f.routes[0].params});
 assert.equal(f.writes[0].addToRecent,false);
});

test('failed ticket lookup does not navigate or write history',async()=>{
 const f=fixture({sourceId:'list',id:'12',name:'News',sourceType:'xtream'});
 f.screen.api=async()=>{throw Error('Unavailable')};await f.screen.playChannel('list','12');
 assert.equal(f.routes.length,0);assert.equal(f.writes.length,0);assert.equal(f.screen.state.status,'Unavailable');
});
