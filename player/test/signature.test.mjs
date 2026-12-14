// node --test player/test/*.test.mjs
// The signature check against a stand-in for c2pa-web: manifest stores shaped
// like the one c2patool reads from the signed ad (placeholder IDs).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkSignature, compareWithManifest, judgeSignature, manifestInfo, manifestUrl, signedHand,
} from "../signature.js";

const T01 = "10.23/AAAA-0000-0000-0000-0001";
const T02 = "10.23/AAAA-0000-0000-0000-0002";
const T04 = "10.23/AAAA-0000-0000-0000-0004";
const HAND = { type01: T01, type02: T02, type04: T04 };
const AD = { adId: "QLAB0000001H", hand: HAND };
const code = (c) => ({ code: c });

// What the signed ad's manifest gives: valid signature, a certificate from
// the demo CA the player trusts, and a video hash that can't match without
// the video.
const store = ({ success, failure, assertion } = {}) => ({
  active_manifest: "urn:c2pa:1",
  manifests: {
    "urn:c2pa:1": {
      assertions: [
        { label: "c2pa.actions.v2", data: {} },
        { label: "org.hand-id.identity", data: assertion ?? {
          humanIdentity: T01, licensedHumanLikeness: T02, productionEntity: T04,
          resolver: "https://doi.org/", note: "test",
        } },
      ],
    },
  },
  validation_results: {
    activeManifest: {
      success: (success ?? ["claimSignature.insideValidity", "claimSignature.validated",
                            "signingCredential.trusted", "assertion.hashedURI.match"]).map(code),
      failure: (failure ?? ["assertion.bmffHash.mismatch"]).map(code),
    },
  },
});

// A server with one manifest per URL, and a c2pa-web stand-in that returns
// the store "in" the bytes.
const server = (files) => {
  const calls = [];
  const f = async (url) => {
    calls.push(url);
    const s = files[url];
    return s === undefined
      ? { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }
      : { ok: true, status: 200, arrayBuffer: async () => s };
  };
  f.calls = calls;
  return f;
};
const read = async (bytes) => bytes; // the "bytes" are the store itself
const URL_ = "../out/c2pa/QLAB0000001H.c2pa";

test("the manifest's URL comes from the Ad-ID, under the pipeline's output", () => {
  assert.equal(manifestUrl("../out", "QLAB0000001H"), URL_);
  assert.equal(manifestUrl("..", "a/b"), "../c2pa/a%2Fb.c2pa");
});

test("judgeSignature: the signed ad's manifest passes (trusted certificate, no video)", () => {
  assert.deepEqual(judgeSignature(store()), { ok: true, problems: [] });
});

test("judgeSignature: a certificate the player doesn't trust fails (#111)", () => {
  // The c2patool test certificate, or one of whoever changed the IDs
  const r = judgeSignature(store({
    success: ["claimSignature.validated", "assertion.hashedURI.match"],
    failure: ["signingCredential.untrusted", "assertion.bmffHash.mismatch"],
  }));
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, ["signingCredential.untrusted"]);
});

test("judgeSignature: no trusted signer fails, even with no failure", () => {
  const r = judgeSignature(store({ success: ["claimSignature.validated"], failure: [] }));
  assert.deepEqual(r, { ok: false, problems: ["no signingCredential.trusted"] });
});

test("judgeSignature: any other failure fails, and says which", () => {
  const r = judgeSignature(store({ failure: ["assertion.bmffHash.mismatch", "assertion.hashedURI.mismatch"] }));
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, ["assertion.hashedURI.mismatch"]);
});

test("judgeSignature: no validated claim signature fails", () => {
  assert.equal(judgeSignature(store({ success: ["assertion.hashedURI.match"] })).ok, false);
  assert.equal(judgeSignature({}).ok, false);
});

test("judgeSignature: a store with only validation_status (failures) still needs the signature", () => {
  const s = { validation_status: [code("signingCredential.untrusted")] };
  assert.equal(judgeSignature(s).ok, false);
});

test("signedHand reads the assertion, bare IDs as in the stream", () => {
  assert.deepEqual(signedHand(store()), HAND);
  const withUrls = store({ assertion: { licensedHumanLikeness: `https://doi.org/${T02}`, productionEntity: T04 } });
  assert.deepEqual(signedHand(withUrls), { type02: T02, type04: T04 });
  assert.equal(signedHand({ manifests: {} }), null);
});

