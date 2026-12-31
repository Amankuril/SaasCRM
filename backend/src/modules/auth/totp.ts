import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Time-based one-time codes (RFC 6238 on top of RFC 4226), as every authenticator app makes them. */
export const STEP_SECONDS = 30;
const DIGITS = 6;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function toBase32(data: Buffer): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return bits ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}

export function fromBase32(text: string): Buffer {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const c of text.toUpperCase().replace(/[\s=]/g, '')) {
    const n = ALPHABET.indexOf(c);
    if (n < 0) throw new Error('Not base32');
    value = (value << 5) | n;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
    value &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}

/** 160 bits, the length RFC 4226 recommends. */
export const newSecret = (): string => toBase32(randomBytes(20));
export const stepAt = (ms: number): number => Math.floor(ms / 1000 / STEP_SECONDS);

/** `digits` and `algorithm` differ from the defaults only in the RFC's test vectors. */
export function codeAt(key: Buffer, step: number, digits = DIGITS, algorithm: 'sha1' | 'sha256' | 'sha512' = 'sha1'): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac(algorithm, key).update(counter).digest();
  const offset = mac[mac.length - 1]! & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}

/** The step a code belongs to, or null. One step either way allows for a phone clock that is a little off. */
export function matchStep(secret: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const key = fromBase32(secret);
  const current = stepAt(now);
  let found: number | null = null;
  for (const step of [current, current - 1, current + 1]) if (timingSafeEqual(Buffer.from(codeAt(key, step)), Buffer.from(code))) found ??= step;
  return found;
}

/** What the QR code holds. */
export function otpauthUri(secret: string, issuer: string, account: string): string {
  const name = issuer.replace(/:/g, ' ');
  return `otpauth://totp/${encodeURIComponent(name)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(name)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}
