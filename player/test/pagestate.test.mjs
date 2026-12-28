// node --test player/test/
//
// The state of the page (player/pagestate.js): what the page shows after
// each thing the player reports. An ad here is what adreader.js gives to
// onAd, a result is what the player's checks give back for it (the shape is
// in verdict.js and in the README). The IDs are placeholders.

import { test } from "node:test";
import assert from "node:assert/strict";
import { joinChecks } from "../checks.js";
import { checkPermission, CONSENTED, TYPE02 } from "../hand.js";
import { adEnded, adStarted, checkFinished, next, panelToggled, reset, segmentsRead, START } from "../pagestate.js";

const HAND = {
  type01: "10.23/AAAA-AAAA-AAAA-AAAA-0001",
  type02: "10.23/AAAA-AAAA-AAAA-AAAA-0002",
  type04: "10.23/AAAA-AAAA-AAAA-AAAA-0004",
};
const SIGNED_04 = "10.23/AAAA-AAAA-AAAA-AAAA-9994";
const MANIFEST = { signer: "Test signer", issuedOn: null, app: "test tool" };
const ad = (over = {}) => ({
  path: "main playlist", adId: "TEST0000000H", duration: 12, hand: { ...HAND }, ...over,
});

// What the checks say about one ID: by default it is the signed one and HAND has it
const fact = (type, over = {}) => ({ id: HAND[type], signed: HAND[type], match: true, inHand: true, ...over });
const result = (ids = {}, over = {}) => ({
  signature: "valid",
  ids: { type01: fact("type01"), type02: fact("type02"), type04: fact("type04"), ...ids },
  permission: "ok", problems: [], manifest: MANIFEST, ...over,
});
// The three scenarios of the design
const LEGIT = result();
const NONEXISTENT = result({ type04: fact("type04", { inHand: false }) },
                           { permission: "failed", problems: ["the Type 04 is not in HAND"] });
const SWAPPED = result({ type04: fact("type04", { signed: SIGNED_04, match: false }) },
                       { problems: ["the Type 04 is not the one the producer signed"] });
// Today's tampered ad: an ID changed on the way to one HAND does not have
const CHANGED_TO_UNKNOWN = result({ type04: fact("type04", { signed: SIGNED_04, match: false, inHand: false }) },
                                  { permission: "failed" });
// The names the older tests below use
const ALL_MATCH = LEGIT;
const ONE_DIFFERS = SWAPPED;

const after = (...events) => events.reduce(next, START);
const checked = (r, a = ad()) => after(adStarted(a), checkFinished(a, r));
const results = (s) => s.ids.map((row) => row.result);

test("the page starts on programme content, with no ad and no result", () => {
  assert.deepEqual(START, {
    phase: "programme", ad: null, ids: [], signature: null, manifest: null, problems: [], last: null, results: [],
    panelOpen: true,
  });
});

