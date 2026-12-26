import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PDFDocument } from "pdf-lib";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const folder = mkdtempSync(join(tmpdir(), "xl-proof-"));
const client = new Client({ name: "xlabels-local-proof", version: "1" });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [
    fileURLToPath(new URL("bin/mcp.mjs", import.meta.url)),
    "--dir",
    folder,
  ],
});
try {
  await client.connect(transport);
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.equal(names.length, 4);
  console.log("stdio tools", names.join(", "));
  async function call(name, args) {
    const r = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 300000,
    });
    assert(!r.isError, r.content[0].text);
    if (name === "verify_label_pdf")
      assert(!JSON.stringify(r).includes("WH-"), "Report exposed a label value");
    return JSON.parse(r.content[0].text);
  }
  const labels = { first: "WH-0001", count: 500 };
  const generated = await call("generate_labels_pdf", { labels });
  const result = await call("verify_label_pdf", {
    file: generated.file,
    expected: labels,
  });
  assert(result.ok && result.readable === 500 && result.compared);
  console.log(
    "500 synthetic Code 128 labels | 203 dpi |",
    result.readable,
    "read |",
    result.missingCount,
    "missing",
  );
  const original = readFileSync(join(folder, generated.file));
  const doc = await PDFDocument.load(original);
  doc.removePage(17);
  doc.insertPage(17, [doc.getPage(0).getWidth(), doc.getPage(0).getHeight()]);
  doc.removePage(203);
  const [dup] = await doc.copyPages(doc, [0]);
  doc.insertPage(203, dup);
  writeFileSync(join(folder, "changed.pdf"), await doc.save());
  const changed = await call("verify_label_pdf", {
    file: "changed.pdf",
    expected: labels,
  });
  assert.equal(changed.ok, false);
  assert.deepEqual(changed.unreadablePages, [18]);
  assert.deepEqual(changed.unexpectedPages, [204]);
  assert.equal(changed.missingCount, 2);
  console.log(
    "Second run | blank page 18 | duplicate on page 204 | 2 missing | detected",
  );
  // Start again from the untouched PDF. Exchange two existing pages only.
  const swapped = await PDFDocument.load(original);
  const page18 = swapped.getPage(17);
  const page204 = swapped.getPage(203);
  swapped.removePage(203);
  swapped.removePage(17);
  swapped.insertPage(17, page204);
  swapped.insertPage(203, page18);
  writeFileSync(join(folder, "swapped.pdf"), await swapped.save());
  const job = { file: "swapped.pdf", expected: labels };
  const counts = await call("verify_label_pdf", job);
  const ordered = await call("verify_label_pdf", { ...job, ordered: true });
  for (const report of [counts, ordered]) {
    assert.equal(report.pages, 500);
    assert.equal(report.readable, 500);
    assert.equal(report.missingCount, 0);
    assert.deepEqual(report.unexpectedPages, []);
  }
  assert.equal(counts.ok, true);
  assert.equal(ordered.ok, false);
  assert.deepEqual(ordered.wrongOrderPages, [18, 204]);
  console.log(
    "Same PDF | 500 readable | 0 missing | 0 extra | counts pass | order check flags pages 18 and 204",
  );
  const subset = await call("crop_label_pdf", {
    file: generated.file,
    mode: "full",
    limit: 2,
    target: "source",
  });
  const sample = await call("verify_label_pdf", {
    file: subset.file,
    expected: { first: "WH-0001", count: 2 },
  });
  assert(sample.ok);
  const zpl = await call("generate_thermal_zpl", {
    labels: [{ code: "0042", qty: 2 }],
  });
  assert.equal(
    readFileSync(join(folder, zpl.file), "utf8").match(/\^FD0042\^FS/g).length,
    2,
  );
  const invalid = await client.callTool({
    name: "verify_label_pdf",
    arguments: { file: "../private.pdf" },
  });
  assert(invalid.isError);
  console.log("MCP crop, ZPL and path restrictions OK");
} finally {
  await client.close();
  rmSync(folder, { recursive: true, force: true });
}
