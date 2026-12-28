import assert from "node:assert/strict";
import test from "node:test";
import { readXmltvGuide } from "./xmltvGuide.js";

test("streams multibyte XML across chunk boundaries and retains only the guide window", async () => {
  const xml = '<tv><channel id="one"><display-name>Één</display-name></channel>' +
    '<programme channel="one" start="20260102180000 +0200" stop="20260102190000 +0200"><title><![CDATA[Één & friends]]></title></programme>' +
    '<programme channel="one" start="20260109180000 +0200" stop="20260109190000 +0200"><title>Later</title></programme></tv>';
  const bytes = new TextEncoder().encode(xml);
  let offset = 0;
  const stream = new ReadableStream({ pull(controller) {
    if (offset === bytes.length) return controller.close();
    controller.enqueue(bytes.subarray(offset, ++offset));
  }});
  const guide = await readXmltvGuide(new Response(stream), () => true, Date.UTC(2026, 0, 2, 16));
  assert.equal(guide.programCount, 1);
  assert.equal(guide.aliases.get("één"), "one");
  assert.equal(guide.get("one")[0].title, "Één & friends");
  assert.equal(guide.get("one")[0].start.toISOString(), "2026-01-02T16:00:00.000Z");
});

test("cancels the response stream when navigation replaces the guide", async () => {
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) { controller.enqueue(new TextEncoder().encode("<tv>")); },
    cancel() { cancelled = true; }
  });
  await assert.rejects(readXmltvGuide(new Response(stream), () => false), /cancelled/);
  assert.equal(cancelled, true);
});

test("retains only playlist channels, including display-name matches", async () => {
  const listing = id => `<programme channel="${id}" start="20260102160000 +0000" stop="20260102170000 +0000"><title>News</title></programme>`;
  const xml = '<tv><channel id="x"><display-name>Local One</display-name></channel>' +
    listing("unused") + listing("x") + listing("two") + '</tv>';
  const guide = await readXmltvGuide(new Response(xml), () => true, Date.UTC(2026, 0, 2, 16),
    [{ name: "local one" }, { epgId: "two" }]);
  assert.equal(guide.programCount, 2);
  assert.equal(guide.aliases.get("local one"), "x");
  assert.equal(guide.has("unused"), false);
});
