import { deflateSync, inflateSync } from 'node:zlib';

/** A JPG or PNG as a PDF picture object, or null when it cannot be shown (unknown kind, broken file). */
export interface PdfPicture {
  width: number;
  height: number;
  dict: string;
  data: Buffer;
}
const MAX_PIXELS = 40_000_000;

export function readPicture(file: Buffer): PdfPicture | null {
  try {
    return file[0] === 0xff && file[1] === 0xd8 ? jpeg(file) : file.subarray(1, 4).toString('latin1') === 'PNG' ? png(file) : null;
  } catch {
    return null;
  }
}

const head = (width: number, height: number, color: string, filter: string, more = '') => `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /${color} /BitsPerComponent 8 /Filter /${filter}${more}`;

function jpeg(f: Buffer): PdfPicture | null {
  for (let i = 2; i + 9 < f.length; ) {
    if (f[i] !== 0xff) return null;
    const marker = f[i + 1]!;
    if (marker === 0xff) {
      i++;
      continue;
    }
    // Start of frame: every kind a PDF reader knows, without the tables that share the range.
    if (marker >= 0xc0 && marker <= 0xc2) {
      const [height, width, parts] = [f.readUInt16BE(i + 5), f.readUInt16BE(i + 7), f[i + 9]!];
      if (!width || !height || (parts !== 1 && parts !== 3)) return null;
      return { width, height, dict: head(width, height, parts === 1 ? 'DeviceGray' : 'DeviceRGB', 'DCTDecode'), data: f };
    }
    i += 2 + f.readUInt16BE(i + 2);
  }
  return null;
}

/** 8-bit pictures without interlacing. Anything see-through is put on white. */
function png(f: Buffer): PdfPicture | null {
  const [width, height, depth, kind, interlace] = [f.readUInt32BE(16), f.readUInt32BE(20), f[24], f[25]!, f[28]];
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[kind];
  if (!channels || depth !== 8 || interlace || !width || !height || width * height > MAX_PIXELS) return null;
  const parts: Buffer[] = [];
  let palette: Buffer | null = null;
  for (let i = 8; i + 8 <= f.length; ) {
    const [size, type] = [f.readUInt32BE(i), f.subarray(i + 4, i + 8).toString('latin1')];
    if (type === 'IDAT') parts.push(f.subarray(i + 8, i + 8 + size));
    if (type === 'PLTE') palette = f.subarray(i + 8, i + 8 + size);
    i += 12 + size;
  }
  const line = width * channels;
  const raw = inflateSync(Buffer.concat(parts), { maxOutputLength: (line + 1) * height + 1024 });
  if (raw.length < (line + 1) * height) return null;
  const px = Buffer.alloc(line * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (line + 1)]!;
    for (let x = 0; x < line; x++) {
      const left = x >= channels ? px[y * line + x - channels]! : 0;
      const up = y ? px[(y - 1) * line + x]! : 0;
      const corner = y && x >= channels ? px[(y - 1) * line + x - channels]! : 0;
      const p = left + up - corner;
      const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
      const guess = filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? (a <= b && a <= c ? left : b <= c ? up : corner) : 0;
      px[y * line + x] = (raw[y * (line + 1) + 1 + x]! + guess) & 255;
    }
  }
  const grey = kind === 0 || kind === 4;
  const out = Buffer.alloc(width * height * (grey ? 1 : 3));
  const on = (v: number, alpha: number) => Math.round((v * alpha + 255 * (255 - alpha)) / 255);
  for (let i = 0; i < width * height; i++) {
    if (kind === 3) palette?.copy(out, i * 3, px[i]! * 3, px[i]! * 3 + 3);
    else if (grey) out[i] = on(px[i * channels]!, kind === 4 ? px[i * channels + 1]! : 255);
    else for (let k = 0; k < 3; k++) out[i * 3 + k] = on(px[i * channels + k]!, kind === 6 ? px[i * channels + 3]! : 255);
  }
  return { width, height, dict: head(width, height, grey ? 'DeviceGray' : 'DeviceRGB', 'FlateDecode'), data: deflateSync(out) };
}
