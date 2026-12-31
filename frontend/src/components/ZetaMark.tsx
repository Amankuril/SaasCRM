/** The Zeta logo, drawn again as a vector: a green chat bubble with a navy Z. */
export const BUBBLE = 'M24 8h52a18 18 0 0 1 18 18v40a18 18 0 0 1-18 18H46L26 97c-2 1.3-4.5 0-4.5-2.5V84A18 18 0 0 1 6 66V26A18 18 0 0 1 24 8Z';
export const Z_LINE = 'M32 30h36L33 62h36';
export const GREEN = '#25D366';
export const NAVY = '#0A1834';

export function ZetaMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" className={className} aria-hidden>
      <path d={BUBBLE} fill={GREEN} />
      <path d={Z_LINE} fill="none" stroke={NAVY} strokeWidth="11" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
