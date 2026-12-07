// node --test player/test/
//
// The state of the page (player/pagestate.js): what the page shows after
// each thing the player reports. An ad here is what adreader.js gives to
// onAd, a result is what a check gives back. The IDs are placeholders.

import { test } from "node:test";
import assert from "node:assert/strict";
import { adEnded, adStarted, checkFinished, mockCheck, next, reset, START } from "../pagestate.js";

const HAND = {
  type01: "10.23/AAAA-AAAA-AAAA-AAAA-0001",
  type02: "10.23/AAAA-AAAA-AAAA-AAAA-0002",
  type04: "10.23/AAAA-AAAA-AAAA-AAAA-0004",
};
const SIGNED_04 = "10.23/AAAA-AAAA-AAAA-AAAA-9994";
const ad = (over = {}) => ({
  path: "main playlist", adId: "TEST0000000H", duration: 12, hand: { ...HAND }, ...over,
});

const ALL_MATCH = { differs: {} };
const ONE_DIFFERS = { differs: { type04: SIGNED_04 } };

const after = (...events) => events.reduce(next, START);

test("the page starts on programme content, with no ad and no result", () => {
  assert.deepEqual(START, { phase: "programme", ad: null, ids: [], verdict: null, last: null, early: [] });
});

test("an ad that starts is being checked: its IDs are listed with no result yet", () => {
  const a = ad();
  const s = after(adStarted(a));
  assert.equal(s.phase, "checking");
  assert.equal(s.ad, a);
  assert.deepEqual(s.ids, [
    { type: "type01", label: "Type 01", id: HAND.type01, result: null, signed: null },
    { type: "type02", label: "Type 02", id: HAND.type02, result: null, signed: null },
    { type: "type04", label: "Type 04", id: HAND.type04, result: null, signed: null },
  ]);
  assert.equal(s.verdict, null);
  assert.equal(s.last, null);
});

test("the IDs are listed by type, whatever order the ad has them in", () => {
  const s = after(adStarted(ad({ hand: { type04: HAND.type04, type01: HAND.type01 } })));
  assert.deepEqual(s.ids.map((r) => r.label), ["Type 01", "Type 04"]);
});

test("an ad without a Type 04 has two rows, not three", () => {
  const { type04, ...two } = HAND;
  const s = after(adStarted(ad({ hand: two })));
  assert.deepEqual(s.ids.map((r) => r.type), ["type01", "type02"]);
});

test("a check where every ID matches: verified, every row says Match", () => {
  const a = ad();
  const s = after(adStarted(a), checkFinished(a, ALL_MATCH));
  assert.equal(s.phase, "verified");
  assert.deepEqual(s.ids.map((r) => r.result), ["Match", "Match", "Match"]);
  assert.equal(s.verdict, "All 3 IDs match what was signed");
  assert.deepEqual(s.last, { verified: true, sentence: "Last ad: all 3 IDs matched what was signed" });
});

test("a check where one ID differs: not verified, that row says Differs and has the signed ID", () => {
  const a = ad();
  const s = after(adStarted(a), checkFinished(a, ONE_DIFFERS));
  assert.equal(s.phase, "notVerified");
  assert.deepEqual(s.ids.map((r) => [r.type, r.result, r.signed]), [
    ["type01", "Match", null],
    ["type02", "Match", null],
    ["type04", "Differs", SIGNED_04],
  ]);
  assert.equal(s.verdict, "1 ID does not match what was signed. Not verified");
  assert.deepEqual(s.last, { verified: false, sentence: "Last ad: 1 ID did not match. Not verified" });
});

test("the sentences count the IDs: two of two matching, two differing", () => {
  const { type04, ...two } = HAND;
  const a = ad({ hand: two });
  assert.equal(after(adStarted(a), checkFinished(a, ALL_MATCH)).last.sentence,
               "Last ad: all 2 IDs matched what was signed");
  const s = after(adStarted(a), checkFinished(a, { differs: { type01: null, type02: null } }));
  assert.equal(s.verdict, "2 IDs do not match what was signed. Not verified");
  assert.equal(s.last.sentence, "Last ad: 2 IDs did not match. Not verified");
});

test("a differing ID whose signed value is not known has no signed ID", () => {
  const a = ad();
  const s = after(adStarted(a), checkFinished(a, { differs: { type02: null } }));
  assert.deepEqual(s.ids[1], { type: "type02", label: "Type 02", id: HAND.type02, result: "Differs", signed: null });
});

test("nothing reports a failure before the check finishes, also on a tampered ad", () => {
  const s = after(adStarted(ad()));
  assert.equal(s.phase, "checking");
  assert.equal(s.verdict, null);
  assert.equal(s.last, null);
  assert.ok(s.ids.every((r) => r.result === null));
});

