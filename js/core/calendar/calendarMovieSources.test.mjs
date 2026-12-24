import test from "node:test";
import assert from "node:assert/strict";
import {calendarMovieDates,calendarMovieItems,mergeCalendarMovies,createCalendarMovieSources} from "./calendarMovieSources.js";

const now=new Date(2026,11,18,12).getTime();
const releases={results:[{iso_3166_1:"US",release_dates:[{type:1,release_date:"2026-12-17"},{type:2,release_date:"2026-12-20"},{type:3,release_date:"2026-12-21"},{type:4,release_date:"2027-01-01"},{type:5,release_date:"2027-01-15"}]},{iso_3166_1:"CA",release_dates:[{type:3,release_date:"2026-12-22"}]}]};
const detail={id:42,imdb_id:"tt12345",title:"Fixture movie",release_date:"2026-12-01",poster_path:"/poster.jpg",backdrop_path:"/background.jpg",overview:"Movie summary",runtime:115};
const key=date=>date?.getFullYear()+"-"+String(date?.getMonth()+1).padStart(2,"0")+"-"+String(date?.getDate()).padStart(2,"0");
test("Movie dates use earliest country theaters/home/disc and US fallback",()=>{
  const us=calendarMovieDates(releases,detail,"US");assert.equal(key(us.theater),"2026-12-20");assert.equal(key(us.digital),"2027-01-01");
  const ca=calendarMovieDates(releases,detail,"CA");assert.equal(key(ca.theater),"2026-12-22");assert.equal(ca.digital,null);
  const uk=calendarMovieDates(releases,detail,"GB");assert.equal(key(uk.theater),"2026-12-20");assert.equal(key(uk.digital),"2027-01-01");
  assert.equal(calendarMovieDates({results:[{iso_3166_1:"US",release_dates:[{type:4,release_date:"2026-02-30"}]}]},{}).digital,null);
});
test("Movie cards use civil dates, distinct release tags and omit disc when home is known",()=>{
  const dates=calendarMovieDates(releases,detail),items=calendarMovieItems({contentId:"tt12345",name:"My movie"},dates,now);
  assert.equal(items.length,2);assert.deepEqual(items.map(item=>item.episodeTitle),["In theaters","At home"]);
  assert.equal(items[0].date.getHours(),0);assert.equal(items[0].contentType,"movie");assert.equal(items[1].streaming,true);
  const disc=calendarMovieItems({contentId:"tt12345"},{...dates,digital:null},now);assert.equal(disc.at(-1).episodeTitle,"On disc");
  assert.equal(mergeCalendarMovies([],items).length,2);
});
test("Movie metadata uses fixed public endpoints, serial reads and a reusable cache",async()=>{
  const calls=[];let active=0,max=0;
  const source=createCalendarMovieSources({apiKey:"fixture",now:()=>now,fetchImpl:async(url,options)=>{
    const path=new URL(url).pathname;calls.push(path);assert.equal(options.credentials,"omit");assert.equal(options.headers,undefined);max=Math.max(max,++active);
    await Promise.resolve();active--;return new Response(JSON.stringify(path.endsWith("release_dates")?releases:path.includes("/find/")?{movie_results:[{id:42}]}:detail));
  }});
  const target={contentId:"tt12345"};assert.ok(await source.dates(target));assert.deepEqual(calls,["/3/find/tt12345","/3/movie/42/release_dates","/3/movie/42"]);
  await source.dates(target);assert.equal(calls.length,3);assert.equal(max,1);
  await source.dates(target,"US",{force:true});assert.equal(calls.length,6);
});
test("Movie reader rejects unrelated identities, invalid IDs, oversized responses and cancellation",async()=>{
  let calls=0;const source=createCalendarMovieSources({apiKey:"fixture",fetchImpl:async()=>{calls++;return new Response("{}",{headers:{"content-length":"1048576"}})}});
  assert.equal(await source.dates({contentId:"provider-arbitrary"}),null);assert.equal(calls,0);
  await assert.rejects(source.dates({contentId:"tmdb:42"}),/too large/);
  const abort=new AbortController();abort.abort();await assert.rejects(source.dates({contentId:"tmdb:42"},"US",{signal:abort.signal}),{name:"AbortError"});
  const mismatch=createCalendarMovieSources({apiKey:"fixture",fetchImpl:async(url)=>new Response(JSON.stringify(url.includes("/find/")?{movie_results:[{id:42}]}:url.includes("release_dates")?releases:{...detail,imdb_id:"tt99999"}))});
  assert.equal(await mismatch.dates({contentId:"tt12345"}),null);
});
