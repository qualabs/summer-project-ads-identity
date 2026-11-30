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

test("checkPermission: no Type 02 in the stream, the registry isn't asked", async () => {
  const f = fakeFetch(200, record());
  assert.equal((await checkPermission({ type04: T04 }, f)).ok, false);
  assert.equal(f.calls.length, 0);
});

test("checkPermission: registry unreachable is 'couldn't check' (ok null)", async () => {
  const r = await checkPermission(HAND, async () => { throw new TypeError("Failed to fetch"); });
  assert.equal(r.ok, null);
  assert.match(r.error, /Failed to fetch/);
});
