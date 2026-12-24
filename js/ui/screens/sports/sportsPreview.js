import {GuidePreviewSession} from '../live/guidePreviewSession.js';
import {guidePreviewEngine} from '../live/guidePreviewEngine.js';
import {calendarScopeKey} from '../../../core/calendar/calendarScope.js';
import {SessionStore} from '../../../core/storage/sessionStore.js';
import {SUPABASE_URL} from '../../../config.js';
import {liveHlsProxyUrl} from '../../../core/streams/liveStreamUrl.js';

export const SportsPreview={
  stopSportsPreview(){
    const preview=this.sportsPreview;this.sportsPreview=null;
    preview?.stop();this.sportsPreviewPanel?.remove();this.sportsPreviewPanel=null;
    this.container?.querySelector('.sports-preview-active')?.classList.remove('sports-preview-active');
  },
  restoreSportsPreviewFocus(){
    const origin=this.sportsPreviewReturn;
    const buttons=[...this.container.querySelectorAll('[data-game]')];
    (buttons.find(node=>node.dataset.game===origin?.game&&node.dataset.myFocus===origin?.focus)||buttons.find(node=>node.dataset.game===origin?.game)||this.container.querySelector('[data-sports-action="my"]'))?.focus();
  },
  attachSportsPreview(){
    const panel=this.sportsPreviewPanel;if(!panel||!this.state)return;
    if(this.state.localMode||this.state.tables||this.state.networks||this.state.choosing){this.stopSportsPreview();return;}
    const target=this.container.querySelector('.sports-my-featured-main')||this.container.querySelector('#sports-content');
    if(!target)return;
    if(panel.parentNode!==target)target.prepend(panel);
    target.classList.add('sports-preview-active');
    if(this.sportsPreview?.ownsEngine)this.sportsPreview.engine.resize?.();
  },
  paintSportsPreview(){
    const status=this.sportsPreview?.state,panel=this.sportsPreviewPanel;if(!panel)return;
    panel.querySelector('[data-sports-action="preview-retry"]').hidden=status?.status!=='error';
    panel.querySelector('[data-sports-action="preview-fullscreen"]').disabled=status?.status==='error';
    panel.querySelector('[role="status"]').textContent=status?.status==='playing'?'Playing in window':status?.status==='error'?status.error:'Loading preview…';
  },
  async previewSportsChannel(sourceId,channelId,title){
    const state=this.state,owner=calendarScopeKey(),token=SessionStore.accessToken;
    const channel=[...state.channels,...[...(state.gameMatches?.values()||[])].flat()].find(item=>String(item.sourceId)===String(sourceId)&&String(item.id)===String(channelId));
    if(!channel)return;
    const originGame=this.container.querySelector('#sports-game-dialog')?.dataset.game;
    this.closeGame();this.stopSportsPreview();
    this.sportsPreviewReturn={game:originGame,focus:state.gameReturnFocus};
    const panel=document.createElement('section');panel.className='sports-preview-panel';
    panel.innerHTML='<div class="sports-preview-host"></div><div class="sports-preview-controls"><span role="status">Loading preview…</span><button class="live-tv-button" data-sports-action="preview-retry" hidden>Retry preview</button><button class="live-tv-button" data-sports-action="preview-fullscreen">Fullscreen</button><button class="live-tv-button" data-sports-action="preview-stop">Stop preview</button></div>';
    this.sportsPreviewPanel=panel;this.attachSportsPreview();
    const current=()=>this.state===state&&owner===calendarScopeKey()&&token===SessionStore.accessToken&&panel.isConnected;
    const preview=new GuidePreviewSession({engine:guidePreviewEngine(panel.querySelector('.sports-preview-host')),current,
      resolve:async(item,signal)=>{
        if(item.sourceType!=='xtream')return item.url;
        const data=await this.api(`/stream-ticket?playlistId=${encodeURIComponent(item.sourceId)}&kind=live&id=${encodeURIComponent(item.id)}&ext=m3u8`,{signal});
        return liveHlsProxyUrl(SUPABASE_URL,data.ticket);
      },
      onState:()=>this.paintSportsPreview(),
      onFullscreen:(url,item)=>{
        if(!current())return;
        this.stopSportsPreview();
        if(originGame){this.openGame(originGame);[...this.container.querySelectorAll('[data-sports-action="play"]')].find(button=>button.dataset.source===String(sourceId)&&button.dataset.channel===String(channelId))?.focus();}
        this.playChannel(item.sourceId,item.id,title,url);
      }
    });
    this.sportsPreview=preview;
    panel.querySelector('[data-sports-action="preview-fullscreen"]').focus();
    await preview.select(channel,JSON.stringify([sourceId,channelId]));
  }
};
