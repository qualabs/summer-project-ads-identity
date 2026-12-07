// node --test player/test/
//
// The mocked check (player/mockcheck.js): the result of each demo scenario,
// in the shape the page state takes from the real checks. The IDs are
// placeholders.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mockCheck } from "../mockcheck.js";
import { adStarted, checkFinished, next, START } from "../pagestate.js";

const HAND = {
  type01: "10.23/AAAA-AAAA-AAAA-AAAA-0001",
  type02: "10.23/AAAA-AAAA-AAAA-AAAA-0002",
  type04: "10.23/AAAA-AAAA-AAAA-AAAA-0004",
};
const ad = (hand = HAND) => ({ path: "main playlist", adId: "TEST0000000H", duration: 12, hand: { ...hand } });
const passing = (type) => ({ id: HAND[type], signed: HAND[type], match: true, inHand: true });
const state = (a, scenario) => [adStarted(a), checkFinished(a, mockCheck(a, scenario))].reduce(next, START);

test("legitimate ad: every ID of the ad is the signed one and is in HAND", () => {
  assert.deepEqual(mockCheck(ad(), "legit"), {
    signature: "valid",
    ids: { type01: passing("type01"), type02: passing("type02"), type04: passing("type04") },
    permission: "ok",
    problems: [],
    manifest: { signer: null, issuedOn: null, app: null },
  });
});

test("non-existent HAND ID: the last ID is the signed one, but HAND does not have it", () => {
  const r = mockCheck(ad(), "nonexistent");
  assert.deepEqual(r.ids, { type01: passing("type01"), type02: passing("type02"),
                            type04: { ...passing("type04"), inHand: false } });
  assert.equal(r.signature, "valid");
  assert.equal(r.permission, "failed");
  assert.deepEqual(r.problems, ["the Type 04 is not in HAND"]);
});

test("swapped HAND ID: the last ID is in HAND but is not the signed one, which the mock does not know", () => {
  const r = mockCheck(ad(), "swapped");
  assert.deepEqual(r.ids, { type01: passing("type01"), type02: passing("type02"),
                            type04: { id: HAND.type04, signed: null, match: false, inHand: true } });
  assert.equal(r.permission, "ok");
  assert.deepEqual(r.problems, ["the Type 04 is not the one the producer signed"]);
});

test("the ID that fails is the last type the ad carries", () => {
  const { type04, ...two } = HAND;
  assert.equal(mockCheck(ad(two), "nonexistent").ids.type02.inHand, false);
  assert.equal(mockCheck(ad(two), "swapped").ids.type02.match, false);
});

test("a stream that is none of the scenarios passes", () => {
  assert.deepEqual(mockCheck(ad(), null), mockCheck(ad(), "legit"));
});

test("an ad with no IDs has nothing to fail", () => {
  assert.deepEqual(mockCheck(ad({}), "swapped").ids, {});
  assert.deepEqual(mockCheck(ad({}), "swapped").problems, []);
});

test("the page state gives each scenario its own verdict, delivery and row", () => {
  const seen = (scenario) => {
    const s = state(ad(), scenario);
    return [s.phase, s.last.delivery.state, s.ids.at(-1).result];
  };
  assert.deepEqual(seen("legit"), ["verified", "kept", "Match"]);
  assert.deepEqual(seen("nonexistent"), ["notVerified", "kept", "Not in HAND"]);
  assert.deepEqual(seen("swapped"), ["notVerified", "changed", "Differs"]);
});
