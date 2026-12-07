// mockcheck.js — the check, until the player's real ones feed the page (#120).
//
// Gives the result of each demo scenario in the shape pagestate.js takes from
// the real checks, so the page can be built on it. The result comes from the
// scenario picked in the page, not from the ad: both failing scenarios play
// the same tampered ad today. A stream that is none of the scenarios
// (?src=) passes.
//
// The ID that fails is the last type the ad carries, which is the one
// ad-packaging/ changes by default. The mock reads no manifest, so it has no
// signer, date or app, and it does not know the signed ID of a swapped one.

const NAME = (type) => `Type ${type.slice("type".length)}`;

// What changes on the failing ID, and for the whole ad
const FAILURES = {
  nonexistent: {
    fact: { inHand: false },
    permission: "failed",
    problem: (type) => `the ${NAME(type)} is not in HAND`,
  },
  swapped: {
    fact: { signed: null, match: false },
    permission: "ok",
    problem: (type) => `the ${NAME(type)} is not the one the producer signed`,
  },
};

export function mockCheck(ad, scenario) {
  const hand = ad.hand ?? {};
  const ids = Object.fromEntries(
    Object.entries(hand).map(([type, id]) => [type, { id, signed: id, match: true, inHand: true }]),
  );
  const failing = Object.keys(hand).sort().at(-1);
  const failure = failing && FAILURES[scenario];
  if (failure) ids[failing] = { ...ids[failing], ...failure.fact };
  return {
    signature: "valid",
    ids,
    permission: failure ? failure.permission : "ok",
    problems: failure ? [failure.problem(failing)] : [],
    manifest: { signer: null, issuedOn: null, app: null },
  };
}
