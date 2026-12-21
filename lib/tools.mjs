import { z } from "zod";

const name = z
  .string()
  .regex(
    /^(?!con\.|prn\.|aux\.|nul\.|com\d\.|lpt\d\.)[a-z0-9][a-z0-9 _.-]{0,84}\.pdf$/i,
  );
const field = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_./ +\-]{0,47}$/);
const entries = z
  .array(
    z
      .object({ code: field, qty: z.number().int().min(1).max(500).default(1) })
      .strict(),
  )
  .min(1)
  .max(500);
const series = z
  .object({
    first: field.regex(/\d+$/),
    count: z.number().int().min(1).max(500),
  })
  .strict();
const batch = z
  .union([entries, series])
  .describe(
    'Array of {code, qty?} using exact strings, or {first:"SN-0098",count:5} for a numbered run.',
  );
const labels = {
  labels: batch,
  widthMm: z.number().min(25).max(152).default(58),
  heightMm: z.number().min(18).max(205).default(40),
  dpi: z.union([z.literal(203), z.literal(300)]).default(203),
};
export const tools = {
  generate_labels_pdf: {
    description:
      "Write a local vector Code 128 PDF, one label per page, 1–500 labels. Report the new file name.",
    schema: z.object(labels).strict(),
  },
  generate_thermal_zpl: {
    description:
      "Write Code 128 labels as a ZPL II file for 203 or 300 dpi. Does not contact a printer.",
    schema: z.object(labels).strict(),
  },
  crop_label_pdf: {
    description:
      "Crop a shipping PDF, or split a 30-up Letter or A4 sticker sheet into thermal pages. Render visible pixels locally at 300 dpi. Check selected cells before printing.",
    schema: z
      .object({
        file: name,
        mode: z.enum([
          "auto",
          "top",
          "bottom",
          "full",
          "5160",
          "a4-40",
          "a4-24",
          "a4-21",
        ]),
        skipBlank: z.boolean().default(true),
        startCell: z.number().int().min(1).max(20000).default(1),
        limit: z.number().int().min(1).max(500).optional(),
        target: z
          .enum(["4x6", "100x150", "2.25x1.25", "58x40", "source"])
          .optional(),
      })
      .strict(),
  },
  verify_label_pdf: {
    description:
      "Decode a local PDF at 203 or 300 dpi. Expect one barcode per page. Optionally compare exact values and quantities, ignoring order. Returns counts and page numbers, never barcode payloads.",
    schema: z
      .object({ file: name, expected: batch.optional(), dpi: labels.dpi })
      .strict(),
  },
};

export function expand(rows) {
  if (Array.isArray(rows)) {
    if (rows.reduce((n, r) => n + r.qty, 0) > 500) throw Error("limit");
    return rows.flatMap((r) => Array(r.qty).fill(r.code));
  }
  const [, prefix, digits] = rows.first.match(/^(.*?)(\d+)$/);
  return Array.from(
    { length: rows.count },
    (_, i) =>
      prefix +
      (BigInt(digits) + BigInt(i)).toString().padStart(digits.length, "0"),
  );
}
