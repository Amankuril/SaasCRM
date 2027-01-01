import { beforeEach, describe, expect, it } from 'vitest';
import { writeXlsx, type Cell } from '../src/lib/sheet.js';
import { Plan } from '../src/modules/billing/billing.model.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { Enquiry } from '../src/modules/education/education.model.js';
import { EduImport, EduImportRow } from '../src/modules/education/import/import.model.js';
import { api, signup, type TestUser } from './helpers.js';

/** The largest file the app takes. In a file of its own, so the other upload tests do not wait for it. */
let owner: TestUser;
let ws: string;
const auth = () => ({ Authorization: `Bearer ${owner.token}` });
const edu = (p: string) => `/api/workspaces/${ws}/education${p}`;
async function prepare(kind: string, rows: Cell[][]) {
  const job = (await api().post(edu(`/imports?kind=${kind}`)).set(auth()).set('Content-Type', 'application/octet-stream').set('x-file-name', 'list.xlsx').send(writeXlsx([{ name: 'List', rows }])).expect(201)).body.import;
  return (await api().post(edu(`/imports/${job.id}/check`)).set(auth()).send({ mapping: job.mapping }).expect(200)).body.import;
}
async function run(id: string) {
  await api().post(edu(`/imports/${id}/start`)).set(auth()).send({}).expect(202);
  return (await api().get(edu(`/imports/${id}`)).set(auth()).expect(200)).body.import;
}

beforeEach(async () => {
  owner = await signup();
  ws = (await api().post('/api/workspaces').set(auth()).send({ name: 'Zenith', timezone: 'Asia/Kolkata', country: 'IN', currency: 'INR', panel: 'education' }).expect(201)).body.workspace.id as string;
});

describe('a large upload', () => {
  it('saves 5,000 rows and continues after a stop without doubles', async () => {
    const list = [['Name', 'Phone'], ...Array.from({ length: 5000 }, (_, i) => [`Lead ${i}`, `97${String(10_000_000 + i)}`])];
    // More contacts than the plan allows: nothing at all is saved, and the reason is shown.
    await Plan.updateOne({ code: 'trial' }, { 'limits.contacts': 1000 });
    const job = await prepare('leads', list);
    expect(job.counts.ok).toBe(5000);
    const refused = await run(job.id);
    expect(refused).toMatchObject({ status: 'failed', report: { created: 0 } });
    expect(refused.error).toBeTruthy();
    expect(await Contact.countDocuments({ workspaceId: ws })).toBe(0);
    await Plan.updateOne({ code: 'trial' }, { 'limits.contacts': 6000 });
    expect((await run(job.id)).report.created).toBe(5000);
    // As if the server had stopped before it noted the last rows.
    await EduImportRow.updateMany({ workspaceId: ws, importId: job.id, n: { $gt: 4900 } }, { $set: { outcome: null, made: null } });
    await EduImport.updateOne({ _id: job.id, workspaceId: ws }, { $set: { status: 'failed' } });
    await run(job.id);
    expect(await Enquiry.countDocuments({ workspaceId: ws })).toBe(5000);
  }, 120_000);
});
