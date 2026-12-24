// One owner and one decoder. Focus changes never call select or start playback.
export class GuidePreviewSession {
  constructor({resolve,engine,current,onState=()=>{},onFullscreen,timeoutMs=20000}) {
    Object.assign(this,{resolve,engine,current,onState,onFullscreen,timeoutMs});
    this.sequence=0;this.state={status:"idle",key:"",channel:null,url:""};
  }

  emit(status,error="") {
    this.state={...this.state,status,error};this.onState(this.state);
  }

  stop() {
    this.sequence++;this.controller?.abort();clearTimeout(this.timer);clearInterval(this.ownerTimer);
    this.controller=null;this.pendingFullscreen=false;
    if(this.ownsEngine){this.ownsEngine=false;this.engine.stop();}
    this.state={status:"idle",key:"",channel:null,url:""};this.onState(this.state);
  }

  fullscreen() {
    if(!this.current()||!this.state.key)return;
    if(!this.state.url){this.pendingFullscreen=true;return;}
    const {url,channel}=this.state;this.stop();this.onFullscreen(url,channel);
  }

  async select(channel,key) {
    if(!this.current())return;
    if(this.state.key===key&&["loading","playing"].includes(this.state.status)){this.fullscreen();return;}
    this.stop();const sequence=this.sequence;
    this.controller=new AbortController();const controller=this.controller;
    const active=()=>sequence===this.sequence&&this.current()&&!controller.signal.aborted;
    this.state={status:"loading",key,channel:{...channel},url:""};this.onState(this.state);
    this.ownerTimer=setInterval(()=>{if(!this.current())this.stop();},500);
    const fail=message=>{
      if(!active())return;
      const failed={...this.state};this.stop();this.state=failed;this.emit("error",message);
    };
    this.timer=setTimeout(()=>fail("Preview timed out. Press OK to retry."),this.timeoutMs);
    try {
      const url=await this.resolve(channel,controller.signal);
      if(!active())return;
      if(!url)throw new Error("This channel has no playable link.");
      this.state.url=url;
      if(this.pendingFullscreen){this.fullscreen();return;}
      this.ownsEngine=true;
      await this.engine.start(url,channel,{
        playing:()=>{if(active()){clearTimeout(this.timer);this.emit("playing");}},
        error:()=>fail("Preview could not play. Press OK to retry.")
      });
    } catch(error) {
      if(active())fail(error?.message||"Preview could not play. Press OK to retry.");
    }
  }
}