test("the ad ends: the page is back to the programme look and keeps the last ad's result", () => {
  const a = ad();
  const s = after(adStarted(a), checkFinished(a, ONE_DIFFERS), adEnded());
  assert.equal(s.phase, "adEnded");
  assert.equal(s.ad, null);
  assert.deepEqual(s.ids, []);
  assert.equal(s.verdict, null);
  assert.deepEqual(s.last, { verified: false, sentence: "Last ad: 1 ID did not match. Not verified" });
});

test("an ad that ends before its check finished leaves no result, and a late result changes nothing", () => {
  const a = ad();
  const ended = after(adStarted(a), adEnded());
  assert.equal(ended.phase, "adEnded");
  assert.equal(ended.last, null);
  const late = next(ended, checkFinished(a, ONE_DIFFERS));
  assert.equal(late.phase, "adEnded");
  assert.equal(late.last, null);
});

test("the ad ending during the programme changes nothing", () => {
  assert.deepEqual(after(adEnded()), START);
});

test("a second ad is checked from scratch: the first one's failure is not shown while it runs", () => {
  const a = ad();
  const b = ad({ adId: "TEST0000001H" });
  const s = after(adStarted(a), checkFinished(a, ONE_DIFFERS), adEnded(), adStarted(b));
  assert.equal(s.phase, "checking");
  assert.equal(s.ad.adId, "TEST0000001H");
  assert.equal(s.last, null);
});

test("the result of an ad that is not the one playing does not change the verdict", () => {
  const a = ad();
  const b = ad({ adId: "TEST0000001H" });
  const playingB = after(adStarted(a), adEnded(), adStarted(b));
  const s = next(playingB, checkFinished(a, ONE_DIFFERS));
  assert.equal(s.phase, "checking");
  assert.equal(s.last, null);
});

test("a check of the next ad that finishes while another ad plays is kept for its own ad", () => {
  const a = ad();
  const b = ad({ adId: "TEST0000001H" });
  const s = after(adStarted(a), checkFinished(b, ONE_DIFFERS), checkFinished(a, ALL_MATCH));
  assert.equal(s.phase, "verified");
  assert.equal(next(next(s, adEnded()), adStarted(b)).phase, "notVerified");
});

test("a second result for an ad already checked changes nothing", () => {
  const a = ad();
  const s = after(adStarted(a), checkFinished(a, ALL_MATCH));
  assert.deepEqual(next(s, checkFinished(a, ONE_DIFFERS)), s);
});

test("a check that finished before the ad started shows its verdict as soon as the ad starts", () => {
  const a = ad();
  const before = after(checkFinished(a, ALL_MATCH));
  assert.equal(before.phase, "programme");
  assert.equal(before.last, null);
  const s = next(before, adStarted(a));
  assert.equal(s.phase, "verified");
  assert.deepEqual(s.early, []);
});

test("early results are kept per ad: each ad gets its own when it starts", () => {
  const a = ad();
  const b = ad({ adId: "TEST0000001H" });
  const s = after(checkFinished(a, ALL_MATCH), checkFinished(b, ONE_DIFFERS), adStarted(b));
  assert.equal(s.phase, "notVerified");
  assert.equal(next(next(s, adEnded()), adStarted(a)).phase, "verified");
});

test("an ad whose IDs can't be read is not verified, with no IDs to list", () => {
  const s = after(adStarted({ path: "main playlist", error: "payload is not base64 JSON" }));
  assert.equal(s.phase, "notVerified");
  assert.deepEqual(s.ids, []);
  assert.equal(s.verdict, "The ad's talent IDs could not be read. Not verified");
  assert.deepEqual(s.last, { verified: false, sentence: "Last ad: its talent IDs could not be read. Not verified" });
});

test("a new stream starts over: no ad, no last result, no early results", () => {
  const a = ad();
  const b = ad({ adId: "TEST0000001H" });
  const s = after(checkFinished(b, ALL_MATCH), adStarted(a), checkFinished(a, ONE_DIFFERS), reset());
  assert.deepEqual(s, START);
});

test("next gives a new state and leaves the one it was given as it was", () => {
  const a = ad();
  const checking = after(adStarted(a));
  const copy = structuredClone(checking);
  next(checking, checkFinished(a, ONE_DIFFERS));
  assert.deepEqual(checking, copy);
});

test("an event next does not know is refused", () => {
  assert.throws(() => next(START, { type: "paused" }), /unknown event: paused/);
});

test("the mocked check: the signed ad matches", () => {
  assert.deepEqual(mockCheck(ad(), "legit"), ALL_MATCH);
});

test("the mocked check: the tampered ad has one differing ID, its signed value unknown", () => {
  // The last type the ad carries: the one ad packaging changes by default
  assert.deepEqual(mockCheck(ad(), "tampered"), { differs: { type04: null } });
  const { type04, ...two } = HAND;
  assert.deepEqual(mockCheck(ad({ hand: two }), "tampered"), { differs: { type02: null } });
});

test("the mocked check: a tampered ad with no IDs has nothing to differ", () => {
  assert.deepEqual(mockCheck(ad({ hand: {} }), "tampered"), ALL_MATCH);
});
