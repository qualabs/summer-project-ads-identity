// node --test player/test/
//
// The "How the IDs travel" section (player/journey.js): the three milestones
// and the six steps, from the state of the page. The IDs are placeholders.

import { test } from "node:test";
import assert from "node:assert/strict";
import { journey } from "../journey.js";
import { adEnded, adStarted, checkFinished, next, START } from "../pagestate.js";

const HAND = {
  type01: "10.23/AAAA-AAAA-AAAA-AAAA-0001",
  type02: "10.23/AAAA-AAAA-AAAA-AAAA-0002",
  type04: "10.23/AAAA-AAAA-AAAA-AAAA-0004",
};
const ad = (over = {}) => ({ path: "main playlist", adId: "TEST0000000H", duration: 78, hand: { ...HAND }, ...over });
const fact = (type, over = {}) => ({ id: HAND[type], signed: HAND[type], match: true, inHand: true, ...over });
const result = (ids = {}, over = {}) => ({
  signature: "valid",
  ids: { type01: fact("type01"), type02: fact("type02"), type04: fact("type04"), ...ids },
  permission: "ok", problems: [], manifest: { signer: null, issuedOn: null, app: null }, ...over,
});
const LEGIT = result();
const NONEXISTENT = result({ type04: fact("type04", { inHand: false }) }, { permission: "failed" });
const SWAPPED = result({ type04: fact("type04", { signed: "10.23/AAAA-AAAA-AAAA-AAAA-9994", match: false }) });
const SCENARIOS = [LEGIT, NONEXISTENT, SWAPPED];

const checking = (a = ad()) => next(START, adStarted(a));
const checked = (r, a = ad()) => [adStarted(a), checkFinished(a, r)].reduce(next, START);
const ended = (r) => next(checked(r), adEnded());

const tones = (list) => list.map((item) => item.tone);
const chipsOf = (view) => view.steps.map((s) => s.chip);

test("before any ad: the signing side is green, the delivery and the check wait", () => {
  const { milestones, steps } = journey(START, "ssai");
  assert.deepEqual(milestones, [
    { title: "Signed by the producer", text: "The talent IDs are sealed inside the ad.", tone: "ok" },
    { title: "Delivered through SSAI", text: "The ad has not reached the player yet.", tone: "wait" },
    { title: "Checked in the player", text: "Runs when the ad break starts.", tone: "wait" },
  ]);
  assert.deepEqual(tones(steps), ["ok", "ok", "ok", "wait", "wait", "wait"]);
  assert.deepEqual(chipsOf({ steps }), ["Signed", "Signed", "Signed", "Pending", "Pending", "Waiting"]);
  assert.deepEqual(steps[5], {
    n: 6, title: "Player", text: "Reads the IDs and compares them with the signed manifest.",
    carry: "received vs signed", chip: "Waiting", tone: "wait",
  });
});

test("the six steps of each path: what carries the IDs at each one", () => {
  const ssai = journey(START, "ssai").steps;
  assert.deepEqual(ssai.map((s) => [s.n, s.title, s.carry]), [
    [1, "Signed ad", "C2PA manifest"],
    [2, "Bridge", "hand_ids.json"],
    [3, "Ad server", "VAST <Extension>"],
    [4, "MediaTailor", "custom_vast_data"],
    [5, "Playlist signal", "EXT-X-DATERANGE"],
    [6, "Player", "received vs signed"],
  ]);
  assert.equal(ssai[4].text, "The IDs sit in the stitched playlist the player loads.");

  const sgai = journey(START, "sgai");
  assert.equal(sgai.milestones[1].title, "Delivered through SGAI");
  assert.deepEqual([sgai.steps[3].title, sgai.steps[3].carry], ["vast-2-sgai", "asset list → ad playlist"]);
  assert.equal(sgai.steps[4].text, "The IDs sit in the playlist of the ad, loaded for the interstitial.");
  // The signing side is the same on both paths
  assert.deepEqual(sgai.steps.slice(0, 3), ssai.slice(0, 3));
});

