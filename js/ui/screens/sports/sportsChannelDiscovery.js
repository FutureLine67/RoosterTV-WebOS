import {visitChannelCategories} from "./localChannelDiscovery.js";
import {matchSportsChannels} from "./channelMatching.js";

const identity=channel=>JSON.stringify([channel.sourceId,channel.id]);
const distinct=channels=>[...new Map(channels.map(channel=>[identity(channel),channel])).values()];
const words=value=>" "+String(value).toLowerCase().replace(/\+/g," plus ").replace(/[^a-z0-9]+/g," ").trim()+" ";
const rejected=["replay","replays","24 7","classic","vault","encore","highlights"];
export function matchNetworkChannels(network,channels) {
  return channels.filter(channel=>{
    const name=words(channel.name);
    return network.words.some(word=>name.includes(words(word)))&&![...network.exclude,...rejected].some(word=>name.includes(words(word)));
  }).slice(0,4);
}
export function sportsChannelKey(game) {
  const broadcasts=(game.broadcast||[]).map(value=>String(value).trim().toLowerCase()).filter(Boolean).sort();
  return JSON.stringify(broadcasts.length?broadcasts:[game.leagueShort,game.leagueName,...(game.teams||[]).map(team=>[team.name,team.abbr,team.shortName])]);
}

// One category in flight; four best feeds per broadcast/team rule and network.
// Games beyond the first 64 distinct rules are resolved when opened.
export async function discoverSportsChannels({games=[],networks=[],...options}) {
  const representatives=new Map();
  for(const game of games){const key=sportsChannelKey(game);if(representatives.size<64&&!representatives.has(key))representatives.set(key,game);}
  const matches=new Map([...representatives.keys()].map(key=>[key,[]]));
  const networkMatches=new Map(networks.map(network=>[network.id,[]]));
  const {failures}=await visitChannelCategories({...options,keep:batch=>{
    for(const [key,game] of representatives)matches.set(key,matchSportsChannels(game,distinct([...matches.get(key),...batch])));
    for(const network of networks)networkMatches.set(network.id,matchNetworkChannels(network,distinct([...networkMatches.get(network.id),...batch])));
  }});
  const current=options.current();
  return {channels:current?distinct([...matches.values(),...networkMatches.values()].flat()):[],matches:current?matches:new Map(),failures};
}
