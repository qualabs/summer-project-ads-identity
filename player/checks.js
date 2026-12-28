// checks.js — the player's checks for one ad, joined (#113): what the page
// state (pagestate.js) takes, with the facts per HAND ID.
//
// Two checks run in parallel, from onRead, before the ad plays:
//   signature.js  the manifest's signature, then the stream's IDs against the
//                 ones the producer signed (only if the signature is valid)
//   hand.js       every ID looked up in the HAND registry, and the Type 02's
//                 links and consent (the permission)
// checkAd joins them into one result per ad:
//   signature   "valid" | "invalid" | "unknown"
//   ids         {type01: {id, signed, match, inHand}, …}, one entry per type
//               the stream or the manifest has:
//                 id      the ID the stream carried, or null
//                 signed  the ID in the manifest, or null (not read, or no
//                         such type in it)
//                 match   id is signed: true / false, null when not compared
//                         (the signature is invalid or unknown)
//                 inHand  HAND has id: true / false, null when the registry
//                         didn't answer or the stream has no such ID
//   permission  "ok" | "failed" | "unknown"
//   problems    the checks' reasons, as they gave them, and why a check
//               couldn't run
//   manifest    {signer, issuedOn, app}, each a value or null
// No verdict here: pagestate.js works out the rows, the delivery and the
// verdict from these facts.
//
// No DOM. The tests give the two checks' results to joinChecks directly.

import { checkPermission } from "./hand.js";
import { HAND_FIELDS } from "./handtypes.js";
import { checkSignature } from "./signature.js";

const NO_MANIFEST = Object.freeze({ signer: null, issuedOn: null, app: null });

// A check's ok (true, false or null) as the result's word for it
const word = (ok, yes, no) => (ok === true ? yes : ok === false ? no : "unknown");

// sig: what checkSignature gave, perm: what checkPermission gave.
export function joinChecks(ad, sig, perm) {
  const hand = ad?.hand ?? {};
  const signed = sig.signed ?? {};
  const compared = sig.signature.ok === true;
  const ids = {};
  for (const type of Object.keys(HAND_FIELDS).filter((t) => hand[t] || signed[t])) {
    const id = hand[type] ?? null;
    const signedId = signed[type] ?? null;
    ids[type] = {
      id,
      signed: signedId,
      match: compared ? id !== null && id === signedId : null,
      inHand: perm.inHand?.[type] ?? null,
    };
  }
  return {
    signature: word(sig.signature.ok, "valid", "invalid"),
    ids,
    permission: word(perm.ok, "ok", "failed"),
    problems: [
      ...(sig.error ? [`couldn't check the signature: ${sig.error}`] : []),
      ...sig.signature.problems,
      ...sig.match.problems,
      ...(perm.error ? [`couldn't check HAND: ${perm.error}`] : []),
      ...perm.problems,
    ],
    manifest: sig.manifest ?? NO_MANIFEST,
  };
}

// A check that threw, as the check itself says it couldn't run. Each one is
// caught on its own, so what the other one found still counts.
const crashed = (e) => ({ ok: null, error: e.message, problems: [],
                          signature: { ok: null, problems: [] }, match: { ok: null, problems: [] } });

// Both checks for one ad, joined. Never throws: a check that does couldn't run.
// base: where the pipeline's output is, seen from the page (signature.js).
export async function checkAd(ad, { base, fetchImpl = fetch, read } = {}) {
  const [sig, perm] = await Promise.all([
    checkSignature(ad, { base, fetchImpl, ...(read ? { read } : {}) }).catch(crashed),
    checkPermission(ad?.hand, fetchImpl).catch(crashed),
  ]);
  return joinChecks(ad, sig, perm);
}
