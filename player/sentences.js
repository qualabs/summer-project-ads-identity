// sentences.js — what the page says about a checked ad: the panel's banner,
// and whether its IDs travelled intact and what the check came to, for "How
// the IDs travel". verdict.js decides; this only words it.
//
// The sentences of the three demo scenarios are the design's (#118, #119);
// the rest follow them.

import { COULDNT_CHECK, noIds, NOT_IN_HAND, segmentsDisagree } from "./verdict.js";

export const ids = (n) => (n === 1 ? "1 ID" : `${n} IDs`);
const oneOr = (n, one, many) => (n === 1 ? one : many);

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
    const n = checked.filter((r) => r.result === NOT_IN_HAND).length;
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

const UNREADABLE_DELIVERY = {
  state: "changed", sentence: "The ad's talent IDs did not reach the player in a form it can read.", chip: "Unreadable",
};

function outcome(verdict, count, signature, delivery, { banner, ...check }) {
  return { verdict, count, signature, banner, delivery, check };
}

// Nothing to check: there are no IDs to compare with the signed ones
export const UNREADABLE = outcome("notVerified", 0, "unknown", UNREADABLE_DELIVERY, CHECKS.unreadable());

// What judge() said of an ad, in words: the state's last (pagestate.js).
// signature is the manifest's.
export function outcomeOf({ verdict, reason, rows, facts, unreadable }, signature) {
  return outcome(verdict, facts.filter((f) => !f.onlyInSegments).length, signature,
                 unreadable ? UNREADABLE_DELIVERY : deliveryOf(facts), CHECKS[reason](rows, facts));
}
