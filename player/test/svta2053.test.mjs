// node --test "player/test/*.test.mjs"
//
// The SVTA2053 decoder (player/svta2053.js, CONTRACTS.md contract 3): which
// EXT-X-DATERANGEs are the signal, what a payload decodes to, and how the
// identifiers are sorted by scheme. Payloads are built here; the schemes come
// from ids.json and the HAND IDs are placeholders.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ATTRIBUTE, CLASSES, byScheme, decode, isSignal, loadSchemes } from "../svta2053.js";

const ids = JSON.parse(readFileSync(new URL("../../ids.json", import.meta.url)));
const schemes = ids.svta2053.schemes;

// The X-AD-CREATIVE-SIGNALING value: base64 of the payload's JSON.
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64");

// The identifiers of contract 3's example: the test Ad-ID and three placeholder HAND IDs.
const adId = { scheme: schemes.ad_id, value: ids.ad_id.id };
const hand = ["type01", "type02", "type04"].map((t, n) => ({
  scheme: schemes[t],
  value: `10.23/AAAA-AAAA-AAAA-AAAA-000${n + 1}`,
}));
const payload = (identifiers) => ({ version: 1, identifiers });

// A DATERANGE as hls.js hands it to the player: its CLASS and its attributes.
const dateRange = (cls, attr = { [ATTRIBUTE]: "eyJ9" }) => ({ class: cls, attr });

test("a DATERANGE of each accepted CLASS with the attribute is the signal", () => {
  assert.equal(CLASSES.length, 3);
  for (const cls of CLASSES) assert.equal(isSignal(dateRange(cls)), true, cls);
});

test("a DATERANGE of another CLASS is not the signal, even with the attribute", () => {
  assert.equal(isSignal(dateRange("urn:example:other")), false);
  assert.equal(isSignal(dateRange(undefined)), false);
});

test("a DATERANGE of an accepted CLASS without the attribute is not the signal", () => {
  assert.equal(isSignal(dateRange(CLASSES[0], {})), false);
  assert.equal(isSignal(dateRange(CLASSES[0], { [ATTRIBUTE]: "" })), false);
});

test("a DATERANGE with no attributes at all is not the signal, and does not throw", () => {
  assert.equal(isSignal({ class: CLASSES[0] }), false);
});

test("a version 1 payload decodes to its identifiers", () => {
  const p = payload([adId, ...hand]);
  assert.deepEqual(decode(b64(p)), p);
});

test("a payload of another version is refused: vast-2-sgai's tracking object is not the signal", () => {
  const tracking = { version: 2, tracking: [], identifiers: [adId] };
  assert.throws(() => decode(b64(tracking)), /not a version 1 payload.*version 2/);
  assert.throws(() => decode(b64({ version: 0, identifiers: [adId] })), /version 0/);
  assert.throws(() => decode(b64({ identifiers: [adId] })), /version undefined/);
});

test("a version 1 payload without an identifiers list is refused", () => {
  assert.throws(() => decode(b64({ version: 1 })), /not a version 1 payload/);
  assert.throws(() => decode(b64({ version: 1, identifiers: "x" })), /not a version 1 payload/);
});

test("an identifier without scheme or without value is refused", () => {
  for (const bad of [{ value: adId.value }, { scheme: schemes.ad_id }, { scheme: "", value: "" }]) {
    assert.throws(() => decode(b64(payload([adId, bad]))), /identifier without scheme or value/,
      JSON.stringify(bad));
  }
});

// What MediaTailor writes (contract 3): one identifier, the Ad-ID, with fields
// of its own; custom_vast_data is our payload with the HAND IDs, as it came in
// the VAST.
const mediaTailor = (customVastData) => payload([{
  ...adId, ad_position: "10", ad_type: "avail", tracking_uri: "https://example.com/t",
  ...(customVastData === undefined ? {} : { custom_vast_data: customVastData }),
}]);

test("MediaTailor's payload: the HAND IDs inside custom_vast_data join the list after the Ad-ID", () => {
  const outer = mediaTailor(b64(payload(hand)));
  assert.deepEqual(decode(b64(outer)).identifiers, [...outer.identifiers, ...hand]);
  assert.equal(decode(b64(outer)).version, 1);
});

