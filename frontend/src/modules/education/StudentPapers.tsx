import { useMutation } from '@tanstack/react-query';
import { Printer, RefreshCw, X } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../../components/ui';
import { useScope } from '../../layouts/institute/scope';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { t as tr } from '../../lib/i18n';
import { dayLabel, todayIn } from '../fees/shared';
import { confirmThen } from '../../components/confirm';
import { useToast } from '../../components/feedback';
import { StudentCard } from './checkin/Cards';
import { useEdu, useEducation } from './shared';
import type { StudentDetail } from './studentTypes';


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
    <header className="flex items-center gap-4 border-b-2 border-[#253745] pb-4">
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
  const { base, marks, manage } = useEducation();
  const toast = useToast();
  const s = d.student;
  const course = current(d);
  const q = useEdu<{ code: string }>(`/checkin/cards/${s.id}`, marks);
  const renew = useMutation({ meta: { done: tr('The old card does not work any more. Print the new one.') }, mutationFn: () => api.post(`${base}/checkin/cards/${s.id}/renew`), onSuccess: () => void q.refetch(), onError: toast.error });
  return (
    <div className="space-y-4">
      <div className="mx-auto w-fit">
        <StudentCard p={{ name: s.name, number: s.number, rollNo: s.rollNo, photoId: s.photoId ?? null, guardianName: s.guardianName, emergencyPhone: s.emergencyPhone ?? s.contact?.phone ?? null, place: course ? [course.course.name, course.batch?.name].filter(Boolean).join(', ') : '', born: s.birthDate ? dayLabel(s.birthDate) : '', code: q.data?.code ?? null }} />
      </div>
      {marks && manage && (
        <p className="no-print text-center">
          <Button variant="secondary" loading={renew.isPending} onClick={() => confirmThen(tr('Make a new code for {name}? The old card stops working for the attendance scan.', { name: s.name }), () => renew.mutate())}>
            <RefreshCw className="size-4" /> {tr('Card lost: make a new code')}
          </Button>
        </p>
      )}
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
        <span className="w-56 border-t border-[#06141b] pt-1 text-center">{school ? 'Principal' : 'Authorised signatory'}</span>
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
        <span className="w-48 border-t border-[#06141b] pt-1 text-center">{tr('Parent')}</span>
        <span className="w-48 border-t border-[#06141b] pt-1 text-center">{tr('For the institute')}</span>
      </div>
    </A4>
  );
}
