import test from "node:test";
import assert from "node:assert/strict";
import {localStations} from "./localStations.js";
import {parseM3u} from "./liveTvParsers.js";
test("ZIP market maps main station feeds by station ID and affiliate city",()=>{
 const market={stations:[{callsign:"KMOV-TV",location:"St. Louis, MO",network:"CBS",channel:"4",subchannels:[{channel:"4.2",network:"MeTV"}]}]};
 const {channels}=parseM3u('#EXTM3U\n#EXTINF:-1 tvg-id="KMOV.us" tvg-logo="https://cdn.test/mark.png",Local HD\nhttps://test/live/49.m3u8');
 const cards=localStations(market,[...channels,{name:"CBS St Louis"},{name:"Chicago CBS"},{name:"St Louis MeTV"}]);
 assert.equal(cards.length,1);
 assert.equal(cards[0].hits.length,2);
 assert.equal(cards[0].logo,"https://cdn.test/mark.png");
 assert.equal(cards[0].title,"CBS  KMOV-TV");
});

test("Android call suffixes, alias groups and geography rank exact station first",()=>{
 const market={stations:[{callsign:"KSDK-TV",channel:"5",network:"NBC",location:"Saint Louis, MO",distance:"about 17 miles away"}]};
 const channels=[{name:"NBC",group:"St Louis"},{name:"KSDK HD"},{name:"KSDKDT2"},{name:"NBC Chicago"},{name:"NBC"}];
 const row=localStations(market,channels)[0];
 assert.deepEqual(row.hits.map(c=>c.name),["KSDK HD","NBC"]);
 assert.match(row.location,/17 miles/);
});
test("matched stations keep market order regardless of feed count; duplicate rows collapse",()=>{
 const a={callsign:"KAAA",channel:"1",network:"ABC"},b={callsign:"KBBB",channel:"2",network:"CBS"};
 const rows=localStations({stations:[a,b,a,{callsign:"KCCC",channel:"3"}]},[{name:"KBBB HD"},{name:"KBBB SD"},{name:"KAAA HD"}]);
 assert.deepEqual(rows.map(r=>r.call),["KAAA","KBBB","KCCC"]);
 assert.deepEqual(rows.map(r=>r.hits.length),[1,2,0]);
});
test("subchannel suffixes and generic networks do not create unrelated matches",()=>{
 const rows=localStations({stations:[{callsign:"KMOV-TV",channel:"4.2",network:"MeTV",sub:true}]},[{name:"KMOV HD"},{name:"KMOVDT2"},{name:"Chicago MeTV"}]);
 assert.deepEqual(rows[0].hits.map(c=>c.name),["KMOVDT2"]);
 assert.equal(localStations({stations:[{callsign:"KXXX",network:"Independent",location:"St Louis"}]},[{name:"Independent St Louis"}])[0].hits.length,0);
});
