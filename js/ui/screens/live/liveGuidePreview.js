import {GuidePreviewSession} from "./guidePreviewSession.js";
import {guidePreviewEngine} from "./guidePreviewEngine.js";
import {liveChannelIdentity} from '../../../core/calendar/liveChannelIdentity.js';

export const LiveGuidePreview = {
  bindGuidePreview() {
    this.guideFocusHandler=event=>{
      const node=event.target.closest('[data-id][data-live-action]');
      if(!node||!this.state||!this.findChannel(node.dataset.id))return;
      this.state.guideFocusedId=node.dataset.id;
      this.state.guideFocusedStart=Number(node.dataset.start)||0;
      this.paintGuideHeader();
    };
    this.container.addEventListener('focusin',this.guideFocusHandler);
  },

  stopGuidePreview() { this.guidePreview?.stop();this.guidePreview=null; },

  async previewChannel(channel) {
    const state=this.state,generation=this.loadToken;
    if(!this.channelOwnerCurrent(state,generation))return;
    if(!this.guidePreview){
      this.guidePreview=new GuidePreviewSession({
        engine:guidePreviewEngine(this.container.querySelector('#live-guide-preview')),
        current:()=>this.channelOwnerCurrent(state,generation)&&state.tab==='guide',
        resolve:(item,signal)=>(item.sourceType||this.sourceType())==='xtream'?this.streamTicket('live',item.providerId||item.id,'m3u8',signal,item.sourceId||state.sourceId):item.url,
        onState:()=>{if(this.state===state)this.paintGuidePreviewStatus();},
        onFullscreen:(url,item)=>{if(this.channelOwnerCurrent(state,generation))this.openPlayer(url,item.name,{isLive:true,
          liveChannelKey:liveChannelIdentity(item.sourceId||state.sourceId,item),liveAddToRecent:!/(?:\bxxx\b|\badult\b|\bporn)/i.test([item.group,item.name].join(' '))});}
      });
    }
    const selected=this.guidePreview.select(channel,JSON.stringify([channel.sourceId||state.sourceId,channel.id]));
    if(!this.displayValue('show_preview'))this.guidePreview.fullscreen();
    await selected;
  },

  paintGuidePreviewStatus() {
    const node=this.container?.querySelector('#live-guide-preview-status');if(!node)return;
    const preview=this.guidePreview?.state;
    node.textContent=preview?.status==='playing'?'Press OK again for fullscreen':preview?.status==='loading'?'Loading preview…':preview?.status==='error'?preview.error:'Press OK on a channel to preview';
    node.classList.toggle('is-playing',preview?.status==='playing');
    this.container.querySelector('#live-guide-stop-preview').hidden=!preview||preview.status==='idle';
  },

  paintGuideHeader() {
    const header=this.container?.querySelector('#live-guide-header');if(!header||!this.state)return;
    header.hidden=this.state.tab!=='guide';
    this.container.classList.toggle('live-guide-active',this.state.tab==='guide');
    if(header.hidden)return;
    const channel=this.findChannel(this.state.guideFocusedId)||this.state.channels[0];
    const programme=channel&&(this.state.guideFocusedStart
      ?this.programsFor(channel).find(item=>item.start.getTime()===this.state.guideFocusedStart)
      :this.programFor(channel,new Date()));
    const put=(id,value)=>{header.querySelector(id).textContent=value;};
    put('#live-guide-header-channel',channel?.name||'Live TV');
    put('#live-guide-header-title',programme?.title ? programme.title+(this.displayValue('show_episode_numbers')&&programme.episode?' · '+programme.episode:'') : channel?.name||'Choose a channel');
    const tags=[];
    if(this.displayPart('tags')&&programme&&programme.start<=new Date()&&programme.stop>new Date())tags.push('LIVE');
    if(this.displayPart('category')&&programme?.category)tags.push(programme.category);
    if(this.displayValue('show_playlist_in_info')){const source=this.state.sources.find(item=>item.id===(channel?.sourceId||this.state.sourceId));if(source?.name)tags.push(source.name);}
    put('#live-guide-header-category',tags.join(' · '));
    put('#live-guide-header-description',programme?.description||'No program information');
    const clock=date=>this.guideTime(date);
    put('#live-guide-header-time',programme?[this.displayPart('time')?`${clock(programme.start)} – ${clock(programme.stop)}`:'',this.displayPart('left')&&programme.start<=new Date()&&programme.stop>new Date()?Math.ceil((programme.stop-Date.now())/60000)+' min left':''].filter(Boolean).join(' · '):'');
    const progress=header.querySelector('progress');progress.hidden=!programme||!this.displayPart('progress');
    if(programme)progress.value=Math.max(0,Math.min(1,(Date.now()-programme.start.getTime())/(programme.stop-programme.start)));
    const logo=header.querySelector('#live-guide-header-logo');
    const artwork=(this.displayValue('show_posters')?programme?.poster:'')||(this.displayPart('channel')?channel?.logo:'');
    if(artwork){if(logo.getAttribute('src')!==artwork)logo.src=artwork;logo.hidden=false;}else{logo.hidden=true;logo.removeAttribute('src');}
    logo.parentElement.hidden=!artwork;
    for(const [part,id] of [['channel','channel'],['title','title'],['description','description']])header.querySelector('#live-guide-header-'+id).hidden=!this.displayPart(part);
    this.paintGuidePreviewStatus();
  }
};
