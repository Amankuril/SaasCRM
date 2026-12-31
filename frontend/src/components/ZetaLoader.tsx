import { RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { isZeta, useBranding, type Branding } from '../lib/branding';
import { t } from '../lib/i18n';
import { reducedMotion } from './charts';
import { Button } from './ui';
import { BUBBLE, GREEN, NAVY, Z_LINE } from './ZetaMark';
import './zetaLoader.css';

const SHOW_AFTER = 300;
const SLOW_AFTER = 10_000;
const LOGO_KEY = 'zc.loader-logo';

/** The logo of the business opened last, so that its people do not see ours while the app starts. */
export function rememberLoaderLogo(url: string | null) {
  try {
    if (url) localStorage.setItem(LOGO_KEY, url);
    else localStorage.removeItem(LOGO_KEY);
  } catch {
    /* the app's logo then */
  }
}
export const forgetLoaderLogo = () => rememberLoaderLogo(null);
const rememberedLogo = () => {
  try {
    return localStorage.getItem(LOGO_KEY);
  } catch {
    return null;
  }
};

// Opening the app shows one loader after the other: the second goes on where the first was.
let startedAt = 0;
let lastSeenAt = 0;
// When the wait began, across all of those loaders: ten slow seconds are ten seconds in all.
let waitingSince = 0;
let lastWaitAt = -1000;

/**
 * The full-screen loader of app start, login and changing panel. Quick loads show nothing. After ten
 * seconds it says so and offers to try again. `logo`: the business's own logo, null when it has none,
 * and left out while that is not known yet.
 */
export function ZetaLoader({ logo, onRetry }: { logo?: string | null; onRetry: () => void }) {
  const brand = useBranding();
  const [shown, setShown] = useState(() => performance.now() - lastSeenAt < 400 && lastSeenAt > 0);
  const [slow, setSlow] = useState(false);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    const show = setTimeout(() => setShown(true), SHOW_AFTER);
    return () => clearTimeout(show);
  }, []);
  useEffect(() => {
    const now = performance.now();
    if (tries || now - lastWaitAt > 400) waitingSince = now;
    const late = setTimeout(() => setSlow(true), SLOW_AFTER - (now - waitingSince));
    return () => {
      clearTimeout(late);
      lastWaitAt = performance.now();
    };
  }, [tries]);
  useEffect(() => {
    if (!shown) return;
    if (performance.now() - lastSeenAt > 400) startedAt = performance.now();
    return () => {
      lastSeenAt = performance.now();
    };
  }, [shown]);
  if (!shown) return null;
  return (
    <div className="zl-screen" role="status">
      <Turning brand={brand} logo={logo === undefined ? rememberedLogo() : logo} />
      {slow ? (
        <div className="space-y-3">
          <p className="text-sm text-slate-600">{t('This is taking longer than usual. Check your internet connection.')}</p>
          <Button variant="secondary" onClick={() => (setSlow(false), setTries(tries + 1), onRetry())}>
            <RefreshCw className="size-4" /> {t('Try again')}
          </Button>
        </div>
      ) : (
        <span className="sr-only">{t('Loading…')}</span>
      )}
    </div>
  );
}

function Turning({ brand, logo }: { brand: Branding; logo: string | null }) {
  const tilt = useRef<HTMLDivElement>(null);
  const [phase] = useState(() => (startedAt ? `${Math.round(startedAt - performance.now())}ms` : '0ms'));
  // Follows the mouse or finger a little.
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!tilt.current || reducedMotion()) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left) / box.width - 0.5;
    const y = (e.clientY - box.top) / box.height - 0.5;
    tilt.current.style.transform = `rotateX(${(-y * 30).toFixed(1)}deg) rotateY(${(x * 40).toFixed(1)}deg)`;
  };
  const rest = () => tilt.current && (tilt.current.style.transform = '');
  const own = logo ?? (isZeta(brand) ? null : (brand.logoUrl ?? ''));
  return (
    <div className="zl-stage" onPointerMove={move} onPointerLeave={rest} aria-hidden style={{ '--zl-phase': phase } as CSSProperties}>
      <div ref={tilt} className="zl-tilt">
        <div className="zl-float">{own === null ? <ZetaSolid /> : <OwnLogo url={own} name={brand.appName} />}</div>
      </div>
      <div className="zl-shadow mx-auto mt-5" />
    </div>
  );
}

const DEPTH = 9;
function ZetaSolid() {
  const at = (z: number, back = false): CSSProperties => ({ transform: back ? `rotateY(180deg) translateZ(${-z}px)` : `translateZ(${z}px)` });
  const face = (z: number, back: boolean) => (
    <svg viewBox="0 0 100 100" className="zl-face" style={at(z, back)}>
      {/* The back shows the same bubble seen from behind, with a Z that still reads. */}
      <path d={BUBBLE} fill={GREEN} transform={back ? 'matrix(-1 0 0 1 100 0)' : undefined} />
    </svg>
  );
  const z = (depth: number, back: boolean) => (
    <svg viewBox="0 0 100 100" className="zl-face" style={at(depth, back)}>
      <path className="zl-line" d={Z_LINE} pathLength={1} fill="none" stroke={NAVY} strokeWidth="11" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
  return (
    <div className="zl-spin">
      {Array.from({ length: DEPTH }, (_, i) => (
        <svg key={i} viewBox="0 0 100 100" style={at(i * 2 - DEPTH + 1)}>
          <path d={BUBBLE} fill="#128C4A" />
        </svg>
      ))}
      {face(DEPTH, false)}
      {face(-DEPTH, true)}
      {z(DEPTH + 6, false)}
      {z(-DEPTH - 6, true)}
    </div>
  );
}

/** A business or platform with its own look: its logo, or its first letter, on a tile that swings. */
function OwnLogo({ url, name }: { url: string; name: string }) {
  const [broken, setBroken] = useState(false);
  return (
    <div className="zl-spin zl-swing">
      {Array.from({ length: 5 }, (_, i) => (
        <span key={i} className="rounded-3xl bg-slate-300" style={{ transform: `translateZ(${i * 2 - 8}px)` }} />
      ))}
      <span className="grid place-items-center overflow-hidden rounded-3xl bg-white p-3" style={{ transform: 'translateZ(3px)' }}>
        {url && !broken ? <img src={url} alt="" className="max-h-full max-w-full object-contain" onError={() => setBroken(true)} /> : <span className="text-5xl font-bold text-[#080808]">{(name.trim()[0] ?? 'A').toUpperCase()}</span>}
      </span>
    </div>
  );
}
