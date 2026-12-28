// node --test player/test/
//
// The import map of index.html: a browser that kept the player's modules from
// before the upload sent no-cache (infra/upload.sh) has to fetch them again.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const map = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)?.[1] ?? '{"imports":{}}').imports;

// The modules v0.7.1 published, the last version uploaded without no-cache
const PUBLISHED = ["adreader", "checks", "hand", "id3", "journey", "overlay", "pagestate", "player", "scenarios",
                   "seekguard", "signature", "svta2053", "timeline", "trustanchors"];

test("every module a browser may hold an old copy of has a new URL, to the same file", () => {
  for (const name of PUBLISHED) {
    const file = `./${name}.js`;
    assert.equal(map[file], `${file}?v=2`);
    assert.ok(existsSync(new URL(`../${name}.js`, import.meta.url)), file);
  }
  assert.equal(Object.keys(map).length, PUBLISHED.length);
});

test("the import map comes before the first module, or the browser ignores it", () => {
  assert.ok(html.indexOf('type="importmap"') < html.indexOf('type="module"'));
});

test("the styles have a new URL too", () => {
  assert.match(html, /href="\.\/page\.css\?v=2"/);
});
