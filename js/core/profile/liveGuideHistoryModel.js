export function createLiveGuideHistory({context,change}){
  const saved=new WeakSet(),pending=new WeakSet();
  return async player=>{
    const params=player.params,owner=params?.liveHistoryOwner,key=params?.liveChannelKey;
    if(params?.itemType!=='live'||!key||!owner||saved.has(params)||pending.has(params))return;
    const now=context();
    if(owner.user!==now.user||owner.session!==now.session||owner.profile!==now.profile||owner.authenticated!==now.authenticated)return;
    pending.add(params);
    try{
      await change({type:'watched',key,addToRecent:params.liveAddToRecent!==false});saved.add(params);
    }catch{/* A later genuine playing event can retry without interrupting TV. */}
    finally{pending.delete(params);}
  };
}
