import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  linkSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PDFDocument } from "pdf-lib";
import { run, workspace } from "./lib/run.mjs";
import { spawnSync } from "node:child_process";

const root = workspace(mkdtempSync(join(tmpdir(), "xl-tests-")));
test.after(() => rmSync(root, { recursive: true, force: true }));
const call = (name, args) => run(root, name, args);
const load = (file) => readFileSync(join(root, file));
const check = (file, expected) => call("verify_label_pdf", { file, expected });
const ordered = (file, expected) =>
  call("verify_label_pdf", { file, expected, ordered: true });
const labels = [{ code: "0042", qty: 2 }, { code: "0024" }];

test("exact codes, duplicates, order independence and no scanned payload in a result", async () => {
  const result = await call("generate_labels_pdf", { labels });
  assert.equal(result.labels, 3);
  const good = await check(result.file, [...labels].reverse());
  assert(good.ok);
  const wrong = await check(result.file, [
    { code: "0042" },
    { code: "0024", qty: 2 },
  ]);
  assert(!wrong.ok);
  assert.equal(wrong.missingCount, 1);
  assert.deepEqual(wrong.unexpectedPages, [2]);
  assert(!JSON.stringify(wrong).includes("0042"));
  const zpl = await call("generate_thermal_zpl", { labels, dpi: 300 });
  assert.equal(
    load(zpl.file)
      .toString()
      .match(/\^FD0042\^FS/g).length,
    2,
  );
});

test("a swap with the right quantities fails only when order matters", async () => {
  const { file } = await call("generate_labels_pdf", { labels });
  const swapped = [{ code: "0042" }, { code: "0024" }, { code: "0042" }];
  const ordinary = await check(file, swapped);
  assert(ordinary.ok);
  assert(!Object.hasOwn(ordinary, "wrongOrderPages"));
  assert.deepEqual(
    await call("verify_label_pdf", { file, expected: swapped, ordered: false }),
    ordinary,
  );
  const exact = await ordered(file, labels);
  assert(exact.ok);
  assert.deepEqual(exact.wrongOrderPages, []);
  const mismatch = await ordered(file, swapped);
  assert.equal(mismatch.readable, 3);
  assert.equal(mismatch.missingCount, 0);
  assert.deepEqual(mismatch.unexpectedPages, []);
  assert.deepEqual(mismatch.wrongOrderPages, [2, 3]);
  assert.equal(mismatch.ok, false);
  assert.doesNotMatch(JSON.stringify(mismatch), /0042|0024/);
});

test("ordered verification keeps physical page numbers and separates absent or extra pages", async () => {
  const series = { first: "BIN-0099", count: 3 };
  const { file } = await call("generate_labels_pdf", { labels: series });
  assert((await ordered(file, series)).ok);
  const short = await ordered(file, { ...series, count: 4 });
  assert(!short.ok);
  assert.equal(short.missingCount, 1);
  assert.deepEqual(short.wrongOrderPages, []);
  const long = await ordered(file, { ...series, count: 2 });
  assert(!long.ok);
  assert.deepEqual(long.unexpectedPages, [3]);
  assert.deepEqual(long.wrongOrderPages, []);

  const doc = await PDFDocument.load(load(file));
  doc.removePage(1);
  doc.insertPage(1, [160, 120]);
  writeFileSync(join(root, "blank.pdf"), await doc.save());
  const blank = await ordered("blank.pdf", series);
  assert(!blank.ok);
  assert.equal(blank.readable, 2);
  assert.equal(blank.missingCount, 1);
  assert.deepEqual(blank.unreadablePages, [2]);
  assert.deepEqual(blank.wrongOrderPages, []);
});

test("ordered checks require an expected list and a boolean flag", async () => {
  const { file } = await call("generate_labels_pdf", { labels });
  const before = readdirSync(root);
  await assert.rejects(call("verify_label_pdf", { file, ordered: true }));
  await assert.rejects(ordered(file, []));
  await assert.rejects(
    call("verify_label_pdf", { file, expected: labels, ordered: "false" }),
  );
  assert.deepEqual(readdirSync(root), before);
});

