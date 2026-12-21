const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
function isInk(data, idx, lumLimit = 225) {
  const a = data[idx + 3];
  if (a < 128) return false;
  const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
  return lum < lumLimit;
}
export function detectNonEmptyCells(img, rects) {
  const { data, width, height } = img;
  if (width < 4 || height < 4 || rects.length === 0) return [];
  const filled = [];
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    const rx0 = Math.floor(r.x * width);
    const ry0 = Math.floor(r.y * height);
    const rx1 = Math.ceil((r.x + r.w) * width);
    const ry1 = Math.ceil((r.y + r.h) * height);
    const rw = rx1 - rx0;
    const rh = ry1 - ry0;
    if (rw < 4 || rh < 4) continue;
    const padX = rw >= 16 ? Math.max(2, Math.round(rw * 0.07)) : 1;
    const padY = rh >= 16 ? Math.max(2, Math.round(rh * 0.1)) : 1;
    const x0 = clamp(rx0 + padX, 0, width - 1);
    const x1 = clamp(rx1 - padX, x0 + 1, width);
    const y0 = clamp(ry0 + padY, 0, height - 1);
    const y1 = clamp(ry1 - padY, y0 + 1, height);
    const innerArea = (x1 - x0) * (y1 - y0);
    const minInk = Math.max(6, Math.round(innerArea * 0.0025));
    let ink = 0;
    let minX = x1;
    let maxX = x0;
    let minY = y1;
    let maxY = y0;
    for (let y = y0; y < y1; y++) {
      const rowOffset = y * width;
      for (let x = x0; x < x1; x++) {
        if (isInk(data, (rowOffset + x) * 4, 246)) {
          ink++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (ink >= minInk && maxX - minX + 1 >= 3 && maxY - minY + 1 >= 3) {
      filled.push(i);
    }
  }
  return filled;
}
function findBands(counts, minCount, minGap) {
  const raw = [];
  let start = -1;
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] >= minCount) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      raw.push({
        start,
        end: i - 1,
      });
      start = -1;
    }
  }
  if (start >= 0)
    raw.push({
      start,
      end: counts.length - 1,
    });
  if (raw.length <= 1) return raw;
  const merged = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const prev = merged[merged.length - 1];
    if (raw[i].start - prev.end - 1 < minGap) {
      prev.end = raw[i].end;
    } else {
      merged.push(raw[i]);
    }
  }
  return merged;
}
export function detectAutoCropRect(img, pageMm) {
  const { data, width, height } = img;
  const full = {
    x: 0,
    y: 0,
    w: 1,
    h: 1,
  };
  if (width < 16 || height < 16) return full;
  const rowInk = new Uint32Array(height);
  let totalInk = 0;
  let globalX0 = width;
  let globalX1 = -1;
  let globalY0 = height;
  let globalY1 = -1;
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    let rCount = 0;
    for (let x = 0; x < width; x++) {
      if (isInk(data, (rowOff + x) * 4, 225)) {
        rCount++;
        if (x < globalX0) globalX0 = x;
        if (x > globalX1) globalX1 = x;
      }
    }
    if (rCount > 0) {
      rowInk[y] = rCount;
      totalInk += rCount;
      if (y < globalY0) globalY0 = y;
      if (y > globalY1) globalY1 = y;
    }
  }
  if (totalInk < 20 || globalX1 < globalX0 || globalY1 < globalY0) return full;
  const minGapY = Math.max(10, Math.round(height * 0.1));
  const minGapX = Math.max(12, Math.round(width * 0.11));
  const yBands = findBands(rowInk, 2, minGapY);
  const candidates = [];
  for (const yb of yBands) {
    const colInk = new Uint32Array(width);
    for (let y = yb.start; y <= yb.end; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        if (isInk(data, (rowOff + x) * 4, 225)) colInk[x]++;
      }
    }
    const xBands = findBands(colInk, 2, minGapX);
    for (const xb of xBands) {
      let x0 = xb.end;
      let x1 = xb.start;
      let y0 = yb.end;
      let y1 = yb.start;
      let ink = 0;
      let barcodeTransitions = 0;
      for (let y = yb.start; y <= yb.end; y++) {
        const rowOff = y * width;
        let prevInk = false;
        let flips = 0;
        let rInk = 0;
        for (let x = xb.start; x <= xb.end; x++) {
          const cur = isInk(data, (rowOff + x) * 4, 225);
          if (cur) {
            rInk++;
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
          }
          if (cur !== prevInk) {
            flips++;
            prevInk = cur;
          }
        }
        if (rInk > 0) {
          ink += rInk;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
          if (flips >= 14) barcodeTransitions += flips;
        }
      }
      if (ink < 20 || x1 < x0 || y1 < y0) continue;
      candidates.push({
        x0,
        y0,
        x1,
        y1,
        ink,
        score: ink + barcodeTransitions * 4,
      });
    }
  }
  const substantial = candidates.filter(
    (b) => b.x1 - b.x0 + 1 >= width * 0.15 && b.y1 - b.y0 + 1 >= height * 0.1,
  );
  let chosen;
  if (substantial.length > 0) {
    substantial.sort((a, b) => b.score - a.score);
    chosen = substantial[0];
  } else {
    chosen = {
      x0: globalX0,
      y0: globalY0,
      x1: globalX1,
      y1: globalY1,
    };
  }
  const pxPerMmX = pageMm.widthMm > 0 ? width / pageMm.widthMm : width / 210;
  const pxPerMmY =
    pageMm.heightMm > 0 ? height / pageMm.heightMm : height / 297;
  const padX = Math.max(Math.ceil(3.5 * pxPerMmX), Math.round(width * 0.015));
  const padY = Math.max(Math.ceil(3.5 * pxPerMmY), Math.round(height * 0.015));
  let bx0 = clamp(chosen.x0 - padX, 0, width - 1);
  let by0 = clamp(chosen.y0 - padY, 0, height - 1);
  let bx1 = clamp(chosen.x1 + 1 + padX, bx0 + 1, width);
  let by1 = clamp(chosen.y1 + 1 + padY, by0 + 1, height);
  const minW = Math.round(width * 0.25);
  const minH = Math.round(height * 0.15);
  if (bx1 - bx0 < minW) {
    const cx = (bx0 + bx1) / 2;
    bx0 = clamp(Math.round(cx - minW / 2), 0, Math.max(0, width - minW));
    bx1 = clamp(bx0 + minW, bx0 + 1, width);
  }
  if (by1 - by0 < minH) {
    const cy = (by0 + by1) / 2;
    by0 = clamp(Math.round(cy - minH / 2), 0, Math.max(0, height - minH));
    by1 = clamp(by0 + minH, by0 + 1, height);
  }
  const x = bx0 / width;
  const y = by0 / height;
  const w = (bx1 - bx0) / width;
  const h = (by1 - by0) / height;
  if (w >= 0.96 && h >= 0.96) return full;
  return {
    x,
    y,
    w,
    h,
  };
}
