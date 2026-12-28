// handtypes.js — the HAND types the player checks (#200), in one place.
//
// The checks and the page all use this list. A type's scheme in the stream is
// not here: it is in ids.json, which the pipeline reads too. A type ids.json
// has and this list doesn't is still read and shown, as "Couldn't check": the
// ad is then never verified, rather than verified with an ID nobody checked.

// Each type → its field in the manifest's org.hand-id.identity assertion, as
// the producer signs it. Read it when a check runs, not when a module loads:
// the tests add a type to it.
export const HAND_FIELDS = {
  type01: "humanIdentity",
  type02: "licensedHumanLikeness",
  type04: "productionEntity",
};

// "type01" → "Type 01", also for a type that is not in the list
export const typeLabel = (type) => type.replace("type", "Type ");
