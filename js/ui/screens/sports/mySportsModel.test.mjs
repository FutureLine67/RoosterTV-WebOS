import test from 'node:test';
import assert from 'node:assert/strict';
import {mySportsModel,matchupStandings} from './mySportsModel.js';
const follows=Array.from({length:32},(_,i)=>({key:'team'+i,leagueId:'baseball/mlb',teamId:String(i),name:'Team '+i}));
const games=Array.from({length:500},(_,i)=>({id:String(i),leagueId:'baseball/mlb',state:'pre',start:new Date(1800000000000+i*60000).toISOString(),teams:[{id:String(i%32)},{id:String((i+1)%32)}]}));
test('My Sports bounds every row and team page while keeping later games reachable',()=>{
 const first=mySportsModel(games,follows);assert.equal(first.rows.length,8);assert.equal(first.teamPages,4);assert.equal(first.upcoming.items.length,6);
 assert.ok(first.rows.every(row=>row.items.length<=6));assert.equal(first.hero.id,'0');
 const next=mySportsModel(games,follows,{teamPage:3,rowStarts:{upcoming:6,team24:6},heroIndex:7});
 assert.equal(next.rows[0].team.key,'team24');assert.equal(next.upcoming.items[0].id,'6');assert.equal(next.hero.id,'7');
 assert.equal(next.rows[0].start,6);
});
test('Team filters use league identity and recent games follow live/upcoming',()=>{
 const live={...games[0],id:'live',state:'in'},past={...games[0],id:'past',state:'post'};
 const other={...games[0],id:'wrong-league',leagueId:'basketball/nba'};
 const value=mySportsModel([past,other,...games,live],follows,{teamKey:'team0'});
 assert.equal(value.hero.id,'live');assert.equal(value.rows.length,1);
 assert.ok(value.rows[0].items.every(game=>game.id!=='wrong-league'));assert.ok(value.upcoming.items.every(game=>game.state!=='post'));
});
test('Standings show each matchup team and the immediately preceding row',()=>{
 const rows=Array.from({length:12},(_,i)=>({id:String(i),name:'Team '+i,stats:{wins:String(i)}}));
 const result=matchupStandings([{name:'Division',rows}],{teams:[{id:'4'},{id:'10'}]});
 assert.deepEqual(result[0].rows.map(row=>row.id),['3','4','9','10']);
 assert.deepEqual(result[0].rows.filter(row=>row.selected).map(row=>row.rank),[5,11]);
});

test('Sport shortcuts filter the hero, upcoming games and team rows together',()=>{
 const baseball={...follows[0],sport:'Baseball'},hockey={...follows[1],sport:'Ice Hockey',leagueId:'hockey/nhl'};
 const ball={...games[0],sport:'Baseball'},puck={...games[1],sport:'Ice Hockey',leagueId:'hockey/nhl'};
 const result=mySportsModel([ball,puck],[baseball,hockey],{sport:'Ice Hockey',teamKey:baseball.key});
 assert.equal(result.hero.id,puck.id);assert.equal(result.upcoming.total,1);
 assert.deepEqual(result.rows.map(row=>row.team.key),[hockey.key]);
 assert.equal(mySportsModel([ball,puck],[baseball,hockey],{sport:'Tennis'}).hero,null);
});
