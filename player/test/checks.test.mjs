// node --test player/test/*.test.mjs
// The two checks joined into the result per ID (checks.js), and that result
// read by the page state (pagestate.js) for each of the three scenarios.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAd, joinChecks } from "../checks.js";
import { adStarted, checkFinished, next, START } from "../pagestate.js";
import { COULDNT_CHECK, DIFFERS, MATCH, NOT_IN_HAND } from "../verdict.js";

const T01 = "10.23/AAAA-0000-0000-0000-0001";
const T02 = "10.23/AAAA-0000-0000-0000-0002";
const T04 = "10.23/AAAA-0000-0000-0000-0004";
const HAND = { type01: T01, type02: T02, type04: T04 };
const AD = { adId: "QLAB0000001H", hand: HAND };
const MANIFEST = { signer: "C2PA Test Signing Cert", issuedOn: null, app: "IdentityWG-HAND-PoC 0.1" };

// What the two checks give, shaped like signature.js and hand.js
const sig = (over = {}) => ({
  ok: true, url: "../out/c2pa/QLAB0000001H.c2pa",
  signature: { ok: true, problems: [] }, match: { ok: true, problems: [] },
  signed: HAND, manifest: MANIFEST, ...over,
});
const perm = (over = {}) => ({
  ok: true, problems: [], registry: {}, inHand: { type01: true, type02: true, type04: true }, ...over,
});

// The three scenarios, as the two checks see them
const ALTERED = "10.23/AAAA-0000-0000-0000-0000"; // a Type 04 HAND doesn't have
const OTHER = { type01: "10.23/AAAA-0000-0000-0000-0011", type02: "10.23/AAAA-0000-0000-0000-0012",
                type04: "10.23/AAAA-0000-0000-0000-0014" }; // another talent's real IDs
const SCENARIOS = {
  legit: [AD, sig(), perm()],
  nonexistent: [
    { ...AD, hand: { ...HAND, type04: ALTERED } },
    sig({ ok: false, match: { ok: false, problems: ["the Type 04 is not the one the producer signed"] } }),
    perm({ ok: false, problems: ["the Type 04 is not in HAND"], inHand: { type01: true, type02: true, type04: false } }),
  ],
  swapped: [
    { ...AD, hand: OTHER },
    sig({ ok: false, match: { ok: false, problems: ["the Type 01 is not the one the producer signed"] } }),
    perm(),
  ],
};

test("legit: every ID matches and is in HAND, signature valid, permission ok", () => {
  const r = joinChecks(...SCENARIOS.legit);
  assert.deepEqual(r, {
    signature: "valid",
    ids: {
      type01: { id: T01, signed: T01, match: true, inHand: true },
      type02: { id: T02, signed: T02, match: true, inHand: true },
      type04: { id: T04, signed: T04, match: true, inHand: true },
    },
    permission: "ok",
    problems: [],
    manifest: MANIFEST,
  });
});

test("non-existent HAND ID: the Type 04 changed to one HAND doesn't have", () => {
  const r = joinChecks(...SCENARIOS.nonexistent);
  assert.deepEqual(r.ids.type04, { id: ALTERED, signed: T04, match: false, inHand: false });
  assert.equal(r.ids.type01.match, true);
  assert.equal(r.permission, "failed");
  assert.deepEqual(r.problems, ["the Type 04 is not the one the producer signed", "the Type 04 is not in HAND"]);
});

test("swapped: another talent's real IDs, each in HAND, none the signed one", () => {
  const r = joinChecks(...SCENARIOS.swapped);
  for (const type of ["type01", "type02", "type04"]) {
    assert.deepEqual(r.ids[type], { id: OTHER[type], signed: HAND[type], match: false, inHand: true });
  }
  assert.equal(r.permission, "ok");
});

test("an invalid signature: the IDs are not compared, the signed ones are still given", () => {
  const r = joinChecks(AD, sig({ ok: false, signature: { ok: false, problems: ["assertion.hashedURI.mismatch"] },
                                 match: { ok: null, problems: [] } }), perm());
  assert.equal(r.signature, "invalid");
  assert.deepEqual(r.ids.type04, { id: T04, signed: T04, match: null, inHand: true });
  assert.deepEqual(r.problems, ["assertion.hashedURI.mismatch"]);
});

test("no manifest: signature unknown, nothing signed or compared, and why", () => {
  const r = joinChecks(AD, sig({ ok: null, error: "no manifest for this Ad-ID (404)", signed: null, manifest: null,
                                 signature: { ok: null, problems: [] }, match: { ok: null, problems: [] } }), perm());
  assert.equal(r.signature, "unknown");
  assert.deepEqual(r.ids.type01, { id: T01, signed: null, match: null, inHand: true });
  assert.deepEqual(r.manifest, { signer: null, issuedOn: null, app: null });
  assert.deepEqual(r.problems, ["couldn't check the signature: no manifest for this Ad-ID (404)"]);
});

test("the registry down: permission unknown, inHand null, and why", () => {
  const r = joinChecks(AD, sig(), perm({ ok: null, error: "HAND registry answered 503", registry: null,
                                         inHand: { type01: null, type02: null, type04: null } }));
  assert.equal(r.permission, "unknown");
  assert.equal(r.ids.type02.inHand, null);
  assert.deepEqual(r.problems, ["couldn't check HAND: HAND registry answered 503"]);
});

