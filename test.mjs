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
import { PDFDocument, PDFName, degrees } from "pdf-lib";
import { run, workspace } from "./lib/run.mjs";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import pkg from "./package.json" with { type: "json" };
import registry from "./server.json" with { type: "json" };

const root = workspace(mkdtempSync(join(tmpdir(), "xl tests-")));
test.after(() => rmSync(root, { recursive: true, force: true }));
const call = (name, args) => run(root, name, args);
const load = (file) => readFileSync(join(root, file));
const check = (file, expected) => call("verify_label_pdf", { file, expected });
const ordered = (file, expected) =>
  call("verify_label_pdf", { file, expected, ordered: true });
const labels = [{ code: "0042", qty: 2 }, { code: "0024" }];

test("registry, npm, lock file and entry points identify one local release", () => {
  const lock = JSON.parse(readFileSync(new URL("./package-lock.json", import.meta.url), "utf8"));
  assert.equal(pkg.mcpName, "io.github.Andrey71823/xlabels-mcp");
  assert.equal(registry.name, pkg.mcpName);
  assert.equal(registry.version, pkg.version);
  assert.equal(registry.repository.url, "https://github.com/Andrey71823/xlabels-mcp");
  assert.equal(pkg.repository.url, `git+${registry.repository.url}.git`);
  assert.ok(registry.description.length > 0 && registry.description.length <= 100);
  assert.equal(registry.remotes, undefined);
  assert.equal(registry.packages.length, 1);
  const [entry] = registry.packages;
  assert.equal(entry.registryType, "npm");
  assert.equal(entry.identifier, pkg.name);
  assert.equal(entry.version, pkg.version);
  assert.equal(entry.runtimeHint, "npx");
  assert.deepEqual(entry.transport, { type: "stdio" });
  const [flag, input] = entry.packageArguments;
  assert.equal(entry.packageArguments.length, 2);
  assert.equal(flag.type, "positional");
  assert.equal(flag.value, "--dir");
  assert.equal(input.type, "positional");
  assert.equal(input.isRequired, true);
  assert.equal(input.valueHint, "jobs_directory");
  assert.equal(input.value, undefined);
  assert.equal(input.default, undefined);
  for (const item of [lock, lock.packages[""]]) {
    assert.equal(item.name, pkg.name);
    assert.equal(item.version, pkg.version);
  }
  assert.deepEqual(pkg.bin, { "xlabels-mcp": "bin/mcp.mjs", "xlabels-cli": "bin/cli.mjs" });
  assert.deepEqual(lock.packages[""].bin, pkg.bin);
  assert.deepEqual([...pkg.files].sort(), [
    "LICENSE", "README.md", "bin/cli.mjs", "bin/mcp.mjs", "example.json",
    "lib/detect.mjs", "lib/generate.mjs", "lib/pdf.mjs", "lib/run.mjs", "lib/tools.mjs", "order-check.png",
  ]);
  for (const path of pkg.files)
    assert.ok(readFileSync(new URL(path, import.meta.url)).length > 0, path);
});

test("stdio identifies the installed release and lists exactly the four public tools", async () => {
  const client = new Client({ name: "release-check", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [pkg.bin[pkg.name], ...registry.packages[0].packageArguments.map(arg => arg.value ?? root)],
    cwd: import.meta.dirname,
  });
  try {
    await client.connect(transport);
    assert.equal(client.getServerVersion()?.name, pkg.name);
    assert.equal(client.getServerVersion()?.version, pkg.version);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), [
      "crop_label_pdf", "generate_labels_pdf", "generate_thermal_zpl", "verify_label_pdf",
    ]);
  } finally {
    await client.close();
  }
});

const track = "1Z999AA10123456784";
const otherTrack = "1Z999AA10123456785";
const route = "42010001";
async function shippingFile(pages, size = [288, 432]) {
  const pdf = await PDFDocument.create();
  const codes = [...new Set(pages.flat())];
  const src = await call("generate_labels_pdf", {
    labels: codes.map((code) => ({ code })),
    widthMm: 89,
    heightMm: 35,
  });
  const embedded = await pdf.embedPdf(load(src.file), codes.map((_, i) => i));
  for (const row of pages) {
    const page = pdf.addPage(size);
    for (const [index, code] of row.entries())
      page.drawPage(embedded[codes.indexOf(code)], { x: 14, y: 18 + index * 123 });
  }
  const file = "shipping.pdf";
  writeFileSync(join(root, file), await pdf.save());
  return file;
}

test("thermal tracking and routing pair counts one label in either scan order", async () => {
  const expected = [{ code: track }, { code: otherTrack }];
  for (const [size, dpi] of [
    [[288, 432], 203],
    [[283.46, 425.2], 300],
  ]) {
    const file = await shippingFile([[route, track], [otherTrack, route]], size);
    const args = { file, expected, dpi };
    const matched = await call("verify_label_pdf", args);
    assert.equal(matched.ok, true);
    assert.equal(matched.readable, 2);
    assert.equal(matched.missingCount, 0);
    assert.deepEqual(matched.auxiliaryPages, [1, 2]);
    assert.deepEqual(matched.multiplePages, []);
    assert.doesNotMatch(JSON.stringify(matched), /1Z999|42010001/);
    const swapped = await ordered(file, [...expected].reverse());
    assert.equal(swapped.ok, false);
    assert.equal(swapped.missingCount, 0);
    assert.deepEqual(swapped.wrongOrderPages, [1, 2]);
    const strict = await call("verify_label_pdf", { ...args, auxiliaryCodes: [] });
    assert.equal(strict.ok, false);
    assert.deepEqual(strict.multiplePages, [1, 2]);
    assert.deepEqual((await check(file)).multiplePages, [1, 2]);
  }
});

