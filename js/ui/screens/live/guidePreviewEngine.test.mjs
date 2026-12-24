import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';

const source=(await readFile(new URL('./guidePreviewEngine.js',import.meta.url),'utf8')).replace(/^import .*;\r?\n/gm,'').replace('export function guidePreviewEngine','function guidePreviewEngine');
class Node extends EventTarget {
 constructor(name){super();this.name=name;this.children=[];this.attributes=new Map();}
 get nextSibling(){return this.parentNode?.children[this.parentNode.children.indexOf(this)+1]||null;}
 appendChild(node){return this.insertBefore(node,null);}
 insertBefore(node,next){if(node.parentNode)node.parentNode.children.splice(node.parentNode.children.indexOf(node),1);node.parentNode=this;this.children.splice(next?this.children.indexOf(next):this.children.length,0,node);return node;}
 getAttribute(key){return this.attributes.get(key)??null;}
 setAttribute(key,value){this.attributes.set(key,value);}
 removeAttribute(key){this.attributes.delete(key);}
 getBoundingClientRect(){return {left:900,top:80,width:432,height:243};}
}
test('Guide preview borrows one video/native object, passes live playback context and restores their parents/styles',async()=>{
 const parent=new Node('fullscreen'),host=new Node('preview'),video=new Node('video'),native=new Node('native'),overlay=new Node('overlay');
 parent.appendChild(native);parent.appendChild(video);parent.appendChild(overlay);video.setAttribute('style','original');
 const calls=[],window=new EventTarget();let playing=0;
 const controller={video,setAvPlayDisplayRect:(rect,mode,options)=>calls.push({rect,mode,options}),play:async(url,context)=>{assert.equal(video.getAttribute('style'),null,'Fullscreen inline sizing is cleared while borrowing');calls.push({url,context});video.setAttribute('style','engine style');native.setAttribute('style','native geometry');},stop:options=>calls.push({stop:options})};
 const document={getElementById:id=>id==='avPlayerObject'?native:null};
 const factory=Function('PlayerController','document','window',source+'\nreturn guidePreviewEngine;')(controller,document,window);
 const engine=factory(host);await engine.start('/stream.m3u8',{name:'News|Local'},{playing:()=>playing++,error:()=>assert.fail('Unexpected error')});
 assert.deepEqual(host.children,[video,native]);assert.deepEqual(parent.children,[overlay]);
 assert.deepEqual(calls[0],{rect:{x:900,y:80,width:432,height:243},mode:'PLAYER_DISPLAY_MODE_LETTER_BOX',options:{honorRect:true}});
 assert.equal(calls[1].context.itemType,'live');assert.equal(calls[1].context.mediaSourceType,'application/vnd.apple.mpegurl');assert.equal(controller.currentPlaybackIsLive,true);
 video.dispatchEvent(new Event('playing'));assert.equal(playing,1);
 const beforeScroll=calls.length;window.dispatchEvent(new Event('scroll'));assert.equal(calls.length,beforeScroll+1);
 engine.stop();assert.deepEqual(parent.children,[native,video,overlay]);assert.deepEqual(host.children,[]);
 assert.equal(video.getAttribute('style'),'original');assert.equal(native.getAttribute('style'),null);assert.equal(controller.avplayDisplayRect,null);
 video.dispatchEvent(new Event('playing'));assert.equal(playing,1);
 const afterStop=calls.length;window.dispatchEvent(new Event('scroll'));assert.equal(calls.length,afterStop);
 assert.deepEqual(calls.at(-1).stop,{forceCloudSync:false,allowCloudSync:false,flushProgress:false});
});
