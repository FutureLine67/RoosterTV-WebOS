import test from 'node:test';
import assert from 'node:assert/strict';
import {GuidePreviewSession} from './guidePreviewSession.js';
const channel={id:'80:64',name:'News|Local'};
function harness(options={}){
 const calls=[],events=[];
 const session=new GuidePreviewSession({resolve:async()=>'/fixture.m3u8',current:()=>true,onFullscreen:(url,item)=>calls.push(['fullscreen',url,item.id]),
  engine:{start:async(url,item,handlers)=>{calls.push(['start',url,item.id]);events.push(handlers);},stop:()=>calls.push(['stop'])},...options});
 return {session,calls,events};
}
test('first OK previews and second OK stops the single engine before fullscreen',async()=>{
 const {session,calls,events}=harness();await session.select(channel,'source|80:64');
 assert.equal(session.state.status,'loading');events[0].playing();assert.equal(session.state.status,'playing');
 await session.select(channel,'source|80:64');
 assert.deepEqual(calls,[['start','/fixture.m3u8','80:64'],['stop'],['fullscreen','/fixture.m3u8','80:64']]);
 assert.equal(session.state.status,'idle');events[0].error();assert.equal(session.state.status,'idle');
});
test('second OK during ticket resolution hands off once without starting a preview decoder',async()=>{
 let resolve;const {session,calls}=harness({resolve:()=>new Promise(done=>resolve=done)});
 const pending=session.select(channel,'first');await session.select(channel,'first');resolve('/approved.m3u8');await pending;
 assert.deepEqual(calls,[['fullscreen','/approved.m3u8','80:64']]);
});
test('different channel identities restart preview even when their URLs are identical',async()=>{
 const {session,calls}=harness();await session.select(channel,'one');await session.select({...channel,id:'second'},'two');
 assert.deepEqual(calls,[['start','/fixture.m3u8','80:64'],['stop'],['start','/fixture.m3u8','second']]);session.stop();
});
test('leaving cancels the signed ticket and rejects its late result',async()=>{
 let resolve,signal;const {session,calls}=harness({resolve:(_item,abort)=>{signal=abort;return new Promise(done=>resolve=done);}});
 const pending=session.select(channel,'first');session.stop();assert.equal(signal.aborted,true);resolve('/stale');await pending;
 assert.deepEqual(calls,[]);assert.equal(session.state.status,'idle');
});
test('preview errors and timeouts release playback and remain retryable',async()=>{
 const {session,calls,events}=harness({timeoutMs:5});await session.select(channel,'first');
 await new Promise(resolve=>setTimeout(resolve,12));assert.equal(session.state.status,'error');assert.match(session.state.error,/timed out/);
 assert.deepEqual(calls.at(-1),['stop']);await session.select(channel,'first');events.at(-1).playing();assert.equal(session.state.status,'playing');
 events.at(-1).error();assert.equal(session.state.status,'error');assert.deepEqual(calls.at(-1),['stop']);session.stop();
});
test('a changed profile cannot publish a resolved ticket',async()=>{
 let active=true,resolve;const {session,calls}=harness({current:()=>active,resolve:()=>new Promise(done=>resolve=done)});
 const pending=session.select(channel,'first');active=false;resolve('/stale');await pending;assert.deepEqual(calls,[]);session.stop();
});

test('an active preview releases its decoder when its profile or session owner changes',async()=>{
 let active=true;const {session,calls,events}=harness({current:()=>active});
 await session.select(channel,'first');events[0].playing();active=false;
 await new Promise(resolve=>setTimeout(resolve,550));
 assert.equal(session.state.status,'idle');assert.deepEqual(calls.at(-1),['stop']);
});
