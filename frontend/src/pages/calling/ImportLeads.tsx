import { useMutation } from '@tanstack/react-query';
import { Download, Upload } from 'lucide-react';
import { useState } from 'react';
import { Modal } from '../../components/crm';
import { Alert, Button, Field, Select, errorMessage, fieldError } from '../../components/ui';
import { useWorkspace } from '../../layouts/workspaceContext';
import { api } from '../../lib/api';
import { readSpreadsheet, type ParsedFile } from '../../lib/spreadsheet';
import { callingBase, useRmSettings } from './shared';

const FIELDS = [
  { key: 'phone', label: 'Phone', match: /phone|mobile|number|contact|whatsapp/i },
  { key: 'name', label: 'Name', match: /name/i },
  { key: 'email', label: 'Email', match: /mail/i },
  { key: 'source', label: 'Source', match: /source|campaign/i },
  { key: 'status', label: 'Status', match: /status|stage/i },
  { key: 'note', label: 'Note', match: /note|remark|comment/i },
] as const;
type Mapping = Record<(typeof FIELDS)[number]['key'], string>;
interface Report { created: number; added: number; already: number; repeated: number; invalid: { row: number; phone: string }[] }

const SAMPLE = 'data:text/csv;charset=utf-8,' + encodeURIComponent('Name,Phone,Email,Source,Status,Note\nRavi Kumar,9876543210,ravi@example.com,Website,New,Asked for a price list\n');

/** CSV or Excel into the calling list. Nothing here reaches Audience. */
export function ImportLeads({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { workspace } = useWorkspace();
  const employees = useRmSettings().data?.employees ?? [];
  const [file, setFile] = useState<ParsedFile | null>(null);
  const [map, setMap] = useState<Mapping>({ phone: '', name: '', email: '', source: '', status: '', note: '' });
  const [assign, setAssign] = useState('');
  const read = useMutation({
    mutationFn: (f: File) => readSpreadsheet(f, 5000),
    onSuccess: (p) => {
      setFile(p);
      const used = new Set<string>();
      setMap(Object.fromEntries(FIELDS.map((f) => {
        const col = p.columns.find((c) => f.match.test(c) && !used.has(c)) ?? '';
        if (col) used.add(col);
        return [f.key, col];
      })) as Mapping);
    },
  });
  const run = useMutation({
    mutationFn: () =>
      api.post<Report>(`${callingBase(workspace.id)}/leads/import`, {
        rows: file!.rows.map((r) => Object.fromEntries(FIELDS.filter((f) => map[f.key]).map((f) => [f.key, (r[map[f.key]] ?? '').slice(0, f.key === 'note' ? 2000 : f.key === 'phone' ? 40 : f.key === 'email' ? 254 : f.key === 'name' ? 200 : 60)]))),
        assign: assign === '' ? null : assign === 'round_robin' ? 'round_robin' : { to: assign },
      }),
    onSuccess: onDone,
  });
  const r = run.data;
  return (
    <Modal title="Import leads" onClose={onClose}>
      {r ? (
        <div className="space-y-4 text-sm">
          <Alert tone="success">{r.created + r.added} lead(s) added to Calling.</Alert>
          <ul className="space-y-1 text-slate-600">
            {r.already > 0 && <li>{r.already} were already calling leads and stayed as they are.</li>}
            {r.repeated > 0 && <li>{r.repeated} repeated row(s) skipped.</li>}
            {r.invalid.length > 0 && <li>{r.invalid.length} row(s) without a valid number: {r.invalid.slice(0, 5).map((i) => `row ${i.row + 1} (${i.phone || 'empty'})`).join(', ')}{r.invalid.length > 5 && '…'}</li>}
          </ul>
          <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), run.mutate())}>
          <p className="text-sm text-slate-600">CSV or Excel, up to 5,000 rows, headings in the first row. Leads stay in Calling and are not added to Audience.</p>
          <div className="flex flex-wrap gap-2">
            <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 px-3.5 text-sm font-medium text-slate-700 focus-within:ring-3 focus-within:ring-brand-600/15 hover:bg-slate-100">
              <Upload className="size-4" /> {file ? 'Choose another file' : 'Choose file'}
              <input type="file" accept=".csv,.xlsx" className="sr-only" onChange={(e) => e.target.files?.[0] && read.mutate(e.target.files[0])} />
            </label>
            <a href={SAMPLE} download="calling-leads-sample.csv" className="inline-flex min-h-9 items-center gap-2 px-2 text-sm text-brand-700 hover:underline"><Download className="size-4" /> Sample file</a>
          </div>
          {read.error && <Alert>{errorMessage(read.error)}</Alert>}
          {file && (
            <>
              <p className="text-sm text-slate-600">{file.rows.length} row(s). Match the columns:</p>
              <div className="grid grid-cols-2 gap-3">
                {FIELDS.map((f) => (
                  <Field key={f.key} label={f.label} htmlFor={`imp-${f.key}`}>
                    <Select id={`imp-${f.key}`} required={f.key === 'phone'} value={map[f.key]} onChange={(e) => setMap({ ...map, [f.key]: e.target.value })}>
                      <option value="">{f.key === 'phone' ? 'Choose a column' : 'Not in the file'}</option>
                      {file.columns.map((c) => <option key={c}>{c}</option>)}
                    </Select>
                  </Field>
                ))}
              </div>
              <Field label="Assign to" htmlFor="imp-assign" error={fieldError(run.error, 'assign')}>
                <Select id="imp-assign" value={assign} onChange={(e) => setAssign(e.target.value)}>
                  <option value="">Nobody yet</option>
                  {employees.length > 1 && <option value="round_robin">Share equally between all callers</option>}
                  {employees.map((e) => <option key={e.rmUserId} value={e.rmUserId}>{e.name}</option>)}
                </Select>
              </Field>
            </>
          )}
          {run.error && !fieldError(run.error, 'assign') && <Alert>{errorMessage(run.error)}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!file || !map.phone} loading={run.isPending}>Import</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
