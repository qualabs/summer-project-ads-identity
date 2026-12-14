// wmtool.mjs
//
// The luma watermark (watermark.mjs) on video files, through ffmpeg:
//
//   node ad-packaging/wmtool.mjs embed <in.mp4> <out.mp4> <id>
//       Writes the 6-hex-digit ID into every frame and re-encodes once
//       (x264 CRF 16, the same frames, size, frame rate, pixel aspect and
//       colour tags). The audio is copied as it is. Prints JSON with what
//       the watermark alone did to the luma, before the encode: its PSNR,
//       and the largest change. Refuses a source it can't keep frame for
//       frame: rotated, or with frames of different durations.
//   node ad-packaging/wmtool.mjs read <video or playlist> [more...]
//       Reads it back, blind, from every frame of every input together (a
//       file, an HLS playlist, or segments). Prints JSON:
//       {"id": "3fa9c1" or null, "ok", "strength", "frames"}. When the
//       whole frame gives nothing, it tries again inside the black bars a
//       stitcher may have added around the ad ("area": "WxH+X+Y").
//
// Reading works on a copy scaled to at most READ_WIDTH wide: the cells are
// proportional to the frame, and their means barely change.
//
// Needs ffmpeg and ffprobe on the PATH.

import { spawn, spawnSync, execFileSync } from "node:child_process";
import { realpathSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { G, SLOTS, decide, embedFrame, frameCorr, parseHex } from "./watermark.mjs";

export const READ_WIDTH = 640;
const PIX = ["yuv420p", "yuvj420p"]; // 8-bit 4:2:0: the luma plane comes first

export function probe(file) {
  const out = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries",
    "stream=width,height,r_frame_rate,pix_fmt,sample_aspect_ratio,color_range,color_space,color_primaries,color_transfer" +
    ":stream_side_data=rotation", "-of", "json", file], { encoding: "utf8" });
  const s = JSON.parse(out).streams?.[0];
  if (!s) throw new Error(`no video stream in ${file}`);
  return s;
}

// The rotation a player applies, in degrees (0 when there is none)
export function rotation(s) {
  const r = (s.side_data_list ?? []).find((d) => d.rotation !== undefined)?.rotation ?? 0;
  return ((Number(r) % 360) + 360) % 360;
}

// The labels to keep on the re-encode, where the source has them: colour
// tags and pixel aspect. Set on the frames with setparams and setsar, which
// only label them: the same tags as output options (-color_range,
// -colorspace...) make ffmpeg convert the untagged raw frames into them, and
// every pixel changes.
export function labelArgs(s) {
  const tag = (v) => v && v !== "unknown";
  const params = [
    tag(s.color_range) && `range=${s.color_range}`,
    tag(s.color_space) && `colorspace=${s.color_space}`,
    tag(s.color_primaries) && `color_primaries=${s.color_primaries}`,
    tag(s.color_transfer) && `color_trc=${s.color_transfer}`,
  ].filter(Boolean);
  const sar = /^[1-9]\d*:[1-9]\d*$/.test(s.sample_aspect_ratio ?? "") && s.sample_aspect_ratio !== "1:1"
    ? `setsar=${s.sample_aspect_ratio.replace(":", "/")}` : null;
  const filters = [params.length && `setparams=${params.join(":")}`, sar].filter(Boolean);
  return filters.length ? ["-vf", filters.join(",")] : [];
}

// The video's frame times (packet timestamps, in time_base units), in order
function frameTimes(file) {
  const out = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts",
    "-of", "csv=p=0", file], { encoding: "utf8", maxBuffer: 1 << 26 });
  return out.split(/\r?\n/).filter((l) => /^-?\d+$/.test(l.trim())).map(Number).sort((a, b) => a - b);
}

// Whether every frame lasts the same: the re-encode gives each frame one
// fixed duration, so frames of other durations would drift from the audio
export function constantRate(times) {
  if (times.length < 3) return true;
  const steps = times.slice(1).map((t, i) => t - times[i]);
  return Math.max(...steps) - Math.min(...steps) <= 1;
}

