import { PDFDocument, StandardFonts } from "pdf-lib";
import bwip from "bwip-js";
import { expand } from "./tools.mjs";

export async function generate(opts, asZpl) {
  const { widthMm, heightMm, dpi } = opts;
  const rows = expand(opts.labels);
  const pt = 72 / dpi;
  const width = Math.round((widthMm * dpi) / 25.4),
    height = Math.round((heightMm * dpi) / 25.4);
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const jobs = [];
  for (const code of rows) {
    const bars = bwip.raw({ bcid: "code128", text: code })[0].sbs;
    const modules = bars.reduce((a, b) => a + b, 0);
    // Use whole print dots and leave at least 10 modules clear on both sides.
    // Allow extra width for the printer's choice of subset in ZPL.
    const fit = asZpl ? Math.max(modules, (code.length + 4) * 11 + 2) : modules;
    const step = Math.min(Math.floor(width / (fit + 24)), dpi === 203 ? 4 : 6);
    if (step < (dpi === 203 ? 2 : 3)) throw Error("fit");
    let x = Math.floor((width - fit * step) / 2);
    const h = Math.floor(height * 0.5),
      top = Math.round(height * 0.13);
    if (asZpl) {
      jobs.push(
        "^XA^PW" +
          width +
          "^LL" +
          height +
          "^LH0,0^FO" +
          x +
          "," +
          top +
          "^BY" +
          step +
          "^BCN," +
          h +
          ",Y,N,N,N^FD" +
          code +
          "^FS^XZ",
      );
      continue;
    }
    const page = doc.addPage([(widthMm * 72) / 25.4, (heightMm * 72) / 25.4]);
    for (let k = 0; k < bars.length; k++) {
      const w = bars[k] * step;
      if (k % 2 === 0)
        page.drawRectangle({
          x: x * pt,
          y: (height - top - h) * pt,
          width: w * pt,
          height: h * pt,
        });
      x += w;
    }
    const size = Math.min(
      12,
      height * pt * 0.16,
      (width * pt * 0.85) / font.widthOfTextAtSize(code, 1),
    );
    page.drawText(code, {
      font,
      size,
      x: (width * pt - font.widthOfTextAtSize(code, size)) / 2,
      y: height * pt * 0.12,
    });
  }
  return {
    bytes: asZpl
      ? Buffer.from(jobs.join("\n") + "\n", "ascii")
      : await doc.save(),
    labels: rows.length,
  };
}
