// node --test player/test/
//
// The verdict on an ad and the reason for it (player/verdict.js). The rows
// and the sentences are tested through the page's state, in
// pagestate.test.mjs. The IDs are placeholders.

import { test } from "node:test";
import assert from "node:assert/strict";
import { judge } from "../verdict.js";

const HAND = { type01: "10.23/AAAA-AAAA-AAAA-AAAA-0001", type02: "10.23/AAAA-AAAA-AAAA-AAAA-0002" };
const OTHER = "10.23/AAAA-AAAA-AAAA-AAAA-FFFF";
const ad = (over = {}) => ({ hand: { ...HAND }, ...over });
const signed = (over = {}) => ({ match: true, inHand: true, ...over });
const result = (over = {}, type02 = {}) => ({
  signature: "valid", permission: "ok", ids: { type01: signed(), type02: signed(type02) }, ...over,
});

const CASES = [
  ["every check passed", ad(), result(), "verified", "verified"],
  ["the signature is not valid", ad(), result({ signature: "invalid" }), "notVerified", "signature"],
  ["an ID is not the signed one", ad(), result({}, { match: false }), "notVerified", "differs"],
  ["an ID is not in HAND", ad(), result({}, { inHand: false }), "notVerified", "notInHand"],
  ["the permission is not confirmed", ad(), result({ permission: "failed" }), "notVerified", "permission"],
  ["the segments carry another ID", ad({ segments: { hand: { ...HAND, type02: OTHER } } }), result(), "notVerified", "segments"],
  ["the segments lack an ID", ad({ segments: { hand: { type01: HAND.type01 } } }), result(), "notVerified", "segments"],
  ["the segments carry the same IDs", ad({ segments: { hand: { ...HAND } } }), result(), "verified", "verified"],
  ["the registry did not answer", ad(), result({ permission: "unknown" }, { inHand: null }), "couldntCheck", "couldntCheck"],
  ["the ad has no IDs and no check ran", ad({ hand: {} }), { signature: "unknown", permission: "unknown", ids: {} },
   "couldntCheck", "couldntCheck"],
];

for (const [name, a, r, verdict, reason] of CASES) {
  test(`${name}: ${verdict}, because of ${reason}`, () => {
    const judged = judge(a, r);
    assert.deepEqual([judged.verdict, judged.reason], [verdict, reason]);
  });
}

test("an ad with one HAND ID is verified like any other", () => {
  const one = { type01: HAND.type01 };
  assert.equal(judge(ad({ hand: one }), result({ ids: { type01: signed() } })).verdict, "verified");
});
