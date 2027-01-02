import { useQuery } from '@tanstack/react-query';
import { Printer, X } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../../components/ui';
import { useScope } from '../../layouts/institute/scope';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { formatPhone } from '../../lib/phone';
import { dayLabel, todayIn } from '../fees/shared';
import type { StudentDetail } from './studentTypes';

/** A private picture, loaded with this person's rights. */
export function usePrivateImage(fileId: string | null | undefined): string | null {
  const { workspace } = useWorkspace();
  const q = useQuery({ queryKey: ['private-image', workspace.id, fileId], queryFn: () => api.dataUrl(`/workspaces/${workspace.id}/private-files/${fileId}`), enabled: !!fileId, staleTime: Infinity });
  return q.data ?? null;
}

export type Paper = 'id' | 'bonafide' | 'report';
const TITLE: Record<Paper, string> = { id: 'ID card', bonafide: 'Bonafide certificate', report: 'Student report' };

/** ID card, certificate and report: shown as they will print, filled only with what is saved. */
export function StudentPaper({ kind, d, onClose }: { kind: Paper; d: StudentDetail; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const Body = { id: IdCard, bonafide: Bonafide, report: Report }[kind];
  return createPortal(
    <div className="zc-sheet fixed inset-0 z-50 overflow-y-auto bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={tr(TITLE[kind])}>
      <div className="no-print mx-auto mb-4 flex max-w-3xl items-center justify-between gap-3 rounded-xl bg-surface px-4 py-3 shadow-xl">
        <h2 className="font-semibold text-ink">{tr(TITLE[kind])}</h2>
        <span className="flex gap-2">
          <Button onClick={() => window.print()} autoFocus>
            <Printer className="size-4" /> {tr('Print or save as PDF')}
          </Button>
          <Button variant="ghost" onClick={onClose} aria-label={tr('Close')}>
            <X className="size-4" />
          </Button>
        </span>
      </div>
      <Body d={d} />
    </div>,
    document.body,
  );
}

const current = (d: StudentDetail) => d.enrolments.find((e) => e.status === 'active') ?? d.enrolments[0];

function Letterhead() {
  const { workspace } = useWorkspace();
  const i = workspace.institute;
  return (
    <header className="flex items-center gap-4 border-b-2 border-[#4f46e5] pb-4">
      {workspace.logoUrl && <img src={workspace.logoUrl} alt="" className="size-16 object-contain" />}
      <div className="min-w-0">
        <p className="text-2xl font-bold">{workspace.name}</p>
        {i?.address && <p className="text-sm">{i.address}</p>}
        <p className="text-sm">{[i?.phone, i?.email, i?.website].filter(Boolean).join(' · ')}</p>
      </div>
    </header>
  );
}
const Line = ({ label, children }: { label: string; children: ReactNode }) =>
  children ? (
    <div className="flex gap-2">
      <dt className="w-24 shrink-0 text-[#5b6180]">{label}</dt>
      <dd className="min-w-0 font-medium">{children}</dd>
    </div>
  ) : null;

function IdCard({ d }: { d: StudentDetail }) {
  const { workspace } = useWorkspace();
  const { year } = useScope();
  const photo = usePrivateImage(d.student.photoId);
  const s = d.student;
  const course = current(d);
  const i = workspace.institute;
  return (
    <div className="zc-paper mx-auto w-[86mm] overflow-hidden rounded-xl border border-[#cdd2e8] text-[11px] leading-4">
      <div className="flex items-center gap-2 bg-[#4f46e5] px-3 py-2 text-white [print-color-adjust:exact]">
        {workspace.logoUrl && <img src={workspace.logoUrl} alt="" className="size-8 rounded bg-white object-contain" />}
        <div className="min-w-0">
          <p className="truncate text-sm font-bold">{workspace.name}</p>
          {i?.address && <p className="line-clamp-1 text-[9px] leading-3">{i.address}</p>}
        </div>
      </div>
      <div className="flex gap-3 p-3">
        {photo ? <img src={photo} alt="" className="h-[28mm] w-[22mm] shrink-0 rounded border border-[#cdd2e8] object-cover" /> : <div className="grid h-[28mm] w-[22mm] shrink-0 place-items-center rounded border border-dashed border-[#a6acc9] text-[10px] text-[#5b6180]">{tr('Photo')}</div>}
        <dl className="min-w-0 flex-1 space-y-0.5 [&_dt]:w-16">
          <p className="mb-1 text-sm leading-4 font-bold">{s.name}</p>
          <Line label={tr('ID no.')}>{s.number}</Line>
          <Line label={tr('Course')}>{course && [course.course.name, course.batch?.name].filter(Boolean).join(', ')}</Line>
          <Line label={tr('Roll no.')}>{s.rollNo}</Line>
          <Line label={tr('Born')}>{s.birthDate && dayLabel(s.birthDate)}</Line>
          <Line label={tr('Parent')}>{s.guardianName}</Line>
          <Line label={tr('Emergency')}>{formatPhone(s.emergencyPhone ?? s.contact?.phone)}</Line>
        </dl>
      </div>
      <div className="flex justify-between border-t border-[#e2e5f3] px-3 py-1.5 text-[10px]">
        <span>{year ? tr('Valid for {year}', { year: year.name }) : ''}</span>
        <span>{i?.phone}</span>
      </div>
    </div>
  );
}

const A4 = ({ children }: { children: ReactNode }) => <div className="zc-paper mx-auto min-h-[250mm] max-w-[210mm] space-y-6 p-[14mm] text-sm leading-6 print:min-h-0 print:max-w-none print:p-0">{children}</div>;

function Bonafide({ d }: { d: StudentDetail }) {
  const { workspace } = useWorkspace();
  const { year } = useScope();
  const s = d.student;
  const course = current(d);
  const school = workspace.institute?.mode === 'school';
  const child = s.gender === 'female' ? 'daughter' : s.gender === 'male' ? 'son' : 'child';
  const studies = s.status === 'active' || s.status === 'suspended';
  const place = course && [course.course.name, course.batch?.name].filter(Boolean).join(', ');
  return (
    <A4>
      <Letterhead />
      <div className="flex justify-between">
        <span>No. BC/{s.number}</span>
        <span>Date: {dayLabel(todayIn(workspace.timezone))}</span>
      </div>
      <h1 className="pt-6 text-center text-xl font-bold tracking-wide underline underline-offset-4">BONAFIDE CERTIFICATE</h1>
      <p className="text-base leading-8">
        This is to certify that <b>{s.name}</b>
        {s.guardianName && (
          <>
            , {child} of <b>{s.guardianName}</b>,
          </>
        )}{' '}
        {studies ? 'is' : 'was'} a bonafide student of <b>{workspace.name}</b>
        {place && (
          <>
            , studying in {school ? 'class' : 'the course'} <b>{place}</b>
          </>
        )}
        {studies && year && <> in the {school ? 'academic year' : 'session'} {year.name}</>}. The admission number is <b>{s.number}</b> and the date of admission is <b>{dayLabel(s.joinedOn)}</b>.
        {s.birthDate && (
          <>
            {' '}
            As per our records, the date of birth is <b>{dayLabel(s.birthDate)}</b>.
          </>
        )}
      </p>
      <p className="text-base">This certificate is issued on request.</p>
      <div className="flex justify-between pt-24">
        <span>Seal</span>
        <span className="w-56 border-t border-[#14172f] pt-1 text-center">{school ? 'Principal' : 'Authorised signatory'}</span>
      </div>
    </A4>
  );
}

function Report({ d }: { d: StudentDetail }) {
  const { workspace } = useWorkspace();
  const s = d.student;
  const course = current(d);
  const taken = d.tests.filter((t) => t.marks !== null);
  const average = taken.length ? Math.round((taken.reduce((n, t) => n + t.marks! / t.maxMarks, 0) / taken.length) * 100) : null;
  const cell = 'border border-[#cdd2e8] px-2 py-1';
  return (
    <A4>
      <Letterhead />
      <div className="flex items-baseline justify-between">
        <h1 className="text-xl font-bold">{tr('Student report')}</h1>
        <span>{dayLabel(todayIn(workspace.timezone))}</span>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1">
        <Line label={tr('Name')}>{s.name}</Line>
        <Line label={tr('ID no.')}>{s.number}</Line>
        <Line label={tr('Course')}>{course?.course.name}</Line>
        <Line label={tr('Batch')}>{course?.batch?.name}</Line>
        <Line label={tr('Roll no.')}>{s.rollNo}</Line>
        <Line label={tr('Parent')}>{s.guardianName}</Line>
        <Line label={tr('Joined')}>{dayLabel(s.joinedOn)}</Line>
      </dl>
      <section>
        <h2 className="mb-1 text-base font-bold">{tr('Attendance')}</h2>
        <p>{d.attendance.pct === null ? tr('Not marked yet.') : tr('{value}% attended', { value: d.attendance.pct })}</p>
      </section>
      <section>
        <h2 className="mb-2 text-base font-bold">{tr('Test marks')}</h2>
        {d.tests.length ? (
          <table className="w-full border-collapse">
            <thead>
              <tr className="text-left">
                {['Test', 'Date', 'Marks', '%'].map((h) => (
                  <th key={h} className={cell}>
                    {tr(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {d.tests.map((t) => (
                <tr key={t.id}>
                  <td className={cell}>{t.name}</td>
                  <td className={cell}>{dayLabel(t.day)}</td>
                  <td className={cell}>{t.marks === null ? tr('Not taken') : `${t.marks} / ${t.maxMarks}`}</td>
                  <td className={cell}>{t.marks === null ? '' : Math.round((t.marks / t.maxMarks) * 100)}</td>
                </tr>
              ))}
            </tbody>
            {average !== null && (
              <tfoot>
                <tr className="font-bold">
                  <td className={cell} colSpan={3}>
                    {tr('Average of tests taken')}
                  </td>
                  <td className={cell}>{average}</td>
                </tr>
              </tfoot>
            )}
          </table>
        ) : (
          <p>{tr('No tests yet.')}</p>
        )}
      </section>
      <div className="flex justify-between pt-16">
        <span className="w-48 border-t border-[#14172f] pt-1 text-center">{tr('Parent')}</span>
        <span className="w-48 border-t border-[#14172f] pt-1 text-center">{tr('For the institute')}</span>
      </div>
    </A4>
  );
}
