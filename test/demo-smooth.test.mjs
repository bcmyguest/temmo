import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { GIF_FPS, GIF_MAX_BYTES, LAYOUT, VIEWPORT, filmedRate, gifAttempts, pixelHold, renderFrames } from "../scripts/demo/encode.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const T0 = 1_000_000;

/** Renders 1.5 s of a filmed map whose picture changes every gapMs. */
async function render(t, gapMs, fps, hold) {
  const dir = tempDir(t, "demo-smooth-");
  const solid = (w, h, background) => sharp({ create: { width: w, height: h, channels: 4, background } }).png({ compressionLevel: 1 }).toBuffer();
  const frames = [];
  for (let n = 0; n * gapMs <= 1500; n++) {
    frames.push({ t: T0 + n * gapMs, file: `f${n}.png`, filmed: true });
    writeFileSync(join(dir, `f${n}.png`), await solid(VIEWPORT.width, VIEWPORT.height, { r: 20 + 4 * n, g: 0, b: 0 }));
  }
  for (const name of ["stage-1.png", "title.png", "end.png"]) writeFileSync(join(dir, name), await solid(LAYOUT.width, LAYOUT.height, "#0b1020"));
  const tl = { t0: T0, t1: T0 + 1500, frames, cameras: [], speeds: [], captions: [{ t: T0, stage: "stage-1.png" }], title: "title.png", end: "end.png" };
  return await renderFrames(dir, tl, join(dir, "out"), fps, hold);
}

test("a filmed map with a new picture per video frame renders", async (t) => {
  const p = await render(t, 1000 / 30, 20);
  assert.ok(filmedRate(p.frames, 20) >= 20);
});

test("a filmed map that changes less often than the video's rate stops the encoding", async (t) => {
  await assert.rejects(render(t, 200, 20), /only 5 new pictures in one second; the video needs 20/);
});

test("the check counts pictures that look different, after small changes are held", async (t) => {
  await assert.rejects(render(t, 1000 / 30, 20, 255), /only 0 new pictures/);
});

test("filmedRate leaves out live screens and seconds that span two maps", () => {
  const second = (stage, filmed, changed) => Array.from({ length: 20 }, () => ({ stage, filmed, changed }));
  assert.equal(filmedRate([...second("a", false, false), ...second("b", false, false)], 20), Infinity);
  assert.equal(filmedRate([...second("a", true, true), { stage: "a", filmed: true, changed: false }, ...second("b", true, true)], 20), 19);
});

test("pixelHold keeps small changes back until the pixel stands still", () => {
  const show = pixelHold(8, 2);
  const seen = [50, 54, 58, 59, 62, 62, 62].map((v) => show(Buffer.from([v, v, v, 255]))[0]);
  assert.deepEqual(seen, [50, 50, 50, 59, 59, 59, 62]);
});

test("the README GIF stays under 10 MB and never gives up its rate to fit", () => {
  assert.ok(GIF_MAX_BYTES < 10_000_000);
  assert.ok(gifAttempts().every((a) => a.fps === GIF_FPS[0] && a.fps >= 20));
});
