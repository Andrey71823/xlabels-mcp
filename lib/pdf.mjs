import { createCanvas } from "@napi-rs/canvas";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDFDocument } from "pdf-lib";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import { expand } from "./tools.mjs";
import { detectAutoCropRect, detectNonEmptyCells } from "./detect.mjs";

const local = (sub) =>
  fileURLToPath(
    new URL(
      "../../" + sub + "/",
      import.meta.resolve("pdfjs-dist/legacy/build/pdf.mjs"),
    ),
  ).replaceAll("\\", "/");
const wasmBinary = readFileSync(
  fileURLToPath(import.meta.resolve("zxing-wasm/reader/zxing_reader.wasm")),
);
prepareZXingModule({ overrides: { wasmBinary } });
const pt = (mm) => (mm * 72) / 25.4;
const targets = {
  "4x6": [101.6, 152.4],
  "100x150": [100, 150],
  "2.25x1.25": [57.15, 31.75],
  "58x40": [58, 40],
};
const sheets = {
  5160: [3, 10, 215.9, 279.4, 4.763, 12.7, 66.675, 25.4, 69.85],
  "a4-40": [4, 10, 210, 297, 0, 0, 52.5, 29.7, 52.5],
  "a4-24": [3, 8, 210, 297, 0, 0.5, 70, 37, 70],
  "a4-21": [3, 7, 210, 297, 7.21, 15.15, 63.5, 38.1, 66.04],
};
function cells(grid) {
  const [cols, rows, w, h, x, y, cw, ch, dx] = grid;
  return Array.from({ length: cols * rows }, (_, i) => ({
    x: (x + (i % cols) * dx) / w,
    y: (y + Math.floor(i / cols) * ch) / h,
    w: cw / w,
    h: ch / h,
  }));
}
async function render(page, dpi, canvas) {
  const viewport = page.getViewport({ scale: dpi / 72 });
  const { width: w, height: h } = viewport;
  if (!(w >= 4 && h >= 4 && w * h <= 15000000 && Math.max(w, h) <= 9000))
    throw Error("size");
  if (canvas.width !== Math.ceil(w)) canvas.width = Math.ceil(w);
  if (canvas.height !== Math.ceil(h)) canvas.height = Math.ceil(h);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({
    canvas,
    canvasContext: ctx,
    viewport,
    background: "white",
    annotationMode: 0,
  }).promise;
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}
// Two separate labels can also produce two readable symbols. Recognize only
// this narrow shipping layout automatically. Other secondary codes must be
// supplied explicitly by the caller, never inferred from the order of scans.
function isRoutingPair(page, primary, secondary) {
  if (
    primary.format !== "Code128" ||
    secondary.format !== "Code128" ||
    !/^1Z[A-Z0-9]{6}\d{10}$/.test(primary.text) ||
    !/^420\d{5}$/.test(secondary.text)
  ) return false;
  const { width, height } = page.getViewport({ scale: 1 });
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  return [targets["4x6"], targets["100x150"]].some(
    ([w, h]) => Math.abs(short - pt(w)) <= pt(1) && Math.abs(long - pt(h)) <= pt(1),
  );
}

const symbolLimit = 8;
// ZXing can merge two identical, aligned Code 128 symbols into a single
// rectangle. A blank band of at least 2 mm across its bars needs review.
function splitBars({ format, position }, pixels, dpi) {
  if (format !== "Code128") return false;
  const { topLeft: a, topRight: b, bottomLeft: d, bottomRight: c } = position;
  const vertical = Math.abs(b.y - a.y) > Math.abs(b.x - a.x);
  const along = vertical ? "y" : "x";
  const across = vertical ? "x" : "y";
  const ends = [a, b, c, d];
  const lo = (axis) => Math.min(...ends.map((p) => p[axis]));
  const hi = (axis) => Math.max(...ends.map((p) => p[axis]));
  const first = lo(across), last = hi(across);
  const inset = Math.ceil((hi(along) - lo(along)) / 10);
  const start = lo(along) + inset, stop = hi(along) - inset;
  const minimum = Math.ceil((2 * dpi) / 25.4);
  if (last - first < minimum * 2 || start >= stop) return false;
  let white = 0;
  for (let row = first; row <= last; row++) {
    let dark = false;
    for (let col = start; col <= stop; col++) {
      const offset = 4 * (vertical ? col * pixels.width + row : row * pixels.width + col);
      if (pixels.data[offset] + pixels.data[offset + 1] + pixels.data[offset + 2] < 600) {
        dark = true;
        break;
      }
    }
    if (dark) white = 0;
    else if (++white >= minimum) return true;
  }
  return false;
}

