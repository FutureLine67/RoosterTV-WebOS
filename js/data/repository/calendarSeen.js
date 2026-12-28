import {isWatchProgressCompleted} from "../../domain/model/watchProgress.js";
import {normalizeSiblingKey,validSiblingIds} from "../../core/tracking/libraryEntryFilters.js";
import {watchedItemIdentityValues,watchedItemMediaType} from "./watchedIdentity.js";

const compare=(a,b)=>a[0]-b[0]||a[1]-b[1];

// Android CalendarRepository.seenEpisodes: every saved position advances the
// furthest episode; completed progress and explicit history add watched marks.
export function calendarSeenMap(progress=[],watched=[]) {
  const result=new Map();
  function note(row,done) {
    const kind=String(row.contentType||row.type||"").toLowerCase()==="movie"?"movie":watchedItemMediaType(row);
    if(kind!=="series"&&kind!=="movie")return;
    const season=Number(row.season),episode=Number(row.episode);
    const position=kind==="series"&&row.season!=null&&row.episode!=null&&
      Number.isInteger(season)&&season>=0&&Number.isInteger(episode)&&episode>=0?[season,episode]:null;
    if(!position&&!(kind==="movie"&&done))return;
    for(const value of watchedItemIdentityValues(row)) {
      const id=normalizeSiblingKey(value);if(!id)continue;
      const key=kind+"|"+id;
      let seen=result.get(key);
      if(!seen){seen={furthest:null,marks:new Set()};result.set(key,seen)}
      if(position&&(!seen.furthest||compare(position,seen.furthest)>0))seen.furthest=position;
      if(done)seen.marks.add(position?position.join(":"):"0:0");
    }
  }
  for(const row of progress)note(row,isWatchProgressCompleted(row));
  for(const row of watched)note(row,true);
  return result;
}

export function calendarSeenStatus(item,seenMap,siblings={}) {
  const kind=item.contentType==="movie"?"movie":Number.isInteger(item.season)&&Number.isInteger(item.episode)?"series":"";
  if(!kind)return {watched:false,spoiler:false};
  const pos=kind==="movie"?[0,0]:[item.season,item.episode];
  let furthest=null,watched=false;
  for(const id of validSiblingIds(siblings,item.contentId)) {
    const seen=seenMap?.get(kind+"|"+id);if(!seen)continue;
    if(seen.marks.has(pos.join(":")))watched=true;
    if(seen.furthest&&(!furthest||compare(seen.furthest,furthest)>0))furthest=seen.furthest;
  }
  watched=watched||Boolean(furthest&&compare(pos,furthest)<0);
  const next=furthest&&((pos[0]===furthest[0]&&pos[1]===furthest[1]+1)||(pos[0]===furthest[0]+1&&pos[1]===1));
  return {watched,spoiler:Boolean(kind==="series"&&!watched&&furthest&&compare(pos,furthest)>0&&!next)};
}

export function calendarPrivateItem(item,seenMap,siblings,hideSpoilers=true) {
  const status=calendarSeenStatus(item,seenMap,siblings);
  const spoiler=hideSpoilers&&(status.spoiler||(!seenMap&&Number.isInteger(item.season)&&Number.isInteger(item.episode)));
  if(!spoiler)return {...item,watched:status.watched,spoiler:false};
  // Keep the series artwork and episode code, but never put the later episode's
  // title, still or summary into any Calendar view's DOM (including the hero).
  return {...item,watched:status.watched,spoiler:true,episodeTitle:"",thumbnail:null,episodeThumbnail:null,
    episodeDescription:"",description:"",summary:"",overview:""};
}
