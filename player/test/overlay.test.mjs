// node --test player/test/
//
// What is drawn over the video (player/overlay.js): the chips, the CR icon
// and the Content Credentials panel, from the state of the page. The IDs are
// placeholders.

import { test } from "node:test";
import assert from "node:assert/strict";
import { overlay } from "../overlay.js";
import { adEnded, adStarted, checkFinished, next, panelToggled, START } from "../pagestate.js";

const HAND = {
  type01: "10.23/AAAA-AAAA-AAAA-AAAA-0001",
  type02: "10.23/AAAA-AAAA-AAAA-AAAA-0002",
  type04: "10.23/AAAA-AAAA-AAAA-AAAA-0004",
};
const SIGNED_04 = "10.23/AAAA-AAAA-AAAA-AAAA-9994";
const MANIFEST = { signer: "Test signer", issuedOn: "2026-01-01T00:00:00Z", app: "test tool 0.1" };
const ad = (over = {}) => ({ path: "main playlist", adId: "TEST0000000H", duration: 78, hand: { ...HAND }, ...over });
const fact = (type, over = {}) => ({ id: HAND[type], signed: HAND[type], match: true, inHand: true, ...over });
const result = (ids = {}, over = {}) => ({
  signature: "valid",
  ids: { type01: fact("type01"), type02: fact("type02"), type04: fact("type04"), ...ids },
  permission: "ok", problems: [], manifest: MANIFEST, ...over,
});
const LEGIT = result();
const NONEXISTENT = result({ type04: fact("type04", { inHand: false }) }, { permission: "failed" });
const SWAPPED = result({ type04: fact("type04", { signed: SIGNED_04, match: false }) });

// The video: the ad's bar (timeline.js) and whether an interstitial has it
const SSAI = { bar: { mode: "ad", position: 12, duration: 78 }, interstitial: false };
const SGAI = { bar: { mode: "ad", position: 12, duration: 78 }, interstitial: true };
const PROGRAMME = { bar: { mode: "programme", position: 30, duration: 600 }, interstitial: false };

const playing = (a = ad()) => next(START, adStarted(a));
const checked = (r, a = ad()) => [adStarted(a), checkFinished(a, r)].reduce(next, START);
const draw = (state, video = SSAI) => overlay(state, video);

test("on programme content nothing is drawn over the video, before an ad or after it", () => {
  assert.equal(draw(START, PROGRAMME), null);
  assert.equal(draw(next(checked(SWAPPED), adEnded()), PROGRAMME), null);
});

test("the ad starts: the chips say the ad's clock, its path and its Ad-ID", () => {
  assert.deepEqual(draw(playing()).chips, [
    { kind: "clock", text: "Ad · 0:12 / 1:18" },
    { kind: "path", text: "SSAI · MediaTailor" },
    { kind: "adId", text: "Ad-ID", id: "TEST0000000H" },
  ]);
  assert.equal(draw(playing(), SGAI).chips[1].text, "SGAI · HLS Interstitial");
});

test("an ad with no Ad-ID has no chip for it", () => {
  assert.deepEqual(draw(playing(ad({ adId: undefined }))).chips.map((c) => c.kind), ["clock", "path"]);
});

test("an ad the bar does not follow has no clock in its chip", () => {
  // SSAI without EXT-X-PROGRAM-DATE-TIME: the ad has no position in the video
  assert.equal(draw(playing(), PROGRAMME).chips[0].text, "Ad");
});

test("the CR icon while the check runs: checking, and no panel yet, open or not", () => {
  const view = draw(playing());
  assert.deepEqual(view.icon, { state: "checking", label: "Content Credentials: checking this ad", expanded: false });
  assert.equal(view.panel, null);
});

test("the CR icon says the verdict once the check finishes", () => {
  assert.deepEqual(draw(checked(LEGIT)).icon,
                   { state: "verified", label: "Content Credentials: verified", expanded: true });
  assert.deepEqual(draw(checked(SWAPPED)).icon,
                   { state: "notVerified", label: "Content Credentials: not verified", expanded: true });
  assert.deepEqual(draw(checked(result({}, { permission: "unknown" }))).icon,
                   { state: "couldntCheck", label: "Content Credentials: could not be checked", expanded: true });
});

test("the verdict is announced once the check finishes, with the panel open or closed", () => {
  assert.equal(draw(playing()).announce, "");
  const said = "Content Credentials: not verified. A talent ID in this stream exists in HAND, but it is not the one the producer signed.";
  assert.equal(draw(checked(SWAPPED)).announce, said);
  assert.equal(draw(next(checked(SWAPPED), panelToggled())).announce, said);
});

test("the panel opens by itself when the check finishes, and the CR icon closes it", () => {
  assert.notEqual(draw(checked(LEGIT)).panel, null);
  const closed = draw(next(checked(LEGIT), panelToggled()));
  assert.equal(closed.panel, null);
  assert.equal(closed.icon.expanded, false);
  assert.equal(closed.icon.state, "verified");
});

test("legitimate ad: a green banner, the manifest's values and three rows that match", () => {
  assert.deepEqual(draw(checked(LEGIT)).panel, {
    banner: { tone: "ok", text: "The talent IDs in this stream are the ones the producer signed." },
    signer: { text: "Test signer", missing: false },
    issuedOn: { text: "Jan 1, 2026", missing: false },
    app: { text: "test tool 0.1", missing: false },
    signature: { text: "Valid", tone: "plain" },
    rows: [
      { label: "Type 01", id: HAND.type01, href: `https://doi.org/${HAND.type01}`, result: "Match", tone: "ok", signed: null, segment: null },
      { label: "Type 02", id: HAND.type02, href: `https://doi.org/${HAND.type02}`, result: "Match", tone: "ok", signed: null, segment: null },
      { label: "Type 04", id: HAND.type04, href: `https://doi.org/${HAND.type04}`, result: "Match", tone: "ok", signed: null, segment: null },
    ],
  });
});

