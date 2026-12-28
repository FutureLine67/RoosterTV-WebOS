import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
import { destination } from "./prepare-public-store.mjs";

let requests = 0;
globalThis.fetch = () => { requests++; throw new Error("Unexpected network request"); };
for (const [file, exported, methods] of [
  ["addonApi.js", "AddonApi", ["getManifest", "getMeta", "getStreams", "getSubtitles"]],
  ["catalogApi.js", "CatalogApi", ["getCatalog"]],
  ["metaApi.js", "MetaApi", ["getMeta"]],
  ["streamApi.js", "StreamApi", ["getStreams"]],
  ["subtitleApi.js", "SubtitleApi", ["getSubtitles"]]
]) {
  const module = await import(pathToFileURL(path.join(destination, "js/data/remote/api", file)));
  for (const method of methods) {
    await assert.rejects(module[exported][method]("https://cached-provider.test/manifest.json"), /unavailable/);
  }
}
assert.equal(requests, 0, "Store transports must reject before contacting any provider");
const experience = await readFile(path.join(destination,"js/ui/screens/onboarding/experienceModeSelectionScreen.js"),"utf8");
assert.doesNotMatch(experience, /experience_mode_(?:essential|advanced)_card_subtitle|add-ons|plug-ins/);
console.log("Store edition rejects manifest, catalog, metadata, stream, and subtitle add-on requests before network access.");