// Raw frames from ffmpeg, one Buffer each (reused: copy it to keep it). The
// decoded frames as they are: "passthrough" stops ffmpeg from repeating or
// dropping frames to fill a constant rate.
async function* frames(args, size) {
  if (!(size > 0)) throw new Error(`no frame size: ${size}`);
  const ff = spawn("ffmpeg", ["-v", "error", ...args, "-fps_mode", "passthrough", "-f", "rawvideo", "-"],
    { stdio: ["ignore", "pipe", "inherit"] });
  const exited = new Promise((ok, ko) => ff.on("close", (c) => (c === 0 ? ok() : ko(new Error(`ffmpeg exited with ${c}`)))));
  exited.catch(() => {}); // awaited below; a consumer that stops early mustn't crash the process
  const frame = Buffer.alloc(size);
  let filled = 0;
  try {
    for await (const chunk of ff.stdout) {
      let off = 0;
      while (off < chunk.length) {
        const n = Math.min(size - filled, chunk.length - off);
        chunk.copy(frame, filled, off, off + n);
        filled += n; off += n;
        if (filled === size) { yield frame; filled = 0; }
      }
    }
    await exited;
  } finally {
    if (ff.exitCode === null) ff.kill();
  }
}

export async function embed(src, dst, hex) {
  const id = parseHex(hex);
  const s = probe(src);
  if (!PIX.includes(s.pix_fmt)) throw new Error(`${src} is ${s.pix_fmt}: only 8-bit 4:2:0 (${PIX.join(", ")})`);
  if (rotation(s)) throw new Error(`${src} is rotated ${rotation(s)}°: rotate it first`);
  const times = frameTimes(src);
  if (!constantRate(times)) throw new Error(`${src} has frames of different durations: convert it to a constant frame rate first`);
  const { width: w, height: h } = s;
  const enc = spawn("ffmpeg", ["-v", "error", "-y",
    "-f", "rawvideo", "-pix_fmt", s.pix_fmt, "-s", `${w}x${h}`, "-r", s.r_frame_rate, "-i", "-",
    "-i", src, "-map", "0:v", "-map", "1:a?",
    "-c:v", "libx264", "-crf", "16", "-preset", "medium", "-pix_fmt", s.pix_fmt, ...labelArgs(s),
    "-c:a", "copy", "-movflags", "+faststart", dst], { stdio: ["pipe", "inherit", "inherit"] });
  const done = new Promise((ok, ko) => enc.on("close", (c) => (c === 0 ? ok() : ko(new Error(`ffmpeg encode exited with ${c}`)))));
  done.catch(() => {}); // awaited below
  enc.stdin.on("error", () => {}); // an encoder that dies shows up in `done`
  let n = 0, amp = 0, sse = 0, peak = 0;
  try {
    for await (const f of frames(["-i", src, "-map", "0:v:0", "-pix_fmt", s.pix_fmt], (w * h * 3) / 2)) {
      const Y = f.subarray(0, w * h);
      const before = Uint8Array.from(Y);
      amp += embedFrame(Y, w, h, id);
      for (let i = 0; i < Y.length; i++) {
        const d = Y[i] - before[i];
        sse += d * d;
        if (Math.abs(d) > peak) peak = Math.abs(d);
      }
      if (!enc.stdin.write(Buffer.from(f))) await Promise.race([new Promise((r) => enc.stdin.once("drain", r)), done]);
      n++;
    }
    enc.stdin.end();
    await done;
    if (!n) throw new Error(`no frames in ${src}`);
    // Frame for frame: as many frames out as the source has
    const written = frameTimes(dst).length;
    if (n !== times.length || written !== n) {
      throw new Error(`${src} has ${times.length} frames, ${n} were watermarked and ${dst} has ${written}`);
    }
  } catch (e) {
    if (enc.exitCode === null) enc.kill();
    await done.catch(() => {});
    rmSync(dst, { force: true });
    throw e;
  }
  const mse = sse / (n * w * h);
  return { id: hex, frames: n, resolution: `${w}x${h}`, amplitude: +(amp / n).toFixed(2),
           psnr: mse ? +(10 * Math.log10((255 * 255) / mse)).toFixed(2) : null, maxChange: peak };
}

