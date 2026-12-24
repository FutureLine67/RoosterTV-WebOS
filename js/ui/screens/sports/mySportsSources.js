import {calendarTeams,createCalendarSportsSources} from "../../../core/calendar/calendarSportsSources.js";

// Share the bounded public team-schedule transport with Calendar. Unlike a
// three-day scoreboard, this includes the next games of out-of-season teams.
export function createMySportsSources({leagues,source=createCalendarSportsSources()}={}) {
  return {
    async loadTeamPage(follow,options={}) {
      const [team]=calendarTeams([{l:follow.leagueId,id:follow.teamId||follow.abbr,n:follow.name,logo:follow.logo}],leagues);
      if(!team)throw new Error("This team has no supported schedule.");
      const page=await source.loadTeamPage(team,options);
      return {...page,fullSchedule:true,items:page.items.map(game=>({...game,id:game.leagueId+":"+game.id}))};
    },
    async load(follows,{signal,force=false,current=()=>true}={}) {
      if (!current()) throw new DOMException("Cancelled","AbortError");
      const teams=calendarTeams(follows.map(team=>({l:team.leagueId,id:team.teamId||team.abbr,
        n:team.name,logo:team.logo})),leagues);
      const check=()=>{if(!current())throw new DOMException("Cancelled","AbortError");};
      const result=await source.load(teams,{signal,force,onGames:check});
      check();
      return {...result,games:result.games.map(game=>({...game,id:game.leagueId+":"+game.id}))};
    }
  };
}