test("compareWithManifest: the same IDs pass", () => {
  assert.deepEqual(compareWithManifest(HAND, HAND), { ok: true, problems: [] });
});

test("compareWithManifest: a changed Type 04 (the tampered ad) fails", () => {
  const r = compareWithManifest({ ...HAND, type04: "10.23/AAAA-0000-0000-0000-0000" }, HAND);
  assert.deepEqual(r, { ok: false, problems: ["the Type 04 is not the one the producer signed"] });
});

test("compareWithManifest: another real, consistent set (swapped) fails on each ID", () => {
  const other = { type01: "10.23/AAAA-1111-1111-1111-0001", type02: "10.23/AAAA-1111-1111-1111-0002",
                  type04: "10.23/AAAA-1111-1111-1111-0004" };
  assert.equal(compareWithManifest(other, HAND).problems.length, 3);
});

test("compareWithManifest: a signed ID missing from the stream fails, and an extra one too", () => {
  const { type01, ...noType01 } = HAND;
  assert.match(compareWithManifest(noType01, HAND).problems.join(), /Type 01 the producer signed is not in the stream/);
  assert.match(compareWithManifest(HAND, noType01).problems.join(), /signed no Type 01/);
});

test("compareWithManifest: no HAND assertion fails", () => {
  assert.equal(compareWithManifest(HAND, null).ok, false);
});

test("checkSignature: the legit ad passes both steps", async () => {
  const f = server({ [URL_]: store() });
  const r = await checkSignature(AD, { base: "../out", fetchImpl: f, read });
  assert.equal(r.ok, true);
  assert.deepEqual(f.calls, [URL_]);
});

test("checkSignature: the tampered ad has a good signature and a mismatch", async () => {
  const tampered = { ...AD, hand: { ...HAND, type04: "10.23/AAAA-0000-0000-0000-0000" } };
  const r = await checkSignature(tampered, { base: "../out", fetchImpl: server({ [URL_]: store() }), read });
  assert.equal(r.ok, false);
  assert.equal(r.signature.ok, true);
  assert.equal(r.match.ok, false);
});

test("checkSignature: a bad signature is not compared", async () => {
  const s = store({ failure: ["claimSignature.mismatch"], success: [] });
  const r = await checkSignature(AD, { base: "../out", fetchImpl: server({ [URL_]: s }), read });
  assert.equal(r.ok, false);
  assert.equal(r.signature.ok, false);
  assert.equal(r.match.ok, null);
});

test("checkSignature: no manifest for the Ad-ID is 'couldn't check'", async () => {
  const r = await checkSignature(AD, { base: "../out", fetchImpl: server({}), read });
  assert.equal(r.ok, null);
  assert.match(r.error, /404/);
  assert.equal(r.signature.ok, null);
});

test("checkSignature: no Ad-ID is 'couldn't check', and nothing is fetched", async () => {
  const f = server({});
  const r = await checkSignature({ hand: HAND }, { base: "../out", fetchImpl: f, read });
  assert.equal(r.ok, null);
  assert.equal(f.calls.length, 0);
});

test("checkSignature: a network error or an unreadable file is 'couldn't check'", async () => {
  const down = async () => { throw new TypeError("Failed to fetch"); };
  assert.equal((await checkSignature(AD, { base: "../out", fetchImpl: down, read })).ok, null);
  const broken = async () => { throw new Error("no C2PA manifest in the file"); };
  const r = await checkSignature(AD, { base: "../out", fetchImpl: server({ [URL_]: store() }), read: broken });
  assert.equal(r.ok, null);
  assert.match(r.error, /no C2PA manifest/);
  assert.equal(r.signed, null);
  assert.equal(r.manifest, null);
});

// The fields of the signed ad's manifest as c2pa-web reads it: the test
// certificate's signature has no time.
const withDetails = (s, details) => {
  Object.assign(s.manifests[s.active_manifest], details);
  return s;
};
const SIGNED_AD = {
  signature_info: { alg: "Es256", issuer: "C2PA Test Signing Cert", common_name: "C2PA Signer" },
  claim_generator_info: [{ name: "IdentityWG-HAND-PoC", version: "0.1" }],
};

