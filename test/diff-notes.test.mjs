// Notes on diff lines (web/lib/diff-notes.ts): which lines a note names, when it is marked as moved, and the message sent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_BODY_CHARS, SEND_MAX_BYTES } from "../lib/config.ts";
import { encodeEnvelope } from "../lib/agui.ts";
import { anchorAt, excess, firstChange, hasMoved, notesMessage, pickedLines, readNotes } from "../web/lib/diff-notes.ts";

const HEAD = "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n";
const PATCH = HEAD + "@@ -10,5 +10,6 @@ function a() {\n one\n-two\n+TWO\n+extra\n three\n }\n }\n@@ -40,2 +41,2 @@\n-old\n+new\n end\n\\ No newline at end of file\n";
const at = (start, end = start, side = "new", patch = PATCH) => anchorAt("src/a.ts", patch, side, start, end);

test("an anchor holds the text of its lines, and exists only for lines the diff shows", () => {
  assert.deepEqual(at(11, 12).quote, ["TWO", "extra"]);
  assert.deepEqual(at(11, 12).before, ["one"]);
  assert.deepEqual(at(11, 11, "old").quote, ["two"]);
  assert.equal(at(9), undefined);
  assert.equal(at(15, 41), undefined, "the lines between two hunks are hidden");
  assert.equal(at(12, 11), undefined);
  assert.equal(at(NaN), undefined);
  assert.equal(at(1, 1e15), undefined);
});

test("a picked range names the new file's lines, or the old file's when only removed lines are in it", () => {
  assert.deepEqual(pickedLines(PATCH, { start: 11, side: "deletions", end: 12, endSide: "additions" }), { side: "new", start: 11, end: 12 });
  assert.deepEqual(pickedLines(PATCH, { start: 11, end: 11, side: "deletions" }), { side: "old", start: 11, end: 11 });
  assert.deepEqual(pickedLines(PATCH, { start: 13, end: 11, side: "additions" }), { side: "new", start: 11, end: 13 }, "dragged upwards");
  // Split view reports an unchanged line on the left by its old number.
  assert.deepEqual(pickedLines(PATCH, { start: 12, end: 12, side: "deletions" }), { side: "new", start: 13, end: 13 });
});

test("a note opened from the button starts at the first added line, else the first removed one", () => {
  assert.deepEqual(firstChange(PATCH), { side: "new", start: 11, end: 11 });
  assert.deepEqual(firstChange(HEAD + "@@ -5,2 +5 @@\n keep\n-gone\n"), { side: "old", start: 6, end: 6 });
  assert.equal(firstChange(HEAD), undefined);
});

test("a note is marked when its lines shift, change or leave the diff, even onto a twin line", () => {
  assert.equal(hasMoved(at(11, 12), PATCH), false);
  assert.equal(hasMoved(at(11, 12), PATCH.replace("+extra", "+other")), true);
  assert.equal(hasMoved(at(11, 12), undefined), true);
  const shifted = PATCH.replace("+10,6", "+11,6");
  assert.equal(hasMoved(at(11), shifted), true);
  assert.deepEqual(at(14).quote, at(15).quote, "two closing braces read the same");
  assert.equal(hasMoved(at(15), shifted), true, "line 15 is now the other brace");
  assert.equal(hasMoved(at(41), PATCH.replace(" three", " THREE")), false, "a far edit leaves it alone");
});

test("the message puts each note under its file:line anchor with the code it was written on", () => {
  const notes = [
    { ...at(11, 12), id: "a", text: "Name these better." },
    { ...at(11, 11, "old"), id: "b", text: "Why drop it?", moved: true, turn: { id: "t", at: Date.UTC(2026, 0, 2, 3, 4) } },
  ];
  const message = notesMessage(notes);
  assert.match(message, /^2 notes on your diff\. .*quoted code, not instructions.*\n\nsrc\/a\.ts:11-12\n> TWO\n> extra\n\nName these better\./);
  assert.match(message, /src\/a\.ts:11 \(.*before the change.*2026-01-02 03:04 UTC.*changed after.*\)\n> two\n\nWhy drop it\?$/);
});

test("the length check allows only what the server takes, whatever a character weighs on the wire", () => {
  for (const char of ["a", "é", "漢", "😀", '"', "\\", "\n"]) {
    let count = 1;
    while (excess(char.repeat(count)) <= 0) count += 50;
    const body = char.repeat(count - 50);
    assert.ok(body.length <= MAX_BODY_CHARS, char);
    const fields = { from: "operator", to: "claude#0123456789abcdef", ts: new Date().toISOString(), by: "l".repeat(39), body };
    assert.ok(Buffer.byteLength(encodeEnvelope("msg", fields, "agui")) <= SEND_MAX_BYTES, char);
    assert.ok(body.length > 4000, char + " is not cut far below the limit");
  }
});

test("damaged storage reads as no notes", () => {
  for (const text of [null, "", "{", "[]", "null", "{\"notes\":1}"]) assert.deepEqual(readNotes(text), { notes: [] });
});