// The size the frames are read at: at most READ_WIDTH wide, even, and never
// fewer pixels than cells
export function readSize(w, h) {
  const rw = Math.min(w, READ_WIDTH) & ~1;
  const rh = Math.max(G, Math.round((h * rw) / w) & ~1);
  return { rw, rh };
}

// The part of the frame that is ever lit, from ffmpeg cropdetect's log
// (reset=0: the last line is the union over every frame), or null
export function litBox(log) {
  const all = [...log.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)];
  if (!all.length) return null;
  const [w, h, x, y] = all.at(-1).slice(1).map(Number);
  return { w, h, x, y };
}

// The ad's picture inside a frame a stitcher made bigger: MediaTailor puts a
// 16:9 ad into a 1726x720 stream with black bars on both sides, and the
// grid of cells then no longer lines up. The union of what is lit over every
// frame of every input; null when that is the whole frame (within 4 pixels
// a side) or the inputs differ in size.
export function activeArea(inputs) {
  let size = null, box = null;
  for (const input of inputs) {
    const { width, height } = probe(input);
    if (size && (size.width !== width || size.height !== height)) return null;
    size = { width, height };
    const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", input, "-map", "0:v:0",
      "-vf", "cropdetect=limit=24:round=2:reset=0", "-f", "null", "-"], { encoding: "utf8", maxBuffer: 1 << 28 });
    const b = litBox(r.stderr ?? "");
    if (!b) continue;
    box = !box ? b : (() => {
      const x = Math.min(box.x, b.x), y = Math.min(box.y, b.y);
      return { x, y, w: Math.max(box.x + box.w, b.x + b.w) - x, h: Math.max(box.y + box.h, b.y + b.h) - y };
    })();
  }
  if (!box || (size.width - box.w <= 8 && size.height - box.h <= 8)) return null;
  return box;
}

async function readWith(inputs, area) {
  const sum = new Float64Array(SLOTS);
  let n = 0;
  for (const input of inputs) {
    const { width, height } = area ? { width: area.w, height: area.h } : probe(input);
    const { rw, rh } = readSize(width, height);
    const crop = area ? `crop=${area.w}:${area.h}:${area.x}:${area.y},` : "";
    // yuv420p, not gray: gray would stretch video-range luma to full range
    const args = ["-i", input, "-map", "0:v:0", "-vf", `${crop}scale=${rw}:${rh}:flags=area`, "-pix_fmt", "yuv420p"];
    for await (const f of frames(args, (rw * rh * 3) / 2)) {
      const corr = frameCorr(f.subarray(0, rw * rh), rw, rh);
      for (let r = 0; r < corr.length; r++) sum[r] += corr[r];
      n++;
    }
  }
  return decide(sum, n);
}

export async function read(inputs) {
  const whole = await readWith(inputs, null);
  if (whole.ok) return whole;
  const area = activeArea(inputs);
  if (!area) return whole;
  const inside = await readWith(inputs, area);
  return inside.ok ? { ...inside, area: `${area.w}x${area.h}+${area.x}+${area.y}` } : whole;
}

async function main(argv) {
  const [cmd, ...args] = argv;
  if (cmd === "embed" && args.length === 3) {
    console.log(JSON.stringify(await embed(...args)));
  } else if (cmd === "read" && args.length >= 1) {
    console.log(JSON.stringify(await read(args)));
  } else {
    console.error("usage: node ad-packaging/wmtool.mjs embed <in.mp4> <out.mp4> <id> | read <video or playlist> [more...]");
    process.exitCode = 1;
  }
}

// Run as a script (also through a link or a substituted drive: both paths resolved)
const invoked = (() => { try { return realpathSync(process.argv[1] ?? ""); } catch { return null; } })();
if (invoked && invoked === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exitCode = 1; });
}
