// node --test player/test/
//
// The SVTA2053 decoder (player/svta2053.js, CONTRACTS.md contract 3): which
// EXT-X-DATERANGEs are the signal, what a payload decodes to, and how the
// identifiers are sorted by scheme. Payloads are built here; the schemes come
// from ids.json and the HAND IDs are placeholders.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ATTRIBUTE, CLASSES, decode, isSignal } from "../svta2053.js";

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
