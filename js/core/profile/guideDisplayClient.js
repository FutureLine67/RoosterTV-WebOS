const owns=(object,key)=>Object.prototype.hasOwnProperty.call(object,key);
import {createLiveGuidePreferences} from './liveGuidePreferencesClient.js';
import {displayPolicy,displayScope,setDisplayPolicy,readDisplay,patchDisplay} from './guideDisplayModel.js';

export function createGuideDisplayClient(options){
  const {context,storage}=options;
  const owner=c=>JSON.stringify([c.authenticated,c.user,c.session,c.profile]);
  const key=c=>'roostertv:guide-display:'+(c.authenticated?c.user:'guest');
  let writes=Promise.resolve(),cached=null;
  const remote=createLiveGuidePreferences({...options,readPreferences:data=>data,
    changePreferences:(data,profile,action)=>{const next=patchDisplay(data,action.field,action.value,profile,action.policy);return {data:next,state:next};},
    conflictMessage:'Guide display settings changed on another device. Try again.'});
  function check(expected,signal){
    if(signal?.aborted)throw new DOMException('Cancelled','AbortError');
    if(owner(expected)!==owner(context()))throw new Error('Profile changed.');
  }
  function local(expected){
    const raw=storage.getItem(key(expected))||'{}';
    if(raw.length>512*1024)throw new Error('Guide display preferences are too large.');
    const item=JSON.parse(raw);
    return {policy:displayPolicy(item.policy),values:item.values&&typeof item.values==='object'&&!Array.isArray(item.values)?item.values:{}};
  }
  async function run(expected,action,signal){
    check(expected,signal);
    const saved=local(expected),profile=Math.max(1,Number(expected.profile)||1);
    let server=cached?.owner===owner(expected)?cached.server:{};
    if(!action){if(expected.authenticated)server=await remote.load({signal});}
    else {
      const current=readDisplay(expected.authenticated?server:saved.values,saved.values,profile,saved.policy);
      const nextPolicy=setDisplayPolicy(saved.policy,action.field,profile,action);
      const value=owns(action,'value')?action.value:current[action.field];
      const values=patchDisplay(saved.values,action.field,value,profile,nextPolicy);
      if(expected.authenticated&&displayScope(action.field,profile,nextPolicy).sync){
        for(let attempt=0;attempt<2;attempt++){
          check(expected,signal);
          try{server=await remote.change({field:action.field,value,policy:nextPolicy},{signal});break;}
          catch(error){if(error.status===409&&attempt===0)continue;throw error;}
        }
      }
      check(expected,signal);
      storage.setItem(key(expected),JSON.stringify({policy:nextPolicy,values}));
      saved.policy=nextPolicy;saved.values=values;
    }
    check(expected,signal);cached={owner:owner(expected),server};
    return {values:readDisplay(expected.authenticated?server:saved.values,saved.values,profile,saved.policy),policy:saved.policy};
  }
  function enqueue(action,{signal}={}){
    const expected={...context()},result=writes.then(()=>run(expected,action,signal));writes=result.catch(()=>{});return result;
  }
  return {load:options=>enqueue(null,options),change:(action,options)=>enqueue(action,options)};
}
