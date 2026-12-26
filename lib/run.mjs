import {
  realpathSync,
  lstatSync,
  openSync,
  fstatSync,
  readFileSync,
  closeSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { tools } from "./tools.mjs";
import { generate } from "./generate.mjs";

export function workspace(dir) {
  if (!dir || dir.startsWith("\\\\") || dir.startsWith("//"))
    throw Error("dir");
  const root = realpathSync(dir);
  if (!lstatSync(root).isDirectory()) throw Error("dir");
  return root;
}
function read(root, name) {
  // Names were validated against the PDF-only pattern. Never follow file links.
  const file = join(root, name);
  const before = lstatSync(file);
  function valid(s) {
    return (
      s.isFile() && s.nlink === 1 && s.size <= 32 * 1024 * 1024 && s.size > 0
    );
  }
  if (!valid(before) || realpathSync(file) !== file) throw Error("file");
  const fd = openSync(file, "r");
  try {
    const after = fstatSync(fd);
    if (!valid(after) || after.dev !== before.dev || after.ino !== before.ino)
      throw Error("file");
    const data = readFileSync(fd);
    if (!data.subarray(0, 1024).includes("%PDF-")) throw Error("file");
    return data;
  } finally {
    closeSync(fd);
  }
}
export async function run(root, name, input) {
  if (!Object.hasOwn(tools, name)) throw Error("input");
  const args = tools[name].schema.safeParse(input);
  if (!args.success) throw Error("input");
  const o = args.data;
  const zpl = name === "generate_thermal_zpl";
  let res;
  if (o.file) {
    const data = read(root, o.file);
    const { processPdf } = await import("./pdf.mjs");
    res = await processPdf(data, o, name === "verify_label_pdf");
  } else res = await generate(o, zpl);
  const { bytes, ...meta } = res;
  if (bytes) {
    const file = "xl-" + randomUUID() + (zpl ? ".zpl" : ".pdf");
    writeFileSync(join(root, file), bytes, { flag: "wx", mode: 0o600 });
    meta.file = file;
  }
  return meta;
}
export function explain(error) {
  const reasons = {
    limit: "Batch limit exceeded. Use 1–500 labels or smaller PDFs.",
    fit: "Code too wide. Increase widthMm or shorten the code.",
    file: "Use a regular local PDF up to 32 MiB in the jobs folder.",
    size: "Unsupported page dimensions. Try a smaller page or 203 dpi.",
    sheet: "Check paper size, grid and selection options.",
    empty: "No labels selected. Check startCell or try skipBlank=false.",
    input:
      "Invalid tool name or arguments. Use strings for codes and supply expected for an ordered check.",
  };
  return Object.hasOwn(reasons, error?.message)
    ? reasons[error.message]
    : "Cannot process job. Check the file, PDF format and folder permissions.";
}
