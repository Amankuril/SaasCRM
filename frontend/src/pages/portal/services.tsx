import { Download, Phone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge, Button } from '../../components/ui';
import { isInstalled, useInstall } from '../../lib/pwa';
import { formatPhone } from '../../lib/phone';
import type { Lang } from '../book/text';
import { timeLabel } from '../../modules/education/shared';
import { Box, Load, None, Part, Plain, moneyIn, useChild, usePortal } from './shared';
import { atText, dayText, roomText, say } from './text';

interface Services {
  currency: string;
  transport: { route: string; stop: string; pickup: string | null; drop: string | null; vehicle: string; driver: string; driverPhone: string | null; notices: { at: string; text: string }[] } | null;
  books: { title: string; author: string; dueOn: string; late: boolean; fine: number }[];
  hostel: { room: string; block: string; from: string } | null;
}

/** Bus, library books and hostel room of the child. */
export function ServicesPage() {
  const { lang } = usePortal();
  const q = useChild<Services>('/services');
  return (
    <Load q={q}>
      {(d) => {
        const money = moneyIn(d.currency);
        const { transport: t, hostel: h } = d;
        if (!t && !h && !d.books.length) return <None>{say(lang, 'noServices')}</None>;
        return (
          <>
            {t && (
              <Part title={say(lang, 'bus')}>
                <Box className="space-y-2">
                  <h3 className="font-semibold break-words text-ink">{t.route}</h3>
                  <p className="text-sm text-slate-700">{[t.stop, t.pickup && say(lang, 'pickup', { time: timeLabel(t.pickup) }), t.drop && say(lang, 'drop', { time: timeLabel(t.drop) })].filter(Boolean).join(' · ')}</p>
                  {(t.vehicle || t.driver) && <p className="text-sm text-slate-600">{[t.vehicle, t.driver].filter(Boolean).join(' · ')}</p>}
                  {t.driverPhone && (
                    <a href={`tel:${t.driverPhone}`} className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-brand-700 hover:underline">
                      <Phone className="size-4" aria-hidden /> {say(lang, 'callDriver', { phone: formatPhone(t.driverPhone) })}
                    </a>
                  )}
                </Box>
                {t.notices.map((n) => (
                  <Box key={n.at} className="space-y-1">
                    <Plain>{n.text}</Plain>
                    <p className="text-xs text-slate-600">{atText(n.at, lang)}</p>
                  </Box>
                ))}
              </Part>
            )}
            {d.books.length > 0 && (
              <Part title={say(lang, 'books')}>
                <Box>
                  <ul className="divide-y divide-slate-100 text-sm">
                    {d.books.map((b, i) => (
                      <li key={i} className="flex items-center justify-between gap-3 py-2.5">
                        <span className="min-w-0">
                          <span className="block font-medium break-words text-ink">{b.title}</span>
                          <span className="block text-xs text-slate-600">{[b.author, b.fine > 0 && say(lang, 'fineNow', { amount: money(b.fine) })].filter(Boolean).join(' · ')}</span>
                        </span>
                        <Badge tone={b.late ? 'red' : 'gray'}>{b.late ? say(lang, 'lateNow') : say(lang, 'giveBack', { date: dayText(b.dueOn, lang) })}</Badge>
                      </li>
                    ))}
                  </ul>
                </Box>
              </Part>
            )}
            {h && (
              <Part title={say(lang, 'hostel')}>
                <Box>
                  <p className="font-semibold text-ink">{[h.block, roomText(h.room, lang)].filter(Boolean).join(' · ')}</p>
                  <p className="text-sm text-slate-600">{say(lang, 'since', { date: dayText(h.from, lang, true) })}</p>
                </Box>
              </Part>
            )}
          </>
        );
      }}
    </Load>
  );
}

/** While the portal is open, the browser installs the portal and not the app of the staff. */
export function usePortalApp(workspaceId: string) {
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!link) return;
    const before = link.href;
    link.href = `/api/public/portal/${workspaceId}/manifest.webmanifest`;
    return () => {
      link.href = before;
    };
  }, [workspaceId]);
}

const HIDE = 'zc.portal.install';
/** A small offer on the home page, until it is installed or closed. */
export function InstallPortal({ lang }: { lang: Lang }) {
  const install = useInstall();
  const [hidden, setHidden] = useState(() => {
    try {
      return !!localStorage.getItem(HIDE);
    } catch {
      return false;
    }
  });
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent);
  if (hidden || isInstalled() || (!install && !apple)) return null;
  const close = () => {
    setHidden(true);
    try {
      localStorage.setItem(HIDE, '1');
    } catch {
      /* asked again next time */
    }
  };
  return (
    <Box className="flex flex-wrap items-center gap-3">
      <p className="min-w-0 flex-1 basis-48 text-sm text-slate-700">{say(lang, install ? 'installAsk' : 'installApple')}</p>
      {install && (
        <Button className="min-h-11" onClick={() => void install().then(close)}>
          <Download className="size-4" /> {say(lang, 'install')}
        </Button>
      )}
      <Button variant="ghost" className="min-h-11" onClick={close}>
        {say(lang, 'notNow')}
      </Button>
    </Box>
  );
}
