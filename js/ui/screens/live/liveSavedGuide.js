import {createGuideVisibility} from '../../../core/profile/liveGuideVisibility.js';
import {SavedGuideChannels,SAVED_GUIDE_PAGE_SIZE} from './savedGuideChannels.js';
import {LiveGuidePreferences} from '../../../core/profile/liveGuidePreferences.js';
import {readLocalCatalog} from '../sports/localChannelDiscovery.js';
import {readXmltvGuide} from './xmltvGuide.js';
import {xtreamProgrammes} from './xtreamGuide.js';

const compactProgrammes=rows=>rows.slice(0,96).map(row=>({...row,title:String(row.title||'').slice(0,500),description:String(row.description||'').slice(0,2500)}));

export const LiveSavedGuide={
  cancelSavedGuide(clearGroup=false){
    this.savedGuideRequest=(this.savedGuideRequest||0)+1;
    this.savedPreferencesController?.abort();this.savedGuideController?.abort();
    this.savedChannels?.clear();this.savedChannels=null;
    if(this.state?.savedGroup){this.state.channelPageLoading=false;this.state.guideLoading=false;if(clearGroup)this.state.savedGroup=null;}
    if(clearGroup){this.savedGuideUrls?.clear();this.savedGuideUrls=null;}
  },
  async loadSavedChannels(group,start=0,{force=false}={}){
    if(!['favorites','recent'].includes(group)||!this.state)return;
    const state=this.state,generation=this.loadToken;
    this.savedChannels?.cancel();
    this.savedPreferencesController?.abort();this.savedGuideController?.abort();this.guideController?.abort();this.stopGuidePreview();
    this.channelPages?.clear();this.channelPageRequest=(this.channelPageRequest||0)+1;
    const request=this.savedGuideRequest=(this.savedGuideRequest||0)+1;
    const controller=this.savedPreferencesController=new AbortController();
    const current=()=>this.channelOwnerCurrent(state,generation)&&request===this.savedGuideRequest&&state.tab==='guide'&&!controller.signal.aborted;
    state.savedGroup=group;state.category='all';state.guideCategoryId='@'+group;
    state.channels=[];state.channelPage=null;state.channelPageLoading=true;state.channelPageError='';
    state.guide=new Map();state.guideLoaded=false;state.guideLoading=false;state.guideMode='saved';state.status='';
    this.guideRevision=(this.guideRevision||0)+1;this.renderContent();
    try{
      const prefs=await LiveGuidePreferences.load({signal:controller.signal});if(!current())return;
      const visibility=createGuideVisibility({...prefs,hidden_groups:[...prefs.hidden_groups,...(state.guest?[...state.hiddenGroups]:[])]});
      const keys=prefs[group];
      // Recreate when preferences change so cached pages cannot outlive a hide.
      const scope=JSON.stringify([prefs.hidden_groups,prefs.locked_groups,prefs.hidden_channels,prefs.hidden_playlists]);
      if(!this.savedChannels||this.savedChannelsScope!==scope){
        this.savedChannels?.clear();this.savedChannelsScope=scope;const urls=this.savedGuideUrls=new Map();
        this.savedChannels=new SavedGuideChannels({sources:state.sources.filter(source=>!visibility.sourceHidden(source.id)),
          current:()=>this.channelOwnerCurrent(state,generation)&&Boolean(state.savedGroup),
          loadCategories:(source,signal)=>this.readChannelCatalog(source.id,'get_live_categories','',signal),
          loadChannels:(source,id,signal)=>this.readChannelCatalog(source.id,'get_live_streams',id,signal),
          loadM3u:async(source,signal)=>{
            const text=await this.readM3uCatalog(source.id,signal),header=text.slice(0,text.indexOf('\n')<0?text.length:text.indexOf('\n'));
            const match=/(?:^|\s)(?:url-tvg|x-tvg-url)\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(header);
            const url=(match?.[1]||match?.[2]||'').split(',').map(value=>value.trim()).find(value=>/^https?:\/\//i.test(value))||'';
            if(this.channelOwnerCurrent(state,generation)&&!signal.aborted)urls.set(source.id,url);return text;
          },
          hidden:channel=>visibility.channelHidden(channel.sourceId,{...channel,id:channel.providerId})
        });
      }
      const last=Math.max(0,Math.floor((keys.length-1)/SAVED_GUIDE_PAGE_SIZE)*SAVED_GUIDE_PAGE_SIZE);
      const page=await this.savedChannels.read(keys,Math.min(last,start),{force});if(!current())return;
      state.channelPage={...page,categoryId:'@'+group};state.channels=page.channels;state.guideStart=page.start;
      if(page.missing.length)state.status=`${page.missing.length} saved channels on this page are hidden, unavailable or need an exact provider match.`;
    }catch(error){if(current()&&error.name!=='AbortError')state.channelPageError=error.message||'Saved channels could not load. Try again.';}
    finally{if(current()){state.channelPageLoading=false;this.renderContent();}if(this.savedPreferencesController===controller)this.savedPreferencesController=null;}
  },
  async loadSavedGuide(){
    const state=this.state,generation=this.loadToken,request=this.savedGuideRequest;
    if(!state?.savedGroup||state.guideLoading)return;
    const controller=this.savedGuideController=new AbortController();
    const current=()=>this.channelOwnerCurrent(state,generation)&&request===this.savedGuideRequest&&!controller.signal.aborted&&state.tab==='guide';
    state.guideLoading=true;let failed=false;
    try{
      const xml=new Map();
      for(const channel of state.channels){
        if(!current())return;
        if(Array.isArray(channel.savedProgrammes))continue;
        const timer=setTimeout(()=>controller.abort(),20000);
        try{
          if(channel.sourceType==='xtream'){
            const query=new URLSearchParams({playlistId:channel.sourceId,kind:'live',action:'get_simple_data_table',stream_id:channel.providerId});
            const response=await this.api('/catalog?'+query,{raw:true,signal:controller.signal});
            const data=await readLocalCatalog(response);if(!current())return;
            channel.savedProgrammes=compactProgrammes(xtreamProgrammes(data));
          }else{
            const url=this.savedGuideUrls?.get(channel.sourceId)||'';
            if(url&&!xml.has(channel.sourceId)){
              const response=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal});
              if(!response.ok)throw new Error('Guide unavailable');
              xml.set(channel.sourceId,await readXmltvGuide(response,current,Date.now(),state.channels.filter(item=>item.sourceId===channel.sourceId)));
            }
            if(!current())return;
            const guide=xml.get(channel.sourceId)||new Map();
            channel.savedProgrammes=compactProgrammes(guide.get(channel.epgId)||guide.get(channel.providerId)||guide.get('name:'+channel.name.trim().toLowerCase())||[]);
          }
        }catch{failed=true;if(current())channel.savedProgrammes=[];}
        finally{clearTimeout(timer);}
      }
    }finally{
      if(this.channelOwnerCurrent(state,generation)&&request===this.savedGuideRequest){
        state.guideLoading=false;state.guideLoaded=true;
        if(failed)state.epgError='Some programme listings are unavailable. Saved channels can still play.';
        if(state.tab==='guide')this.renderContent();
      }
      if(this.savedGuideController===controller)this.savedGuideController=null;
    }
  }
};
