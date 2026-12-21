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
  assert.equal(cli("unknown", {}).status, 1);
});
