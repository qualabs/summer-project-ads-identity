// hand.js — the permission check (#109, #112): are the HAND IDs that came with
// the ad the ones HAND has, and is the consent active?
//
// The player looks up the Type 02 (the Licensed Human Likeness) in the HAND
// registry over DOIP and compares it with what the stream carried:
//   - the record is a Type 02 (type LicensedHumanLikeness)
//   - its productionEntity is the Type 04 that came with the ad
//   - its licensedHuman is the Type 01 that came with the ad (if one did)
//   - its consentStatus is "consented"
// The registry is public: a Retrieve needs no credentials, and CORS allows
// any origin. An ID the registry doesn't know comes back as 401
// Unauthenticated, not 404.

export const REGISTRY = "https://registry.hand-id.org/doip";
export const TYPE02 = "LicensedHumanLikeness";
export const CONSENTED = "consented";

// One DOIP Retrieve. Returns the record, or null if HAND doesn't have the ID.
// Throws if the registry can't be reached or answers anything else: that is
// "couldn't check", never "not in HAND".
export async function retrieve(id, fetchImpl = fetch) {
  const url = `${REGISTRY}?operationId=0.DOIP/Op.Retrieve&targetId=${encodeURIComponent(id)}`;
  const res = await fetchImpl(url);
  if (res.status === 401 || res.status === 404) return null;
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

// hand: the IDs the stream carried ({type01, type02, type04}).
// Returns {ok, problems: [..], registry: readType02(record) | null}.
export function compare(hand, record) {
  if (!record) return { ok: false, problems: ["the Type 02 is not in HAND"], registry: null };
  const r = readType02(record);
  const problems = [];
  if (r.type !== TYPE02) problems.push(`HAND has the ID as ${r.type ?? "?"}, not as a Type 02`);
  if (!hand.type04) problems.push("the ad carries no Type 04");
  else if (r.type04 !== hand.type04) problems.push("the Type 04 is not the Type 02's productionEntity in HAND");
  if (hand.type01 && r.type01 !== hand.type01) problems.push("the Type 01 is not the Type 02's licensedHuman in HAND");
  if (r.consentStatus !== CONSENTED) problems.push(`consent is ${r.consentStatus ?? "missing"}, not ${CONSENTED}`);
  return { ok: problems.length === 0, problems, registry: r };
}

// The check for one ad. Never throws: a failure to reach the registry comes
// back as {ok: null, error}.
export async function checkPermission(hand, fetchImpl = fetch) {
  if (!hand?.type02) return { ok: false, problems: ["the ad carries no Type 02"], registry: null };
  try {
    return compare(hand, await retrieve(hand.type02, fetchImpl));
  } catch (e) {
    return { ok: null, error: e.message, problems: [], registry: null };
  }
}
