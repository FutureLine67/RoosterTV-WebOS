import test from "node:test";
import assert from "node:assert/strict";
import {localStations} from "./localStations.js";
import {parseM3u} from "./liveTvParsers.js";
test("ZIP market maps station IDs, affiliate city and subchannels",()=>{
 const market={stations:[{callsign:"KMOV-TV",location:"St. Louis, MO",network:"CBS",channel:"4",subchannels:[{channel:"4.2",network:"MeTV"}]}]};
 const {channels}=parseM3u('#EXTM3U\n#EXTINF:-1 tvg-id="KMOV.us" tvg-logo="https://cdn.test/mark.png",Local HD\nhttps://test/live/49.m3u8');
 const [main,sub]=localStations(market,[...channels,{name:"CBS St Louis"},{name:"Chicago CBS"},{name:"St Louis MeTV"}]);
 assert.equal(main.hits.length,2);
 assert.equal(main.logo,"https://cdn.test/mark.png");
 assert.equal(sub.hits[0].name,"St Louis MeTV");
});
