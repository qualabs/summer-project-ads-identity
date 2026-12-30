// node --test "player/test/*.test.mjs"
//
// The HAND IDs inside the ad's segments (player/id3.js): the SVTA2053 payload
// as an ID3 TXXX frame, as hls.js hands it over on FRAG_PARSING_METADATA
// ({pts, data: Uint8Array, type}). The frames are built here the way
// ad-packaging/id3ts.py builds them; the IDs are placeholders.

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTxxx, segmentIds } from "../id3.js";
import { ATTRIBUTE } from "../svta2053.js";

const SCHEMES = { ad_id: "urn:example:ad-id", type01: "urn:example:type01", type02: "urn:example:type02" };
const IDS = btoa(JSON.stringify({ version: 1, identifiers: [
  { scheme: SCHEMES.ad_id, value: "TEST0000000H" },
  { scheme: SCHEMES.type01, value: "10.23/AAAA-AAAA-AAAA-AAAA-0001" },
  { scheme: SCHEMES.type02, value: "10.23/AAAA-AAAA-AAAA-AAAA-0002" },
] }));

const syncsafe = (n) => [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f];
const enc = (s) => [...new TextEncoder().encode(s)];

const plain = (n) => [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];

// An ID3 tag with one text frame. A frame's size is syncsafe in v2.4 and
// plain in v2.3 (the tag's is syncsafe in both); size is what the frame says
// it holds, its body's length unless a test makes it lie.
function tag(id, body, { version = 4, size = body.length } = {}) {
  const frame = [...enc(id), ...(version === 4 ? syncsafe(size) : plain(size)), 0, 0, ...body];
  return new Uint8Array([...enc("ID3"), version, 0, 0, ...syncsafe(frame.length), ...frame]);
}
const txxx = (description, value) => tag("TXXX", [3, ...enc(description), 0, ...enc(value)]);
const sample = (data) => ({ pts: 10, dts: 10, len: data.length, data, type: "org.id3" });

test("the description is the playlist attribute that carries the same payload", () => {
  assert.equal(ATTRIBUTE, "X-AD-CREATIVE-SIGNALING");
});

test("a TXXX frame reads as its description and value", () => {
  assert.deepEqual(parseTxxx(txxx(ATTRIBUTE, IDS)), [{ description: ATTRIBUTE, value: IDS }]);
});

test("other frames and data that is not ID3 give nothing", () => {
  assert.deepEqual(parseTxxx(tag("TIT2", [3, ...enc("a title")])), []);
  assert.deepEqual(parseTxxx(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])), []);
});

test("the samples of a segment give its IDs by scheme", () => {
  const ids = segmentIds([sample(txxx(ATTRIBUTE, IDS))], SCHEMES);
  assert.deepEqual(ids.hand, { type01: "10.23/AAAA-AAAA-AAAA-AAAA-0001", type02: "10.23/AAAA-AAAA-AAAA-AAAA-0002" });
  assert.equal(ids.adId, "TEST0000000H");
});

test("samples with no payload of ours give null", () => {
  assert.equal(segmentIds([sample(txxx("SOMETHING-ELSE", "x"))], SCHEMES), null);
  assert.equal(segmentIds([], SCHEMES), null);
});

test("a payload that doesn't decode is an error, not IDs", () => {
  const ids = segmentIds([sample(txxx(ATTRIBUTE, btoa('{"version":2}')))], SCHEMES);
  assert.match(ids.error, /version/);
  assert.equal(ids.hand, undefined);
});

test("an ID3v2.3 frame's size is a plain number, not a syncsafe one", () => {
  // Over 127 bytes, where the two ways of writing a size differ
  const body = [3, ...enc(ATTRIBUTE), 0, ...enc(IDS)];
  assert.ok(body.length > 127);
  assert.deepEqual(parseTxxx(tag("TXXX", body, { version: 3 })), [{ description: ATTRIBUTE, value: IDS }]);
});

test("a TXXX frame in Latin-1 reads as Latin-1, one in UTF-16 is left out", () => {
  assert.deepEqual(parseTxxx(tag("TXXX", [0, 0x64, 0xe9, 0, 0xf1])), [{ description: "d\u00e9", value: "\u00f1" }]);
  assert.deepEqual(parseTxxx(tag("TXXX", [1, 0xff, 0xfe, 0x64, 0, 0, 0, 0xff, 0xfe, 0x65, 0])), []);
});

test("every tag of a sample is read: the payload is found after another tag", () => {
  const data = new Uint8Array([...txxx("SOMETHING-ELSE", "x"), ...txxx(ATTRIBUTE, IDS)]);
  assert.deepEqual(parseTxxx(data).map((f) => f.description), ["SOMETHING-ELSE", ATTRIBUTE]);
  assert.equal(segmentIds([sample(data)], SCHEMES).adId, "TEST0000000H");
});

// Contract 3: a payload in the segments that doesn't decode is a problem to
// report. Taken for "no payload", a cut one would go unnoticed.
test("a payload cut by a frame that runs past its tag is an error, not IDs and not null", () => {
  const body = [3, ...enc(ATTRIBUTE), 0, ...enc(IDS)];
  const cut = tag("TXXX", body.slice(0, -40), { size: body.length });
  const alone = segmentIds([sample(cut)], SCHEMES);
  assert.ok(alone.error);
  assert.equal(alone.hand, undefined);
  // Nor is it completed with the bytes of the tag after it
  const followed = segmentIds([sample(new Uint8Array([...cut, ...txxx("SOMETHING-ELSE", "x")]))], SCHEMES);
  assert.ok(followed.error);
  assert.equal(followed.hand, undefined);
});