test("while the check runs nothing is red, whatever the result will be", () => {
  const view = journey(checking(), "ssai");
  assert.deepEqual(tones(view.milestones), ["ok", "wait", "wait"]);
  assert.deepEqual(tones(view.steps), ["ok", "ok", "ok", "wait", "wait", "wait"]);
  assert.equal(view.milestones[1].text, "The ad reached the player. Its IDs are being checked.");
  assert.equal(view.milestones[2].text, "Checking the IDs of this ad.");
  assert.deepEqual(chipsOf(view).slice(3), ["Pending", "Pending", "Waiting"]);
});

test("legitimate ad: everything green, with the number of IDs", () => {
  const view = journey(checked(LEGIT), "ssai");
  assert.deepEqual(tones(view.milestones), ["ok", "ok", "ok"]);
  assert.equal(view.milestones[1].text, "The IDs travelled with the ad to the player.");
  assert.equal(view.milestones[2].text, "All 3 IDs match what was signed.");
  assert.deepEqual(tones(view.steps), ["ok", "ok", "ok", "ok", "ok", "ok"]);
  assert.deepEqual(chipsOf(view), ["3 IDs", "3 IDs", "3 IDs", "3 IDs", "3 IDs", "Verified"]);
  assert.deepEqual([view.steps[5].text, view.steps[5].carry],
                   ["Reads the IDs and compares them with the signed manifest.", "received = signed"]);
});

test("non-existent HAND ID: the delivery is green while the check is red", () => {
  const view = journey(checked(NONEXISTENT), "sgai");
  assert.deepEqual(tones(view.milestones), ["ok", "ok", "bad"]);
  assert.equal(view.milestones[1].text, "The IDs travelled with the ad to the player.");
  assert.equal(view.milestones[2].text, "1 ID does not exist in HAND: validation failed.");
  assert.deepEqual(tones(view.steps), ["ok", "ok", "ok", "ok", "ok", "bad"]);
  assert.deepEqual(chipsOf(view), ["3 IDs", "3 IDs", "3 IDs", "3 IDs", "3 IDs", "Not verified"]);
  assert.deepEqual([view.steps[5].text, view.steps[5].carry],
                   ["Reads the IDs and looks them up in HAND. One of them is not there.", "ID not found in HAND"]);
});

test("swapped HAND ID: the delivery and the check are red, the signing side stays green", () => {
  const view = journey(checked(SWAPPED), "ssai");
  assert.deepEqual(tones(view.milestones), ["ok", "bad", "bad"]);
  assert.equal(view.milestones[1].text, "One ID was swapped on the way for another one that exists in HAND.");
  assert.equal(view.milestones[2].text, "1 ID is not the one that was signed: not verified.");
  assert.deepEqual(tones(view.steps), ["ok", "ok", "ok", "bad", "bad", "bad"]);
  assert.deepEqual(chipsOf(view), ["3 IDs", "3 IDs", "3 IDs", "1 ID swapped", "1 ID swapped", "Not verified"]);
  assert.equal(view.steps[5].carry, "received ≠ signed");
});

test("after the ad the section stays as it was, and the third milestone says it is the last ad's result", () => {
  const afters = [
    "Last ad: all 3 IDs matched what was signed.",
    "Last ad: 1 ID did not exist in HAND. Validation failed.",
    "Last ad: 1 ID was not the one signed. Not verified.",
  ];
  SCENARIOS.forEach((r, i) => {
    const during = journey(checked(r), "ssai");
    const after = journey(ended(r), "ssai");
    assert.equal(after.milestones[2].text, afters[i]);
    assert.deepEqual(after.steps, during.steps);
    assert.deepEqual(tones(after.milestones), tones(during.milestones));
    assert.deepEqual(after.milestones[1], during.milestones[1]);
  });
});

test("the next ad is checked from scratch: the section waits again", () => {
  const b = ad({ adId: "TEST0000001H" });
  const view = journey(next(ended(SWAPPED), adStarted(b)), "ssai");
  assert.deepEqual(tones(view.milestones), ["ok", "wait", "wait"]);
  assert.deepEqual(chipsOf(view), ["Signed", "Signed", "Signed", "Pending", "Pending", "Waiting"]);
});