test("an ad that starts is being checked: its IDs are listed with no result yet", () => {
  const a = ad();
  const s = after(adStarted(a));
  assert.equal(s.phase, "checking");
  assert.equal(s.ad, a);
  assert.deepEqual(s.ids, [
    { type: "type01", label: "Type 01", id: HAND.type01, result: null, signed: null, segment: null, notInSegments: false },
    { type: "type02", label: "Type 02", id: HAND.type02, result: null, signed: null, segment: null, notInSegments: false },
    { type: "type04", label: "Type 04", id: HAND.type04, result: null, signed: null, segment: null, notInSegments: false },
  ]);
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

test("nothing reports a failure before the check finishes, whatever its result will be", () => {
  const s = after(adStarted(ad()));
  assert.equal(s.phase, "checking");
  assert.equal(s.last, null);
  assert.equal(s.signature, null);
  assert.deepEqual(s.problems, []);
  assert.ok(s.ids.every((r) => r.result === null));
});

// --- Each row, from what the checks say about its ID

const rowOf = (facts) => checked(result({ type04: fact("type04", { signed: SIGNED_04, ...facts }) })).ids[2];

test("a row's result, for every answer of the two checks: a known failure wins over a check that did not run", () => {
  const table = [
    // match, inHand, row
    [true, true, "Match"],
    [true, false, "Not in HAND"],
    [false, false, "Not in HAND"],
    [null, false, "Not in HAND"],
    [false, true, "Differs"],
    [false, null, "Differs"],
    [true, null, "Couldn't check"],
    [null, true, "Couldn't check"],
    [null, null, "Couldn't check"],
  ];
  for (const [match, inHand, row] of table) {
    assert.equal(rowOf({ match, inHand }).result, row, `match ${match}, inHand ${inHand}`);
  }
});

test("only a row that differs has the signed ID", () => {
  assert.equal(rowOf({ match: false, inHand: true }).signed, SIGNED_04);
  assert.equal(rowOf({ match: false, inHand: false }).signed, null); // Not in HAND: no second line
  assert.equal(rowOf({ match: true, inHand: true }).signed, null);
});

test("a differing ID whose signed value is not known has no signed ID", () => {
  const row = rowOf({ signed: null, match: false, inHand: true });
  assert.deepEqual(row, { type: "type04", label: "Type 04", id: HAND.type04, result: "Differs", signed: null, segment: null, notInSegments: false });
});

test("a row's ID is the one the stream carried, whatever ID the result has for it", () => {
  const s = checked(result({ type04: fact("type04", { id: SIGNED_04 }) }));
  assert.equal(s.ids[2].id, HAND.type04);
});

test("an ID the producer signed that the stream does not carry gets a row of its own, with no ID", () => {
  const { type04, ...two } = HAND;
  const r = result({ type04: { id: null, signed: SIGNED_04, match: false, inHand: null } });
  const s = checked(r, ad({ hand: two }));
  assert.deepEqual(s.ids[2], { type: "type04", label: "Type 04", id: null, result: "Differs", signed: SIGNED_04, segment: null, notInSegments: false });
  assert.equal(s.phase, "notVerified");
});

test("an ID of the ad the checks say nothing about could not be checked", () => {
  const { type04, ...two } = result().ids;
  const s = checked(result({}, { ids: two }));
  assert.deepEqual(s.ids[2], { type: "type04", label: "Type 04", id: HAND.type04, result: "Couldn't check", signed: null, segment: null, notInSegments: false });
  assert.equal(s.phase, "couldntCheck");
});

// --- The three scenarios of the design

test("legitimate ad: verified, the delivery kept the IDs, every row says Match", () => {
  const s = checked(LEGIT);
  assert.equal(s.phase, "verified");
  assert.deepEqual(results(s), ["Match", "Match", "Match"]);
  assert.equal(s.signature, "valid");
  assert.equal(s.manifest, MANIFEST);
  assert.deepEqual(s.last, {
    verdict: "verified",
    count: 3,
    signature: "valid",
    banner: "The talent IDs in this stream are the ones the producer signed.",
    delivery: { state: "kept", sentence: "The IDs travelled with the ad to the player.", chip: "3 IDs" },
    check: {
      sentence: "All 3 IDs match what was signed.",
      after: "Last ad: all 3 IDs matched what was signed.",
      step: { text: "Reads the IDs and compares them with the signed manifest.", note: "received = signed", chip: "Verified" },
    },
  });
});

test("non-existent HAND ID: the delivery kept the IDs, and the check fails", () => {
  const s = checked(NONEXISTENT);
  assert.equal(s.phase, "notVerified");
  assert.deepEqual(results(s), ["Match", "Match", "Not in HAND"]);
  assert.deepEqual(s.problems, ["the Type 04 is not in HAND"]);
  assert.deepEqual(s.last, {
    verdict: "notVerified",
    count: 3,
    signature: "valid",
    banner: "A talent ID in this ad does not exist in HAND, so it cannot be validated.",
    delivery: { state: "kept", sentence: "The IDs travelled with the ad to the player.", chip: "3 IDs" },
    check: {
      sentence: "1 ID does not exist in HAND: validation failed.",
      after: "Last ad: 1 ID did not exist in HAND. Validation failed.",
      step: { text: "Reads the IDs and looks them up in HAND. One of them is not there.",
              note: "ID not found in HAND", chip: "Not verified" },
    },
  });
});

test("swapped HAND ID: the delivery changed an ID, and the check fails", () => {
  const s = checked(SWAPPED);
  assert.equal(s.phase, "notVerified");
  assert.deepEqual(s.ids.map((r) => [r.result, r.signed]), [["Match", null], ["Match", null], ["Differs", SIGNED_04]]);
  assert.deepEqual(s.last, {
    verdict: "notVerified",
    count: 3,
    signature: "valid",
    banner: "A talent ID in this stream exists in HAND, but it is not the one the producer signed.",
    delivery: { state: "changed", sentence: "One ID was swapped on the way for another one that exists in HAND.",
                chip: "1 ID swapped" },
    check: {
      sentence: "1 ID is not the one that was signed: not verified.",
      after: "Last ad: 1 ID was not the one signed. Not verified.",
      step: { text: "Reads the IDs and compares them with the signed manifest.", note: "received ≠ signed", chip: "Not verified" },
    },
  });
});

// --- What the design does not draw, from the same facts

test("an ID changed on the way to one HAND does not have: the delivery says so, the row says Not in HAND", () => {
  const s = checked(CHANGED_TO_UNKNOWN);
  assert.equal(s.phase, "notVerified");
  assert.deepEqual(results(s), ["Match", "Match", "Not in HAND"]);
  assert.deepEqual(s.last.delivery, {
    state: "changed", sentence: "One ID was changed on the way to one that does not exist in HAND.", chip: "1 ID changed",
  });
  assert.equal(s.last.check.sentence, "1 ID does not exist in HAND: validation failed.");
});

test("the result keeps the manifest's signature after the ad, when the state's own is cleared", () => {
  const a = ad();
  const s = after(adStarted(a), checkFinished(a, result({}, { signature: "invalid" })), adEnded());
  assert.equal(s.signature, null);
  assert.equal(s.last.signature, "invalid");
});

test("the result says how many IDs the ad had", () => {
  const { type04, ...two } = HAND;
  const twoIds = { type01: fact("type01"), type02: fact("type02") };
  assert.equal(checked(result({}, { ids: twoIds }), ad({ hand: two })).last.count, 2);
});

test("the sentences count the IDs", () => {
  const { type04, ...two } = HAND;
  const twoIds = { type01: fact("type01"), type02: fact("type02") };
  const a = ad({ hand: two });
  const all = checked(result({}, { ids: twoIds }), a).last;
  assert.equal(all.check.after, "Last ad: all 2 IDs matched what was signed.");
  assert.equal(all.delivery.chip, "2 IDs");

  const swapped = checked(result({ type01: fact("type01", { match: false }), type02: fact("type02", { match: false }) })).last;
  assert.equal(swapped.delivery.sentence, "2 IDs were swapped on the way for others that exist in HAND.");
  assert.equal(swapped.delivery.chip, "2 IDs swapped");
  assert.equal(swapped.check.sentence, "2 IDs are not the ones that were signed: not verified.");
  assert.equal(swapped.check.after, "Last ad: 2 IDs were not the ones signed. Not verified.");

  const missing = checked(result({ type01: fact("type01", { inHand: false }), type02: fact("type02", { inHand: false }) })).last;
  assert.equal(missing.check.sentence, "2 IDs do not exist in HAND: validation failed.");
  assert.equal(missing.check.after, "Last ad: 2 IDs did not exist in HAND. Validation failed.");
  assert.equal(missing.check.step.text, "Reads the IDs and looks them up in HAND. 2 of them are not there.");

  const changed = checked(result({ type01: fact("type01", { match: false, inHand: false }),
                                   type02: fact("type02", { match: false, inHand: false }) })).last;
  assert.equal(changed.delivery.sentence, "2 IDs were changed on the way to ones that do not exist in HAND.");
  assert.equal(changed.delivery.chip, "2 IDs changed");
});

test("changed IDs that are not all in HAND, or not all missing from it, were just changed", () => {
  const mixed = checked(result({ type01: fact("type01", { match: false }),
                                 type04: fact("type04", { match: false, inHand: false }) })).last;
  assert.equal(mixed.delivery.sentence, "2 IDs were changed on the way.");
  const unknown = checked(result({ type04: fact("type04", { match: false, inHand: null }) })).last;
  assert.equal(unknown.delivery.sentence, "One ID was changed on the way.");
  assert.equal(unknown.banner, "A talent ID in this stream is not the one the producer signed.");
});

test("a swap is reported before an ID that is not in HAND", () => {
  const s = checked(result({ type01: fact("type01", { inHand: false }), type04: fact("type04", { match: false }) }));
  assert.equal(s.last.check.step.note, "received ≠ signed");
});

test("a manifest whose signature is not valid: not verified, nothing was compared", () => {
  const notCompared = (type) => fact(type, { signed: null, match: null });
  const s = checked(result({ type01: notCompared("type01"), type02: notCompared("type02"), type04: notCompared("type04") },
                           { signature: "invalid" }));
  assert.equal(s.phase, "notVerified");
  assert.equal(s.signature, "invalid");
  assert.deepEqual(results(s), ["Couldn't check", "Couldn't check", "Couldn't check"]);
  assert.equal(s.last.delivery.state, "unknown");
  assert.equal(s.last.banner, "The manifest's signature is not valid, so the talent IDs cannot be trusted.");
  assert.equal(s.last.check.after, "Last ad: the manifest's signature was not valid. Not verified.");
});

test("every ID matches and is in HAND, but the permission fails: not verified", () => {
  const s = checked(result({}, { permission: "failed", problems: ["consent is revoked, not consented"] }));
  assert.equal(s.phase, "notVerified");
  assert.deepEqual(results(s), ["Match", "Match", "Match"]);
  assert.equal(s.last.delivery.state, "kept");
  assert.equal(s.last.check.sentence, "HAND does not confirm the permission: not verified.");
});

test("couldn't check: nothing failed, but something could not run. Neither verified nor not verified", () => {
  const noRegistry = (type) => fact(type, { inHand: null });
  const cases = [
    result({}, { signature: "unknown" }),
    result({}, { permission: "unknown" }),
    result({ type01: noRegistry("type01"), type02: noRegistry("type02"), type04: noRegistry("type04") }, { permission: "unknown" }),
    result({}, { ids: {} }),
  ];
  for (const r of cases) {
    const s = checked(r);
    assert.equal(s.phase, "couldntCheck");
    assert.equal(s.last.verdict, "couldntCheck");
    assert.equal(s.last.banner, "The talent IDs of this ad could not be checked.");
    assert.equal(s.last.check.step.chip, "Couldn't check");
  }
  // The registry did not answer, but the comparison ran: the delivery is known
  assert.equal(checked(cases[2]).last.delivery.state, "kept");
  assert.deepEqual(checked(result({ type04: fact("type04", { match: null }) })).last.delivery,
                   { state: "unknown", sentence: "Whether the IDs travelled intact could not be checked.", chip: "Couldn't check" });
});

test("a failure wins over a check that could not run", () => {
  assert.equal(checked(result({ type04: fact("type04", { inHand: false }) }, { signature: "unknown" })).phase, "notVerified");
  assert.equal(checked(result({ type04: fact("type04", { match: false, inHand: null }) }, { permission: "unknown" })).phase,
               "notVerified");
});

// --- The permission fails: the results here are the real checks' (hand.js and
// checks.js), with a stand-in for the registry and for the signature check

const registry = (consentStatus) => async () => ({
  ok: true, status: 200,
  json: async () => ({ id: HAND.type02, type: TYPE02, attributes: { content: {
    licensedHuman: HAND.type01, productionEntity: HAND.type04, consent: { consentStatus } } } }),
});
const signatureCheck = (ok, signed) => ({
  signature: { ok, problems: [] }, match: { ok: null, problems: [] }, signed, manifest: MANIFEST,
});
const SIGNED = signatureCheck(true, HAND);
const NO_MANIFEST = signatureCheck(null, null);
const reallyChecked = async (a, signature, consent = CONSENTED) =>
  checked(joinChecks(a, signature, await checkPermission(a.hand, registry(consent))), a);

const NOT_COMPARED = { state: "unknown", sentence: "Whether the IDs travelled intact could not be checked.",
                       chip: "Couldn't check" };

test("consent revoked, every ID is the signed one: the banner says so", async () => {
  const s = await reallyChecked(ad(), SIGNED, "revoked");
  assert.equal(s.phase, "notVerified");
  assert.equal(s.last.banner, "The talent IDs are the signed ones, but HAND does not confirm the permission to use them.");
  assert.equal(s.last.delivery.state, "kept");
});

test("consent revoked and no manifest to compare with: the banner does not say the IDs are signed", async () => {
  const s = await reallyChecked(ad(), NO_MANIFEST, "revoked");
  assert.equal(s.phase, "notVerified");
  assert.equal(s.last.banner, "HAND does not confirm the permission to use the talent IDs, "
                              + "and whether they are the signed ones could not be checked.");
  assert.equal(s.last.check.sentence, "HAND does not confirm the permission: not verified.");
  assert.deepEqual(s.last.delivery, NOT_COMPARED);
});

test("IDs that match a manifest whose signature was not checked are not called signed", () => {
  const s = checked(result({}, { signature: "unknown", permission: "failed" }));
  assert.match(s.last.banner, /could not be checked/);
});

const NO_IDS = {
  sentence: "The ad has no talent IDs: not verified.",
  after: "Last ad: it had no talent IDs. Not verified.",
  step: { text: "Reads the IDs and compares them with the signed manifest.", note: "no IDs received", chip: "Not verified" },
};

test("an ad with no IDs and no manifest: not verified, and only the missing IDs are the reason", async () => {
  const s = await reallyChecked(ad({ hand: {} }), NO_MANIFEST);
  assert.equal(s.phase, "notVerified");
  assert.deepEqual(s.ids, []);
  assert.deepEqual(s.last, {
    verdict: "notVerified", count: 0, signature: "unknown",
    banner: "This ad reached the player with no talent IDs.", delivery: NOT_COMPARED, check: NO_IDS,
  });
});

test("an ad with no IDs whose manifest has them: the signed IDs are missing, not changed", async () => {
  const s = await reallyChecked(ad({ hand: {} }), SIGNED);
  assert.equal(s.phase, "notVerified");
  assert.equal(s.last.banner, "This ad reached the player with no talent IDs.");
  assert.deepEqual(s.last.check, NO_IDS);
  assert.deepEqual(s.last.delivery, {
    state: "changed", sentence: "The 3 signed IDs did not reach the player.", chip: "3 IDs missing",
  });
  const one = await reallyChecked(ad({ hand: {} }), signatureCheck(true, { type02: HAND.type02 }));
  assert.equal(one.last.delivery.sentence, "The signed ID did not reach the player.");
  assert.equal(one.last.delivery.chip, "1 ID missing");
});

test("an ad with no IDs and a signature that is not valid: the signature is the reason", async () => {
  const s = await reallyChecked(ad({ hand: {} }), signatureCheck(false, HAND));
  assert.equal(s.last.banner, "The manifest's signature is not valid, so the talent IDs cannot be trusted.");
});

test("IDs only in the ad's segments: the disagreement is the reason, not that there are none", async () => {
  const s = await reallyChecked(ad({ hand: {}, segments: { hand: { ...HAND } } }), NO_MANIFEST);
  assert.equal(s.phase, "notVerified");
  assert.equal(s.last.banner, "The talent IDs in the playlist are not the ones in the ad's segments.");
});

test("an ad with no IDs is not verified, even with a permission that is ok", () => {
  // checkPermission never gives this today: the guard is in verdict.js too
  const s = checked(result({}, { ids: {} }), ad({ hand: {} }));
  assert.equal(s.phase, "couldntCheck");
});

test("no IDs in the playlist and unreadable ones in the segments: they could not be read, not that there are none", async () => {
  for (const signature of [NO_MANIFEST, SIGNED]) {
    const s = await reallyChecked(ad({ hand: {}, segments: { error: "not a version 1 payload" } }), signature);
    assert.equal(s.phase, "notVerified");
    assert.equal(s.last.banner, "The talent IDs of this ad could not be read.");
    assert.equal(s.last.check.step.note, "IDs unreadable");
    assert.deepEqual(s.last.delivery, {
      state: "changed", sentence: "The ad's talent IDs did not reach the player in a form it can read.", chip: "Unreadable",
    });
  }
});

// --- Around the ad

test("the ad ends: the page is back to the programme look and keeps the last ad's result", () => {
  const a = ad();
  const during = after(adStarted(a), checkFinished(a, NONEXISTENT));
  const s = next(during, adEnded());
  assert.equal(s.phase, "adEnded");
  assert.equal(s.ad, null);
  assert.deepEqual(s.ids, []);
  assert.equal(s.signature, null);
  assert.equal(s.manifest, null);
  assert.deepEqual(s.problems, []);
  assert.deepEqual(s.last, during.last);
  assert.equal(s.last.delivery.state, "kept");
  assert.equal(s.last.verdict, "notVerified");
});

// --- The Content Credentials panel

test("the panel is open for every ad, so it shows by itself when the check finishes", () => {
  assert.equal(checked(LEGIT).panelOpen, true);
});

test("the CR icon closes the panel and opens it again", () => {
  const closed = next(checked(LEGIT), panelToggled());
  assert.equal(closed.panelOpen, false);
  assert.equal(closed.phase, "verified");
  assert.equal(next(closed, panelToggled()).panelOpen, true);
});

test("a click on the CR icon while the check runs changes nothing: the panel still opens by itself", () => {
  const a = ad();
  const checking = after(adStarted(a));
  assert.deepEqual(next(checking, panelToggled()), checking);
  assert.equal(after(adStarted(a), panelToggled(), checkFinished(a, LEGIT)).panelOpen, true);
});

test("a panel closed on one ad is open again on the next", () => {
  const a = ad();
  const b = ad({ adId: "TEST0000001H" });
  const s = after(adStarted(a), checkFinished(a, LEGIT), panelToggled(), adEnded(), adStarted(b));
  assert.equal(s.panelOpen, true);
});

test("with no ad playing there is no panel to toggle", () => {
  assert.deepEqual(after(panelToggled()), START);
  const a = ad();
  const ended = after(adStarted(a), checkFinished(a, LEGIT), adEnded());
  assert.deepEqual(next(ended, panelToggled()), ended);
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
});

test("results are kept per ad: each ad gets its own when it starts", () => {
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
  assert.deepEqual(s.last, {
    verdict: "notVerified",
    count: 0,
    signature: "unknown",
    banner: "The talent IDs of this ad could not be read.",
    delivery: { state: "changed", sentence: "The ad's talent IDs did not reach the player in a form it can read.",
                chip: "Unreadable" },
    check: {
      sentence: "The ad's talent IDs could not be read: not verified.",
      after: "Last ad: its talent IDs could not be read. Not verified.",
      step: { text: "Reads the IDs and compares them with the signed manifest.", note: "IDs unreadable", chip: "Not verified" },
    },
  });
});

test("a new stream starts over: no ad, no last result, no results kept", () => {
  const a = ad();
  const b = ad({ adId: "TEST0000001H" });
  const s = after(checkFinished(b, ALL_MATCH), adStarted(a), checkFinished(a, ONE_DIFFERS), reset());
  assert.deepEqual(s, START);
});

test("a check of the previous stream's ad that finishes after the new stream started shows nothing", () => {
  const old = ad();
  const s = after(adStarted(old), reset(), checkFinished(old, ONE_DIFFERS));
  assert.deepEqual({ ...s, results: [] }, START);
  // and the new stream's own ad, with the same IDs, is checked from scratch
  const fresh = ad();
  assert.equal(next(s, adStarted(fresh)).phase, "checking");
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

// An ad played again (a seek back into it): adreader.js gives the same ad
// again, and its check already finished. Shown as the first time, with the
// same result: no new check, no "checking".
test("an ad played again shows its verdict at once, with the panel open", () => {
  const a = ad();
  const first = after(adStarted(a), checkFinished(a, ALL_MATCH), panelToggled(), adEnded());
  assert.equal(first.phase, "adEnded");
  const s = next(first, adStarted(a));
  assert.equal(s.phase, "verified");
  assert.equal(s.ad, a);
  assert.equal(s.panelOpen, true);
  assert.deepEqual(s.last, after(adStarted(a), checkFinished(a, ALL_MATCH)).last);
});

test("an ad whose check finished before it started shows the same verdict when played again", () => {
  const a = ad();
  const s = after(checkFinished(a, ONE_DIFFERS), adStarted(a), adEnded(), adStarted(a));
  assert.equal(s.phase, "notVerified");
});

test("an ad played again whose check is still running is checking until it finishes", () => {
  const a = ad();
  const s = after(adStarted(a), adEnded(), adStarted(a));
  assert.equal(s.phase, "checking");
  assert.equal(next(s, checkFinished(a, ALL_MATCH)).phase, "verified");
});

// --- The IDs inside the segments (ad.segments, from adreader.js)

const CHANGED_04 = "10.23/AAAA-AAAA-AAAA-AAAA-0000";
const inSegments = (hand = HAND) => ({ adId: "TEST0000000H", hand: { ...hand }, eidr: null });
// The tampered ad: its playlist changed the Type 04, its segments are the legit ad's
const tamperedAd = () => ad({ hand: { ...HAND, type04: CHANGED_04 }, segments: inSegments() });
const TAMPERED = result({ type04: fact("type04", { id: CHANGED_04, signed: HAND.type04, match: false, inHand: false }) },
                        { permission: "failed" });

test("segments that carry the playlist's IDs change nothing: verified, no segment shown", () => {
  const s = checked(LEGIT, ad({ segments: inSegments() }));
  assert.equal(s.phase, "verified");
  assert.ok(s.ids.every((r) => r.result === "Match" && r.segment === null));
});

test("no IDs in the segments (SSAI through MediaTailor) is not a failure", () => {
  assert.equal(checked(LEGIT, ad()).phase, "verified");
});

test("the tampered ad: the row shows the ID its segments carry, the real one", () => {
  const s = checked(TAMPERED, tamperedAd());
  assert.equal(s.phase, "notVerified");
  // "Not in HAND" wins, as without segments; the segments still show the real ID
  assert.deepEqual(s.ids[2], { type: "type04", label: "Type 04", id: CHANGED_04, result: "Not in HAND",
                               signed: null, segment: HAND.type04, notInSegments: false });
});

test("only the segments disagree with the playlist: not verified, and the delivery changed an ID", () => {
  const s = checked(LEGIT, ad({ segments: inSegments({ ...HAND, type02: "10.23/AAAA-AAAA-AAAA-AAAA-FFFF" }) }));
  assert.equal(s.phase, "notVerified");
  assert.equal(s.ids[1].result, "Differs");
  assert.equal(s.ids[1].segment, "10.23/AAAA-AAAA-AAAA-AAAA-FFFF");
  assert.equal(s.last.delivery.state, "changed");
  assert.match(s.last.banner, /segments/);
});

test("an ID the playlist has and the segments don't is a disagreement", () => {
  const { type04, ...two } = HAND;
  const s = checked(LEGIT, ad({ segments: inSegments(two) }));
  assert.equal(s.phase, "notVerified");
  assert.equal(s.ids[2].result, "Differs");
  assert.equal(s.ids[2].notInSegments, true);
  assert.equal(s.ids[2].segment, null, "no ID: only an ID goes in segment");
  assert.match(s.last.banner, /segments/);
  assert.equal(s.last.delivery.state, "changed");
});

test("segments that can't be read are a problem, not a failure", () => {
  const s = checked(LEGIT, ad({ segments: { error: "not a version 1 payload" } }));
  assert.equal(s.phase, "verified");
  assert.ok(s.problems.some((p) => /segments/.test(p)));
});

test("the segments read after the check finished change the verdict of the ad playing", () => {
  const a = ad({ hand: { ...HAND, type04: CHANGED_04 } });
  const changedButSigned = result({ type04: fact("type04", { id: CHANGED_04, signed: CHANGED_04 }) });
  let s = checked(changedButSigned, a);
  assert.equal(s.phase, "verified");
  a.segments = inSegments();
  s = next(s, segmentsRead(a));
  assert.equal(s.phase, "notVerified");
  assert.equal(s.ids[2].segment, HAND.type04);
});

test("the segments read while the check runs show once it finishes", () => {
  const a = ad();
  let s = after(adStarted(a));
  a.segments = inSegments({ ...HAND, type01: "10.23/AAAA-AAAA-AAAA-AAAA-FFFF" });
  s = next(s, segmentsRead(a));
  assert.equal(s.phase, "checking");
  assert.ok(s.ids.every((r) => r.result === null));
  s = next(s, checkFinished(a, LEGIT));
  assert.equal(s.phase, "notVerified");
});

test("the segments of an ad that is not playing change nothing now", () => {
  const playing = ad();
  const other = ad({ segments: inSegments({ ...HAND, type01: "10.23/AAAA-AAAA-AAAA-AAAA-FFFF" }) });
  const s = checked(LEGIT, playing);
  assert.equal(next(s, segmentsRead(other)), s);
});

test("the tampered ad with its legit segments keeps the design's Not in HAND banner", () => {
  const s = checked(TAMPERED, tamperedAd());
  assert.equal(s.last.banner, "A talent ID in this ad does not exist in HAND, so it cannot be validated.");
});

test("a swap the segments also disagree with keeps the design's swapped banner", () => {
  const swappedAd = ad({ hand: { ...HAND, type04: SIGNED_04 }, segments: inSegments() });
  const swapped = result({ type04: fact("type04", { id: SIGNED_04, signed: HAND.type04, match: false }) });
  const s = checked(swapped, swappedAd);
  assert.equal(s.last.banner, "A talent ID in this stream exists in HAND, but it is not the one the producer signed.");
});

test("an ID the segments carry and the playlist doesn't is a row of its own that differs", () => {
  const { type04, ...two } = HAND;
  const noSignature = result({ type04: undefined }, { signature: "unknown" });
  delete noSignature.ids.type04;
  for (const t of ["type01", "type02"]) noSignature.ids[t] = fact(t, { match: null });
  const s = checked(noSignature, ad({ hand: two, segments: inSegments() }));
  assert.equal(s.phase, "notVerified");
  assert.deepEqual(s.ids[2], { type: "type04", label: "Type 04", id: null, result: "Differs",
                               signed: null, segment: HAND.type04, notInSegments: false });
});

test("a swap plus a segment that disagrees on a signed ID: only the swap is counted as not signed", () => {
  // Type 04 swapped in the playlist; the segments also disagree on Type 02,
  // which is the signed one (review of #173)
  const swappedAd = ad({ hand: { ...HAND, type04: SIGNED_04 },
                         segments: inSegments({ ...HAND, type02: "10.23/AAAA-AAAA-AAAA-AAAA-FFFF" }) });
  const s = checked(SWAPPED, swappedAd);
  assert.deepEqual(results(s), ["Match", "Differs", "Differs"]);
  assert.match(s.last.check.sentence, /^1 ID is not the one that was signed/);
  assert.equal(s.last.delivery.sentence, "One ID was swapped on the way for another one that exists in HAND.");
});

test("an ID only the segments carry is not counted among the signed IDs", () => {
  const { type04, ...two } = HAND;
  const r = result();
  delete r.ids.type04;
  const s = checked(r, ad({ hand: two, segments: inSegments() }));
  assert.equal(s.ids.length, 3);
  assert.equal(s.last.count, 2);
});

test("an ID the checks say nothing about still counts as one the ad had", () => {
  const { type04, ...two } = LEGIT.ids;
  const s = checked({ ...LEGIT, ids: two });
  assert.equal(s.phase, "couldntCheck");
  assert.equal(s.last.count, 3);
});

test("the segments of another ad change nothing while the ad playing is being checked", () => {
  const s = after(adStarted(ad()));
  assert.equal(next(s, segmentsRead(ad({ hand: {}, segments: inSegments() }))), s);
});
