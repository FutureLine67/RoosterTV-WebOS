import {LiveGuidePreferences} from '../../../core/profile/liveGuidePreferences.js';
import {liveChannelIdentity} from '../../../core/calendar/liveChannelIdentity.js';

export const LiveGuideFavorites={
  paintGuideFavorite(selected){
    if(this.state?.selectedProgramme!==selected)return;
    const button=this.container?.querySelector('[data-live-action="favorite-programme"]');
    if(button){button.setAttribute('aria-disabled',String(Boolean(selected.favoriteBusy)));button.textContent=selected.favoriteBusy?'Loading favorites…':selected.favorite===undefined?'Retry favorites':selected.favorite?'Remove from favorites':'Add to favorites';}
    const status=this.container?.querySelector('#live-tv-manager [role="status"]');
    if(status)status.textContent=selected.status||'';
  },
  async updateGuideFavorite(change=false){
    const state=this.state,selected=state?.selectedProgramme,generation=this.loadToken;
    if(!selected||selected.favoriteBusy||!this.channelOwnerCurrent(state,generation))return;
    this.favoriteController?.abort();const controller=this.favoriteController=new AbortController();
    const current=()=>this.channelOwnerCurrent(state,generation)&&state.selectedProgramme===selected&&!controller.signal.aborted;
    const key=liveChannelIdentity(selected.channel.sourceId||state.sourceId,selected.channel),desired=!selected.favorite,updating=change&&selected.favorite!==undefined;
    selected.favoriteBusy=true;this.paintGuideFavorite(selected);
    try{
      const prefs=updating
        ?await LiveGuidePreferences.change({type:'favorite',key,value:desired},{signal:controller.signal})
        :await LiveGuidePreferences.load({signal:controller.signal});
      if(!current())return;
      selected.favorite=prefs.favorites.includes(key);
      if(change)selected.status=updating?(selected.favorite?'Added to favorites':'Removed from favorites'):'';
    }catch(error){if(current()&&error.name!=='AbortError')selected.status=error.message;}
    finally{if(current()){selected.favoriteBusy=false;this.paintGuideFavorite(selected);}if(this.favoriteController===controller)this.favoriteController=null;}
  }
};
