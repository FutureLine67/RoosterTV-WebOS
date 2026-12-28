import {liveChannelIdentity} from '../calendar/liveChannelIdentity.js';
export function guideGroupAliases(source,item){
 const names=[item.group,item.groupId].filter(value=>value!=null&&String(value)!=='').map(String);
 return [...new Set(names.flatMap(name=>[name,source+'::'+name,source+'|'+name]))];
}
export function createGuideVisibility(preferences={}){
 const groups=new Set([...(preferences.hidden_groups||[]),...(preferences.locked_groups||[])]),channels=preferences.hidden_channels instanceof Set?preferences.hidden_channels:new Set(preferences.hidden_channels||[]),sources=preferences.hidden_playlists instanceof Set?preferences.hidden_playlists:new Set(preferences.hidden_playlists||[]),duplicateBases=new Set();
 for(const key of channels){let base=key;for(let n=0;n<16;n++){const next=base.replace(/#(?:[2-9]|[1-9]\d+)$/,'');if(next===base)break;duplicateBases.add(next);base=next;}}
 const groupHidden=(source,item)=>sources.has(source)||guideGroupAliases(source,item).some(key=>groups.has(key));
 return {sourceHidden:source=>sources.has(source),groupHidden,channelHidden:(source,item)=>{
  const key=liveChannelIdentity(source,item);
  return groupHidden(source,item)||channels.has(source+':'+item.id)||channels.has(key)||(!item.canonicalTail&&duplicateBases.has(key));
 }};
}
const cached=new WeakMap();
export function visibilityForState(state){
 const refs=[state.hiddenGroups,state.hiddenChannels,state.hiddenPlaylists,state.lockedGroups],old=cached.get(state);
 if(old&&refs.every((value,index)=>value===old.refs[index]))return old.value;
 const value=createGuideVisibility({hidden_groups:state.hiddenGroups,hidden_channels:state.hiddenChannels,hidden_playlists:state.hiddenPlaylists,locked_groups:state.lockedGroups});
 cached.set(state,{refs,value});return value;
}
