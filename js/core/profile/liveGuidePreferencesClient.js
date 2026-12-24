import {readGuidePreferences,changeGuidePreferences} from './liveGuidePreferencesModel.js';

export function createLiveGuidePreferences({context,fetchImpl,storage,url,anonKey,timeoutMs=20000,readPreferences=readGuidePreferences,changePreferences=changeGuidePreferences,conflictMessage=null}) {
  let writes=Promise.resolve();
  const owner=c=>JSON.stringify([c.authenticated,c.user,c.session,c.profile,c.rules||{}]);
  const check=(expected,signal)=>{
    if(signal?.aborted)throw new DOMException('Cancelled','AbortError');
    if(owner(context())!==owner(expected))throw new Error('Profile changed.');
  };
  async function request(expected,options,signal){
    check(expected,signal);
    const controller=new AbortController(),abort=()=>controller.abort();
    signal?.addEventListener('abort',abort,{once:true});
    let timedOut=false;
    const timer=setTimeout(()=>{timedOut=true;abort();},timeoutMs);
    try{
      const response=await fetchImpl(url,{...options,credentials:'omit',cache:'no-store',redirect:'error',signal:controller.signal});
      let data=null;
      if(response.ok&&!options.method){
        const max=4*1024*1024;
        if(Number(response.headers?.get('content-length'))>max)throw new Error('Guide preferences are too large.');
        let text='';
        if(response.body?.getReader){
          const reader=response.body.getReader(),decoder=new TextDecoder();let size=0;
          try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>max)throw new Error('Guide preferences are too large.');text+=decoder.decode(part.value,{stream:true});}text+=decoder.decode();}
          finally{await reader.cancel().catch(()=>{});}
        }else{text=await response.text();if(text.length>max)throw new Error('Guide preferences are too large.');}
        data=JSON.parse(text);
      }
      check(expected,signal);
      return {ok:response.ok,status:response.status,data};
    }catch(error){if(timedOut)throw new Error('Guide preferences timed out. Try again.',{cause:error});throw error;}
    finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
  }
  async function transact(expected,action,signal){
    check(expected,signal);
    const profile=Number(expected.profile)||1,rules=expected.rules||{};
    if(!expected.authenticated){
      const key='roostertv:guest:guide:'+profile,data=JSON.parse(storage.getItem(key)||'{}');
      if(!action)return readPreferences(data,profile,rules);
      const next=changePreferences(data,profile,action,rules);check(expected,signal);
      storage.setItem(key,JSON.stringify(next.data));return next.state;
    }
    const headers={Authorization:'Bearer '+expected.token,apikey:anonKey};
    const result=await request(expected,{headers},signal);
    if(!result.ok&&result.status!==404)throw new Error('Could not load Guide preferences. Try again.');
    const setup=result.status===404?{revision:0,data:{}}:result.data;
    if(!setup?.data||typeof setup.data!=='object'||Array.isArray(setup.data)||!Number.isInteger(setup.revision)||setup.revision<0)throw new Error('Could not read Guide preferences.');
    if(!action)return readPreferences(setup.data,profile,rules);
    const next=changePreferences(setup.data,profile,action,rules);check(expected,signal);
    const saved=await request(expected,{method:'PUT',headers:{...headers,'Content-Type':'application/json'},
      body:JSON.stringify({data:next.data,baseRevision:setup.revision,device:'smart-tv'})},signal);
    if(saved.status===409){const error=new Error(conflictMessage||(action.type==='groups'?'Guide choices changed on another device. Try again.':'Favorites changed on another device. Try again.'));error.status=409;throw error;}
    if(!saved.ok)throw new Error('Could not save Guide preferences. Try again.');
    return next.state;
  }
  return {
    load({signal}={}){const expected={...context()};return writes.then(()=>transact(expected,null,signal));},
    change(action,{signal}={}){
      const expected={...context()},result=writes.then(()=>transact(expected,action,signal));
      writes=result.catch(()=>{});return result;
    }
  };
}
