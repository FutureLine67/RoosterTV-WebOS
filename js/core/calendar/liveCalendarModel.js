import {addLocalDays,localDateKey} from "../util/episodeReleaseDate.js";

export function liveCalendarKind(item) {
  if(item.kind==="game" || item.contentType==="game")return "sports";
  if(item.contentType==="movie" || item.contentType==="airing")return "movies";
  return "shows";
}
export function liveCalendarDays(days,{tab="upcoming",kind="all",now=new Date()}={}) {
  const today=localDateKey(now),cutoff=localDateKey(addLocalDays(now,-14));
  return days.map(day=>({...day,items:day.items.filter(item=>{
    if(kind==="on-tv" ? !item.channelKey&&!item.guideHits?.length : kind!=="all"&&liveCalendarKind(item)!==kind)return false;
    const date=localDateKey(day.date);
    return tab==="recent" ? date>=cutoff&&date<=today&&Number(item.sortTimestamp)<=now.getTime():
      tab==="airing" ? date===today : date>=today;
  })})).filter(day=>day.items.length).sort((a,b)=>tab==="recent"?b.date-a.date:a.date-b.date);
}
export function liveCalendarPage(days,page=0,size=30) {
  const all=days.flatMap(day=>day.items.map(item=>({date:day.date,item})));
  const pages=Math.max(1,Math.ceil(all.length/size)),index=Math.max(0,Math.min(pages-1,page));
  const groups=[];
  for(const row of all.slice(index*size,(index+1)*size)){
    const key=localDateKey(row.date);let group=groups[groups.length-1];
    if(!group||group.key!==key){group={date:row.date,key,items:[]};groups.push(group)}group.items.push(row.item);
  }
  return {groups,page:index,pages,total:all.length};
}
export function liveCalendarWeek(date,firstDay=0) {
  return addLocalDays(date,-((date.getDay()-firstDay+7)%7));
}
