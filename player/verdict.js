// verdict.js — what the checks' result says about an ad: its rows, whether it
// is verified, and why. The only place with that rule: the page's state
// (pagestate.js) and its events (eventlog.js) both ask judge().
//
// A check's result is what the player's checks say about one ad, per ID:
//   signature   "valid" | "invalid" | "unknown"
//   ids         {type01: {id, signed, match, inHand}, …}: the ID the stream
//               carried, the one the producer signed, whether they are the
//               same (null: not compared) and whether HAND has the stream's
//               (null: the registry did not answer). The rows take the ID
//               from the ad, not from here
//   permission  "ok" | "failed" | "unknown"
//   problems    [reason, …]
//   manifest    {signer, issuedOn, app}
// The ad's segments may carry the IDs too (ad.segments, from adreader.js):
// one that disagrees with the playlist's ID is a DIFFERS row and the ad is
// not verified. Segments with no IDs are not a failure: through MediaTailor
// (SSAI) they may not survive. Unreadable ones are a problem, not a failure.
//
// The verdict is worked out from these facts only, never from the name of the
// demo scenario.

import { typeLabel } from "./handtypes.js";

export const MATCH = "Match";
export const NOT_IN_HAND = "Not in HAND";
export const DIFFERS = "Differs";
export const COULDNT_CHECK = "Couldn't check";

const types = (ad) => Object.keys(ad.hand ?? {});

// What the ad's segments say about a type whose ID in the playlist is id:
//   segment        the ID they carry, when it is not the playlist's
//   notInSegments  they carry IDs, but none of this type, and the playlist does
// null and false when they agree, or when no segment carried readable IDs
function inSegments(ad, type, id) {
  const hand = ad.segments?.hand;
  const carried = hand?.[type] ?? null;
  return { segment: carried === id ? null : carried,
           notInSegments: Boolean(hand) && id !== null && carried === null };
}

export const segmentsDisagree = (f) => f.segment !== null || f.notInSegments;

// The ad's rows while its check runs
export const waitingRows = (ad) => types(ad).sort().map((type) => ({
  type, label: typeLabel(type), id: ad.hand[type], result: null, signed: null,
  segment: null, notInSegments: false,
}));

// --- From the result to the rows

// What the checks say about each ID, by type: the ad's own and any the
// manifest has that the stream does not. An ID they say nothing about was
// not checked. The ID itself is always the one the stream carried, never the
// result's: the page shows only what was read from the SVTA2053 DATERANGE.
function facts(ad, result) {
  const said = result.ids ?? {};
  const carried = Object.keys(ad.segments?.hand ?? {});
  const all = [...new Set([...types(ad), ...Object.keys(said), ...carried])].sort();
  return all.map((type) => {
    const id = ad.hand?.[type] ?? null;
    return { signed: null, match: null, inHand: null, ...said[type], type, id, ...inSegments(ad, type, id),
             onlyInSegments: id === null && !(type in said) };
  });
}

// A known failure wins over a check that did not run.
function rowResult(fact) {
  const { match, inHand } = fact;
  if (inHand === false) return NOT_IN_HAND;
  if (match === false || segmentsDisagree(fact)) return DIFFERS;
  return match && inHand ? MATCH : COULDNT_CHECK;
}

function row(fact) {
  const result = rowResult(fact);
  return { type: fact.type, label: typeLabel(fact.type), id: fact.id, result,
           signed: result === DIFFERS && fact.match === false ? fact.signed : null,
           segment: fact.segment, notInSegments: fact.notInSegments };
}

// --- From the result to the verdict

const failed = (result, known) =>
  result.signature === "invalid" || result.permission === "failed"
  || known.some((f) => f.match === false || f.inHand === false || segmentsDisagree(f));

// Every ID was compared with a manifest whose signature is valid, and is the
// signed one. Only then may a sentence call the IDs signed.
const allSigned = (result, known) =>
  result.signature === "valid" && known.length > 0 && known.every((f) => f.match);

// Neither the playlist nor the segments carry a HAND ID. The manifest's own
// may still be among the facts.
export const noIds = (known) => known.every((f) => f.id === null && f.segment === null);

// The only IDs the ad may carry are in its segments, and can't be read:
// whether it has any is not known
const unreadable = (ad, known) => noIds(known) && Boolean(ad.segments?.error);

// Verified only when every check ran and passed: an ad with nothing to check
// is not verified by default.
const passed = (result, known) =>
  allSigned(result, known) && result.permission === "ok" && known.every((f) => f.inHand);

function verdictOf(result, known) {
  if (failed(result, known)) return "notVerified";
  return passed(result, known) ? "verified" : "couldntCheck";
}

// Why the ad got its verdict: one of the CHECKS of sentences.js. Of several
// failures, the first one the player's checks would meet: the signature, an
// ad whose IDs can't be read, one with no IDs, the comparison with the
// manifest, the look-up in HAND, then the segments (so the three scenarios
// keep the design's sentences when the segments disagree too), the permission.
function reason(verdict, ad, result, checked, known) {
  if (verdict !== "notVerified") return verdict;
  if (result.signature === "invalid") return "signature";
  if (unreadable(ad, known)) return "unreadable";
  if (noIds(known)) return "noIds";
  if (known.some((f) => f.match === false && f.inHand !== false)) return "differs";
  if (checked.some((r) => r.result === NOT_IN_HAND)) return "notInHand";
  if (known.some(segmentsDisagree)) return "segments";
  return allSigned(result, known) ? "permission" : "permissionNotCompared";
}

// The ad and its checks' result →
//   verdict     "verified", "notVerified" or "couldntCheck"
//   reason      why: the key of its sentences in sentences.js
//   rows        one per HAND ID, for the panel
//   facts       what is behind each row
//   unreadable  the only IDs the ad may carry can't be read
export function judge(ad, result) {
  const known = facts(ad, result);
  const checked = known.map(row);
  const verdict = verdictOf(result, known);
  return { verdict, reason: reason(verdict, ad, result, checked, known), rows: checked, facts: known,
           unreadable: unreadable(ad, known) };
}
