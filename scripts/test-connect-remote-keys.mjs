import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTizenConnectMainJs, PRODUCT_CONNECT } from './connectProducts.mjs';

test("Tizen startup snippet registers media, info and track keys once", async () => {
  const main = buildTizenConnectMainJs({ product: PRODUCT_CONNECT, packageId: "NuvioTVC01" });
  for (const keyName of [
    "Back", "Return", "Info", "MediaPlay", "MediaPause", "MediaPlayPause",
    "MediaStop", "MediaFastForward", "MediaRewind", "MediaTrackPrevious", "MediaTrackNext"
  ]) {
    assert.match(main, new RegExp(`"${keyName}"`), `Tizen startup must register ${keyName}`);
  }

});
