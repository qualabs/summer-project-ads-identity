// node --test player/test/*.test.mjs
// The C2PA SDK the signature check runs (#203): our own copy of its code
// (vendor/), and its wasm from the CDN, refused if it is not the published one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { C2PA_WEB_VERSION, checkSignature } from "../signature.js";

const PLAYER = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, PLAYER), "utf8");

// What a script imports, whichever way it is written: from "x", import "x",
// import("x"), import(`x`). Not the word in a comment.
const imports = (code) => [...code.matchAll(/^(?!\s*\/\/).*?\b(?:from|import)\s*\(?\s*(["'`])(.+?)\1/gm)].map((m) => m[2]);

test("the player's code imports nothing from another site", () => {
  const scripts = readdirSync(PLAYER).filter((f) => f.endsWith(".js"));
  const pages = ["index.html", "test/signer-cases.html"];
  const found = [...scripts, ...pages].flatMap((f) => imports(read(f)).map((from) => [f, from]));
  assert.ok(found.length > 10); // it does find them
  assert.deepEqual(found.filter(([, from]) => !/^\.\.?\//.test(from)), []);
});

test("the copy of c2pa-web is one file: it imports nothing", () => {
  assert.deepEqual(imports(read("vendor/c2pa-web.js")), []);
});

test("the wasm asked for is of the version the copy was built from", () => {
  const lock = JSON.parse(read("vendor/package-lock.json"));
  assert.equal(lock.packages["node_modules/@contentauth/c2pa-web"].version, C2PA_WEB_VERSION);
});

test("a changed wasm on the CDN is not run: couldn't check, not a failure", async (t) => {
  // Valid wasm (an empty module), so only its hash can stop it
  const changed = "data:application/wasm;base64,AGFzbQEAAAA=";
  const realFetch = globalThis.fetch;
  const asked = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    asked.push(String(url));
    return realFetch(changed, init);
  });
  let workers = 0;
  globalThis.Worker = class { constructor() { workers++; throw new Error("a worker was started"); } };
  t.after(() => delete globalThis.Worker);

  const manifest = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
  const r = await checkSignature({ adId: "QLAB0000001H", hand: {} }, { base: "../out", fetchImpl: manifest });

  assert.deepEqual(asked.map((u) => u.split("/").pop()), ["c2pa_bg.wasm"]);
  assert.equal(workers, 0);
  assert.equal(r.ok, null);
  assert.equal(r.signature.ok, null);
  assert.match(r.error, /couldn't read the manifest/);
});