test("route cannot hide a duplicate shipment or a missing page", async () => {
  const file = await shippingFile([[route, track], [], [track, route]]);
  const result = await ordered(file, [{ code: track }, { code: otherTrack }]);
  assert.equal(result.ok, false);
  assert.equal(result.readable, 2);
  assert.equal(result.missingCount, 1);
  assert.deepEqual(result.unreadablePages, [2]);
  assert.deepEqual(result.unexpectedPages, [3]);
  assert.deepEqual(result.auxiliaryPages, [1, 3]);
  assert.deepEqual(result.wrongOrderPages, []);
});

test("two manifest codes, a duplicate, a foreign extra or a full sheet still need review", async () => {
  const file = await shippingFile([
    [track, otherTrack],
    [track, track],
    [track, "0042"],
    [track, route, "0042"],
    [otherTrack, route],
  ]);
  const expected = [{ code: track, qty: 4 }, { code: otherTrack }];
  const result = await ordered(file, expected);
  assert.equal(result.ok, false);
  assert.deepEqual(result.multiplePages, [1, 2, 3, 4]);
  assert.equal(result.missingCount, 4);
  assert.deepEqual(result.auxiliaryPages, [5]);
  assert.deepEqual(result.wrongOrderPages, []);
  const sheet = await shippingFile([[track, route]], [595, 842]);
  assert.deepEqual((await check(sheet, [{ code: track }])).multiplePages, [1]);
});

test("a postal code cannot mask two aligned copies of a tracking barcode", async () => {
  const file = await shippingFile([[track, track, route], [track, route]]);
  const pdf = await PDFDocument.load(load(file));
  for (const page of pdf.getPages()) page.setRotation(degrees(90));
  writeFileSync(join(root, file), await pdf.save());
  const result = await ordered(file, [{ code: track, qty: 2 }]);
  assert.equal(result.ok, false);
  assert.equal(result.missingCount, 1);
  assert.deepEqual(result.multiplePages, [1]);
  assert.deepEqual(result.auxiliaryPages, [2]);
});

test("explicit auxiliary codes match exactly and never override a manifest entry", async () => {
  const file = await shippingFile([["0042", "0024"], ["0024", "0042", "BIN-01"]]);
  const args = { file, expected: [{ code: "0042", qty: 2 }], ordered: true };
  const verify = (auxiliaryCodes) => call("verify_label_pdf", { ...args, auxiliaryCodes });
  const good = await verify(["0024", "BIN-01"]);
  assert.equal(good.ok, true);
  assert.deepEqual(good.auxiliaryPages, [1, 2]);
  assert.doesNotMatch(JSON.stringify(good), /0042|0024|BIN-01/);
  assert.deepEqual((await verify(["24", "BIN-01"])).multiplePages, [1, 2]);
  assert.deepEqual((await verify(["0024"])).multiplePages, [2]);
  await assert.rejects(verify(["0042"]));
  await assert.rejects(call("verify_label_pdf", { file, auxiliaryCodes: ["0024"] }));
  await assert.rejects(verify([""]));
});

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
  // A landscape top-half A4 shipping label auto-rotates 90° to fill a portrait 4x6 roll and accepts "(1).pdf" names.
  const wideSrc = await call("generate_labels_pdf", {
    labels: [{ code: "SHIP-90-01" }],
    widthMm: 140,
    heightMm: 90,
  });
  const wideDoc = await PDFDocument.create();
  const wideSheet = wideDoc.addPage([595, 842]);
  const [wideLabel] = await wideDoc.embedPdf(load(wideSrc.file), [0]);
  wideSheet.drawPage(wideLabel, { x: 99, y: 500 });
  writeFileSync(join(root, "shipping (1).pdf"), await wideDoc.save());
  const rotated = await call("crop_label_pdf", {
    file: "shipping (1).pdf",
    mode: "top",
    target: "4x6",
  });
  assert((await check(rotated.file, [{ code: "SHIP-90-01" }])).ok);
  const rotatedPdf = await PDFDocument.load(load(rotated.file));
  const { width: rw, height: rh } = rotatedPdf.getPage(0).getSize();
  assert(Math.abs(rw - 288) < 1 && Math.abs(rh - 432) < 1);
  // Confirm the embedded bitmap is portrait (rotated from landscape 210x148 mm) so barcode bars fill the roll height.
  const xObjs = [...rotatedPdf.context.enumerateIndirectObjects()]
    .map(([, obj]) => obj)
    .filter((obj) => obj?.dict?.get?.(PDFName.of("Subtype"))?.toString() === "/Image");
  assert.equal(xObjs.length, 1);
  assert(xObjs[0].dict.get(PDFName.of("Height")).asNumber() > xObjs[0].dict.get(PDFName.of("Width")).asNumber());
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
    spawnSync(process.execPath, [pkg.bin["xlabels-cli"], cmd, "--dir", root], {
      cwd: import.meta.dirname,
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
