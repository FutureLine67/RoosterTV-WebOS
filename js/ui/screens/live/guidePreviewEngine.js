import {PlayerController} from "../../../core/player/playerController.js";

// Borrow the application's existing video and native AVPlay object. They return
// to the fullscreen player before navigation; no second media engine is created.
export function guidePreviewEngine(host) {
  let borrowed=[],playing,error;
  const resize=()=>{
    const r=host.getBoundingClientRect();
    PlayerController.setAvPlayDisplayRect({x:r.left,y:r.top,width:r.width,height:r.height},"PLAYER_DISPLAY_MODE_LETTER_BOX",{honorRect:true});
  };
  return {
    resize,
    async start(url,channel,events) {
      const video=PlayerController.video;
      if(!video)throw new Error("The TV player is not ready. Try again.");
      for(const node of [video,document.getElementById("avPlayerObject")].filter(Boolean)){
        borrowed.push({node,parent:node.parentNode,next:node.nextSibling,style:node.getAttribute("style")});
        node.removeAttribute("style");host.appendChild(node);
      }
      playing=()=>{resize();events.playing();};error=()=>events.error();
      video.addEventListener("playing",playing);video.addEventListener("error",error);
      window.addEventListener("resize",resize);
      window.addEventListener("scroll",resize,{capture:true});
      resize();PlayerController.currentPlaybackIsLive=true;
      await PlayerController.play(url,{itemType:"live",title:channel.name,mediaSourceType:/\.ts(?:[?#]|$)/i.test(url)?"video/mp2t":"application/vnd.apple.mpegurl"});
    },
    stop() {
      const video=PlayerController.video;
      video?.removeEventListener("playing",playing);video?.removeEventListener("error",error);
      window.removeEventListener("resize",resize);
      window.removeEventListener("scroll",resize,{capture:true});
      PlayerController.stop({forceCloudSync:false,allowCloudSync:false,flushProgress:false});
      // Restore in reverse order because one borrowed node may be the other's
      // saved nextSibling in the fullscreen container.
      for(const {node,parent,next,style} of borrowed.reverse()){
        if(parent)parent.insertBefore(node,next?.parentNode===parent?next:null);
        if(style==null)node.removeAttribute("style");else node.setAttribute("style",style);
      }
      borrowed=[];PlayerController.avplayDisplayRect=null;
    }
  };
}