test("an identifier without custom_vast_data adds nothing", () => {
  for (const p of [mediaTailor(undefined), mediaTailor("")]) {
    assert.deepEqual(decode(b64(p)), p);
  }
});

test("a custom_vast_data that is not our payload is another ad server's data, and is ignored", () => {
  for (const other of ["not base64 at all!", b64({ campaign: "x" }), b64({ version: 2, identifiers: hand })]) {
    const p = mediaTailor(other);
    assert.deepEqual(decode(b64(p)), p, other);
  }
});

test("identifiers are sorted by scheme, whatever their order", () => {
  const sorted = { adId: adId.value, hand: { type01: hand[0].value, type02: hand[1].value, type04: hand[2].value },
                   eidr: null };
  assert.deepEqual(byScheme([adId, ...hand], schemes), sorted);
  assert.deepEqual(byScheme([hand[2], hand[0], adId, hand[1]], schemes), sorted);
});

test("a payload without some identifiers leaves them empty", () => {
  assert.deepEqual(byScheme([], schemes), { adId: null, hand: {}, eidr: null });
  assert.deepEqual(byScheme([hand[1]], schemes), { adId: null, hand: { type02: hand[1].value }, eidr: null });
});

test("unknown schemes are ignored", () => {
  const unknown = { scheme: "urn:example:other", value: "x" };
  assert.deepEqual(byScheme([unknown, adId], schemes), { adId: adId.value, hand: {}, eidr: null });
});

test("a scheme that appears twice makes the payload unreadable, rather than picking one value", () => {
  const twice = { scheme: hand[0].scheme, value: "10.23/AAAA-AAAA-AAAA-AAAA-0009" };
  assert.throws(() => byScheme([adId, hand[0], twice], schemes), /appears more than once/);
  assert.throws(() => byScheme([adId, adId], schemes), new RegExp(`scheme ${schemes.ad_id} appears`));
});

test("a known scheme of a kind that is not a HAND type is not taken for a HAND ID", () => {
  const withIsci = { ...schemes, isci: "urn:example:isci" };
  const isci = { scheme: withIsci.isci, value: "x" };
  assert.deepEqual(byScheme([isci, hand[0]], withIsci), { adId: null, hand: { type01: hand[0].value }, eidr: null });
});

test("the programme's EIDR is read by its scheme, apart from the HAND IDs", () => {
  // A placeholder, not the programme's: that one is in the programme's signed manifest
  const eidr = { scheme: schemes.eidr, value: "10.5240/AAAA-AAAA-AAAA-AAAA-AAAA-C" };
  assert.deepEqual(byScheme([adId, hand[0], eidr], schemes),
                   { adId: adId.value, hand: { type01: hand[0].value }, eidr: eidr.value });
  // A player whose ids.json has no EIDR scheme ignores it, like any unknown scheme
  const { eidr: _, ...without } = schemes;
  assert.deepEqual(byScheme([adId, eidr], without), { adId: adId.value, hand: {}, eidr: null });
});

// The schemes the page loads before anything else: a server that answers `body`
const serving = (body, status = 200) => async () => new Response(body, { status });

test("the schemes are the ones of ids.json", async () => {
  assert.deepEqual(await loadSchemes("../ids.json", serving(JSON.stringify(ids))), schemes);
});

test("an ids.json that can't be used throws, so the page can say so", async () => {
  await assert.rejects(loadSchemes("../ids.json", serving("Not found", 404)), /404/);
  await assert.rejects(loadSchemes("../ids.json", serving("<html>")), SyntaxError);
  for (const body of ["{}", "null", '{"svta2053": {}}', '{"svta2053": {"schemes": {}}}']) {
    await assert.rejects(loadSchemes("../ids.json", serving(body)), /no SVTA2053 schemes/, body);
  }
  await assert.rejects(loadSchemes("../ids.json", async () => { throw new TypeError("Failed to fetch"); }), /Failed to fetch/);
});
