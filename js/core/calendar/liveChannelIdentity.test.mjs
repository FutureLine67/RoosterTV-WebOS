import test from "node:test";
import assert from "node:assert/strict";
import {createChannelIdentityTail,liveChannelIdentity} from "./liveChannelIdentity.js";

test("Android identities preserve case, pipes and literal suffix collisions",()=>{
 const identity=createChannelIdentityTail();
 const rows=['News|Local','News|Local','News|Local#2','News|Local','news|local'].map(name=>({epgId:'ID|Guide',name}));
 assert.deepEqual(rows.map(identity),['ID|Guide|News|Local','ID|Guide|News|Local#2','ID|Guide|News|Local#2#2','ID|Guide|News|Local#3','ID|Guide|news|local']);
 const channel={epgId:'ID|Guide',name:'News|Local',canonicalTail:'ID|Guide|News|Local#2'};
 assert.equal(liveChannelIdentity('source',channel),'source|ID|Guide|News|Local#2');
 assert.equal(liveChannelIdentity('other',channel),'other|ID|Guide|News|Local#2');
 assert.equal(liveChannelIdentity('source',{name:'News'}),'source||News');
});

test("each playlist parse starts independent identities without changing playback fields",()=>{
 const channel={id:'https://provider.test/live/1.ts',url:'https://provider.test/live/1.ts',name:'News',epgId:'ID'};
 const original={...channel},first=createChannelIdentityTail(),second=createChannelIdentityTail();
 assert.equal(first(channel),'ID|News');assert.equal(first(channel),'ID|News#2');
 assert.equal(second(channel),'ID|News');assert.deepEqual(channel,original);
});
