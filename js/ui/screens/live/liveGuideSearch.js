import {createGuideVisibility} from '../../../core/profile/liveGuideVisibility.js';
import {discoverLocalChannels,readLocalCatalog} from '../sports/localChannelDiscovery.js';
import {importM3u} from '../../../liveTvParsers.js';
import {LiveGuidePreferences} from '../../../core/profile/liveGuidePreferences.js';
const escape=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export const LiveGuideSearch={
  closeGuideSearch(){
    this.guideSearchController?.abort();this.guideSearchController=null;
    if(this.state)this.state.guideSearch=null;
  },
  renderGuideSearch(){
    const search=this.state.guideSearch,node=this.container.querySelector('#live-tv-manager');
    const focused=document.activeElement?.dataset.liveAction,index=document.activeElement?.dataset.index;
    node.hidden=false;
    node.innerHTML=`<section class="live-tv-manager-panel live-guide-search-panel" role="dialog" aria-label="Search channels">
      <h2>Search channels</h2><form id="live-guide-search-form"><label>Channel name or group<input id="live-guide-search-query" maxlength="120" value="${escape(search.query)}" ${search.loading?'readonly':''} /></label><button class="live-tv-button" type="submit" ${search.loading?'disabled':''}>Search</button></form>
      <p role="status">${search.loading?'Searching your playlists…':escape(search.status||'Search across your enabled playlists.')}</p>
      <div class="live-guide-search-results">${search.channels.slice(search.page*30,search.page*30+30).map((channel,i)=>`<button type="button" class="live-tv-button" data-live-action="search-channel" data-index="${search.page*30+i}"><strong>${escape(channel.name)}</strong><small>${escape(channel.sourceName)} · ${escape(channel.group)}</small></button>`).join('')}</div>
      ${search.page>0?'<button class="live-tv-button" data-live-action="search-previous">Previous results</button>':''}
      ${(search.page+1)*30<search.channels.length?'<button class="live-tv-button" data-live-action="search-next">Next results</button>':''}
      <button class="live-tv-button" data-live-action="search-close">${search.loading?'Cancel':'Back to Guide'}</button></section>`;
    const previous=[...node.querySelectorAll('[data-live-action]')].find(button=>button.dataset.liveAction===focused&&(index==null||button.dataset.index===index));
    (previous||node.querySelector(search.loading?'[data-live-action="search-close"]':'#live-guide-search-query'))?.focus();
  },
  async searchGuideChannels(query){
    const state=this.state,generation=this.loadToken,search=state.guideSearch;
    if(!search||search.loading)return;
    query=String(query||'').trim().slice(0,120);
    if(!query){search.status='Enter a channel name or group.';this.renderGuideSearch();return;}
    this.guideSearchController?.abort();const controller=this.guideSearchController=new AbortController();
    const current=()=>this.channelOwnerCurrent(state,generation)&&state.guideSearch===search&&!controller.signal.aborted;
    Object.assign(search,{query,loading:true,channels:[],page:0,status:''});this.renderGuideSearch();
    try{
      const prefs=await LiveGuidePreferences.load({signal:controller.signal});if(!current())return;
      const visibility=createGuideVisibility({...prefs,hidden_groups:[...prefs.hidden_groups,...(state.guest?[...state.hiddenGroups]:[])]});
      const hidden=channel=>visibility.channelHidden(channel.sourceId,channel);
      const request=async path=>{
        if(!current())throw new DOMException('Cancelled','AbortError');
        const child=new AbortController();let timer;
        const cancel=()=>child.abort();controller.signal.addEventListener('abort',cancel,{once:true});
        let onAbort;
        const stopped=new Promise((_resolve,reject)=>{
          onAbort=()=>reject(new DOMException('Cancelled','AbortError'));child.signal.addEventListener('abort',onAbort,{once:true});
          timer=setTimeout(()=>child.abort(),20000);
        });
        try{return await Promise.race([(async()=>{
          const params=new URLSearchParams(path.split('?')[1]);
          if(params.get('kind')==='m3u')return {text:await this.readM3uCatalog(params.get('playlistId'),child.signal)};
          return readLocalCatalog(await this.api(path,{raw:true,signal:child.signal}));
        })(),stopped]);}
        finally{clearTimeout(timer);child.signal.removeEventListener('abort',onAbort);controller.signal.removeEventListener('abort',cancel);}
      };
      const result=await discoverLocalChannels({sources:state.sources.filter(source=>!visibility.sourceHidden(source.id)),query,request,parsePlaylist:importM3u,current,hidden});
      if(!current())return;
      search.channels=result.channels;search.status=`${result.channels.length} channels found${result.limited?' · first 150 matches; narrow your search':''}${result.failures?' · some categories could not load; search again to retry':''}`;
    }catch(error){if(current())search.status=error.message||'Search unavailable. Try again.';}
    finally{if(current()){search.loading=false;this.renderGuideSearch();}if(this.guideSearchController===controller)this.guideSearchController=null;}
  },
  async revealGuideSearchChannel(index){
    const state=this.state,channel=state.guideSearch?.channels[index];if(!channel)return;
    this.closeGuideSearch();this.cancelSavedGuide(true);this.stopGuidePreview();
    state.calendarTarget="";state.guideAllSources=false;state.sourceGroupCollapsed=false;
    state.sourceId=channel.sourceId;state.guideOffset=0;state.guideOptionsOpen=false;
    const loading=this.loadSource(),generation=this.loadToken;await loading;
    if(!this.channelOwnerCurrent(state,generation))return;
    try{
      const catalog=this.channelPages;if(!catalog)throw new Error('This source is unavailable.');
      const page=channel.sourceType==='m3u'?await catalog.locate({tail:channel.canonicalTail}):await catalog.read(channel.groupId,0,{locate:{id:channel.id}});
      if(!this.channelOwnerCurrent(state,generation))return;
      if(!page?.locatedId)throw new Error('This channel is no longer available. Search again.');
      await this.loadChannelPage(page.categoryId,page.start);
      if(!this.channelOwnerCurrent(state,generation))return;
      state.guideFocusedId=page.locatedId;state.guideFocusedStart=0;this.paintGuideHeader();
      [...this.container.querySelectorAll('.live-guide-channel')].find(node=>node.dataset.id===page.locatedId)?.focus();
    }catch(error){if(this.channelOwnerCurrent(state,generation)){state.status=error.message;this.renderContent();}}
  }
};
