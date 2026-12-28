import test from 'node:test';
import assert from 'node:assert/strict';
import {createLiveGuideHistory} from './liveGuideHistoryModel.js';
const owner={authenticated:true,user:'user',session:1,profile:2};
test('only actual full-player live parameters record history, once per visit',async()=>{
 const calls=[],record=createLiveGuideHistory({context:()=>owner,change:async action=>calls.push(action)});
 const params={itemType:'live',liveChannelKey:'source|id|News',liveHistoryOwner:owner};
 await record({params:{itemType:'live'}});await record({params:{...params,itemType:'movie'}});
 await Promise.all([record({params}),record({params})]);await record({params});assert.equal(calls.length,1);
 await record({params:{...params}});assert.equal(calls.length,2);
});
test('history rejects changed account/profile/session owners and preserves privacy flags',async()=>{
 const calls=[];let current={...owner};const record=createLiveGuideHistory({context:()=>current,change:async action=>calls.push(action)});
 for(const change of [{profile:3},{session:2},{user:'other'},{authenticated:false}]){current={...owner,...change};await record({params:{itemType:'live',liveChannelKey:'key',liveHistoryOwner:owner}});}
 assert.equal(calls.length,0);current={...owner};await record({params:{itemType:'live',liveChannelKey:'adult',liveHistoryOwner:owner,liveAddToRecent:false}});
 assert.equal(calls[0].addToRecent,false);
});
test('a failed history save can retry on a later playing event without interrupting playback',async()=>{
 let attempts=0;const record=createLiveGuideHistory({context:()=>owner,change:async()=>{if(++attempts===1)throw Error('conflict')}});
 const player={params:{itemType:'live',liveChannelKey:'key',liveHistoryOwner:owner}};
 await record(player);await record(player);await record(player);assert.equal(attempts,2);
});
