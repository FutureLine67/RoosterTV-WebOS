export const LiveGuideSources={
  visibleGuideSources(){return this.state.sources.filter(source=>source.enabled!==false&&source.importLive!==false&&!this.state.hiddenPlaylists?.has(source.id));},
  nextGuideSource(direction){const sources=this.visibleGuideSources(),index=sources.findIndex(source=>source.id===this.state.sourceId);return sources[index+direction]||null;},
  renderGuideSources(categories,escape){
    const state=this.state;
    return this.visibleGuideSources().map(source=>{
      const selected=source.id===state.sourceId,expanded=selected&&!state.sourceGroupCollapsed;
      return `<button type="button" class="live-guide-category live-guide-source" data-live-action="guide-source" data-source="${escape(source.id)}" aria-expanded="${expanded}"><span>${expanded?'▾':'▸'} ${escape(source.name||'Playlist')}</span><small>${selected?categories.length:'Browse'}</small></button>`+
        (expanded?categories.map(category=>`<button type="button" class="live-guide-category${!state.savedGroup&&state.category===category.id?' is-active':''}" data-live-action="category" data-category="${escape(category.id)}"><span>${escape(category.name)}</span><small>${category.count??''}</small></button>`).join(''):'');
    }).join('');
  },
  async selectGuideSource(id,{all=false,last=false,direction=1}={}){
    const state=this.state,sources=this.visibleGuideSources();let index=sources.findIndex(source=>source.id===id);
    if(index<0)return;
    while(index>=0&&index<sources.length){
      state.calendarTarget="";state.guideAllSources=all;state.sourceGroupCollapsed=false;state.sourceId=sources[index].id;state.error='';
      const pending=this.loadSource({skipFirstPage:true}),generation=this.loadToken;await pending;
      if(!this.channelOwnerCurrent(state,generation))return;
      if(state.channelPageError||state.error)return;
      const groups=this.categories();state.guideCategoryId=(last?groups.at(-1):groups[0])?.id||'';
      await this.loadChannelPage('all',0,{last,direction});
      if(!this.channelOwnerCurrent(state,generation))return;
      if(!all||state.channels.length||state.channelPageError)return;
      // Empty playlists do not make All channels a dead end. Only the current
      // playlist/category page is retained while advancing in source order.
      index+=direction;
    }
  }
};
