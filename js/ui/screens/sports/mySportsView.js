import {mySportsModel,matchupStandings,followsGame} from './mySportsModel.js';
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const color=value=>/^#[0-9a-f]{6}$/i.test(value||'')?value:'#34353c';
const homeFirst=new Set(['Football','Rugby','Cricket','Aussie Rules','Handball']);
const sides=game=>homeFirst.has(game.sport)?[game.home,game.away]:[game.away,game.home];
const logo=team=>team.logo?`<img src="${escape(team.logo)}" alt="" loading="lazy" decoding="async">`:`<span>${escape(team.abbr||team.name.slice(0,3))}</span>`;

export function renderMySports(state,dateLabel) {
  const model=mySportsModel(state.games,state.follows,{teamKey:state.teamKey,sport:state.mySport||'all',teamPage:state.myTeamPage,
    rowStarts:state.myRowStarts,rowPages:state.myRowPages,heroIndex:state.myHeroIndex});
  const followed=(game,side)=>state.follows.some(team=>followsGame({...game,teams:[side]},team));
  const score=(game,side)=>!state.hideScores&&game.state!=='pre'?`<b>${escape(side.score)}</b>`:'';
  const card=(game,key)=>`<button class="sports-my-card" data-sports-action="game" data-game="${escape(game.id)}" data-my-focus="${escape(key+'|'+game.id)}">
    <span class="sports-my-card-head">${escape(game.leagueName)}<small>${game.state==='in'?'LIVE':game.state==='post'?'FINAL':''}</small></span>
    ${sides(game).map(side=>`<span class="sports-my-side" style="background:linear-gradient(90deg,${color(side.color)},#303137)"><span class="sports-my-logo">${logo(side)}</span><strong>${escape(side.shortName||side.name)}${followed(game,side)?'<i>★</i>':''}</strong>${score(game,side)}</span>`).join('')}
    <span class="sports-my-card-foot"><strong>${escape(dateLabel(game.start))}</strong><span>${escape(game.venue)}</span><small>${escape(game.broadcast[0]||'')}</small></span></button>`;
  const row=(value,title,team)=>`<section class="sports-my-row" data-my-row="${escape(value.key)}"><header>
    <h2>${team?`<span class="sports-my-row-logo">${logo(team)}</span>`:'<span class="sports-my-live-dot"></span>'}${escape(title)}</h2>
    <span>${value.total} games</span>
    ${team?`<button class="live-tv-button" data-sports-action="my-full-schedule" data-row="${escape(value.key)}">${value.fullSchedule?'Refresh schedule':'Full schedule'}</button>`:''}
    ${value.start?`<button class="live-tv-button" data-sports-action="my-row-prev" data-row="${escape(value.key)}" aria-label="Previous ${escape(title)} games">‹</button>`:''}
    ${value.start+value.items.length<value.total?`<button class="live-tv-button" data-sports-action="my-row-next" data-row="${escape(value.key)}" aria-label="Next ${escape(title)} games">›</button>`:''}
    </header>${state.myRowStatus?.key===value.key?`<p class="live-tv-status" role="status">${escape(state.myRowStatus.text)}</p>`:""}<div class="sports-my-row-games">${value.items.map(game=>card(game,value.key)).join('')||'<p class="live-tv-status">No games in the available schedule.</p>'}</div></section>`;
  const hero=model.hero;
  let featured='';
  if(hero){
    const nextFor=state.follows.find(team=>followsGame(hero,team));
    const groups=state.tableLeague?.id===hero.leagueId?matchupStandings(state.standings||[],hero):[];
    const standings=groups.map(group=>{
      const preferred=['wins','losses','winPercent','gamesBehind'];
      const columns=preferred.map(key=>group.columns.find(column=>column.key===key)).filter(Boolean);
      const shown=columns.length?columns:group.columns.slice(0,4);
      return `<section><h3>${escape(group.name)}</h3><table><thead><tr><th>Team</th>${shown.map(column=>`<th>${escape(column.label)}</th>`).join('')}</tr></thead><tbody>${group.rows.map(entry=>`<tr class="${entry.selected?'is-followed':''}"><th><span>${entry.rank}</span> ${escape(entry.name)}</th>${shown.map(column=>`<td>${escape(entry.stats[column.key]||'—')}</td>`).join('')}</tr>`).join('')}</tbody></table></section>`;
    }).join('');
    featured=`<div class="sports-my-featured"><div class="sports-my-featured-main">
      <button class="sports-my-hero" data-sports-action="game" data-game="${escape(hero.id)}" data-my-focus="hero">
        <span class="sports-my-hero-tag">${hero.state==='in'?'LIVE':hero.state==='post'?'RECENT':`NEXT FOR ${escape(nextFor?.name||'YOUR TEAM')}`} · ${escape(dateLabel(hero.start))}</span>
        <span class="sports-my-hero-sides">${sides(hero).map(side=>`<span style="background:linear-gradient(120deg,${color(side.color)},#303137)"><span class="sports-my-hero-logo">${logo(side)}</span><strong>${escape(side.shortName||side.name)}</strong>${score(hero,side)}</span>`).join('')}</span>
        <span class="sports-my-hero-at">${homeFirst.has(hero.sport)?'VS':'AT'}</span>
        <span class="sports-my-hero-foot">${escape(hero.leagueName)} · ${escape(dateLabel(hero.start))} · ${escape(hero.venue)}</span>
      </button><div class="sports-my-hero-nav"><button class="live-tv-button" data-sports-action="my-hero-prev" ${model.heroIndex===0?'disabled':''} aria-label="Previous featured game">‹</button><span>${model.heroIndex+1} / ${model.heroCount}</span><button class="live-tv-button" data-sports-action="my-hero-next" ${model.heroIndex+1>=model.heroCount?'disabled':''} aria-label="Next featured game">›</button></div></div>
      <aside class="sports-my-standings"><button data-sports-action="tables" class="sports-my-table-title">${escape(hero.leagueName)} table</button>${standings||`<p class="live-tv-status">${escape(state.tableStatus||'No matchup standings available.')}</p>`}</aside></div>`;
  }
  return {hero,model,html:`${featured}${model.upcoming.total?row(model.upcoming,'Live & Upcoming'):''}${model.rows.map(value=>row(value,value.team.name,value.team)).join('')}
    ${model.teamPages>1?`<div class="sports-my-team-pages">${model.teamPage>0?'<button class="live-tv-button" data-sports-action="my-teams-prev">Previous teams</button>':''}<span>Teams page ${model.teamPage+1} of ${model.teamPages}</span>${model.teamPage+1<model.teamPages?'<button class="live-tv-button" data-sports-action="my-teams-next">More teams</button>':''}</div>`:''}`};
}
