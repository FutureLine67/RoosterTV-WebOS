import assert from "node:assert/strict";
import test from "node:test";

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
  key: (index) => [...storage.keys()][index] ?? null,
  get length() {
    return storage.size;
  }
};
globalThis.HTMLElement = class HTMLElement {};
globalThis.HTMLImageElement = class HTMLImageElement {};
globalThis.document = {
  documentElement: {
    dir: "ltr",
    lang: "en",
    dataset: {},
    style: { setProperty() {} },
    classList: { add() {}, remove() {}, contains: () => false, toggle: () => false }
  },
  body: {
    classList: { add() {}, remove() {}, contains: () => false, toggle: () => false }
  },
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {}
};
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  navigator: { language: "en-US", languages: ["en-US"] }
};

const { addonRepository } = await import("./addonRepository.js");
const { streamRepository } = await import("./streamRepository.js");
const { streamFailure, streamReaction } = await import("./streamFailures.js");

function addon(id) {
  return {
    id, name: id, displayName: id, baseUrl: "https://" + id + ".example.test",
    types: ["movie"], resources: [{ name: "stream", types: ["movie"] }]
  };
}

test("stream lookup preserves HTTP status, hides provider data and distinguishes transport failures", async (t) => {
  t.mock.method(addonRepository, "getInstalledAddons", async () => [addon("one")]);
  const secret = "https://provider.example.test/stream?token=private";
  const responses = [
    [() => new Response(secret, { status: 503 }), 503, "sleepy"],
    [() => new Response(secret, { status: 504 }), 504, "nervous"],
    [() => new Response(secret, { status: 404 }), 404, "confused"],
    [() => new Response(secret, { status: 500 }), 500, "dizzy"],
    [() => { throw new TypeError("Failed to fetch " + secret); }, null, "nervous"],
    [() => { throw new Error("Unexpected error " + secret); }, null, "dizzy"]
  ];
  let respond;
  t.mock.method(globalThis, "fetch", async () => respond());
  for (const [response, code, expression] of responses) {
    respond = response;
    const result = await streamRepository.getStreamsFromAllAddons("movie", "tt0111161", { forceRefresh: true });
    assert.deepEqual(result.data, []);
    assert.equal(result.failure?.code, code);
    assert.equal(streamReaction(result.failure.message, result.failure.code), expression);
    assert.doesNotMatch(JSON.stringify(result), /provider|private|token/);
  }
});

test("a working add-on wins over failures, even if the valid response is empty", async (t) => {
  t.mock.method(addonRepository, "getInstalledAddons", async () => [addon("one"), addon("two")]);
  let streams = [];
  t.mock.method(globalThis, "fetch", async (url) => String(url).includes("one.example.test")
    ? new Response("Unavailable", { status: 503 })
    : Response.json({ streams }));
  const load = () => streamRepository.getStreamsFromAllAddons("movie", "tt0111161", { forceRefresh: true });
  assert.deepEqual(await load(), { status: "success", data: [] });
  streams = [{ name: "Movie", url: "https://media.example.test/a.mkv" }];
  const result = await load();
  assert.equal(result.data.length, 1);
  assert.equal(result.failure, undefined);
});

test("preserve user text and exclude URLs and credentials from restored failures", () => {
  assert.equal(streamFailure("Check your subscription.").message, "Check your subscription.");
  assert.equal(streamFailure({ message: "No sources found." }).message, "No sources found.");
  const maintenance = streamFailure("Maintenance at https://private.example.test");
  assert.equal(streamReaction(maintenance.message, maintenance.code), "sleepy");
  assert.doesNotMatch(streamFailure("Bearer abcdef").message, /abcdef/);
  assert.doesNotMatch(streamFailure({ message: "https://private.example.test/path" }).message, /private/);
});
