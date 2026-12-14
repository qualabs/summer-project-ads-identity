// node --test ad-packaging/test/*.test.mjs
// The luma watermark on synthetic frames, and three tests through ffmpeg
// (skipped without it).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ID_BITS, SLOTS, checksum, decide, embedFrame, frameCorr, fromBits, keyed, maskGrid, parseHex, pixelMask, toBits, toHex,
} from "../watermark.mjs";
import { constantRate, embed, labelArgs, litBox, read, readSize, rotation } from "../wmtool.mjs";

const ID = 0x3fa9c1;

// A frame with texture, the same every time: a smooth picture plus grain
function frame(w, h, seed = 1) {
  let s = seed;
  const rnd = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32);
  const Y = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = 120 + 50 * Math.sin(x / 23) * Math.cos(y / 17) + 40 * (rnd() - 0.5);
      Y[y * w + x] = Math.max(17, Math.min(235, Math.round(v)));
    }
  }
  return Y;
}

const readFrames = (frames, w, h, k) => {
  const sum = new Float64Array(SLOTS);
  for (const Y of frames) frameCorr(Y, w, h, k).forEach((v, s) => (sum[s] += v));
  return decide(sum, frames.length);
};

// Every 2 x 2 block to its mean: a frame scaled to half its size
function half(Y, w, h) {
  const out = new Uint8Array((w / 2) * (h / 2));
  for (let y = 0; y < h / 2; y++) {
    for (let x = 0; x < w / 2; x++) {
      const i = 2 * y * w + 2 * x;
      out[y * (w / 2) + x] = Math.round((Y[i] + Y[i + 1] + Y[i + w] + Y[i + w + 1]) / 4);
    }
  }
  return out;
}

test("the ID and its checksum make 32 bits, and come back", () => {
  for (const id of [0, 1, ID, 2 ** ID_BITS - 1]) {
    const bits = toBits(id);
    assert.equal(bits.length, 32);
    assert.deepEqual(fromBits(bits), { id, ok: true });
  }
});

test("one, two or three wrong bits break the checksum", () => {
  for (let i = 0; i < 32; i++) {
    for (let j = i; j < 32; j++) {
      for (let k = j; k < 32; k++) {
        const bits = toBits(ID);
        for (const b of new Set([i, j, k])) bits[b] ^= 1;
        assert.equal(fromBits(bits).ok, false, `bits ${i} ${j} ${k}`);
      }
    }
  }
});

test("the checksum is CRC-8 with polynomial 0x07", () => {
  // Values from a CRC-8/SMBUS that gives the standard check value (0xf4 for
  // "123456789"), on 3 bytes
  assert.equal(checksum(0x000000), 0x00);
  assert.equal(checksum(0x000001), 0x07);
  assert.equal(checksum(0x313233), 0xc0);  // "123"
});

test("only 24-bit IDs", () => {
  for (const bad of [-1, 2 ** ID_BITS, 1.5, NaN]) assert.throws(() => toBits(bad), RangeError);
  assert.equal(checksum(ID), toBits(ID).slice(24).reduce((a, b) => (a << 1) | b, 0));
});

test("the ID is written as 6 lowercase hex digits", () => {
  assert.equal(toHex(ID), "3fa9c1");
  assert.equal(toHex(0xab), "0000ab");
  assert.equal(parseHex("3fa9c1"), ID);
  for (const bad of ["3FA9C1", "3fa9c", "3fa9c10", "zzzzzz", ""]) assert.throws(() => parseHex(bad), RangeError);
});

test("the key decides the pattern: +1/-1, the same for the same key", () => {
  const a = keyed("k1").pattern, b = keyed("k1").pattern, c = keyed("k2").pattern;
  assert.deepEqual(a, b);
  assert.ok(a.every((v) => v === 1 || v === -1));
  const same = a.filter((v, i) => v === c[i]).length;
  assert.ok(same > a.length * 0.4 && same < a.length * 0.6, `${same} of ${a.length} cells agree`);
});

test("the key deals the cells into 64 slots of 64, scattered over the frame", () => {
  const { slot } = keyed();
  const count = new Array(SLOTS).fill(0);
  slot.forEach((s) => count[s]++);
  assert.ok(count.every((n) => n === 64));
  // Every slot has cells in each quarter of the frame, so no part of the
  // picture (a black bar) holds a whole bit
  for (let s = 0; s < SLOTS; s++) {
    const quarters = new Set();
    slot.forEach((v, c) => v === s && quarters.add((Math.floor(c / 64) < 32 ? 0 : 2) + (c % 64 < 32 ? 0 : 1)));
    assert.equal(quarters.size, 4, `slot ${s}`);
  }
});

test("a watermarked frame gives its ID back", () => {
  const [w, h] = [320, 180];
  const Y = frame(w, h);
  const amp = embedFrame(Y, w, h, ID);
  assert.ok(amp > 0);
  const r = readFrames([Y], w, h);
  assert.equal(r.id, "3fa9c1");
  assert.ok(r.strength > 1, `strength ${r.strength}`);
});

