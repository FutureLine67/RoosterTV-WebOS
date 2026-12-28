const owns=(object,key)=>Object.prototype.hasOwnProperty.call(object,key);
export const guideDisplayFields={
  show_program_details:{label:'Show info panel',initial:true},show_posters:{label:'Poster',initial:true},
  show_preview:{label:'Preview window',initial:true},show_episode_numbers:{label:'Episode number',initial:true},
  show_playlist_in_info:{label:'Playlist name',initial:true},small_header:{label:'Smaller top',initial:false},
  clock_24h:{label:'24-hour clock',initial:false},guide_info_hidden:{label:'Info panel parts',initial:''},
  guide_info_background:{label:'Guide darkness',initial:'darker'},guide_backdrop:{label:'Background color',initial:'auto'}
};
const record=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
export function displayPolicy(value){return value?.version===1?{...record(value)}:{version:1};}
export function displayScope(field,profile,policy={}){
  if(!owns(guideDisplayFields,field))throw new Error('Unknown Guide display setting.');
  const id='live/'+field,own=id+'@'+Math.max(1,Number(profile)||1);
  const individual=Array.isArray(policy.individual)&&policy.individual.includes(own);
  const explicit=individual||(Array.isArray(policy.all)&&policy.all.includes(id));
  const sync=record(policy.sync)[individual?own:id];
  return {all:!individual,slot:field+(explicit?(individual?'_p'+Math.max(1,Number(profile)||1):'_all'):''),sync:typeof sync==='boolean'?sync:field!=='show_preview',id,own};
}
export function setDisplayPolicy(policy,field,profile,change){
  const next=displayPolicy(policy),old=displayScope(field,profile,next);
  if(typeof change.all==='boolean'){
    const all=new Set(Array.isArray(next.all)?next.all:[]),individual=new Set(Array.isArray(next.individual)?next.individual:[]);
    if(change.all){all.add(old.id);individual.delete(old.own);}else individual.add(old.own);
    next.all=[...all];next.individual=[...individual];
    const id=change.all?old.id:old.own;
    next.sync={...record(next.sync)};
    if(typeof next.sync[id]!=='boolean')next.sync[id]=old.sync;
  }
  if(typeof change.sync==='boolean'){
    const scope=displayScope(field,profile,next);
    next.sync={...record(next.sync),[scope.all?scope.id:scope.own]:change.sync};
  }
  return next;
}
export function readDisplay(server={},local={},profile=1,policy={}){
  return Object.fromEntries(Object.entries(guideDisplayFields).map(([field,{initial}])=>{
    const scope=displayScope(field,profile,policy),raw=(scope.sync?server:local)[scope.slot];
    const value=raw&&typeof raw==='object'&&owns(raw,'v')?raw.v:raw;
    return [field,typeof value===typeof initial&&(typeof value!=='string'||value.length<=4096)?value:initial];
  }));
}
export function patchDisplay(document,field,value,profile,policy){
  const scope=displayScope(field,profile,policy),initial=guideDisplayFields[field].initial;
  if(typeof value!==typeof initial||(typeof value==='string'&&value.length>4096))throw new Error('Invalid Guide display value.');
  return {...document,[scope.slot]:{...record(document[scope.slot]),t:typeof value==='boolean'?'b':'str',v:value}};
}
