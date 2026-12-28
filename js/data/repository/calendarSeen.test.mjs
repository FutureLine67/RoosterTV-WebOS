import test from "node:test";
import assert from "node:assert/strict";
import {calendarSeenMap,calendarSeenStatus,calendarPrivateItem} from "./calendarSeen.js";

const episode=(season,number,extra={})=>({contentId:"tt1",contentType:"series",season,episode:number,...extra});

test("Android seen positions distinguish watched, next episode, next season and spoilers",()=>{
  const seen=calendarSeenMap([{...episode(2,3),positionMs:100,durationMs:1000}],[]);
  for(const [season,number,watched,spoiler] of [[1,9,true,false],[2,2,true,false],[2,3,false,false],
    [2,4,false,false],[2,5,false,true],[3,1,false,false],[3,2,false,true],[4,1,false,true]]){
    assert.deepEqual(calendarSeenStatus(episode(season,number),seen),{watched,spoiler});
  }
  assert.equal(calendarSeenStatus(episode(2,3),calendarSeenMap([],[episode(2,3)])).watched,true);
  assert.equal(calendarSeenStatus(episode(2,3),calendarSeenMap([{...episode(2,3),progressPercent:90}],[])).watched,true);
  const provider=calendarSeenMap([{...episode(2,3),progressPercent:99,source:"simkl_playback"}],[]);
  assert.equal(calendarSeenStatus(episode(2,3),provider).watched,false);
});

test("Movie marks, identity aliases and history remain scoped by media kind",()=>{
  const seen=calendarSeenMap([{contentId:"tmdb:42",contentType:"movie",season:0,episode:0,progressPercent:95}],
    [{contentId:"tt1",contentType:"series",season:1,episode:2,imdbId:"tt99"}]);
  assert.equal(calendarSeenStatus({contentId:"tmdb:42",contentType:"movie"},seen).watched,true);
  assert.equal(calendarSeenStatus(episode(1,1,{contentId:"tmdb:42"}),seen).watched,false);
  assert.equal(calendarSeenStatus(episode(1,2,{contentId:"tt99"}),seen).watched,true);
  assert.equal(calendarSeenStatus(episode(1,2,{contentId:"tmdb:9"}),seen,{"tmdb:9":["tt1"]}).watched,true);
  assert.deepEqual(calendarSeenStatus({contentId:"air|tt1",contentType:"airing"},seen),{watched:false,spoiler:false});
});

test("Spoiler privacy removes later titles, stills and summaries without mutating cached dates",()=>{
  const raw=episode(1,5,{name:"Show",episodeTitle:"Later reveal",thumbnail:"still",episodeThumbnail:"still",
    description:"Plot",episodeDescription:"Plot",background:"series-art",poster:"series-poster"});
  const seen=calendarSeenMap([episode(1,2)],[]);
  const hidden=calendarPrivateItem(raw,seen,{},true);
  for(const key of ["episodeTitle","description","episodeDescription"])assert.equal(hidden[key],"");
  assert.equal(hidden.thumbnail,null);assert.equal(hidden.episodeThumbnail,null);assert.equal(hidden.background,"series-art");
  assert.equal(raw.episodeTitle,"Later reveal");assert.equal(raw.thumbnail,"still");
  assert.equal(calendarPrivateItem(raw,seen,{},false).episodeTitle,"Later reveal");
  assert.equal(calendarPrivateItem(raw,null,{},true).episodeTitle,"");
  assert.equal(calendarPrivateItem(raw,new Map(),{},true).episodeTitle,"Later reveal","Loaded empty history matches Android's unknown-show behavior");
});