test("an ID only the manifest has: id null, not a match, not looked up", () => {
  const { type01, ...noType01 } = HAND;
  const r = joinChecks({ ...AD, hand: noType01 },
    sig({ ok: false, match: { ok: false, problems: ["the Type 01 the producer signed is not in the stream"] } }),
    perm({ inHand: { type02: true, type04: true } }));
  assert.deepEqual(r.ids.type01, { id: null, signed: T01, match: false, inHand: null });
});

test("an ID only the stream has: signed null, not a match", () => {
  const { type01, ...noType01 } = HAND;
  const r = joinChecks(AD, sig({ ok: false, signed: noType01,
    match: { ok: false, problems: ["the producer signed no Type 01, but the stream carries one"] } }), perm());
  assert.deepEqual(r.ids.type01, { id: T01, signed: null, match: false, inHand: true });
});

test("no IDs at all: no rows", () => {
  const r = joinChecks({ adId: "X" }, sig({ signed: null }), perm({ ok: false, inHand: {} }));
  assert.deepEqual(r.ids, {});
});

// The page state reads the result as #144 left it: the row rule, the
// delivery and the verdict of each scenario.
const page = (ad, result) => next(next(START, adStarted(ad)), checkFinished(ad, result));

test("pagestate takes the result: the three scenarios' rows, delivery and verdict", () => {
  const seen = Object.fromEntries(Object.entries(SCENARIOS).map(([name, [ad, s, p]]) => {
    const state = page(ad, joinChecks(ad, s, p));
    return [name, { phase: state.phase, rows: state.ids.map((r) => r.result), delivery: state.last.delivery.state }];
  }));
  assert.deepEqual(seen, {
    legit: { phase: "verified", rows: [MATCH, MATCH, MATCH], delivery: "kept" },
    nonexistent: { phase: "notVerified", rows: [MATCH, MATCH, NOT_IN_HAND], delivery: "changed" },
    swapped: { phase: "notVerified", rows: [DIFFERS, DIFFERS, DIFFERS], delivery: "changed" },
  });
});

test("pagestate takes the result: a check that couldn't run is couldntCheck", () => {
  const r = joinChecks(AD, sig(), perm({ ok: null, error: "down", inHand: { type01: null, type02: null, type04: null } }));
  const state = page(AD, r);
  assert.equal(state.phase, "couldntCheck");
  assert.deepEqual(state.ids.map((row) => row.result), [COULDNT_CHECK, COULDNT_CHECK, COULDNT_CHECK]);
});

test("pagestate takes the result: a swapped row shows the signed ID", () => {
  const [ad, s, p] = SCENARIOS.swapped;
  const row = page(ad, joinChecks(ad, s, p)).ids.find((r) => r.type === "type04");
  assert.deepEqual([row.id, row.signed], [OTHER.type04, T04]);
});

// checkAd runs both checks against one server: the manifest and the registry
test("checkAd: both checks, joined", async () => {
  const store = {
    active_manifest: "m",
    manifests: { m: {
      assertions: [{ label: "org.hand-id.identity",
                     data: { humanIdentity: T01, licensedHumanLikeness: T02, productionEntity: T04 } }],
      signature_info: { issuer: "C2PA Test Signing Cert" },
    } },
    validation_results: { activeManifest: {
      success: [{ code: "claimSignature.validated" }, { code: "signingCredential.trusted" }], failure: [] } },
  };
  const type02 = { id: T02, type: "LicensedHumanLikeness", attributes: { content: {
    licensedHuman: T01, productionEntity: T04, consent: { consentStatus: "consented" } } } };
  const fetchImpl = async (url) => {
    if (url.endsWith(".c2pa")) return { ok: true, status: 200, arrayBuffer: async () => store };
    const id = decodeURIComponent(new URL(url).searchParams.get("targetId"));
    const body = id === T02 ? type02 : { id };
    return { ok: true, status: 200, json: async () => body };
  };
  const r = await checkAd(AD, { base: "../out", fetchImpl, read: async (bytes) => bytes });
  assert.equal(r.signature, "valid");
  assert.equal(r.permission, "ok");
  assert.deepEqual(r.ids.type04, { id: T04, signed: T04, match: true, inHand: true });
  assert.equal(r.manifest.signer, "C2PA Test Signing Cert");
});

// A check that crashes, instead of saying it couldn't run, counts as one that
// couldn't: checkAd never throws, and the other check's result still counts.
const NOT_FOUND = async () => ({ ok: false, status: 404 });

test("checkAd: a manifest with an unexpected shape is couldn't check, and the HAND look-up still counts", async () => {
  const store = { active_manifest: "m", manifests: { m: { assertions: "not a list" } } };
  const fetchImpl = async (url) => (url.endsWith(".c2pa")
    ? { ok: true, status: 200, arrayBuffer: async () => store }
    : { ok: false, status: 401, json: async () => ({ message: "Unauthenticated" }) });
  const r = await checkAd(AD, { base: "../out", fetchImpl, read: async (bytes) => bytes });
  assert.equal(r.signature, "unknown");
  assert.equal(r.ids.type02.inHand, false);
  assert.match(r.problems[0], /^couldn't check the signature: /);
  assert.equal(page(AD, r).phase, "notVerified");
});

test("checkAd: a HAND check that crashes is couldn't check", async () => {
  const fetchImpl = (url) => (url.endsWith(".c2pa") ? NOT_FOUND() : Promise.reject(undefined));
  const r = await checkAd(AD, { base: "../out", fetchImpl });
  assert.equal(r.permission, "unknown");
  assert.ok(r.problems.some((p) => p.startsWith("couldn't check HAND: ")));
  assert.equal(page(AD, r).phase, "couldntCheck");
});
