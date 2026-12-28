// pagestate.js — what the page shows, from what the player reports.
//
// The overlay on the video, the Content Credentials panel and the "How the
// IDs travel" section all read one state, so they can't disagree, and none
// of them shows a result the player has not reached. The page gives each
// thing that happens to next(state, event) and draws the state it returns.
//
// No DOM and no hls.js here. A state is
//   phase      "programme"     programme content, no ad yet
//              "checking"      an ad is playing and its check is running
//              "verified"      an ad is playing and every check passed
//              "notVerified"   an ad is playing and a check failed
//              "couldntCheck"  an ad is playing, nothing failed, but a check
//                              could not run: neither of the two above
//              "adEnded"       back to the programme after an ad
//   ad         the ad that is playing, as adreader.js gave it to onAd, or null
//   ids        its HAND IDs, one row per type the stream or the manifest
//              has: {type, label, id, result, signed, segment, notInSegments}. result is
//              null while the check runs, then MATCH, NOT_IN_HAND, DIFFERS
//              or COULDNT_CHECK; signed is the signed ID of a row that
//              differs, when the check knows it; segment is the ID the ad's
//              segments carry when it is not the playlist's, null when they
//              agree or have no ID to show; notInSegments is true when the
//              segments carry IDs, but none of a type the playlist has
//   signature  the manifest's signature: "valid", "invalid" or "unknown";
//              null until the check finishes
//   manifest   {signer, issuedOn, app} of the manifest, each a value or null
//   problems   the checks' reasons, as they gave them
//   last       what the last ad checked came to, kept after the ad ends so
//              the "How the IDs travel" section stays as it was; null until a
//              check finishes, and again while the next ad is being checked,
//              so no failure shows before a check:
//                verdict   "verified", "notVerified" or "couldntCheck"
//                count     how many HAND IDs the ad had; 0 if unreadable
//                signature the manifest's signature, as above ("unknown"
//                          for an unreadable ad: nothing was checked). Here
//                          too because the state's own is cleared with the ad
//                banner    the panel's sentence
//                delivery  {state, sentence, chip}: did the IDs travel intact
//                          (milestone 2, steps 4 and 5). state is "kept",
//                          "changed" or "unknown"
//                check     {sentence, after, step: {text, note, chip}}:
//                          milestone 3 during the ad and after it, and step 6
//   results    the checks that finished in this stream, {ad, result}: one
//              that finishes before its ad starts is there when it does,
//              and an ad played again shows the result it had
//   panelOpen  whether the Content Credentials panel shows once the check
//              is done. Open for every ad, so it shows by itself; the CR
//              icon closes and reopens it, but not while the check runs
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
// The state is worked out from these facts only, never from the name of the
// demo scenario.

import { typeLabel } from "./handtypes.js";

export const MATCH = "Match";
export const NOT_IN_HAND = "Not in HAND";
export const DIFFERS = "Differs";
export const COULDNT_CHECK = "Couldn't check";

export const START = Object.freeze({
  phase: "programme", ad: null, ids: [], signature: null, manifest: null, problems: [], last: null, results: [],
  panelOpen: true,
});

// The events. The ad is the object onAd got: a result is matched to its ad
// by that object, since two ads may carry the same IDs.
export const adStarted = (ad) => ({ type: "adStarted", ad });
export const checkFinished = (ad, result) => ({ type: "checkFinished", ad, result });
export const adEnded = () => ({ type: "adEnded" });
export const panelToggled = () => ({ type: "panelToggled" }); // a click on the CR icon
export const reset = () => ({ type: "reset" }); // a new stream
export const segmentsRead = (ad) => ({ type: "segmentsRead", ad }); // ad.segments was just read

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

const segmentsDisagree = (f) => f.segment !== null || f.notInSegments;

