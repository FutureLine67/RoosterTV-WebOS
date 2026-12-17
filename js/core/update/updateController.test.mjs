import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { shouldShowUpdate } from "./updateBannerPolicy.js";

test("disabling banners leaves opted-in automatic webOS installation active", async () => {
  const source = await readFile(new URL("./updateController.js", import.meta.url), "utf8");
  const perform = source.match(/async function performCheck\([\s\S]*?\n\}/)[0];
  const state = { updateBannerEnabled: false, autoInstallEnabled: true };
  const installed = [];
  let checks = 0;
  const update = { tag: "v2.0.1" };
  const check = new Function(
    "state", "shouldShowUpdate", "getLatestAppUpdateWithRetry", "autoUpdateWebos",
    "const Platform = { isWebOS: () => true }, LocalStore = { get: () => null }; " +
    "const render = () => {}, selfUpdateSupported = () => true, isBusyFn = () => false; " +
    "let checkId = 0, currentVersion = '2.0.0', DISMISSED_KEY = 'dismissed'; " +
    perform + "; return performCheck;"
  )(
    state, shouldShowUpdate,
    async () => { checks++; return update; },
    async (item) => installed.push(item)
  );
  await check();
  assert.equal(state.showBanner, false);
  assert.deepEqual(installed, [update]);
  state.autoInstallEnabled = false;
  await check();
  assert.equal(checks, 1);
  await check({ force: true });
  assert.equal(checks, 2);
  assert.equal(state.showBanner, true);
  assert.equal(installed.length, 1);
});
