/** Digits after the decimal point of a currency: 2 for INR and USD, 0 for JPY, 3 for KWD. */
export function currencyDigits(currency: string): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** 499.5 → 49950. Avoids 19.99 * 100 = 1998.9999. */
export const toMinor = (amount: number, currency: string): number => Math.round(Number((amount * 10 ** currencyDigits(currency)).toFixed(3)));

export function formatMoney(minor: number, currency: string): string {
  const digits = currencyDigits(currency);
  const whole = minor % 10 ** digits === 0;
  return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en', { style: 'currency', currency, minimumFractionDigits: whole ? 0 : digits, maximumFractionDigits: digits }).format(minor / 10 ** digits);
}

/** Meta's price format: "499.00 INR". */
export const metaPrice = (minor: number, currency: string): string => `${(minor / 10 ** currencyDigits(currency)).toFixed(currencyDigits(currency))} ${currency}`;
