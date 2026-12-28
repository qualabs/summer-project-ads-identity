// node --test player/test/
// The permission check against canned registry answers (placeholder IDs, the
// shape of a real DOIP Retrieve of a Type 02).
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPermission, compare, readType02, retrieve } from "../hand.js";

const T01 = "10.23/AAAA-0000-0000-0000-0001";
const T02 = "10.23/AAAA-0000-0000-0000-0002";
const T04 = "10.23/AAAA-0000-0000-0000-0004";
const HAND = { type01: T01, type02: T02, type04: T04 };

const record = (content = {}, type = "LicensedHumanLikeness") => ({
  id: T02,
  type,
  attributes: {
    content: {
      name: "Test Talent",
      licensedHuman: T01,
      productionEntity: T04,
      consent: { consentStatus: "consented", consentDate: "2024-07-09" },
      ...content,
    },
    acl: { readers: ["public"], writers: ["admin"] },
  },
});

const fakeFetch = (status, body) => {
  const calls = [];
  const f = async (url) => {
    calls.push(url);
    return { status, ok: status >= 200 && status < 300, json: async () => body };
  };
  f.calls = calls;
  return f;
};

// A registry that answers per ID: answers[id] is [status, body]; any other ID
// is unknown (401).
const registry = (answers) => {
  const calls = [];
  const f = async (url) => {
    const id = decodeURIComponent(new URL(url).searchParams.get("targetId"));
    calls.push(id);
    const [status, body] = answers[id] ?? [401, { message: "Unauthenticated" }];
    return { status, ok: status >= 200 && status < 300, json: async () => body };
  };
  f.calls = calls;
  return f;
};

test("retrieve asks the registry for the ID with a DOIP Retrieve", async () => {
  const f = fakeFetch(200, record());
  await retrieve(T02, f);
  assert.equal(f.calls[0],
    "https://registry.hand-id.org/doip?operationId=0.DOIP/Op.Retrieve&targetId=10.23%2FAAAA-0000-0000-0000-0002");
});

test("retrieve: an unknown ID (401 Unauthenticated) is null", async () => {
  assert.equal(await retrieve(T02, fakeFetch(401, { message: "Unauthenticated" })), null);
});

test("retrieve: any other error throws", async () => {
  await assert.rejects(retrieve(T02, fakeFetch(500, {})), /500/);
});

test("retrieve: a 401 that isn't Unauthenticated (say, a token required) throws", async () => {
  await assert.rejects(retrieve(T02, fakeFetch(401, { message: "Token required" })), /401: Token required/);
});

test("retrieve: a 404 (a wrong URL, answered with HTML) throws", async () => {
  const html = { status: 404, ok: false, json: async () => { throw new SyntaxError("not JSON"); } };
  await assert.rejects(retrieve(T02, async () => html), /404/);
});

test("checkPermission: a 404 is 'couldn't check', not 'not in HAND'", async () => {
  const r = await checkPermission(HAND, fakeFetch(404, {}));
  assert.equal(r.ok, null);
  assert.deepEqual(r.problems, []);
});

test("readType02 takes the IDs and the consent", () => {
  assert.deepEqual(readType02(record()), {
    id: T02, type: "LicensedHumanLikeness", type01: T01, type04: T04,
    consentStatus: "consented", consentDate: "2024-07-09",
  });
});

test("IDs that match HAND, with consent: passes", () => {
  assert.deepEqual(compare(HAND, record()).problems, []);
  assert.equal(compare(HAND, record()).ok, true);
});

test("compared names what was checked: no Type 01 in the stream, only the Type 04", () => {
  assert.deepEqual(compare(HAND, record()).compared, ["Type 04", "Type 01"]);
  assert.deepEqual(compare({ type02: T02, type04: T04 }, record()).compared, ["Type 04"]);
});

test("a different Type 04 (the tampered ad): fails", () => {
  const r = compare({ ...HAND, type04: "10.23/AAAA-0000-0000-0000-0000" }, record());
  assert.equal(r.ok, false);
  assert.match(r.problems.join(), /Type 04/);
});

test("a different Type 01: fails", () => {
  const r = compare({ ...HAND, type01: "10.23/AAAA-0000-0000-0000-0009" }, record());
  assert.equal(r.ok, false);
  assert.match(r.problems.join(), /Type 01/);
});

test("no Type 01 in the stream: not compared", () => {
  assert.equal(compare({ type02: T02, type04: T04 }, record()).ok, true);
});

test("no Type 04 in the stream: fails", () => {
  assert.equal(compare({ type01: T01, type02: T02 }, record()).ok, false);
});

