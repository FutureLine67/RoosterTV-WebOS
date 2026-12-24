import assert from "node:assert/strict";
import test from "node:test";

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(String(key)) ? storage.get(String(key)) : null),
  setItem: (key, value) => storage.set(String(key), String(value)),
  removeItem: (key) => storage.delete(String(key)),
  key: (index) => Array.from(storage.keys())[index] ?? null,
  get length() {
    return storage.size;
  }
};

const { buildCalendarTargetData, calendarWatchedEpisodeMap, mergePremiereTargets, withCalendarBells, calendarEpisodeDatesDue,calendarLibraryMovies } =
  await import("./calendarRepository.js");

test("Existing addon calendar snapshots migrate once to episode dates without bypassing failure backoff",()=>{
 const now=Date.now(),target={contentId:"tt123"},entry={fetchedAt:now,nextRefreshAt:now+86_400_000,episodes:[]};
 assert.equal(calendarEpisodeDatesDue(target,entry,0,now),true);
 assert.equal(calendarEpisodeDatesDue(target,{...entry,source:"TVmaze"},0,now),false);
 assert.equal(calendarEpisodeDatesDue(target,entry,now+1000,now),false);
});

test("Android Calendar bells lead automatic follows and never turn saved airings into shows",()=>{
 const rows=withCalendarBells([{contentId:"tt123",name:"Automatic"},{contentId:"tt456",name:"Library"}],
  [{id:"custom",imdb:"tt123",type:"series",name:"Bell",poster:"poster"},{id:"tt123",type:"series"},
   {id:"airing",type:"airing"},{id:"movie",type:"movie"}]);
 assert.deepEqual(rows.map(row=>row.contentId),["tt123","movie","tt456"]);
 assert.equal(rows[0].reason,"bell");assert.equal(rows[0].poster,"poster");
 assert.equal(rows[1].contentType,"movie");
});

test("Movie library follows exclude readonly and paused entries",()=>{
 const rows=calendarLibraryMovies([{id:"tt-movie",type:"movie",name:"Owned"},{id:"tt-show",type:"series"},
  {id:"paused",type:"movie",listKeys:["local:status:hold"]}]);
 assert.deepEqual(rows.map(row=>row.contentId),["tt-movie"]);
});

const libraryEntry = (id, overrides = {}) => ({
  id,
  type: "series",
  name: id,
  listedAt: 10,
  listKeys: [],
  releaseInfo: "2026",
  ...overrides
});

test("targets keep the library, progress and the never watched premieres in order", () => {
  const targets = buildCalendarTargetData({
    library: [libraryEntry("tt-library"), libraryEntry("tt-premiere", { listedAt: 20 })],
    progress: [
      {
        contentId: "tt-watched",
        contentType: "series",
        name: "Watched",
        videoId: "tt-watched:1:2",
        updatedAt: Date.now()
      }
    ],
    watched: [],
    now: Date.now()
  });
  assert.deepEqual(
    targets.map((target) => target.contentId),
    ["tt-watched", "tt-premiere", "tt-library"]
  );
});

test("premieres that are already followed under a sibling id are not repeated", () => {
  const merged = mergePremiereTargets([{ contentId: "kitsu:7" }], [{ contentId: "tt-show" }], {
    "kitsu:7": ["tt-show"],
    "tt-show": ["kitsu:7"]
  });
  assert.deepEqual(
    merged.map((target) => target.contentId),
    ["kitsu:7"]
  );
});

test("watched episodes are indexed by every identity alias", () => {
  const map = calendarWatchedEpisodeMap([
    {
      contentId: "tt1",
      contentType: "series",
      imdbId: "tt1",
      tmdbId: 10,
      season: 1,
      episode: 2
    }
  ]);
  assert.deepEqual([...map.tt1], ["1:2"]);
  assert.deepEqual([...map["tmdb:10"]], ["1:2"]);
});