test("letter sheet, cells 1,4,9, plus a blank second sheet", async () => {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([612, 792]);
  pdf.addPage([612, 792]);
  const manifest = [{ code: "A-0001" }, { code: "A-0004" }, { code: "A-0009" }];
  const src = await call("generate_labels_pdf", {
    labels: manifest,
    widthMm: 57.15,
    heightMm: 25.4,
  });
  const pages = await pdf.embedPdf(load(src.file), [0, 1, 2]);
  for (const [index, slot] of [0, 3, 8].entries()) {
    sheet.drawPage(pages[index], {
      x: 13.5 + (slot % 3) * 198 + 13.5,
      y: 792 - 36 - (1 + Math.floor(slot / 3)) * 72,
    });
  }
  writeFileSync(join(root, "sheet.pdf"), await pdf.save());
  const cropped = await call("crop_label_pdf", {
    file: "sheet.pdf",
    mode: "5160",
  });
  assert.deepEqual(cropped.selected, [1, 4, 9]);
  assert((await check(cropped.file, manifest)).ok);
  const selection = await call("crop_label_pdf", {
    file: "sheet.pdf",
    mode: "5160",
    startCell: 2,
    limit: 1,
  });
  assert.deepEqual(selection.selected, [4]);
  assert((await check(selection.file, [manifest[1]])).ok);
});
test("upper and lower halves contain only the intended visible codes", async () => {
  const pdf = await PDFDocument.create(),
    sheet = pdf.addPage([595, 842]);
  const list = [{ code: "TOP-01" }, { code: "BOTTOM-02" }];
  const src = await call("generate_labels_pdf", { labels: list });
  const [top, bottom] = await pdf.embedPdf(load(src.file), [0, 1]);
  sheet.drawPage(top, { x: 60, y: 500, scale: 2 });
  sheet.drawPage(bottom, { x: 60, y: 70, scale: 2 });
  writeFileSync(join(root, "parts.pdf"), await pdf.save());
  const ambiguous = await ordered("parts.pdf", [list[0]]);
  assert(!ambiguous.ok);
  assert.deepEqual(ambiguous.multiplePages, [1]);
  assert.deepEqual(ambiguous.wrongOrderPages, []);
  for (const [index, mode] of ["top", "bottom"].entries()) {
    const part = await call("crop_label_pdf", {
      file: "parts.pdf",
      mode,
      target: "source",
    });
    assert((await check(part.file, [list[index]])).ok);
  }
});
test("no input values in errors, no writes for invalid arguments, no path traversal or hard links", async () => {
  writeFileSync(join(root, "bad.pdf"), "unrelated file");
  linkSync(join(root, "bad.pdf"), join(root, "linked.pdf"));
  const before = readdirSync(root);
  for (const file of [
    "../leak.pdf",
    "sub\\a.pdf",
    "bad.pdf",
    "linked.pdf",
    "NUL.pdf",
    "file:stream.pdf",
    "\\\\host\\a.pdf",
    "C:\\a.pdf",
    "https://example.com/a.pdf",
  ]) {
    await assert.rejects(call("verify_label_pdf", { file }));
  }
  for (const code of [
    "^XZ",
    "001^FS",
    "A~HS",
    "ABC\nXYZ",
    "A>B",
    "12345678901234567890123456789012345678901234567890123",
  ]) {
    await assert.rejects(call("generate_thermal_zpl", { labels: [{ code }] }));
  }
  await assert.rejects(
    call("generate_labels_pdf", {
      labels: [{ code: "Q", qty: 500 }, { code: "W" }],
    }),
  );
  assert.deepEqual(readdirSync(root), before);
});
test("CLI accepts JSON over stdin and rejects unknown commands", () => {
  const cli = (cmd, args) =>
    spawnSync(process.execPath, ["bin/cli.mjs", cmd, "--dir", root], {
      input: JSON.stringify(args),
      encoding: "utf8",
    });
  const result = cli("generate_labels_pdf", { labels });
  assert.equal(result.status, 0);
  const audit = cli("verify_label_pdf", {
    file: JSON.parse(result.stdout).file,
    expected: labels,
  });
  assert.equal(audit.status, 0);
  assert(JSON.parse(audit.stdout).ok);
  const swap = cli("verify_label_pdf", {
    file: JSON.parse(result.stdout).file,
    expected: [...labels].reverse(),
    ordered: true,
  });
  assert.equal(swap.status, 2);
  assert.deepEqual(JSON.parse(swap.stdout).wrongOrderPages, [1, 3]);
  assert.doesNotMatch(swap.stdout + swap.stderr, /0042|0024/);
  assert.equal(cli("unknown", {}).status, 1);
});
