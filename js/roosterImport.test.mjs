import assert from "node:assert/strict";
import test from "node:test";
import { importM3u, parseM3u } from "./liveTvParsers.js";

test("batched playlist import preserves metadata and skips unused VOD on TV", async () => {
  const batch = "#EXTINF:-1,Live\nhttps://example.org/live/1.ts\n#EXTINF:-1,Film\nhttps://example.org/movie/2.mp4\n".repeat(620);
  assert.deepEqual(await importM3u(batch, () => true), parseM3u(batch));
  const live = await importM3u(batch, () => true, true);
  assert.equal(live.channels.length, 620);
  assert.equal(live.movies.length, 0);
  let active = true;
  const importJob = importM3u(batch, () => active);
  active = false;
  await assert.rejects(importJob, /cancelled/);
});