test("without the watermark, or with another key, there is no ID", () => {
  const [w, h] = [320, 180];
  const clean = [1, 2, 3].map((s) => frame(w, h, s));
  assert.equal(readFrames(clean, w, h).id, null);
  const marked = frame(w, h);
  embedFrame(marked, w, h, ID);
  assert.equal(readFrames([marked], w, h, keyed("another key")).id, null);
});

test("it is read at half the size", () => {
  const [w, h] = [640, 360];
  const Y = frame(w, h);
  embedFrame(Y, w, h, ID);
  assert.equal(readFrames([half(Y, w, h)], w / 2, h / 2).id, "3fa9c1");
});

test("black and white stay as they are: a letterbox bar, blown-out white, an all-black frame", () => {
  const [w, h] = [320, 180];
  const Y = frame(w, h);
  for (let y = 0; y < 30; y++) Y.fill(16, y * w, (y + 1) * w);
  for (let y = 150; y < 180; y++) Y.fill(240, y * w, (y + 1) * w);
  Y[100 * w + 100] = 10;   // a black pixel inside the picture
  embedFrame(Y, w, h, ID);
  assert.ok(Y.subarray(0, 30 * w).every((v) => v === 16));
  assert.ok(Y.subarray(150 * w).every((v) => v === 240));
  assert.equal(Y[100 * w + 100], 10);
  const black = new Uint8Array(w * h).fill(16);
  embedFrame(black, w, h, ID);
  assert.ok(black.every((v) => v === 16));
});

test("a flat area next to texture is left alone, beyond a block's width", () => {
  const [w, h] = [640, 360];
  const Y = frame(w, h);
  for (let y = 0; y < h; y++) Y.fill(128, y * w + 320, (y + 1) * w);   // the right half flat grey
  embedFrame(Y, w, h, ID);
  const spill = Math.ceil(w / maskGrid(w));
  for (let y = 0; y < h; y++) {
    assert.ok(Y.subarray(y * w + 320 + spill, (y + 1) * w).every((v) => v === 128), `row ${y}`);
  }
});

test("the mask: 0 on a flat frame, more on more texture", () => {
  const [w, h] = [320, 180];
  assert.ok(pixelMask(new Uint8Array(w * h).fill(100), w, h).every((m) => m === 0));
  const grain = (amp) => Uint8Array.from({ length: w * h }, (_, i) => 100 + (i * 7919 % 13 - 6) * amp);
  const low = pixelMask(grain(1), w, h), high = pixelMask(grain(4), w, h);
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  // (a Float32Array: 0.35 and 1.6 are stored as 0.34999999 and 1.60000002)
  assert.ok(mean(low) > 0.349 && mean(high) > mean(low) && Math.max(...high) < 1.6001, `${mean(low)} ${mean(high)}`);
});

test("no frames, no ID", () => {
  assert.deepEqual(decide(new Float64Array(SLOTS), 0), { id: null, ok: false, strength: 0, frames: 0 });
});

test("a flat picture is no ID, not 000000 (whose CRC is 00)", () => {
  const [w, h] = [320, 180];
  assert.equal(checksum(0), 0);
  const corr = frameCorr(new Uint8Array(w * h).fill(16), w, h);
  assert.deepEqual(decide(corr, 1), { id: null, ok: false, strength: 0, frames: 1 });
});

test("frames are read at most 640 wide, even, never smaller than the grid", () => {
  assert.deepEqual(readSize(3840, 2160), { rw: 640, rh: 360 });
  assert.deepEqual(readSize(1280, 720), { rw: 640, rh: 360 });
  assert.deepEqual(readSize(320, 180), { rw: 320, rh: 180 });
  assert.deepEqual(readSize(321, 181), { rw: 320, rh: 180 });
  assert.deepEqual(readSize(640, 10), { rw: 640, rh: 64 });
});

test("the re-encode labels the frames with the source's colour tags and pixel aspect, not unknown ones", () => {
  assert.deepEqual(labelArgs({ color_range: "tv", color_space: "bt709", color_primaries: "bt709", color_transfer: "bt709" }),
    ["-vf", "setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709"]);
  assert.deepEqual(labelArgs({ color_range: "tv", color_space: "unknown" }), ["-vf", "setparams=range=tv"]);
  assert.deepEqual(labelArgs({ color_range: "unknown" }), []);
  assert.deepEqual(labelArgs({ color_range: "tv", sample_aspect_ratio: "4:3" }), ["-vf", "setparams=range=tv,setsar=4/3"]);
  assert.deepEqual(labelArgs({ sample_aspect_ratio: "1:1" }), []);
  assert.deepEqual(labelArgs({ sample_aspect_ratio: "0:1" }), []);
});

