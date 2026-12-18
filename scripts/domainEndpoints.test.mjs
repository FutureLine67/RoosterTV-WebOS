import test from "node:test";
import assert from "node:assert/strict";
import { normalizeEnvProperties } from "./envProperties.mjs";
test("production domains override obsolete endpoint properties without changing the public key", () => {
 const env=normalizeEnvProperties({NUVIO_SUPABASE_URL:"https://roostertv-api.nolanslab.cc",NUVIO_SUPABASE_FALLBACK_URL:"https://old.example",TV_LOGIN_WEB_BASE_URL:"https://roostertv.nolanslab.cc/tv",DEVICE_LOGIN_WEB_BASE_URL:"https://old.example",NUVIO_SUPABASE_ANON_KEY:"fixture-public-key"});
 assert.equal(env.NUVIO_SUPABASE_URL,"https://api.roostertv.app");
 assert.equal(env.NUVIO_SUPABASE_FALLBACK_URL,"");
 assert.equal(env.TV_LOGIN_WEB_BASE_URL,"https://roostertv.app/link");
 assert.equal(env.DEVICE_LOGIN_WEB_BASE_URL,"https://roostertv.app/link");
 assert.equal(env.NUVIO_SUPABASE_ANON_KEY,"fixture-public-key");
});
