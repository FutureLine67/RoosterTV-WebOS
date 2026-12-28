import {importM3u} from '../../../liveTvParsers.js';

export const SAVED_GUIDE_PAGE_SIZE=30;
const abortError=()=>new DOMException('Channel discovery cancelled.','AbortError');
const baseTail=channel=>[channel.epgId||'',channel.name].join('|');

// Only potential identities for this page are tracked. A literal #2 name can
// collide with Android's duplicate suffix. Without original playlist ordering,
// an ambiguous Xtream match must never silently tune a different feed.
function ancestors(tail){
  const result=[];let value=tail;
  for(let i=0;i<16;i++){
    const match=value.match(/#([2-9]|[1-9]\d+)$/);if(!match)break;
    value=value.slice(0,-match[0].length);result.push(value);
  }
  return result;
}

export class SavedGuideChannels {
  constructor({sources,loadCategories,loadChannels,loadM3u,hidden=()=>false,current=()=>true,timeoutMs=20000}){
    Object.assign(this,{sources,loadCategories,loadChannels,loadM3u,hidden,current,timeoutMs});
    this.cache=new Map();this.sequence=0;this.pending=null;this.controller=null;
  }
  cancel(){this.sequence++;this.controller?.abort();}
  clear(){this.cancel();this.cache.clear();}
  async read(keys,start=0,{force=false}={}){
    const sequence=++this.sequence;this.controller?.abort();
    const active=()=>this.current()&&sequence===this.sequence;
    if(!active())throw abortError();
    const offset=Math.max(0,Math.floor((Number(start)||0)/SAVED_GUIDE_PAGE_SIZE)*SAVED_GUIDE_PAGE_SIZE);
    const wanted=[...new Set(keys.slice(offset,offset+SAVED_GUIDE_PAGE_SIZE).filter(key=>typeof key==='string'&&key.includes('|')))];
    const cacheKey=JSON.stringify(wanted),cached=this.cache.get(cacheKey);
    if(!force&&cached&&Date.now()-cached.at<300000){
      this.cache.delete(cacheKey);this.cache.set(cacheKey,cached);
      return {...cached.page,start:offset,total:keys.length};
    }
    const previous=this.pending;
    const operation=(async()=>{
      await previous?.catch(()=>{});if(!active())throw abortError();
      const controller=this.controller=new AbortController(),signal=controller.signal;
      const check=()=>{if(!active()||signal.aborted)throw abortError();};
      const request=async(fn)=>{
        check();let timer,onAbort;
        const stopped=new Promise((_resolve,reject)=>{
          onAbort=()=>reject(abortError());signal.addEventListener('abort',onAbort,{once:true});
          timer=setTimeout(()=>{reject(new Error('Saved channel discovery timed out. Try again.'));controller.abort();},this.timeoutMs);
        });
        try{const result=await Promise.race([Promise.resolve().then(()=>fn(signal)),stopped]);check();return result;}
        finally{clearTimeout(timer);signal.removeEventListener('abort',onAbort);}
      };
      const matches=new Map(),ambiguous=new Set();
      const keep=(source,key,channel)=>{
        const item={...channel,providerId:channel.id,sourceId:source.id,sourceType:source.type,sourceName:source.name||'',id:key};
        if(!this.hidden(item))matches.set(key,item);
      };
      try{
        for(const source of this.sources){
          check();if(source.enabled===false)continue;
          const prefix=source.id+'|',targets=wanted.filter(key=>key.startsWith(prefix));
          if(!targets.length)continue;
          if(source.type==='m3u'){
            const text=await request(signal=>this.loadM3u(source,signal));
            const targetSet=new Set(targets),answered=new Set();
            await importM3u(text,()=>active()&&!signal.aborted,true,batch=>{
              for(const channel of batch){
                const key=prefix+channel.canonicalTail;
                if(targetSet.has(key)){answered.add(key);keep(source,key,channel);}
              }
              if(answered.size===targetSet.size)return false;
            });
          }else if(source.type==='xtream'){
            const categories=await request(signal=>this.loadCategories(source,signal));
            if(!Array.isArray(categories))throw new Error('The provider did not send channel categories.');
            const tails=new Set(targets.map(key=>key.slice(prefix.length))),potential=new Set(tails);
            for(const tail of tails)for(const parent of ancestors(tail))potential.add(parent);
            const found=new Map();
            for(const category of categories){
              check();const id=String(category.category_id??category.id??'');if(!id)continue;
              const rows=await request(signal=>this.loadChannels(source,id,signal));
              if(!Array.isArray(rows))throw new Error('The provider did not send this channel category.');
              for(const row of rows){
                if(!row||row.stream_id==null||row.category_id!=null&&String(row.category_id)!==''&&String(row.category_id)!==id)continue;
                const channel={id:String(row.stream_id),name:String(row.name||'Channel'),epgId:String(row.epg_channel_id||''),
                  logo:String(row.stream_icon||''),groupId:id,group:String(category.category_name||category.name||'Uncategorized'),kind:'live'};
                const tail=baseTail(channel);if(!potential.has(tail))continue;
                const entry=found.get(tail)||{ids:new Set(),channel};
                // Two distinct IDs already prove ambiguity; no unbounded match list.
                if(entry.ids.size<2)entry.ids.add(channel.id);
                found.set(tail,entry);
              }
            }
            for(const key of targets){
              const tail=key.slice(prefix.length),entry=found.get(tail);
              if(entry?.ids.size>1||ancestors(tail).some(parent=>found.has(parent))){ambiguous.add(key);continue;}
              if(entry){entry.channel.canonicalTail=tail;keep(source,key,entry.channel);}
            }
          }
        }
        check();
        const page={start:offset,total:keys.length,channels:wanted.flatMap(key=>matches.has(key)?[matches.get(key)]:[]),
          missing:wanted.filter(key=>!matches.has(key)),ambiguous:[...ambiguous]};
        this.cache.delete(cacheKey);this.cache.set(cacheKey,{at:Date.now(),page});
        while(this.cache.size>4)this.cache.delete(this.cache.keys().next().value);
        return page;
      }finally{if(this.controller===controller)this.controller=null;}
    })();
    this.pending=operation.then(()=>undefined,()=>undefined);return operation;
  }
}
