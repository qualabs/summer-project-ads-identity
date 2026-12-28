// Unit tests of handtypes.js: a HAND type added to its list is checked
// everywhere, and an ID in the stream of a type not in it is not taken as checked.
// No real HAND IDs here: placeholders only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkAd } from "../checks.js";
import { HAND_FIELDS, typeLabel } from "../handtypes.js";
import { adStarted, checkFinished, next, START } from "../pagestate.js";
import { COULDNT_CHECK, DIFFERS, MATCH, NOT_IN_HAND } from "../verdict.js";

const SIGNED = {
  type01: "10.23/AAAA-0000-0000-0000-0001",
  type02: "10.23/AAAA-0000-0000-0000-0002",
  type03: "10.23/AAAA-0000-0000-0000-0003",
  type04: "10.23/AAAA-0000-0000-0000-0004",
};
const OTHER = "10.23/AAAA-0000-0000-0000-0000";

// The manifest with a field for the Type 03, which HAND_FIELDS doesn't have
const STORE = {
  active_manifest: "m",
  manifests: { m: { assertions: [{ label: "org.hand-id.identity", data: {
    humanIdentity: SIGNED.type01, licensedHumanLikeness: SIGNED.type02,
    newField: SIGNED.type03, productionEntity: SIGNED.type04,
  } }] } },
  validation_results: { activeManifest: {
    success: [{ code: "claimSignature.validated" }, { code: "signingCredential.trusted" }], failure: [] } },
};
const TYPE02 = { id: SIGNED.type02, type: "LicensedHumanLikeness", attributes: { content: {
  licensedHuman: SIGNED.type01, productionEntity: SIGNED.type04, consent: { consentStatus: "consented" } } } };

// Both checks of an ad with these IDs, and the page state they lead to.
// unknown: the IDs HAND doesn't have
async function check(hand, unknown = []) {
  const fetchImpl = async (url) => {
    if (url.endsWith(".c2pa")) return { ok: true, status: 200, arrayBuffer: async () => STORE };
    const id = decodeURIComponent(new URL(url).searchParams.get("targetId"));
    if (unknown.includes(id)) return { ok: false, status: 401, json: async () => ({ message: "Unauthenticated" }) };
    return { ok: true, status: 200, json: async () => (id === SIGNED.type02 ? TYPE02 : { id }) };
  };
  const ad = { adId: "QLAB0000001H", hand };
  const result = await checkAd(ad, { base: "../out", fetchImpl, read: async (bytes) => bytes });
  const state = next(next(START, adStarted(ad)), checkFinished(ad, result));
  return { result, state, row: state.ids.find((r) => r.type === "type03") };
}

// What adding a type to the player takes: one line in HAND_FIELDS
function addType03(t) {
  HAND_FIELDS.type03 = "newField";
  t.after(() => { delete HAND_FIELDS.type03; });
}

test("a new type is compared with the manifest and looked up in HAND", async (t) => {
  addType03(t);
  const { result, state, row } = await check(SIGNED);
  assert.deepEqual(result.ids.type03, { id: SIGNED.type03, signed: SIGNED.type03, match: true, inHand: true });
  assert.equal(row.label, "Type 03");
  assert.equal(row.result, MATCH);
  assert.equal(state.phase, "verified");
});

test("a new type changed on the way: differs, and the ad is not verified", async (t) => {
  addType03(t);
  const { result, state, row } = await check({ ...SIGNED, type03: OTHER });
  assert.deepEqual(result.problems, ["the Type 03 is not the one the producer signed"]);
  assert.equal(row.result, DIFFERS);
  assert.equal(row.signed, SIGNED.type03);
  assert.equal(state.phase, "notVerified");
});

test("a new type HAND doesn't have: not in HAND, and the ad is not verified", async (t) => {
  addType03(t);
  const { state, row } = await check(SIGNED, [SIGNED.type03]);
  assert.equal(row.result, NOT_IN_HAND);
  assert.equal(state.phase, "notVerified");
});

test("a new type the producer signed that doesn't arrive: the ad is not verified", async (t) => {
  addType03(t);
  const { type03, ...without } = SIGNED;
  const { result, state } = await check(without);
  assert.deepEqual(result.ids.type03, { id: null, signed: type03, match: false, inHand: null });
  assert.equal(state.phase, "notVerified");
});

test("a type in the stream that is not in the list: couldn't check, not verified", async () => {
  const { state, row } = await check(SIGNED);
  assert.equal(row.label, "Type 03");
  assert.equal(row.result, COULDNT_CHECK);
  assert.equal(state.phase, "couldntCheck");
});

test("the list has the types ids.json has a scheme for, no more and no fewer", () => {
  const { schemes } = JSON.parse(readFileSync(new URL("../../ids.json", import.meta.url))).svta2053;
  assert.deepEqual(Object.keys(HAND_FIELDS).sort(), Object.keys(schemes).filter((k) => k.startsWith("type")).sort());
});

test("typeLabel: the type as the page writes it", () => {
  assert.equal(typeLabel("type01"), "Type 01");
});