test("manifestInfo: the signer, the app, and no time on the test certificate", () => {
  assert.deepEqual(manifestInfo(withDetails(store(), SIGNED_AD)),
    { signer: "C2PA Test Signing Cert", issuedOn: null, app: "IdentityWG-HAND-PoC 0.1" });
});

test("manifestInfo: the signing time when there is one, and an older claim_generator", () => {
  const s = withDetails(store(), { signature_info: { issuer: "Producer", time: "2026-11-20T10:00:00+00:00" },
                                   claim_generator: "c2patool/0.9" });
  assert.deepEqual(manifestInfo(s), { signer: "Producer", issuedOn: "2026-11-20T10:00:00+00:00", app: "c2patool/0.9" });
});

test("manifestInfo: nothing known is null", () => {
  assert.deepEqual(manifestInfo(store()), { signer: null, issuedOn: null, app: null });
  assert.deepEqual(manifestInfo({}), { signer: null, issuedOn: null, app: null });
});

test("checkSignature: gives the signed IDs and the manifest's details", async () => {
  const s = withDetails(store(), SIGNED_AD);
  const r = await checkSignature(AD, { base: "../out", fetchImpl: server({ [URL_]: s }), read });
  assert.deepEqual(r.signed, HAND);
  assert.equal(r.manifest.signer, "C2PA Test Signing Cert");
});

test("checkSignature: a bad signature still gives what the manifest says, not compared", async () => {
  const s = store({ failure: ["claimSignature.mismatch"], success: [] });
  const r = await checkSignature(AD, { base: "../out", fetchImpl: server({ [URL_]: s }), read });
  assert.deepEqual(r.signed, HAND);
  assert.equal(r.match.ok, null);
});

// Signers the player must refuse (#162): the codes c2pa-web 0.17.1 gave in the
// browser (14 December 2026) for detached manifests signed with c2patool
// 0.27.22, read by this module with trustanchors.js as the only anchor. The
// expired certificate was issued by the demo intermediate CA for three
// minutes, signed while it was valid and read after (player README, "What we
// found").
const HASHED = ["assertion.hashedURI.match", "assertion.hashedURI.match", "assertion.hashedURI.match"];
const UNTRUSTED = {
  success: ["claimSignature.insideValidity", "claimSignature.validated", ...HASHED],
  failure: ["signingCredential.untrusted", "assertion.bmffHash.mismatch"],
  problems: ["signingCredential.untrusted"],
};
const EXPIRED = {
  failure: ["signingCredential.untrusted", "signingCredential.expired", "assertion.bmffHash.mismatch"],
  problems: ["signingCredential.untrusted", "signingCredential.expired"],
};
const READ_BY_C2PA_WEB = {
  "a signer from another CA": UNTRUSTED,
  "another CA with the demo CA's names": UNTRUSTED,
  "an expired signer certificate": { ...EXPIRED, success: HASHED },
  "an expired signer certificate with a time stamp": { ...EXPIRED, success: ["timeStamp.validated", ...HASHED] },
};

for (const [signer, { success, failure, problems }] of Object.entries(READ_BY_C2PA_WEB)) {
  test(`judgeSignature: ${signer} fails, as c2pa-web read it (#162)`, () => {
    assert.deepEqual(judgeSignature(store({ success, failure })), { ok: false, problems });
  });
}

test("judgeSignature: a time stamp on the demo producer's signature still passes (#162)", () => {
  const success = ["timeStamp.validated", "signingCredential.trusted", "claimSignature.insideValidity",
                   "claimSignature.validated", ...HASHED];
  assert.deepEqual(judgeSignature(store({ success })), { ok: true, problems: [] });
});

test("checkSignature: a signer that copies the demo CA's names is refused, and its IDs are not compared (#162)", async () => {
  const { success, failure } = READ_BY_C2PA_WEB["another CA with the demo CA's names"];
  const s = withDetails(store({ success, failure }), { signature_info: { issuer: "Qualabs" } });
  const r = await checkSignature(AD, { base: "../out", fetchImpl: server({ [URL_]: s }), read });
  assert.equal(r.ok, false);
  assert.equal(r.match.ok, null);
  // It says it is Qualabs: the panel shows "Signature not valid" instead (overlay.test.mjs)
  assert.equal(r.manifest.signer, "Qualabs");
});
