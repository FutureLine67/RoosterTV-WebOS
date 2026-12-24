import {LiveGuidePreferences} from '../../../core/profile/liveGuidePreferences.js';
export const LiveGuideSettings={
  applyGuidePreferences(preferences,legacy={}){
    const state=this.state;
    state.hiddenGroups=new Set([...preferences.hidden_groups,...(state.guest?(legacy.hiddenGroups||[]):[])]);
    state.lockedGroups=new Set(preferences.locked_groups);
    state.hiddenChannels=new Set([...preferences.hidden_channels,...(state.guest?(legacy.hiddenChannels||[]):[])]);
    state.hiddenPlaylists=new Set(preferences.hidden_playlists);
  },
  async saveGuideCategories(){
    const state=this.state,generation=this.loadToken;
    if(!state||state.categorySaving)return;
    const checks=[...this.container.querySelectorAll('[data-live-category]:not(:disabled)')];
    const groups=checks.map(box=>({id:box.dataset.liveCategory,name:box.dataset.liveCategoryName,hidden:!box.checked})).filter(group=>group.name);
    const controller=this.categoryPreferencesController=new AbortController();
    state.categoryDraft=new Map(groups.map(group=>[group.id,group.hidden]));
    state.status="";state.categorySaving=true;this.renderManager();
    const current=()=>this.channelOwnerCurrent(state,generation)&&!controller.signal.aborted;
    try{
      if(state.guest){
        const hiddenGroups=groups.filter(group=>group.hidden).map(group=>group.name);
        await this.api('/preferences',{method:'PUT',body:JSON.stringify({hiddenGroups}),signal:controller.signal});
        if(!current())return;state.hiddenGroups=new Set(hiddenGroups);
      }else{
        const preferences=await LiveGuidePreferences.change({type:'groups',sourceId:state.sourceId,
          sources:state.sources.filter(source=>source.enabled!==false&&source.importLive!==false).map(source=>source.id),groups},{signal:controller.signal});
        if(!current())return;this.applyGuidePreferences(preferences);
      }
      state.managerOpen=false;state.status=state.guest?'Categories saved on this device.':'Category choices saved for this profile and its matched profiles.';
      this.savedChannels?.clear();
      if(state.savedGroup)await this.loadSavedChannels(state.savedGroup,state.guideStart,{force:true});
      else if(this.channelPages){this.channelPages.clear();await this.loadChannelPage(state.category,0);}
      if(current()){this.renderContent();this.container.querySelector('[data-live-action="guide-options"]')?.focus();}
    }catch(error){if(current()){state.status=error.message||'Category choices could not be saved. Try again.';this.renderContent();}}
    finally{if(current()){state.categorySaving=false;if(state.managerOpen)this.renderManager();}if(this.categoryPreferencesController===controller)this.categoryPreferencesController=null;}
  }
};