function primaryCode(page, codes, manifest, auxiliary) {
  // Stop at the decoder ceiling. There may be more symbols than we can see.
  if (!manifest.size || codes.length >= symbolLimit) return;
  // Include exhausted entries. A repeat is still a manifest code, never an
  // auxiliary code, even if the quantity has already been met.
  const matches = codes.filter((c) => manifest.has(c.text));
  if (matches.length !== 1) return;
  const [primary] = matches;
  const others = codes.filter((c) => c !== primary);
  if (auxiliary) {
    const unique = new Set(others.map((c) => c.text));
    if (unique.size !== others.length || !others.every((c) => auxiliary.has(c.text)))
      return;
  } else if (others.length !== 1 || !isRoutingPair(page, primary, others[0])) {
    return;
  }
  return primary.text;
}

async function verify(doc, o) {
  const missing = new Map();
  const expected = o.expected ? expand(o.expected) : [];
  for (const code of expected)
    missing.set(code, 1 + (missing.get(code) || 0));
  const auxiliary = o.auxiliaryCodes && new Set(o.auxiliaryCodes);
  if (auxiliary && expected.some((code) => auxiliary.has(code))) throw Error("input");
  const result = {
    pages: doc.numPages,
    readable: 0,
    unreadablePages: [],
    multiplePages: [],
    dpi: o.dpi,
    compared: Boolean(o.expected),
  };
  if (o.expected) result.unexpectedPages = [];
  if (o.ordered) result.wrongOrderPages = [];
  const canvas = createCanvas(1, 1);
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    try {
      const pixels = await render(page, o.dpi, canvas);
      const codes = (
        await readBarcodes(
          { data: pixels.data, width: pixels.width, height: pixels.height },
          {
            tryHarder: true,
            tryRotate: true,
            textMode: "Plain",
            maxNumberOfSymbols: symbolLimit,
          },
        )
      ).filter((code) => code.isValid);
      if (codes.some((code) => splitBars(code, pixels, o.dpi))) {
        result.multiplePages.push(i);
        continue;
      }
      let text = codes[0]?.text;
      if (codes.length > 1) {
        text = primaryCode(page, codes, missing, auxiliary);
        if (!text) {
          result.multiplePages.push(i);
          continue;
        }
        (result.auxiliaryPages ??= []).push(i);
      }
      if (!text?.trim()) {
        result.unreadablePages.push(i);
        continue;
      }
      result.readable++;
      if (o.expected) {
        // Use the PDF page number. A blank or ambiguous page still occupies
        // its slot and must not shift every subsequent comparison.
        if (o.ordered && i <= expected.length && text !== expected[i - 1])
          result.wrongOrderPages.push(i);
        const left = missing.get(text) || 0;
        if (left) missing.set(text, left - 1);
        else result.unexpectedPages.push(i);
      }
    } finally {
      page.cleanup();
    }
  }
  if (o.expected)
    result.missingCount = [...missing.values()].reduce((a, b) => a + b, 0);
  result.ok =
    result.readable === doc.numPages &&
    !result.missingCount &&
    !result.unexpectedPages?.length &&
    !result.wrongOrderPages?.length;
  return result;
}
async function crop(doc, o) {
  const out = await PDFDocument.create(),
    canvas = createCanvas(1, 1);
  const grid = sheets[o.mode];
  if (!grid && (o.startCell !== 1 || o.skipBlank === false))
    throw Error("sheet");
  const rects = grid ? cells(grid) : null;
  const target = o.target ?? (grid ? "2.25x1.25" : "4x6");
  const selected = [];
  let dataBytes = 0;
  for (let i = 0; i < doc.numPages; i++) {
    if (o.limit && selected.length >= o.limit) break;
    const page = await doc.getPage(i + 1);
    try {
      const base = page.getViewport({ scale: 1 });
      const mm = { widthMm: base.width / pt(1), heightMm: base.height / pt(1) };
      if (
        grid &&
        (Math.abs(mm.widthMm - grid[2]) > 3 ||
          Math.abs(mm.heightMm - grid[3]) > 3)
      )
        throw Error("sheet");
      const needScan = o.mode === "auto" || (grid && o.skipBlank);
      const low = needScan ? await render(page, 72, canvas) : null;
      const visible = grid
        ? low
          ? detectNonEmptyCells(low, rects)
          : rects.map((_, j) => j)
        : [0];
      const full = { x: 0, y: 0, w: 1, h: 1 };
      const single =
        o.mode === "auto"
          ? detectAutoCropRect(low, mm)
          : ["top", "bottom"].includes(o.mode)
            ? { ...full, h: 0.5, y: o.mode === "bottom" ? 0.5 : 0 }
            : full;
      let printed = false;
      for (const j of visible) {
        const n = grid ? i * rects.length + j + 1 : i + 1;
        if (n < o.startCell) continue;
        if (o.limit && selected.length >= o.limit) break;
        if (selected.length >= 500) throw Error("limit");
        if (!printed) {
          await render(page, 300, canvas);
          printed = true;
        }
        const r = grid ? rects[j] : single;
        // Rebuild solely from the selected pixels. No hidden original document is attached.
        const x = Math.ceil(r.x * canvas.width),
          y = Math.ceil(r.y * canvas.height);
        const w = Math.floor((r.x + r.w) * canvas.width) - x,
          h = Math.floor((r.y + r.h) * canvas.height) - y;
        if (w < 1 || h < 1) throw Error("empty");
        const [tw, th] =
          target === "source"
            ? [r.w * base.width, r.h * base.height]
            : targets[target].map(pt);
        const margin =
          target === "source" ? 0 : pt(o.mode === "auto" ? 3.5 : 1);
        const availW = Math.max(4, tw - 2 * margin);
        const availH = Math.max(4, th - 2 * margin);
        const s0 = Math.min(availW / w, availH / h);
        const s90 = Math.min(availW / h, availH / w);
        const rotate = target !== "source" && s90 > s0 * 1.05;
        const pw = rotate ? h : w,
          ph = rotate ? w : h;
        const part = createCanvas(pw, ph);
        const pctx = part.getContext("2d");
        pctx.imageSmoothingEnabled = false;
        if (rotate) {
          pctx.translate(h, 0);
          pctx.rotate(Math.PI / 2);
        }
        pctx.drawImage(canvas, x, y, w, h, 0, 0, w, h);
        const png = part.toBuffer("image/png");
        dataBytes += png.length;
        if (dataBytes > 64 * 1024 * 1024) throw Error("limit");
        const image = await out.embedPng(png);
        await image.embed();
        const dest = out.addPage([tw, th]);
        const scale = rotate ? s90 : s0;
        dest.drawImage(image, {
          x: (tw - pw * scale) / 2,
          y: (th - ph * scale) / 2,
          width: pw * scale,
          height: ph * scale,
        });
        selected.push(n);
      }
    } finally {
      page.cleanup();
    }
  }
  if (!selected.length) throw Error("empty");
  return {
    bytes: await out.save(),
    pages: selected.length,
    selected,
    target,
    renderDpi: 300,
  };
}

export async function processPdf(data, o, check) {
  const task = getDocument({
    data: new Uint8Array(data),
    verbosity: 0,
    disableFontFace: true,
    useSystemFonts: false,
    cMapUrl: local("cmaps"),
    cMapPacked: true,
    standardFontDataUrl: local("standard_fonts"),
    wasmUrl: local("wasm"),
    iccUrl: local("iccs"),
    maxImageSize: 20000000,
    stopAtErrors: true,
  });
  try {
    const doc = await task.promise;
    if (doc.numPages > 500) throw Error("limit");
    return await (check ? verify(doc, o) : crop(doc, o));
  } finally {
    await task.destroy();
  }
}
