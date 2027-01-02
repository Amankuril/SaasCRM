import { Printer, X } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button, LoadError, Spinner } from '../../../components/ui';
import { useScope } from '../../../layouts/institute/scope';
import { useWorkspace } from '../../../layouts/workspaceContext';
import { t as tr } from '../../../lib/i18n';
import { formatPhone } from '../../../lib/phone';
import { usePrivateImage } from '../privateImage';
import { useEdu } from '../shared';

/** A QR code as a sharp picture. */
export function QrCode({ text, className, label }: { text: string; className?: string; label: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let on = true;
    void QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }).then((svg) => on && setSrc(`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`));
    return () => {
      on = false;
    };
  }, [text]);
  return src ? <img src={src} alt={label} className={className} /> : <span className={className} />;
}

const Line = ({ label, children }: { label: string; children: ReactNode }) =>
  children ? (
    <div className="flex gap-2">
      <dt className="w-14 shrink-0 text-[#4a5c6a]">{label}</dt>
      <dd className="min-w-0 font-medium">{children}</dd>
    </div>
  ) : null;

export interface CardPerson {
  name: string;
  number: number;
  rollNo?: string;
  photoId: string | null;
  guardianName?: string;
  emergencyPhone: string | null;
  place: string;
  born?: string;
  /** What the attendance scan reads. */
  code: string | null;
}
/** An ID card in the size of a bank card, with the code for the attendance scan. */
export function StudentCard({ p }: { p: CardPerson }) {
  const { workspace } = useWorkspace();
  const { year } = useScope();
  const photo = usePrivateImage(p.photoId);
  const i = workspace.institute;
  return (
    <div className="zc-paper w-[86mm] break-inside-avoid overflow-hidden rounded-xl border border-[#9ba8ab] bg-white text-[11px] leading-4 text-[#06141b]">
      <div className="flex items-center gap-2 bg-[#11212d] px-3 py-2 text-white [print-color-adjust:exact]">
        {workspace.logoUrl && <img src={workspace.logoUrl} alt="" className="size-8 rounded bg-white object-contain" />}
        <div className="min-w-0">
          <p className="truncate text-sm font-bold">{workspace.name}</p>
          {i?.address && <p className="line-clamp-1 text-[9px] leading-3">{i.address}</p>}
        </div>
      </div>
      <div className="flex gap-2.5 p-3">
        {photo ? <img src={photo} alt="" className="h-[25mm] w-[20mm] shrink-0 rounded border border-[#9ba8ab] object-cover" /> : <div className="grid h-[25mm] w-[20mm] shrink-0 place-items-center rounded border border-dashed border-[#9ba8ab] text-[10px] text-[#4a5c6a]">{tr('Photo')}</div>}
        <dl className="min-w-0 flex-1 space-y-0.5 text-[10px] leading-3.5">
          <p className="mb-1 text-[13px] leading-4 font-bold break-words">{p.name}</p>
          <Line label={tr('ID no.')}>{p.number}</Line>
          <Line label={tr('Course')}>{p.place}</Line>
          <Line label={tr('Roll no.')}>{p.rollNo}</Line>
          <Line label={tr('Born')}>{p.born}</Line>
          <Line label={tr('Parent')}>{p.guardianName}</Line>
          <Line label={tr('Emergency')}>{p.emergencyPhone && formatPhone(p.emergencyPhone)}</Line>
        </dl>
        {p.code && <QrCode text={p.code} label={tr('Code for the attendance scan')} className="size-[21mm] shrink-0 self-center" />}
      </div>
      <div className="flex justify-between border-t border-[#ccd0cf] px-3 py-1.5 text-[10px]">
        <span>{year ? tr('Valid for {year}', { year: year.name }) : ''}</span>
        <span>{i?.phone}</span>
      </div>
    </div>
  );
}

/** The cards of a whole batch, two in a row, ready for the printer. */
export function BatchCards({ batchId, onClose }: { batchId: string; onClose: () => void }) {
  const q = useEdu<{ batch: { name: string }; cards: (Omit<CardPerson, 'place'> & { id: string })[] }>(`/checkin/cards?batchId=${batchId}`);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return createPortal(
    <div className="zc-sheet fixed inset-0 z-50 overflow-y-auto bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={tr('ID cards')}>
      <div className="no-print mx-auto mb-4 flex max-w-3xl items-center justify-between gap-3 rounded-xl bg-surface px-4 py-3 shadow-xl">
        <div>
          <h2 className="font-semibold text-ink">{tr('ID cards')}</h2>
          {q.data && <p className="text-xs text-slate-600">{tr('{n} cards. Print them, cut them out and laminate them.', { n: q.data.cards.length })}</p>}
        </div>
        <span className="flex shrink-0 gap-2">
          <Button onClick={() => window.print()} disabled={!q.data?.cards.length}>
            <Printer className="size-4" /> {tr('Print')}
          </Button>
          <Button variant="ghost" onClick={onClose} aria-label={tr('Close')}>
            <X className="size-4" />
          </Button>
        </span>
      </div>
      <div className="mx-auto w-fit max-w-full overflow-x-auto rounded-xl bg-white p-4 print:overflow-visible print:p-0">
        {q.isPending ? (
          <Spinner />
        ) : q.error ? (
          <LoadError error={q.error} what={tr('the cards')} onRetry={() => void q.refetch()} />
        ) : (
          <div className="grid w-fit gap-4 sm:grid-cols-2 print:grid-cols-2 print:gap-[4mm]">
            {q.data.cards.map((c) => (
              <StudentCard key={c.id} p={{ ...c, place: q.data.batch.name }} />
            ))}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
