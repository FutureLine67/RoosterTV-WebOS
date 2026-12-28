export const MY_SPORTS_ROW_SIZE=6;
export const MY_SPORTS_TEAM_PAGE=8;

export function followsGame(game,team) {
  return game.leagueId===team.leagueId && game.teams.some(side=>{
    if(side.id&&team.teamId)return side.id===team.teamId;
    return Boolean(side.abbr&&team.abbr&&side.abbr.toUpperCase()===team.abbr.toUpperCase()) ||
      String(side.name).toLowerCase()===String(team.name).toLowerCase();
  });
}

export function mySportsModel(games,follows,{teamKey='all',sport='all',teamPage=0,rowStarts={},rowPages={},heroIndex=0}={}) {
  const order={in:0,pre:1,post:2};
  games=sport==='all'?games:games.filter(game=>game.sport===sport);
  follows=sport==='all'?follows:follows.filter(team=>team.sport===sport);
  const sorted=[...games].sort((a,b)=>(order[a.state]??3)-(order[b.state]??3) ||
    (a.state==='post' ? Date.parse(b.start)-Date.parse(a.start) : Date.parse(a.start)-Date.parse(b.start)));
  const selected=follows.find(team=>team.key===teamKey);
  const visible=selected?sorted.filter(game=>followsGame(game,selected)):sorted;
  const upcoming=visible.filter(game=>game.state!=='post');
  const page=(items,key)=>{
    const end=Math.max(0,Math.floor((items.length-1)/MY_SPORTS_ROW_SIZE)*MY_SPORTS_ROW_SIZE);
    const start=Math.min(end,Math.max(0,Math.floor((Number(rowStarts[key])||0)/MY_SPORTS_ROW_SIZE)*MY_SPORTS_ROW_SIZE));
    return {key,start,total:items.length,items:items.slice(start,start+MY_SPORTS_ROW_SIZE)};
  };
  const teams=selected?[selected]:follows;
  const pages=Math.max(1,Math.ceil(teams.length/MY_SPORTS_TEAM_PAGE));
  teamPage=Math.max(0,Math.min(pages-1,Math.floor(Number(teamPage)||0)));
  const featured=upcoming.length?upcoming:visible;
  heroIndex=Math.max(0,Math.min(featured.length-1,Math.floor(Number(heroIndex)||0)));
  return {hero:featured[heroIndex]||null,heroIndex,heroCount:featured.length,
    upcoming:page(upcoming,'upcoming'),teamPage,teamPages:pages,
    rows:teams.slice(teamPage*MY_SPORTS_TEAM_PAGE,(teamPage+1)*MY_SPORTS_TEAM_PAGE).map(team=>({
      team,...(rowPages[team.key]?{...rowPages[team.key],key:team.key}:page(visible.filter(game=>followsGame(game,team)),team.key))
    }))};
}

export function matchupStandings(groups,game) {
  if(!game)return [];
  const ids=new Set(game.teams.map(team=>team.id));
  return groups.flatMap(group=>{
    const selected=new Set();
    group.rows.forEach((row,index)=>{if(ids.has(row.id)){selected.add(Math.max(0,index-1));selected.add(index);}});
    return selected.size?[{...group,rows:[...selected].sort((a,b)=>a-b).map(index=>({...group.rows[index],rank:index+1,selected:ids.has(group.rows[index].id)}))}]:[];
  }).slice(0,2);
}