test("non-existent HAND ID: a red banner, and the row says Not in HAND with no second line", () => {
  const { banner, rows } = draw(checked(NONEXISTENT)).panel;
  assert.deepEqual(banner, { tone: "bad", text: "A talent ID in this ad does not exist in HAND, so it cannot be validated." });
  assert.deepEqual(rows.map((r) => [r.result, r.tone, r.signed]),
                   [["Match", "ok", null], ["Match", "ok", null], ["Not in HAND", "bad", null]]);
});

test("swapped HAND ID: a red banner, and the row says Differs with the signed ID", () => {
  const { banner, rows } = draw(checked(SWAPPED)).panel;
  assert.equal(banner.tone, "bad");
  assert.equal(banner.text, "A talent ID in this stream exists in HAND, but it is not the one the producer signed.");
  assert.deepEqual(rows[2], { label: "Type 04", id: HAND.type04, href: `https://doi.org/${HAND.type04}`,
                              result: "Differs", tone: "bad", signed: SIGNED_04, segment: null });
});

test("a check that could not run: a neutral banner and neutral rows, neither green nor red", () => {
  const noRegistry = (type) => fact(type, { inHand: null });
  const r = result({ type01: noRegistry("type01"), type02: noRegistry("type02"), type04: noRegistry("type04") },
                   { permission: "unknown" });
  const { banner, rows } = draw(checked(r)).panel;
  assert.deepEqual(banner, { tone: "neutral", text: "The talent IDs of this ad could not be checked." });
  assert.deepEqual(rows.map((row) => [row.result, row.tone]), Array(3).fill(["Couldn't check", "neutral"]));
});

test("a value the manifest does not have says so", () => {
  const { signer, issuedOn, app } = draw(checked(result({}, { manifest: { signer: null, issuedOn: null, app: "tool" } }))).panel;
  assert.deepEqual(signer, { text: "Not in the manifest", missing: true });
  assert.deepEqual(issuedOn, { text: "Not in the manifest", missing: true });
  assert.deepEqual(app, { text: "tool", missing: false });
});

test("a date that is not a date is shown as the manifest has it", () => {
  assert.deepEqual(draw(checked(result({}, { manifest: { ...MANIFEST, issuedOn: "last spring" } }))).panel.issuedOn,
                   { text: "last spring", missing: false });
});

test("a signature that is not valid: the panel says so and shows nothing the manifest claims", () => {
  const notCompared = (type) => fact(type, { signed: null, match: null });
  const r = result({ type01: notCompared("type01"), type02: notCompared("type02"), type04: notCompared("type04") },
                   { signature: "invalid" });
  const { signature, signer, issuedOn, app } = draw(checked(r)).panel;
  assert.deepEqual(signature, { text: "Not valid", tone: "bad" });
  for (const value of [signer, issuedOn, app]) assert.deepEqual(value, { text: "Signature not valid", missing: true });
});

test("a manifest that could not be read: the panel says so instead of its values", () => {
  const { signature, signer } = draw(checked(result({}, { signature: "unknown", manifest: { signer: null, issuedOn: null, app: null } }))).panel;
  assert.deepEqual(signature, { text: "Couldn't check", tone: "neutral" });
  assert.deepEqual(signer, { text: "Manifest not read", missing: true });
});

test("an ID the producer signed that the stream does not carry: a row with no link", () => {
  const { type04, ...two } = HAND;
  const r = result({ type04: { id: null, signed: SIGNED_04, match: false, inHand: null } });
  const row = draw(checked(r, ad({ hand: two }))).panel.rows[2];
  assert.deepEqual(row, { label: "Type 04", id: "Not in the stream", href: null, result: "Differs", tone: "bad", signed: SIGNED_04, segment: null });
});

test("an ad whose IDs can't be read: not verified, with a red banner and no rows", () => {
  const view = draw(next(START, adStarted({ path: "main playlist", error: "payload is not base64 JSON" })));
  assert.equal(view.icon.state, "notVerified");
  assert.deepEqual(view.chips.map((c) => c.kind), ["clock", "path"]);
  assert.deepEqual(view.panel.banner, { tone: "bad", text: "The talent IDs of this ad could not be read." });
  assert.deepEqual(view.panel.rows, []);
  assert.deepEqual(view.panel.signature, { text: "Couldn't check", tone: "neutral" });
});

test("a row whose segments carry another ID shows it on a line of its own", () => {
  const a = ad({ segments: { hand: { ...HAND, type02: "10.23/AAAA-AAAA-AAAA-AAAA-FFFF" } } });
  const { rows } = draw(checked(LEGIT, a)).panel;
  assert.deepEqual(rows[1].segment, { id: "10.23/AAAA-AAAA-AAAA-AAAA-FFFF", text: "In the segments" });
  assert.equal(rows[1].tone, "bad");
  assert.equal(rows[0].segment, null);
});

test("a row whose ID the segments don't carry says so, with no ID on that line", () => {
  const { type04, ...two } = HAND;
  const { rows } = draw(checked(LEGIT, ad({ segments: { hand: two } }))).panel;
  assert.deepEqual(rows[2].segment, { id: null, text: "Not in the segments" });
  assert.equal(rows[2].tone, "bad");
});
