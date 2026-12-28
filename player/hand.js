// hand.js — the permission check (#109, #112): are the HAND IDs that came with
// the ad the ones HAND has, and is the consent active?
//
// The player looks up the Type 02 (the Licensed Human Likeness) in the HAND
// registry over DOIP and compares it with what the stream carried:
//   - the record is a Type 02 (type LicensedHumanLikeness)
//   - its productionEntity is the Type 04 that came with the ad
//   - its licensedHuman is the Type 01 that came with the ad (if one did)
//   - its consentStatus is "consented"
// Every ID the ad carries is looked up, in parallel: the Type 02 for the
// comparison, and each one to say whether HAND has it (inHand, for the result
// per ID). A Type 04 that doesn't match is then either an ID HAND doesn't
// have, or a real one that isn't this Type 02's.
// The registry is public: a Retrieve needs no credentials, and CORS allows
// any origin. An ID the registry doesn't know comes back as 401 with
// {"message": "Unauthenticated"}, not 404. A 404 is a wrong URL (the registry's
// server answers it with an HTML page), so it is "couldn't check".

import { HAND_FIELDS } from "./handtypes.js";

export const REGISTRY = "https://registry.hand-id.org/doip";
export const TYPE02 = "LicensedHumanLikeness";
export const CONSENTED = "consented";

export const UNKNOWN_ID = "Unauthenticated"; // the 401's message for an unknown ID

// One DOIP Retrieve. Returns the record, or null if HAND doesn't have the ID:
// only a 401 whose message is "Unauthenticated". Throws if the registry can't
// be reached or answers anything else (another 401, say if it started asking
// for a token, a 404, a 5xx): that is "couldn't check", never "not in HAND".
export async function retrieve(id, fetchImpl = fetch) {
  const url = `${REGISTRY}?operationId=0.DOIP/Op.Retrieve&targetId=${encodeURIComponent(id)}`;
  const res = await fetchImpl(url);
  if (res.status === 401) {
    const body = await res.json().catch(() => null);
    if (body?.message === UNKNOWN_ID) return null;
    throw new Error(`HAND registry answered 401${body?.message ? `: ${body.message}` : ""}`);
  }
  if (!res.ok) throw new Error(`HAND registry answered ${res.status}`);
  return res.json();
}

// The fields of a Type 02 record the check uses.
export function readType02(record) {
  const c = record?.attributes?.content ?? {};
  return {
    id: record?.id,
    type: record?.type,
    type01: c.licensedHuman ?? null,
    type04: c.productionEntity ?? null,
    consentStatus: c.consent?.consentStatus ?? null,
    consentDate: c.consent?.consentDate ?? null,
  };
}

// Why the ad's Type 04 isn't the Type 02's productionEntity. type04Record is
// the Type 04's own lookup: null if HAND doesn't have it, undefined if it
// wasn't looked up (or the lookup failed).
function type04Problem(type04Record) {
  if (type04Record === null) return "the Type 04 is not in HAND";
  if (type04Record) return "the Type 04 is in HAND, but it is not the Type 02's productionEntity";
  return "the Type 04 is not the Type 02's productionEntity in HAND";
}

// hand: the IDs the stream carried ({type01, type02, type04}).
// Returns {ok, problems: [..], compared: [..], registry: readType02(record) | null}.
// compared names the IDs that were checked against the Type 02 ("Type 04",
// and "Type 01" only if the ad carried one), so a pass says no more than that.
export function compare(hand, record, type04Record) {
  if (!record) return { ok: false, problems: ["the Type 02 is not in HAND"], compared: [], registry: null };
  const r = readType02(record);
  const compared = ["Type 04", ...(hand.type01 ? ["Type 01"] : [])];
  const problems = [];
  if (r.type !== TYPE02) problems.push(`HAND has the ID as ${r.type ?? "?"}, not as a Type 02`);
  if (!hand.type04) problems.push("the ad carries no Type 04");
  else if (r.type04 !== hand.type04) problems.push(type04Problem(type04Record));
  if (hand.type01 && r.type01 !== hand.type01) problems.push("the Type 01 is not the Type 02's licensedHuman in HAND");
  if (r.consentStatus !== CONSENTED) problems.push(`consent is ${r.consentStatus ?? "missing"}, not ${CONSENTED}`);
  return { ok: problems.length === 0, problems, compared, registry: r };
}

// Every ID the ad carries, looked up at once: {type: settled retrieve}.
async function lookUpAll(hand, fetchImpl) {
  const types = Object.keys(HAND_FIELDS).filter((t) => hand?.[t]);
  const settled = await Promise.allSettled(types.map((t) => retrieve(hand[t], fetchImpl)));
  return Object.fromEntries(types.map((t, i) => [t, settled[i]]));
}

// Whether HAND has each ID: true, false, or null when the registry didn't
// answer for it.
const inHandOf = (found) => Object.fromEntries(Object.entries(found)
  .map(([t, s]) => [t, s.status === "fulfilled" ? s.value !== null : null]));

// The check for one ad. Never throws: a failure to reach the registry for the
// Type 02 comes back as {ok: null, error}. inHand is there in every case, by
// type, for the IDs the ad carries. If only the Type 04's lookup fails, a
// mismatch is still reported, just without saying whether HAND has it.
export async function checkPermission(hand, fetchImpl = fetch) {
  const found = await lookUpAll(hand, fetchImpl);
  const inHand = inHandOf(found);
  if (!hand?.type02) return { ok: false, problems: ["the ad carries no Type 02"], registry: null, inHand };
  const type02 = found.type02;
  if (type02.status === "rejected") return { ok: null, error: type02.reason.message, problems: [], registry: null, inHand };
  const type04 = found.type04?.status === "fulfilled" ? found.type04.value : undefined;
  return { ...compare(hand, type02.value, type04), inHand };
}
