import { DIAL_CODES } from './options';

const BY_LENGTH = [...DIAL_CODES].sort((a, b) => b.dial.length - a.dial.length);

/** National-number grouping for common countries; others fall back to blocks of 3-4. */
const GROUPS: Record<string, number[]> = {
  '91': [5, 5], // India: 98765 43210
  '1': [3, 3, 4], // US / Canada: 415 555 0132
  '44': [4, 6], // UK: 7911 123456
  '971': [2, 3, 4], // UAE: 50 123 4567
  '61': [3, 3, 3], // Australia: 412 345 678
  '65': [4, 4], // Singapore: 8123 4567
};

function group(digits: string, sizes: number[] | undefined): string {
  if (sizes && sizes.reduce((a, b) => a + b, 0) === digits.length) {
    let i = 0;
    return sizes.map((n) => digits.slice(i, (i += n))).join(' ');
  }
  // Unknown layout: blocks of 3, with a final block of 4 when that avoids a lone digit.
  const out: string[] = [];
  let rest = digits;
  while (rest.length > 4) {
    out.push(rest.slice(0, 3));
    rest = rest.slice(3);
  }
  if (rest) out.push(rest);
  return out.join(' ');
}

/** "+919685689979" or "919685689979" → "+91 96856 89979". Anything that isn't a number comes back as it was. */
export function formatPhone(value: string | null | undefined): string {
  if (!value) return '';
  const digits = value.replace(/\D/g, '');
  if (digits.length < 6) return value;
  const match = BY_LENGTH.find((c) => digits.startsWith(c.dial));
  if (!match) return `+${group(digits, undefined)}`;
  return `+${match.dial} ${group(digits.slice(match.dial.length), GROUPS[match.dial])}`;
}
