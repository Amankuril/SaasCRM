/**
 * Reads a filled OMR sheet from a photo, on this device: the photo is not sent anywhere.
 * The four black corner squares give the place of every circle, also when the sheet lies crooked or upside down.
 */
type Place = [number, number];
export interface OmrLayout {
  page: Place;
  corners: Place[];
  cornerSize: number;
  top: Place;
  code: { at: Place; on: boolean }[];
  number: Place[][];
  items: { id: string; n: number; multiple: boolean; bubbles: Place[] }[];
  radius: number;
}
export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}
export interface SheetRead {
  /** The admission number; '?' for a digit that cannot be read. */
  digits: string;
  answers: Record<string, number[]>;
  /** Questions a person should look at: faint marks, or two circles where one is allowed. */
  doubtful: string[];
  /** The sheet belongs to another test. */
  otherTest: boolean;
  /** Turns a place on the sheet into a place on the photo. */
  place: (p: Place) => Place;
}

interface Blob {
  x: number;
  y: number;
  size: number;
}

/** Brightness 0 to 255, and the sums that give the average of any rectangle at once. */
function prepare({ data, width, height }: Pixels) {
  const grey = new Float32Array(width * height);
  for (let i = 0; i < grey.length; i++) grey[i] = 0.299 * data[i * 4]! + 0.587 * data[i * 4 + 1]! + 0.114 * data[i * 4 + 2]!;
  const sum = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += grey[y * width + x]!;
      sum[(y + 1) * (width + 1) + x + 1] = sum[y * (width + 1) + x + 1]! + row;
    }
  }
  return { grey, sum };
}

/** Dark spots about as wide as high and nearly full: the corner squares are among them. */
function darkBlobs(p: Pixels, grey: Float32Array, sum: Float64Array): Blob[] {
  const { width: w, height: h } = p;
  const half = Math.round(Math.max(w, h) / 22);
  const dark = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const [y0, y1] = [Math.max(0, y - half), Math.min(h, y + half)];
    for (let x = 0; x < w; x++) {
      const [x0, x1] = [Math.max(0, x - half), Math.min(w, x + half)];
      const mean = (sum[y1 * (w + 1) + x1]! - sum[y0 * (w + 1) + x1]! - sum[y1 * (w + 1) + x0]! + sum[y0 * (w + 1) + x0]!) / ((x1 - x0) * (y1 - y0));
      if (grey[y * w + x]! < mean * 0.72) dark[y * w + x] = 1;
    }
  }
  const out: Blob[] = [];
  const stack = new Int32Array(w * h);
  const [small, large] = [Math.max(5, Math.max(w, h) * 0.006), Math.max(w, h) * 0.05];
  for (let start = 0; start < dark.length; start++) {
    if (dark[start] !== 1) continue;
    let [n, count, minX, maxX, minY, maxY, sx, sy] = [1, 0, w, 0, h, 0, 0, 0];
    stack[0] = start;
    dark[start] = 2;
    while (n) {
      const at = stack[--n]!;
      const x = at % w;
      const y = (at - x) / w;
      count++;
      sx += x;
      sy += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (const next of [x > 0 ? at - 1 : -1, x < w - 1 ? at + 1 : -1, at - w, at + w]) {
        if (next >= 0 && next < dark.length && dark[next] === 1) {
          dark[next] = 2;
          stack[n++] = next;
        }
      }
    }
    const [bw, bh] = [maxX - minX + 1, maxY - minY + 1];
    if (Math.min(bw, bh) >= small && Math.max(bw, bh) <= large && bw / bh > 0.5 && bw / bh < 2 && count / (bw * bh) > 0.55) out.push({ x: sx / count, y: sy / count, size: Math.sqrt(count) });
  }
  return out;
}

/** The view that takes four places of the sheet to four places of the photo. */
function project(from: Place[], to: Place[]): ((p: Place) => Place) | null {
  const m = from.flatMap(([x, y], i) => {
    const [u, v] = to[i]!;
    return [
      [x, y, 1, 0, 0, 0, -u * x, -u * y, u],
      [0, 0, 0, x, y, 1, -v * x, -v * y, v],
    ];
  });
  for (let c = 0; c < 8; c++) {
    let best = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[best]![c]!)) best = r;
    [m[c], m[best]] = [m[best]!, m[c]!];
    if (Math.abs(m[c]![c]!) < 1e-9) return null;
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = m[r]![c]! / m[c]![c]!;
      for (let k = c; k < 9; k++) m[r]![k]! -= f * m[c]![k]!;
    }
  }
  const [a, b, c, d, e, f, g, i] = m.map((row, n) => row[8]! / row[n]!) as [number, number, number, number, number, number, number, number];
  return ([x, y]) => {
    const z = g * x + i * y + 1;
    return [(a * x + b * y + c) / z, (d * x + e * y + f) / z];
  };
}