test("rotation from ffprobe's side data, in 0-359 degrees", () => {
  assert.equal(rotation({}), 0);
  assert.equal(rotation({ side_data_list: [{ side_data_type: "Display Matrix", rotation: -90 }] }), 270);
  assert.equal(rotation({ side_data_list: [{ side_data_type: "Display Matrix", rotation: 0 }] }), 0);
});

test("a constant frame rate: every step the same, within one tick", () => {
  assert.ok(constantRate([0, 512, 1024, 1536, 2048]));
  assert.ok(constantRate([0, 1001, 2002, 3004, 4005]));  // a rate the time base doesn't divide: rounded
  assert.ok(!constantRate([0, 512, 1024, 2048, 2560]));  // a frame missing
  assert.ok(constantRate([0]));
});

test("the lit part of the frame: cropdetect's last line, the union over every frame", () => {
  const log = "[Parsed_cropdetect_0] x1:300 x2:1400 crop=1100:720:300:0\n[Parsed_cropdetect_0] x1:222 x2:1501 crop=1280:720:222:0\n";
  assert.deepEqual(litBox(log), { w: 1280, h: 720, x: 222, y: 0 });
  assert.equal(litBox("no crop here"), null);
});

const hasFfmpeg = (() => {
  try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; }
})();

test("through ffmpeg: a black video is no ID", { skip: !hasFfmpeg && "no ffmpeg" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "wm-"));
  try {
    const black = join(dir, "black.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:size=320x180:rate=24:duration=1", "-pix_fmt", "yuv420p", black]);
    assert.equal((await read([black])).id, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("through ffmpeg: refuses what it can't keep frame for frame, and leaves nothing", { skip: !hasFfmpeg && "no ffmpeg" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "wm-"));
  try {
    const src = join(dir, "src.mp4"), rotated = join(dir, "rotated.mp4"), gap = join(dir, "gap.mp4"), bad = join(dir, "bad.mp4");
    const dst = join(dir, "out.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x9a5a3c:size=320x180:rate=24:duration=1,noise=alls=25:allf=t",
      "-pix_fmt", "yuv420p", src]);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-display_rotation", "90", "-i", src, "-c", "copy", rotated]);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", src, "-vf", "select='not(between(n,5,10))'", "-fps_mode", "passthrough", gap]);
    writeFileSync(bad, "not a video");
    await assert.rejects(embed(rotated, dst, "3fa9c1"), /rotated/);
    await assert.rejects(embed(gap, dst, "3fa9c1"), /different durations/);
    await assert.rejects(embed(bad, dst, "3fa9c1"));
    assert.ok(!existsSync(dst));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("through ffmpeg: embedded, re-encoded smaller, read back", { skip: !hasFfmpeg && "no ffmpeg" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "wm-"));
  try {
    const src = join(dir, "src.mp4"), wm = join(dir, "wm.mp4"), small = join(dir, "small.mp4");
    // A colour with moving grain: texture everywhere, and colour, so a colour
    // conversion on the way would change the luma too. (testsrc2's flat
    // colour blocks with hard edges are beyond this watermark: the PoC fails
    // on it too.)
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=0x9a5a3c:size=640x360:rate=24:duration=2,noise=alls=25:allf=t,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709",
      "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-shortest", src]);
    assert.equal((await read([src])).id, null);
    const e = await embed(src, wm, "3fa9c1");
    assert.equal(e.frames, 48);
    // Only the watermark changes the picture: the encode's PSNR is about the
    // watermark's own (a colour conversion on the way would take it far below)
    const psnr = spawnSync("ffmpeg", ["-i", wm, "-i", src, "-lavfi", "[0:v][1:v]psnr", "-f", "null", "-"],
      { encoding: "utf8" }).stderr.match(/PSNR y:([\d.]+)/);
    assert.ok(e.psnr > 30 && Number(psnr[1]) > e.psnr - 3, `watermark ${e.psnr} dB, after the encode ${psnr[1]} dB`);
    const tags = (f) => execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries",
      "stream=color_range,color_space", "-of", "csv=p=0", f], { encoding: "utf8" }).trim();
    assert.equal(tags(src), "tv,bt709");
    assert.equal(tags(wm), tags(src));
    const streams = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", wm], { encoding: "utf8" });
    assert.match(streams, /audio/);
    assert.equal((await read([wm])).id, "3fa9c1");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", wm, "-vf", "scale=-2:240", "-c:v", "libx264", "-crf", "28", small]);
    assert.equal((await read([small])).id, "3fa9c1");
    // As MediaTailor stitches it into a wider stream: black bars on the
    // sides. The whole frame gives nothing; the lit area gives the ID
    const boxed = join(dir, "boxed.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", wm, "-vf", "pad=864:360:112:0", "-c:v", "libx264", "-crf", "20", boxed]);
    assert.deepEqual(await read([boxed]), { ...(await read([boxed])), id: "3fa9c1", area: "640x360+112+0" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
