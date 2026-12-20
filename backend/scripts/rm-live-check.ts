/**
 * Read-only check of a client's RMDialer Outbound API token.
 * Fetches one page of each resource, runs the rows through our normalizers and
 * reports fields that came back empty. Sends only GET requests; never writes.
 *
 *   RMD_TOKEN=rmd_xxx npx tsx scripts/rm-live-check.ts
 */
// The normalizers load the app config; this script never opens the database, so placeholders are enough.
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:1/unused';
process.env.JWT_ACCESS_SECRET ??= 'x'.repeat(48);
process.env.ENCRYPTION_KEY ??= Buffer.alloc(32).toString('base64');
const { normalizeCall, normalizeFollowup, normalizeLead, normalizeRecording, normalizeRemark } = await import('../src/modules/rmdialer/rm.normalize.js');

const BASE = 'https://app.rmdialer.com/api/datalake/outbound';
const token = process.env.RMD_TOKEN?.trim();
if (!token) {
  console.error('Set RMD_TOKEN first.');
  process.exit(1);
}

type Obj = Record<string, unknown>;

async function get(path: string): Promise<{ status: number; json: Obj | null }> {
  const res = await fetch(`${BASE}/${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
  const text = await res.text();
  let json: Obj | null = null;
  try {
    json = JSON.parse(text) as Obj;
  } catch {
    /* not JSON */
  }
  return { status: res.status, json };
}

const normalizers: Record<string, (r: Obj) => unknown> = {
  leads: normalizeLead,
  'call-logs': normalizeCall,
  followups: normalizeFollowup,
  remarks: normalizeRemark,
  recordings: normalizeRecording,
};

function emptyKeys(o: unknown): string[] {
  if (!o || typeof o !== 'object') return ['<row dropped>'];
  return Object.entries(o as Obj).filter(([, v]) => v === null || v === undefined).map(([k]) => k);
}

const since = new Date(Date.now() - 7 * 86400_000).toISOString();

for (const resource of [...Object.keys(normalizers), 'branches', 'employees', 'attendance', 'attendance-days', 'leaves', 'expenses']) {
  const { status, json } = await get(`${resource}?per_page=5`);
  const meta = (json?.meta ?? {}) as Obj;
  const rows = Array.isArray(json?.data) ? (json!.data as Obj[]) : [];
  console.log(`\n== ${resource}: HTTP ${status}, total=${meta.total ?? '?'}, tz=${meta.timezone ?? '?'}, next=${meta.next_page_url ? 'yes' : 'no'}`);
  if (status !== 200) {
    console.log('   message:', json?.message);
    continue;
  }
  if (rows[0]) console.log('   keys:', Object.keys(rows[0]).join(', '));
  const norm = normalizers[resource];
  if (norm) {
    let dropped = 0;
    const empties = new Map<string, number>();
    for (const r of rows) {
      const n = norm(r);
      if (!n) dropped++;
      for (const k of emptyKeys(n)) empties.set(k, (empties.get(k) ?? 0) + 1);
    }
    console.log(`   normalized ${rows.length - dropped}/${rows.length}; empty after normalize:`, Object.fromEntries(empties));
  }
}

// Incremental sync uses UTC ISO ("...Z"), not the +05:30 form the guide shows: make sure the API accepts it.
for (const resource of ['leads', 'call-logs']) {
  const { status, json } = await get(`${resource}?per_page=1&updated_since=${encodeURIComponent(since)}`);
  console.log(`\n== ${resource} updated_since=${since}: HTTP ${status}, total=${(json?.meta as Obj | undefined)?.total ?? '?'}, filters=${JSON.stringify(json?.filters)}`);
}