test("consent not active: fails", () => {
  for (const consent of [{ consentStatus: "withdrawn" }, undefined]) {
    const r = compare(HAND, record({ consent }));
    assert.equal(r.ok, false);
    assert.match(r.problems.join(), /consent/);
  }
});

test("the ID is another type in HAND: fails", () => {
  assert.equal(compare(HAND, record({}, "ProductionEntity")).ok, false);
});

test("checkPermission: not in HAND", async () => {
  const r = await checkPermission(HAND, fakeFetch(401, { message: "Unauthenticated" }));
  assert.equal(r.ok, false);
  assert.match(r.problems.join(), /not in HAND/);
});

// A registry that has the three IDs of the test talent
const known = (extra = {}) => registry({
  [T01]: [200, { id: T01, type: "HumanIdentity" }],
  [T02]: [200, record()],
  [T04]: [200, { id: T04, type: "ProductionEntity" }],
  ...extra,
});

test("checkPermission: every ID the ad carries is looked up, and each is in HAND", async () => {
  const f = known();
  const r = await checkPermission(HAND, f);
  assert.equal(r.ok, true);
  assert.deepEqual(f.calls, [T01, T02, T04]);
  assert.deepEqual(r.inHand, { type01: true, type02: true, type04: true });
});

test("checkPermission: a Type 04 HAND doesn't have (the tampered ad) says so", async () => {
  const altered = "10.23/AAAA-0000-0000-0000-0000";
  const f = known();
  const r = await checkPermission({ ...HAND, type04: altered }, f);
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, ["the Type 04 is not in HAND"]);
  assert.deepEqual(f.calls, [T01, T02, altered]);
  assert.deepEqual(r.inHand, { type01: true, type02: true, type04: false });
});

test("checkPermission: a swapped, consistent set passes, and every ID is in HAND", async () => {
  // Another talent's real IDs: HAND has them and they agree with each other.
  // Only the comparison with the signed manifest catches this one.
  const r = await checkPermission(HAND, known());
  assert.equal(r.ok, true);
  assert.deepEqual(r.inHand, { type01: true, type02: true, type04: true });
});

test("checkPermission: inHand is null for an ID whose lookup failed", async () => {
  const r = await checkPermission(HAND, known({ [T01]: [500, {}] }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.inHand, { type01: null, type02: true, type04: true });
});

test("checkPermission: only the IDs the ad carries are in inHand", async () => {
  const f = known();
  const r = await checkPermission({ type02: T02, type04: T04 }, f);
  assert.deepEqual(f.calls, [T02, T04]);
  assert.deepEqual(r.inHand, { type02: true, type04: true });
});

test("checkPermission: a real Type 04 that isn't the Type 02's says so", async () => {
  const other = "10.23/AAAA-0000-0000-0000-0044";
  const f = registry({ [T02]: [200, record()], [other]: [200, { id: other, type: "ProductionEntity" }] });
  const r = await checkPermission({ ...HAND, type04: other }, f);
  assert.deepEqual(r.problems, ["the Type 04 is in HAND, but it is not the Type 02's productionEntity"]);
});

test("checkPermission: if the Type 04 lookup fails, the mismatch is still a failure", async () => {
  const other = "10.23/AAAA-0000-0000-0000-0044";
  const f = registry({ [T02]: [200, record()], [other]: [500, {}] });
  const r = await checkPermission({ ...HAND, type04: other }, f);
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, ["the Type 04 is not the Type 02's productionEntity in HAND"]);
});

test("checkPermission: no Type 02 in the stream fails, and the other IDs are still looked up", async () => {
  const f = known();
  const r = await checkPermission({ type04: T04 }, f);
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, ["the ad carries no Type 02"]);
  assert.deepEqual(f.calls, [T04]);
  assert.deepEqual(r.inHand, { type04: true });
});

test("checkPermission: registry unreachable is 'couldn't check' (ok null)", async () => {
  const r = await checkPermission(HAND, async () => { throw new TypeError("Failed to fetch"); });
  assert.equal(r.ok, null);
  assert.match(r.error, /Failed to fetch/);
  assert.deepEqual(r.inHand, { type01: null, type02: null, type04: null });
});

test("checkPermission: the Type 02 unreachable is 'couldn't check', the others still say", async () => {
  const r = await checkPermission(HAND, known({ [T02]: [503, {}] }));
  assert.equal(r.ok, null);
  assert.deepEqual(r.inHand, { type01: true, type02: null, type04: true });
});

test("checkPermission: an ad with no HAND IDs at all fails, and nothing is looked up", async () => {
  const f = known();
  const r = await checkPermission(undefined, f);
  assert.equal(r.ok, false);
  assert.deepEqual(r.inHand, {});
  assert.equal(f.calls.length, 0);
});