test("an ad that ended before its check finished: grey, and it does not say no ad has come", () => {
  const view = journey(next(checking(), adEnded()), "ssai");
  assert.deepEqual(tones(view.milestones), ["ok", "wait", "wait"]);
  assert.equal(view.milestones[1].text, "The last ad reached the player.");
  assert.equal(view.milestones[2].text, "Last ad: it ended before its check finished.");
  assert.deepEqual(chipsOf(view), ["Signed", "Signed", "Signed", "Not checked", "Not checked", "Not checked"]);
  assert.equal(view.steps[5].carry, "received vs signed");
});

test("a check that could not run: grey, neither green nor red", () => {
  const view = journey(checked(result({ type04: fact("type04", { match: null, inHand: null }) }, { permission: "unknown" })), "ssai");
  assert.deepEqual(tones(view.milestones), ["ok", "wait", "wait"]);
  assert.equal(view.milestones[1].text, "Whether the IDs travelled intact could not be checked.");
  assert.equal(view.milestones[2].text, "The check could not run.");
  assert.deepEqual(tones(view.steps).slice(3), ["wait", "wait", "wait"]);
  assert.deepEqual(chipsOf(view).slice(3), ["Couldn't check", "Couldn't check", "Couldn't check"]);
});

test("the registry did not answer but the comparison ran: the delivery is green, the check grey", () => {
  const noRegistry = (type) => fact(type, { inHand: null });
  const r = result({ type01: noRegistry("type01"), type02: noRegistry("type02"), type04: noRegistry("type04") },
                   { permission: "unknown" });
  assert.deepEqual(tones(journey(checked(r), "ssai").milestones), ["ok", "ok", "wait"]);
});

test("an ad whose IDs can't be read: red, and the signing side is grey, since no signature was checked", () => {
  const view = journey(next(START, adStarted({ path: "main playlist", error: "payload is not base64 JSON" })), "ssai");
  assert.deepEqual(tones(view.milestones), ["wait", "bad", "bad"]);
  assert.deepEqual(chipsOf(view),
                   ["Couldn't check", "Couldn't check", "Couldn't check", "Unreadable", "Unreadable", "Not verified"]);
});

// --- The signing side follows the manifest's signature, as the panel does

const notCompared = (type) => fact(type, { signed: null, match: null });
const UNSIGNED = { type01: notCompared("type01"), type02: notCompared("type02"), type04: notCompared("type04") };
const INVALID = result(UNSIGNED, { signature: "invalid" });
const NO_MANIFEST = result(UNSIGNED, { signature: "unknown" });

test("a signature that is not valid: the signing side is red and says so, during the ad and after it", () => {
  for (const state of [checked(INVALID), ended(INVALID)]) {
    const view = journey(state, "ssai");
    assert.deepEqual(view.milestones[0],
                     { title: "Signed by the producer", text: "The manifest's signature is not valid.", tone: "bad" });
    assert.deepEqual(tones(view.steps).slice(0, 3), ["bad", "bad", "bad"]);
    assert.deepEqual(chipsOf(view).slice(0, 3), ["Not valid", "Not valid", "Not valid"]);
    assert.equal(view.milestones[2].tone, "bad");
  }
});

test("a manifest that could not be read: the signing side is grey, not green", () => {
  for (const state of [checked(NO_MANIFEST), ended(NO_MANIFEST)]) {
    const view = journey(state, "ssai");
    assert.deepEqual(view.milestones[0],
                     { title: "Signed by the producer", text: "The manifest's signature could not be checked.", tone: "wait" });
    assert.deepEqual(tones(view.steps).slice(0, 3), ["wait", "wait", "wait"]);
    assert.deepEqual(chipsOf(view).slice(0, 3), ["Couldn't check", "Couldn't check", "Couldn't check"]);
  }
});

test("with no result yet the signing side is green, also for the ad after one with a bad signature", () => {
  const b = ad({ adId: "TEST0000001H" });
  const view = journey(next(ended(INVALID), adStarted(b)), "ssai");
  assert.equal(view.milestones[0].tone, "ok");
  assert.deepEqual(chipsOf(view).slice(0, 3), ["Signed", "Signed", "Signed"]);
});

test("the signing side counts the ad's IDs: two when it has no Type 04", () => {
  const { type04, ...two } = HAND;
  const r = result({}, { ids: { type01: fact("type01"), type02: fact("type02") } });
  assert.deepEqual(chipsOf(journey(checked(r, ad({ hand: two })), "ssai")).slice(0, 5), Array(5).fill("2 IDs"));
});
