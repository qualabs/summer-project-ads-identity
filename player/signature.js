// signature.js — the signature check (#110): did the producer sign the HAND
// IDs that came with the ad?
//
// The player downloads the ad's C2PA manifest, published as a detached file
// at <base>/c2pa/<Ad-ID>.c2pa (CONTRACTS.md contract 4). The URL is built here
// from the Ad-ID, never read from the stream, so whoever changes the IDs on
// the way can't point the player at a manifest of their own. Two steps:
//   1. the signature: the claim signature validates, the signer's
//      certificate chains to a CA the player trusts (trustanchors.js, #111:
//      signingCredential.trusted) and every assertion's hash matches. One
//      failure is expected and accepted:
//        assertion.bmffHash.mismatch  the hash is of the mezzanine, and the
//                                     player only has a detached manifest
//   2. the comparison: the HAND IDs of the manifest's org.hand-id.identity
//      assertion are the ones the stream carried. Only if 1 passed.
// The tampered ad has the legit ad's Ad-ID, so it is compared with the
// manifest the producer signed, and its changed ID doesn't match.
//
// No DOM here. c2pa-web (the C2PA SDK for the browser) is loaded only when a
// manifest is read, from our own copy (vendor/, #203); the tests pass a
// stand-in for it.

import { HAND_FIELDS, typeLabel } from "./handtypes.js";
import { TRUST_ANCHORS } from "./trustanchors.js";

export const C2PA_WEB_VERSION = "0.17.1";
// 9 MB, so from the CDN and not in vendor/. c2pa-web has its hash and refuses
// any other file (fetch's integrity).
const C2PA_WASM = `https://cdn.jsdelivr.net/npm/@contentauth/c2pa-web@${C2PA_WEB_VERSION}/dist/resources/c2pa_bg.wasm`;
export const HAND_ASSERTION = "org.hand-id.identity";
export const SIGNED = "claimSignature.validated";
export const TRUSTED = "signingCredential.trusted";
export const ACCEPTED_FAILURES = ["assertion.bmffHash.mismatch"];

// base: where the pipeline's output is, seen from the page ("../out" served
// locally, ".." deployed).
export const manifestUrl = (base, adId) => `${base}/c2pa/${encodeURIComponent(adId)}.c2pa`;

// The failure codes of the active manifest, and whether its claim signature
// validated. c2pa-web gives them as validation_results; older stores only as
// validation_status (failures).
function codes(store) {
  const active = store?.validation_results?.activeManifest;
  const code = (s) => s.code;
  return {
    success: (active?.success ?? []).map(code),
    failure: active ? (active.failure ?? []).map(code) : (store?.validation_status ?? []).map(code),
  };
}

// Step 1. Returns {ok, problems}.
export function judgeSignature(store) {
  const { success, failure } = codes(store);
  const problems = failure.filter((c) => !ACCEPTED_FAILURES.includes(c));
  if (!problems.length) for (const need of [SIGNED, TRUSTED]) if (!success.includes(need)) problems.push(`no ${need}`);
  return { ok: problems.length === 0, problems };
}

