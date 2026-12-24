import test from "node:test";
import assert from "node:assert/strict";
import { matchSportsChannels } from "./channelMatching.js";

function matches(broadcast, names) {
  return matchSportsChannels({broadcast, teams:[]}, names.map(name=>({name}))).map(channel=>channel.name);
}

test("ESPN subscription and numbered networks remain distinct", () => {
  const channels = ["US: ESPN HD", "US: ESPN+ 4K", "ESPN Plus", "ESPN 2", "ESPN U", "ESPN News", "ESPN Deportes"];
  assert.deepEqual(matches(["ESPN+"], channels), ["ESPN Plus", "US: ESPN+ 4K"]);
  assert.deepEqual(matches(["ESPN"], channels), ["US: ESPN HD"]);
  assert.deepEqual(matches(["ESPN2"], channels), ["ESPN 2"]);
  assert.deepEqual(matches(["ESPNU"], channels), ["ESPN U"]);
});

test("local FOX excludes other FOX services, with FS1 and FS2 aliases", () => {
  const channels = ["FOX News", "FOX Business", "FOX Weather", "FOX Deportes", "FOX Sports 1", "FOX Sports 2", "KTVI FOX HD"];
  assert.deepEqual(matches(["FOX"], channels), ["KTVI FOX HD"]);
  assert.deepEqual(matches(["FS1"], channels), ["FOX Sports 1"]);
  assert.deepEqual(matches(["FS2"], channels), ["FOX Sports 2"]);
});

test("broadcasters use channel names, without unrelated source/group matches", () => {
  const channels = [{name:"Comedy Central",group:"FOX | US Sports",sourceName:"ESPN+"}, {name:"KCBS CBS"}, {name:"CBS Sports Network"}, {name:"CBS News"}];
  assert.deepEqual(matchSportsChannels({broadcast:["CBS"],teams:[]},channels).map(c=>c.name), ["KCBS CBS"]);
  assert.deepEqual(matches(["CBSSN"], channels.map(c=>c.name)), ["CBS Sports Network"]);
});

test("unknown regional networks require every distinctive word", () => {
  assert.deepEqual(matches(["FanDuel Sports Network - Detroit"], ["FanDuel Detroit HD", "FanDuel Midwest", "Detroit Local", "Sports Network"]), ["FanDuel Detroit HD"]);
  assert.deepEqual(matches(["NESN"], ["NESN HD", "NESNplus", "ESPN"]), ["NESN HD"]);
});

test("replay services and separator banners never become game channels", () => {
  assert.deepEqual(matches(["NFL Network"], ["NFLN HD", "NFL Network Replay", "NFL Network Highlights", "##### NFL Network #####"]), ["NFLN HD"]);
  assert.deepEqual(matches(["Sky Sports Main Event"], ["Sky Sports 1 HD", "Sky Sports Football", "Sky Sports Main Event"]), ["Sky Sports 1 HD", "Sky Sports Main Event"]);
});

test("broadcastless fallback is retained and results stay bounded", () => {
  const game={broadcast:[],leagueShort:"NBA",teams:[]};
  const channels=Array.from({length:8},(_,i)=>({name:`NBA ${i}`}));
  assert.equal(matchSportsChannels(game,channels).length,4);
  assert.deepEqual(matches(["Unknown Network"], channels.map(c=>c.name)), []);
});
