import test from 'node:test';
import assert from 'node:assert/strict';
import {m3uMoviePage,M3U_MOVIE_PAGE_SIZE} from '../js/ui/screens/live/m3uMoviePages.js';

const playlist = rows => '#EXTM3U\n'+rows.map(([group,name,url])=>`#EXTINF:-1 group-title="${group}",${name}\n${url}\n`).join('');
const movie = (group,index) => [group,`${group}-${index}`,`https://fixture.invalid/movie/${group}/${index}.mp4?Token=Case`];
test('fixed pages preserve category mixing, exact URLs, and every movie once',async()=>{
  const rows = [...Array.from({length:91},(_,i)=>movie('A',i)),...Array.from({length:35},(_,i)=>movie('B',i)),movie('C',0)];
  const text=playlist(rows), expected=[];
  for(let i=0;i<91;i++) for(const group of ['A','B','C']) if(i<({A:91,B:35,C:1}[group]))expected.push(`${group}-${i}`);
  const actual=[];
  for(let start=0;start<127;start+=60){
    const page=await m3uMoviePage(text,{start});
    assert.equal(page.total,127);assert.equal(page.start,start);assert.ok(page.movies.length<=M3U_MOVIE_PAGE_SIZE);
    actual.push(...page.movies.map(x=>x.name));assert.ok(page.movies.every(x=>x.url.endsWith('?Token=Case')));
  }
  assert.deepEqual(actual,expected);
  assert.equal((await m3uMoviePage(text,{start:9999})).start,120);
});
test('hidden categories are excluded before paging and live entries stay out',async()=>{
  const text=playlist([movie('Hidden',0),movie('Visible',0),['News','Live','https://fixture.invalid/live/1.m3u8']]);
  const page=await m3uMoviePage(text,{hidden:x=>x.group==='Hidden'});
  assert.equal(page.total,1);assert.equal(page.hiddenTotal,1);assert.deepEqual(page.movies.map(x=>x.name),['Visible-0']);
  const empty=await m3uMoviePage(text,{hidden:()=>true});assert.equal(empty.total,0);assert.equal(empty.hiddenTotal,2);
});
test('large playlists return one page and remain cancellable',async()=>{
  const text=playlist(Array.from({length:10000},(_,i)=>movie('Movies',i)));
  const page=await m3uMoviePage(text,{start:9960});assert.equal(page.total,10000);assert.equal(page.movies.length,40);
  assert.equal(page.movies[0].name,'Movies-9960');
  let turns=0;await assert.rejects(m3uMoviePage(text,{current:()=>++turns<4}),/cancelled/);
});
