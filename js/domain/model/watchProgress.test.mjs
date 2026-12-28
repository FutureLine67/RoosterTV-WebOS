import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isWatchProgressCompleted,
  isWatchProgressInProgress,
  watchProgressCompletedThreshold
} from "./watchProgress.js";

test("an open Simkl playback position remains resumable even at 80 percent", () => {
  // SimklSyncService maps open sessions as simkl_playback. Completion arrives
  // separately as provider history, consistent with playerContentEndPolicy.
  const progress = { source: "simkl_playback", progressPercent: 80 };
  assert.equal(watchProgressCompletedThreshold(progress), Number.POSITIVE_INFINITY);
  assert.equal(isWatchProgressCompleted(progress), false);
  assert.equal(isWatchProgressInProgress(progress), true);
});

test("a saved local completion threshold of 80 percent is honored", () => {
  const progress = { source: "local", completionThresholdOverride: 0.8, progressPercent: 80 };

  assert.equal(watchProgressCompletedThreshold(progress), 0.8);
  assert.equal(isWatchProgressCompleted(progress), true);
  assert.equal(isWatchProgressInProgress(progress), false);
});

test("Simkl playback below 80 percent remains in progress", () => {
  const progress = { source: "simkl_playback", progressPercent: 79.99 };

  assert.equal(isWatchProgressCompleted(progress), false);
  assert.equal(isWatchProgressInProgress(progress), true);
});

test("local progress at 85 percent keeps the default 90 percent threshold", () => {
  const progress = { source: "local", progressPercent: 85 };

  assert.equal(watchProgressCompletedThreshold(progress), 0.9);
  assert.equal(isWatchProgressCompleted(progress), false);
  assert.equal(isWatchProgressInProgress(progress), true);
});