const rows = (ad) => types(ad).sort().map((type) => ({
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
const noIds = (known) => known.every((f) => f.id === null && f.segment === null);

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

// --- The sentences. Those of the three demo scenarios are the design's
// (#118, #119); the rest follow them.

const ids = (n) => (n === 1 ? "1 ID" : `${n} IDs`);
const oneOr = (n, one, many) => (n === 1 ? one : many);
const count = (list, result) => list.filter((r) => r.result === result).length;

// How the changed IDs changed: each to another ID HAND has, each to one it
// does not have, or neither can be said of all of them.
const CHANGES = {
  swapped: (n) => ({
    sentence: oneOr(n, "One ID was swapped on the way for another one that exists in HAND.",
                    `${n} IDs were swapped on the way for others that exist in HAND.`),
    chip: `${ids(n)} swapped`,
  }),
  toUnknown: (n) => ({
    sentence: oneOr(n, "One ID was changed on the way to one that does not exist in HAND.",
                    `${n} IDs were changed on the way to ones that do not exist in HAND.`),
    chip: `${ids(n)} changed`,
  }),
  changed: (n) => ({
    sentence: oneOr(n, "One ID was changed on the way.", `${n} IDs were changed on the way.`),
    chip: `${ids(n)} changed`,
  }),
};

// The producer signed n IDs and none arrived
const missing = (n) => ({
  state: "changed",
  sentence: oneOr(n, "The signed ID did not reach the player.", `The ${n} signed IDs did not reach the player.`),
  chip: `${ids(n)} missing`,
});

function change(changed) {
  if (changed.every((f) => f.inHand === true)) return "swapped";
  return changed.every((f) => f.inHand === false) ? "toUnknown" : "changed";
}

// Did the IDs travel intact: what the comparison with the signed manifest
// says, and whether the segments carry the playlist's IDs. The IDs counted
// as changed are those the manifest says are not signed; only when there is
// none, those the segments disagree on.
function deliveryOf(known) {
  const notSigned = known.filter((f) => f.match === false);
  if (notSigned.length && noIds(known)) return missing(notSigned.length);
  const changed = notSigned.length ? notSigned : known.filter(segmentsDisagree);
  if (changed.length) return { state: "changed", ...CHANGES[change(changed)](changed.length) };
  if (!known.length || known.some((f) => f.match !== true)) {
    return { state: "unknown", sentence: "Whether the IDs travelled intact could not be checked.", chip: COULDNT_CHECK };
  }
  return { state: "kept", sentence: "The IDs travelled with the ad to the player.", chip: ids(known.length) };
}

const COMPARES = "Reads the IDs and compares them with the signed manifest.";
const NOT_VERIFIED = "Not verified";
const NO_PERMISSION = {
  sentence: "HAND does not confirm the permission: not verified.",
  after: "Last ad: HAND did not confirm the permission. Not verified.",
  step: { text: "Reads the IDs and checks their permission in HAND.", note: "permission not confirmed", chip: NOT_VERIFIED },
};

// Why the check came to its verdict → the panel's banner and the check's
// sentences. Each takes the checked rows and the facts behind them.
const CHECKS = {
  verified: (checked) => ({
    banner: "The talent IDs in this stream are the ones the producer signed.",
    sentence: `All ${ids(checked.length)} match what was signed.`,
    after: `Last ad: all ${ids(checked.length)} matched what was signed.`,
    step: { text: COMPARES, note: "received = signed", chip: "Verified" },
  }),
  signature: () => ({
    banner: "The manifest's signature is not valid, so the talent IDs cannot be trusted.",
    sentence: "The manifest's signature is not valid: not verified.",
    after: "Last ad: the manifest's signature was not valid. Not verified.",
    step: { text: COMPARES, note: "signature not valid", chip: NOT_VERIFIED },
  }),
  unreadable: () => ({
    banner: "The talent IDs of this ad could not be read.",
    sentence: "The ad's talent IDs could not be read: not verified.",
    after: "Last ad: its talent IDs could not be read. Not verified.",
    step: { text: COMPARES, note: "IDs unreadable", chip: NOT_VERIFIED },
  }),
  noIds: () => ({
    banner: "This ad reached the player with no talent IDs.",
    sentence: "The ad has no talent IDs: not verified.",
    after: "Last ad: it had no talent IDs. Not verified.",
    step: { text: COMPARES, note: "no IDs received", chip: NOT_VERIFIED },
  }),
  differs: (checked, known) => {
    // Only the IDs that are not the signed ones: a row can also differ
    // because of the segments alone
    const n = known.filter((f) => f.match === false && f.inHand !== false).length;
    const inHand = known.filter((f) => f.match === false).every((f) => f.inHand === true);
    return {
      banner: inHand ? "A talent ID in this stream exists in HAND, but it is not the one the producer signed."
                     : "A talent ID in this stream is not the one the producer signed.",
      sentence: `${ids(n)} ${oneOr(n, "is not the one that was", "are not the ones that were")} signed: not verified.`,
      after: `Last ad: ${ids(n)} ${oneOr(n, "was not the one", "were not the ones")} signed. Not verified.`,
      step: { text: COMPARES, note: "received ≠ signed", chip: NOT_VERIFIED },
    };
  },
  notInHand: (checked) => {
    const n = count(checked, NOT_IN_HAND);
    return {
      banner: "A talent ID in this ad does not exist in HAND, so it cannot be validated.",
      sentence: `${ids(n)} ${oneOr(n, "does", "do")} not exist in HAND: validation failed.`,
      after: `Last ad: ${ids(n)} did not exist in HAND. Validation failed.`,
      step: { text: `Reads the IDs and looks them up in HAND. ${oneOr(n, "One of them is", `${n} of them are`)} not there.`,
              note: "ID not found in HAND", chip: NOT_VERIFIED },
    };
  },
  segments: (checked) => {
    const n = checked.filter(segmentsDisagree).length;
    return {
      banner: "The talent IDs in the playlist are not the ones in the ad's segments.",
      sentence: `${ids(n)} in the playlist ${oneOr(n, "is not the one", "are not the ones")} in the segments: not verified.`,
      after: `Last ad: ${ids(n)} in the playlist ${oneOr(n, "was not the one", "were not the ones")} in the segments. Not verified.`,
      step: { text: "Reads the IDs from the playlist and from the segments, and compares them.",
              note: "playlist ≠ segments", chip: NOT_VERIFIED },
    };
  },
  permission: () => ({
    banner: "The talent IDs are the signed ones, but HAND does not confirm the permission to use them.",
    ...NO_PERMISSION,
  }),
  permissionNotCompared: () => ({
    banner: "HAND does not confirm the permission to use the talent IDs, and whether they are the signed ones could not be checked.",
    ...NO_PERMISSION,
  }),
  couldntCheck: () => ({
    banner: "The talent IDs of this ad could not be checked.",
    sentence: "The check could not run.",
    after: "Last ad: the check could not run.",
    step: { text: COMPARES, note: "check did not run", chip: COULDNT_CHECK },
  }),
};

// Which of CHECKS explains the verdict. Of several failures, the first one
// the player's checks would meet: the signature, an ad whose IDs
// can't be read, one with no IDs, the comparison with the manifest, the
// look-up in HAND, then the segments (so the three scenarios keep the
// design's sentences when the segments disagree too), the permission.
function reason(verdict, ad, result, checked, known) {
  if (verdict !== "notVerified") return verdict;
  if (result.signature === "invalid") return "signature";
  if (unreadable(ad, known)) return "unreadable";
  if (noIds(known)) return "noIds";
  if (known.some((f) => f.match === false && f.inHand !== false)) return "differs";
  if (count(checked, NOT_IN_HAND)) return "notInHand";
  if (known.some(segmentsDisagree)) return "segments";
  return allSigned(result, known) ? "permission" : "permissionNotCompared";
}

function outcome(verdict, count, signature, delivery, { banner, ...check }) {
  return { verdict, count, signature, banner, delivery, check };
}

const UNREADABLE_DELIVERY = {
  state: "changed", sentence: "The ad's talent IDs did not reach the player in a form it can read.", chip: "Unreadable",
};

// Nothing to check: there are no IDs to compare with the signed ones
const UNREADABLE = outcome("notVerified", 0, "unknown", UNREADABLE_DELIVERY, CHECKS.unreadable());

// --- The events

// The ad is playing and its check is done
function checked(state, result) {
  const known = facts(state.ad, result);
  const done = known.map(row);
  const verdict = verdictOf(result, known);
  const delivery = unreadable(state.ad, known) ? UNREADABLE_DELIVERY : deliveryOf(known);
  return {
    ...state, phase: verdict, ids: done,
    signature: result.signature, manifest: result.manifest ?? null,
    problems: [...(result.problems ?? []),
               ...(state.ad.segments?.error ? [`the IDs in the segments couldn't be read: ${state.ad.segments.error}`] : [])],
    last: outcome(verdict, known.filter((f) => !f.onlyInSegments).length, result.signature, delivery,
                  CHECKS[reason(verdict, state.ad, result, done, known)](done, known)),
  };
}

const NO_AD = { ad: null, ids: [], signature: null, manifest: null, problems: [] };

const resultOf = (state, ad) => state.results.find((e) => e.ad === ad);

// The first time or again (adreader.js gives an ad again when it plays again)
function onAdStarted(state, { ad }) {
  const done = resultOf(state, ad);
  const playing = { ...state, ...NO_AD, phase: "checking", ad, ids: rows(ad), last: null, panelOpen: true };
  if (ad.error) return { ...playing, phase: UNREADABLE.verdict, ids: [], last: UNREADABLE };
  return done ? checked(playing, done.result) : playing;
}

// Each result is kept for the stream: checks start when the IDs are read,
// ahead of the ad, and an ad played again is not checked again. An ad has
// one result: a second changes nothing.
function onCheckFinished(state, { ad, result }) {
  if (resultOf(state, ad)) return state;
  const kept = { ...state, results: [...state.results, { ad, result }] };
  return state.ad === ad && state.phase === "checking" ? checked(kept, result) : kept;
}

// The ad's segments were read. The ad playing gets its rows again: worked
// out with them if its check is done, or listed while it runs.
function onSegmentsRead(state, { ad }) {
  if (state.ad !== ad || ad.error) return state;
  const done = resultOf(state, ad);
  if (done) return checked(state, done.result);
  return state.phase === "checking" ? { ...state, ids: rows(ad) } : state;
}

const onAdEnded = (state) => (state.ad ? { ...state, ...NO_AD, phase: "adEnded" } : state);

// The CR icon is there only while an ad plays. While the check runs there
// is no panel to close: a click then must not keep it from opening by itself.
const onPanelToggled = (state) =>
  (state.ad && state.phase !== "checking" ? { ...state, panelOpen: !state.panelOpen } : state);

const HANDLERS = {
  adStarted: onAdStarted,
  checkFinished: onCheckFinished,
  adEnded: onAdEnded,
  segmentsRead: onSegmentsRead,
  panelToggled: onPanelToggled,
  reset: () => START,
};

// The state after an event. The state given is left as it was.
export function next(state, event) {
  const handler = HANDLERS[event.type];
  if (!handler) throw new Error(`unknown event: ${event.type}`);
  return handler(state, event);
}
