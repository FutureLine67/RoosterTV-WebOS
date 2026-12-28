import {importM3u} from "../../../liveTvParsers.js";

export const M3U_MOVIE_PAGE_SIZE = 60;

// Count categories first, then retain only one round-robin page. The parser
// yields every 128 entries; no complete array of movie models is retained.
export async function m3uMoviePage(text, {start=0, hidden=()=>false, current=()=>true}={}) {
  const counts = new Map();
  let total = 0, hiddenTotal = 0;
  await importM3u(text,current,false,batch=>{
    for (const item of batch) {
      if (item.kind !== "movie") continue;
      if (hidden(item)) { hiddenTotal++; continue; }
      counts.set(item.groupId,(counts.get(item.groupId)||0)+1);
      total++;
    }
  });
  const finalStart = Math.max(0,Math.floor((total-1)/M3U_MOVIE_PAGE_SIZE)*M3U_MOVIE_PAGE_SIZE);
  start = Math.min(finalStart,Math.max(0,Math.floor((Number(start)||0)/M3U_MOVIE_PAGE_SIZE)*M3U_MOVIE_PAGE_SIZE));
  if (!total) return {start:0,total,hiddenTotal,movies:[],categories:[]};
  const groups = [...counts];
  const beforeRound = round => groups.reduce((sum,[,count])=>sum+Math.min(round,count),0);
  let low = 0, high = groups.reduce((maximum,[,count])=>Math.max(maximum,count),0);
  while (low < high) {
    const middle = Math.ceil((low+high)/2);
    if (beforeRound(middle) <= start) low = middle; else high = middle-1;
  }
  const wanted = new Map();
  let ordinal = beforeRound(low);
  for (let round=low; ordinal < Math.min(total,start+M3U_MOVIE_PAGE_SIZE); round++) {
    for (const [group,count] of groups) {
      if (round >= count) continue;
      if (ordinal >= start && ordinal < start+M3U_MOVIE_PAGE_SIZE) {
        if (!wanted.has(group)) wanted.set(group,new Map());
        wanted.get(group).set(round,ordinal-start);
      }
      ordinal++;
    }
  }
  const movies = [], seen = new Map();
  await importM3u(text,current,false,batch=>{
    for (const item of batch) {
      if (item.kind !== "movie" || hidden(item)) continue;
      const index = seen.get(item.groupId)||0;
      seen.set(item.groupId,index+1);
      const position = wanted.get(item.groupId)?.get(index);
      if (position != null) movies[position] = item;
    }
  });
  return {start,total,hiddenTotal,movies,categories:[...counts.keys()]};
}
