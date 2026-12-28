const own = (key, profile) => key + (profile > 1 ? '_p' + profile : '');
const value = raw => raw && typeof raw === 'object' && !Array.isArray(raw) && 'v' in raw ? raw.v : raw;
const sharedLists = new Set(['favorites','hidden_groups','hidden_channels','hidden_playlists']);
const fields = new Set([...sharedLists,'locked_groups','recent','last_channel','previous_channel']);

export function guidePreferenceSlot(data, key, profile=1, rules={}) {
  if(!fields.has(key))throw new Error('Unknown Guide preference.');
  if(key==='locked_groups')return key;
  if(!sharedLists.has(key))return own(key,profile);
  // Explicit individual rules win over all-profile rules. History is not a
  // shareable field in Android's SharingCatalog.
  if(rules.version===1){
    if(Array.isArray(rules.individual)&&rules.individual.includes('live/'+key+'@'+profile))return key+'_p'+profile;
    if(Array.isArray(rules.all)&&rules.all.includes('live/'+key))return key+'_all';
  }
  const groups=value(data.profile_match_groups)||[];
  if(!Array.isArray(groups))throw new Error('Could not read matched profiles.');
  for(const group of groups){
    const ids=String(group).split(',').map(part=>Number(part.trim())).filter(id=>Number.isInteger(id)&&id>0);
    if(new Set(ids).size>=2&&ids.includes(profile))return own(key,Math.min(...ids));
  }
  return own(key,profile);
}

export function readGuidePreferences(data={},profile=1,rules={}) {
  const result={};
  for(const key of fields){
    const raw=value(data[guidePreferenceSlot(data,key,profile,rules)]);
    if(key!=='last_channel'&&key!=='previous_channel'){
      const list=typeof raw==='string'?JSON.parse(raw||'[]'):raw??[];
      if(!Array.isArray(list)||list.some(item=>typeof item!=='string'))throw new Error('Could not read Guide preferences.');
      result[key]=list.slice();
    }else result[key]=typeof raw==='string'?raw:'';
  }
  return result;
}

export function changeGuidePreferences(data,profile,action,rules={}) {
  const state=readGuidePreferences(data,profile,rules),key=String(action.key||'');
  if(action.type!=='groups'&&(!key||key.length>8192))throw new Error('This channel cannot be saved.');
  const changed=[];
  if(action.type==='groups'){
    const source=String(action.sourceId||''),sources=action.sources;
    if(!source||source.length>512||!Array.isArray(sources)||sources.some(id=>typeof id!=='string'||!id||id.length>512)||!sources.includes(source)||!Array.isArray(action.groups)||action.groups.length>4096)throw new Error('Invalid category choices.');
    const hidden=new Set(state.hidden_groups),multi=sources.length>1;
    for(const group of action.groups){
      if(!group||typeof group.name!=='string'||!group.name||group.name.length>8192||typeof group.hidden!=='boolean')throw new Error('Invalid category choices.');
      const aliases=[group.name,String(group.id||'')].filter(Boolean);
      for(const alias of aliases){
        // A legacy unqualified choice applied to all playlists. Preserve that
        // choice for other sources when editing only this source's category.
        if(hidden.has(alias)&&multi)for(const other of sources)if(other!==source)hidden.add(other+'::'+group.name);
        hidden.delete(alias);hidden.delete(source+'::'+alias);hidden.delete(source+'|'+alias);
      }
      if(group.hidden)hidden.add(multi?source+'::'+group.name:group.name);
    }
    state.hidden_groups=[...hidden];changed.push('hidden_groups');
  }else if(action.type==='favorite'){
    if(action.value){if(!state.favorites.includes(key))state.favorites.push(key);}
    else state.favorites=state.favorites.filter(item=>item!==key);
    changed.push('favorites');
  }else if(action.type==='watched'){
    const newline=key.indexOf('\n');
    const base=newline>0&&key.startsWith('copy:',newline+1)?key.slice(0,newline):key;
    if(state.last_channel&&state.last_channel!==base){state.previous_channel=state.last_channel;changed.push('previous_channel');}
    state.last_channel=base;changed.push('last_channel');
    if(action.addToRecent!==false){state.recent=[base,...state.recent.filter(item=>item!==base)].slice(0,30);changed.push('recent');}
  }else throw new Error('Unknown Guide action.');
  const next={...data};
  for(const field of changed)next[guidePreferenceSlot(data,field,profile,rules)]=field==='hidden_groups'?{t:'s',v:state[field]}:{t:'str',v:Array.isArray(state[field])?JSON.stringify(state[field]):state[field]};
  return {data:next,state};
}
