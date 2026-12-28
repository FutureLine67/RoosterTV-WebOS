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

test("M3U discovery visits every live entry in bounded batches without retaining a lineup", async () => {
  const text = Array.from({length:20000}, (_,i) => `#EXTINF:-1 tvg-id="ID|${i}" group-title="Local",Station ${i}\nhttps://example.org/live/${i}.ts\n`).join("");
  let count = 0, largest = 0;
  const result = await importM3u(text, () => true, true, batch => {
    largest = Math.max(largest, batch.length);
    for (const entry of batch) {
      assert.equal(entry.name, `Station ${count}`);
      assert.equal(entry.epgId, `ID|${count}`);
      assert.equal(entry.id, `https://example.org/live/${count++}.ts`);
    }
  });
  assert.equal(count, 20000);
  assert.equal(largest, 128);
  assert.deepEqual(result, {channels:[],movies:[]});
});

test("M3U batches stop on collector completion and cancellation", async () => {
  const text = "#EXTINF:-1,Live\nhttps://example.org/live/1.ts\n".repeat(1000);
  let batches = 0;
  await importM3u(text, () => true, true, () => { batches++; return false; });
  assert.equal(batches, 1);
  let current = true;
  await assert.rejects(importM3u(text, () => current, true, () => { current = false; }), /cancelled/);
});

test("skipping a VOD entry clears its metadata before the next bare URL", async () => {
  const text = '#EXTINF:-1,Film\nhttps://example.org/movie/2.mp4\nhttps://example.org/live/3.ts\n';
  assert.deepEqual(await importM3u(text, () => true, true), {channels:[],movies:[]});
});