const area = (q: Place[]) => q.reduce((n, [x, y], i) => n + x * q[(i + 1) % 4]![1] - q[(i + 1) % 4]![0] * y, 0) / 2;
const bent = (q: Place[]) => {
  const turns = q.map((p, i) => {
    const [a, b] = [q[(i + 1) % 4]!, q[(i + 2) % 4]!];
    return (a[0] - p[0]) * (b[1] - a[1]) - (a[1] - p[1]) * (b[0] - a[0]);
  });
  return turns.some((t) => t <= 0);
};

export function readSheet(photo: Pixels, layout: OmrLayout): SheetRead | null {
  const { width: w, height: h } = photo;
  const { grey, sum } = prepare(photo);
  const at = ([x, y]: Place) => grey[Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)))]!;
  /** How dark a round place is against the paper around it: 0 like paper, 1 black. */
  const darkness = (place: (p: Place) => Place, [x, y]: Place, r: number): number => {
    let inside = 0;
    let n = 0;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        if (dx * dx + dy * dy > 5) continue;
        inside += at(place([x + (dx * r) / 3.2, y + (dy * r) / 3.2]));
        n++;
      }
    }
    const ring = Array.from({ length: 12 }, (_, k) => at(place([x + 1.36 * r * Math.cos((k * Math.PI) / 6), y + 1.36 * r * Math.sin((k * Math.PI) / 6)]))).sort((a, b) => a - b);
    return Math.max(0, 1 - inside / n / Math.max(1, ring[9]!));
  };

  const blobs = darkBlobs(photo, grey, sum);
  // The corners are the spots that lie furthest out; a few of each, as a dark table may have spots too.
  const far = (score: (b: Blob) => number) => [...blobs].sort((a, b) => score(b) - score(a)).slice(0, 5);
  const [tl, tr, br, bl] = [far((b) => -b.x - b.y), far((b) => b.x - b.y), far((b) => b.x + b.y), far((b) => b.y - b.x)];
  let best: { score: number; code: number; place: (p: Place) => Place } | null = null;
  const [pw, ph] = layout.page;
  const mirrored: Place[] = [[pw - layout.top[0], layout.top[1]], [pw - layout.top[0], ph - layout.top[1]], [layout.top[0], ph - layout.top[1]]];
  for (const a of tl) for (const b of tr) for (const c of br) for (const d of bl) {
    const four = [a, b, c, d];
    const sizes = four.map((x) => x.size);
    if (new Set(four).size < 4 || Math.max(...sizes) > 2.2 * Math.min(...sizes)) continue;
    const points = four.map((x): Place => [x.x, x.y]);
    if (bent(points) || area(points) < 0.12 * w * h) continue;
    for (let turn = 0; turn < 4; turn++) {
      const place = project(layout.corners, points.map((_, i) => points[(i + turn) % 4]!));
      if (!place) continue;
      const top = darkness(place, layout.top, 4.5);
      if (top < 0.4 || mirrored.some((m) => darkness(place, m, 4.5) > 0.25)) continue;
      // Every spot must be as large as its square is at that place: a circle, a letter or a cut off square is not a corner.
      const wrongSize = layout.corners.some(([x, y], i) => {
        const [o, p, q] = [place([x, y]), place([x + 8, y]), place([x, y + 8])];
        const side = (layout.cornerSize / 8) * Math.sqrt(Math.abs((p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0])));
        const size = sizes[(i + turn) % 4]!;
        return size < 0.78 * side || size > 1.28 * side;
      });
      if (wrongSize) continue;
      const code = layout.code.filter((x) => darkness(place, x.at, 4) > 0.4 === x.on).length;
      // The code may only confirm: a sheet of another test must be found too.
      const score = (code === layout.code.length ? 1 : 0) + top + Math.min(...layout.corners.map((x) => darkness(place, x, 7))) * 2 + area(points) / (w * h);
      if (!best || score > best.score) best = { score, code, place };
    }
  }
  if (!best) return null;
  const { place } = best;

  // Printed letters and the light differ from photo to photo, so "filled" is measured against the empty circles of this one.
  const read = layout.items.map((q) => q.bubbles.map((b) => darkness(place, b, layout.radius)));
  const numbers = layout.number.map((c) => c.map((b) => darkness(place, b, 6)));
  const sorted = [...read.flat(), ...numbers.flat()].sort((a, b) => a - b);
  const empty = sorted[Math.floor(sorted.length * 0.4)] ?? 0;
  const [filled, faint] = [empty + 0.27, empty + 0.14];
  const answers: Record<string, number[]> = {};
  const doubtful: string[] = [];
  layout.items.forEach((q, i) => {
    const marks = read[i]!;
    const on = marks.flatMap((m, o) => (m >= filled ? [o] : []));
    if (on.length) answers[q.id] = on;
    if (marks.some((m) => m >= faint && m < filled) || (on.length > 1 && !q.multiple)) doubtful.push(q.id);
  });
  const digits = numbers
    .map((c) => {
      const on = c.flatMap((m, d) => (m >= filled ? [d] : []));
      return on.length === 1 ? String(on[0]) : '?';
    })
    .join('');
  return { digits, answers, doubtful, otherTest: best.code < layout.code.length - 1, place };
}
