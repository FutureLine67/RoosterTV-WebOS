import test from "node:test";
import assert from "node:assert/strict";
import { isStoreBuildInput } from "./storeBuildInputs.mjs";

test("store staging excludes generated caches and existing package archives", () => {
  for (const path of [".git/config", "node_modules/esbuild/bin", "dist/app.bundle.js", ".cache/tizen-package/app.bundle.js", ".cache\\webos-package\\app", ".rooster-ci/output", "RoosterTV.ipk", "NuvioTV001_1.6.6.wgt", "release.zip", "service.tpk"]) assert.equal(isStoreBuildInput(path),false,path);
});
test("store staging retains source, runtime assets, configuration and fixtures", () => {
  for (const path of ["", "scripts/build.mjs", "scripts/fixtures/input.zip", "js/ui/screens/sports/sportsScreen.js", "services/webos/runtime/media-http.cjs", "assets/libs/hls.min.js", "local.properties", "res/font.ttf", "LICENSE"]) assert.equal(isStoreBuildInput(path),true,path);
});