// The HAND IDs the producer signed, bare (10.23/…) like the stream's.
export function signedHand(store) {
  const active = store?.manifests?.[store?.active_manifest];
  const data = active?.assertions?.find((a) => a.label === HAND_ASSERTION)?.data;
  if (!data) return null;
  const bare = (v) => (typeof v === "string" ? v.replace(/^https?:\/\/[^/]+\//, "") : v);
  const hand = {};
  for (const [type, field] of Object.entries(HAND_FIELDS)) if (data[field]) hand[type] = bare(data[field]);
  return hand;
}

// The details of a manifest that wasn't read, or that has none
export const NO_MANIFEST = Object.freeze({ signer: null, issuedOn: null, app: null });

// What the page's panel shows of the manifest: "Signed by", "Issued on" and
// "App or device used". Each value or null when the manifest doesn't have it:
// the signature carries no time (signed with no timestamp authority).
export function manifestInfo(store) {
  const active = store?.manifests?.[store?.active_manifest];
  if (!active) return NO_MANIFEST;
  const info = active.signature_info ?? {};
  const generator = active.claim_generator_info?.[0];
  const app = generator?.name
    ? [generator.name, generator.version].filter(Boolean).join(" ")
    : active.claim_generator ?? null;
  return { signer: info.issuer ?? info.common_name ?? null, issuedOn: info.time ?? null, app };
}

// Step 2. Every ID the producer signed has to arrive as it was, and the
// stream may carry no HAND ID the manifest doesn't have.
export function compareWithManifest(hand, signed) {
  if (!signed) return { ok: false, problems: [`the manifest has no ${HAND_ASSERTION} assertion`] };
  const problems = [];
  for (const type of Object.keys(HAND_FIELDS)) {
    const got = hand?.[type], want = signed[type];
    if (!got && !want) continue;
    if (!got) problems.push(`the ${typeLabel(type)} the producer signed is not in the stream`);
    else if (!want) problems.push(`the producer signed no ${typeLabel(type)}, but the stream carries one`);
    else if (got !== want) problems.push(`the ${typeLabel(type)} is not the one the producer signed`);
  }
  return { ok: problems.length === 0, problems };
}

// c2pa-web, loaded once, when the first manifest is read. The Context holds
// the trust settings: verify the signer against our trust anchors only.
let sdk;
function loadSdk() {
  sdk ??= import("./vendor/c2pa-web.js").then(async (m) => ({
    m,
    c2pa: await m.createC2pa({ wasmSrc: C2PA_WASM }),
    context: new m.Context({ verify: { verifyTrust: true }, trust: { trustAnchors: TRUST_ANCHORS } }),
  }));
  return sdk;
}

// The manifest store of a detached .c2pa, as c2pa-web reads it.
export async function readStore(bytes) {
  const { m, c2pa, context } = await loadSdk();
  const blob = new Blob([bytes], { type: "application/c2pa" });
  const reader = await m.Reader.fromBlob(c2pa, "application/c2pa", blob, context);
  if (!reader) throw new Error("no C2PA manifest in the file");
  try {
    return await reader.manifestStore();
  } finally {
    await reader.free();
  }
}

// The check for one ad. Never throws. Returns
//   {ok, signature: {ok, problems}, match: {ok, problems}, signed, manifest, error?, url?}
// ok: true if both steps pass, false if one fails, null if it couldn't be
// checked (no Ad-ID, the manifest didn't load or couldn't be read): then
// signature.ok and match.ok are null too. If the signature fails, match.ok
// is null: not compared.
// signed: the HAND IDs in the manifest (signedHand), and manifest: its
// details (manifestInfo); both null when the manifest wasn't read. For the
// result per ID (checks.js).
export async function checkSignature(ad, { base, fetchImpl = fetch, read = readStore } = {}) {
  const unknown = (error, url) => ({
    ok: null, error, url, signature: { ok: null, problems: [] }, match: { ok: null, problems: [] },
    signed: null, manifest: null,
  });
  if (!ad?.adId) return unknown("the ad carries no Ad-ID, so there is no manifest to look up");
  const url = manifestUrl(base, ad.adId);
  let store;
  try {
    const res = await fetchImpl(url);
    if (!res.ok) return unknown(`no manifest for this Ad-ID (${res.status})`, url);
    store = await read(await res.arrayBuffer());
  } catch (e) {
    return unknown(`couldn't read the manifest: ${e.message}`, url);
  }
  const signature = judgeSignature(store);
  const signed = signedHand(store);
  const match = signature.ok ? compareWithManifest(ad.hand, signed) : { ok: null, problems: [] };
  return { ok: signature.ok && match.ok, url, signature, match, signed, manifest: manifestInfo(store) };
}
