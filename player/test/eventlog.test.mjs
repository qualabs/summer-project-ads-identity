// node --test player/test/
//
// The lines of the page's Events list (player/eventlog.js), which ?debug=1
// shows. The IDs are placeholders.

import { test } from "node:test";
import assert from "node:assert/strict";
import { adLine, checksLine, pageLines } from "../eventlog.js";
import { adEnded, adStarted, checkFinished, next, START } from "../pagestate.js";

const HAND = { type01: "10.23/AAAA-AAAA-AAAA-AAAA-0001", type02: "10.23/AAAA-AAAA-AAAA-AAAA-0002" };
const ad = (over = {}) => ({ path: "main playlist", adId: "TEST0000000H", hand: { ...HAND }, ...over });
const result = (over = {}, type02 = {}) => ({
  signature: "valid", permission: "ok", problems: [], manifest: null,
  ids: { type01: { match: true, inHand: true }, type02: { match: true, inHand: true, ...type02 } }, ...over,
});

test("the checks of an ad that passed: every fact, in the ad's style", () => {
  assert.deepEqual(checksLine(ad(), result()), {
    text: "Checks: signature valid; permission ok; Type 01 = signed, in HAND; Type 02 = signed, in HAND", kind: "ad",
  });
});

test("a check that failed is red, with its reasons", () => {
  const line = checksLine(ad(), result({ problems: ["one", "two"] }, { match: false, inHand: false }));
  assert.equal(line.kind, "bad");
  assert.match(line.text, /Type 02 ≠ signed, not in HAND \(one; two\)$/);
});

test("a check that couldn't run is neither red nor passed", () => {
  const line = checksLine(ad(), result({ signature: "unknown" }, { match: null, inHand: null }));
  assert.equal(line.kind, undefined);
  assert.match(line.text, /Type 02 \?, \?$/);
});

test("segments that disagree with the playlist make the line red: the page's own verdict", () => {
  const a = ad({ segments: { hand: { ...HAND, type02: "10.23/AAAA-AAAA-AAAA-AAAA-FFFF" } } });
  assert.equal(checksLine(a, result()).kind, "bad");
});

test("an ad's line has its Ad-ID, its HAND IDs, and the content's EIDR if it came", () => {
  assert.deepEqual(adLine(ad({ hand: { type01: HAND.type01 } })), {
    text: `Ad (main playlist): Ad-ID TEST0000000H, HAND {"type01":"${HAND.type01}"}`, kind: "ad",
  });
  assert.match(adLine(ad({ adId: null, eidr: "10.5240/AAAA" })).text, /Ad-ID —, .*, content EIDR 10\.5240\/AAAA$/);
});

test("an ad that can't be read is red, with the error", () => {
  assert.deepEqual(adLine({ path: "main playlist", error: "not base64" }),
                   { text: "Ad unreadable (main playlist): not base64", kind: "bad" });
});

test("the page's line is its phase, alone until a check finishes", () => {
  assert.deepEqual(pageLines(START), [{ text: "Page: programme", kind: undefined }]);
});

test("the page's lines during an ad: the delivery and the check, then each problem", () => {
  const a = ad();
  const failed = result({ problems: ["the Type 02 is not in HAND"] }, { inHand: false });
  const s = [adStarted(a), checkFinished(a, failed)].reduce(next, START);
  assert.deepEqual(pageLines(s), [
    { text: `Page: notVerified. ${s.last.delivery.sentence} ${s.last.check.sentence}`, kind: "bad" },
    { text: "Check: the Type 02 is not in HAND", kind: "bad" },
  ]);
});

test("the page's line after the ad says what the last ad came to", () => {
  const a = ad();
  const s = [adStarted(a), checkFinished(a, result()), adEnded()].reduce(next, START);
  assert.deepEqual(pageLines(s), [{ text: `Page: adEnded. ${s.last.check.after}`, kind: undefined }]);
});
