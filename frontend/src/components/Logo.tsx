import { useBranding } from '../lib/branding';
import { ZetaMark } from './ZetaMark';

/** The platform brand (Admin → Branding). `light`: white text, for dark backgrounds. */
export function Logo({ compact = false, light = false }: { compact?: boolean; light?: boolean }) {
  const { appName, logoUrl } = useBranding();
  return (
    <div className="flex min-w-0 items-center gap-2">
      {logoUrl ? (
        <img src={logoUrl} alt="" className="size-7 shrink-0 rounded-lg object-contain" />
      ) : /^zeta\b/i.test(appName) ? (
        <ZetaMark className="size-7 shrink-0" />
      ) : (
        <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-lg bg-brand-600 text-sm font-bold text-white">
          {(appName.trim()[0] ?? 'A').toUpperCase()}
        </span>
      )}
      {!compact && <span className={`truncate text-base font-semibold ${light ? 'text-white' : 'text-ink'}`}>{appName}</span>}
    </div>
  );
}
