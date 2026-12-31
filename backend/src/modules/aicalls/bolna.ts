import { env } from '../../config/env.js';

/**
 * Bolna voice agents (https://www.bolna.ai/docs/api-reference, checked 30 Dec 2026).
 * Calls are placed one at a time with POST /call, not with /batches: a batch dials on its own
 * later, when consent, limits and the bill may have changed.
 */
const BASE = 'https://api.bolna.ai';

/** auth: the key is not accepted; rejected: no call was made; rate: try again later; unknown: it may have been made. */
export class VoiceError extends Error {
  constructor(message: string, public readonly kind: 'auth' | 'rejected' | 'rate' | 'unknown') {
    super(message);
    this.name = 'VoiceError';
  }
}

export interface VoiceAgent {
  id: string;
  name: string;
  prompt: string;
  /** First words of a call; null when Bolna does not report them. */
  welcome: string | null;
  /** First words per language, which win over `welcome`. */
  languageWelcomes: string[];
  maxSeconds: number | null;
}

export interface Execution {
  id: string;
  agentId: string | null;
  status: string;
  phone: string | null;
  seconds: number;
  cents: number;
  transcript: string;
  summary: string;
  recording: boolean;
  voicemail: boolean;
  error: string | null;
  /** Variables the call was started with. */
  ref: string | null;
}

export interface VoiceProvider {
  account(key: string): Promise<{ name: string; wallet: number | null; free: number }>;
  agent(key: string, agentId: string): Promise<VoiceAgent>;
  setUp(key: string, agentId: string, input: { welcome: string; prompt: string; webhookUrl: string; startHour: number; endHour: number }): Promise<void>;
  call(key: string, input: { agentId: string; to: string; from: string; variables: Record<string, string> }): Promise<string>;
  execution(key: string, id: string): Promise<Execution>;
  /** Only works while the call waits at Bolna. */
  stop(key: string, id: string): Promise<boolean>;
  recording(key: string, id: string, range?: string): Promise<Response>;
}

/** Nothing more will happen to the call. call-disconnected is not final: cost and transcript come a little later. */
export const FINAL = ['completed', 'no-answer', 'busy', 'failed', 'canceled', 'stopped', 'error', 'balance-low'];

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

async function request(key: string, method: string, path: string, body?: unknown): Promise<Json> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, { method, headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new VoiceError('Bolna did not answer. Try again in a minute.', 'unknown');
  }
  const json = obj(await res.json().catch(() => null));
  if (res.ok) return json;
  const said = text(json.message).slice(0, 200);
  if (res.status === 401) throw new VoiceError('Bolna did not accept the API key.', 'auth');
  if (res.status === 429) throw new VoiceError(said || 'Bolna is busy right now.', 'rate');
  if (res.status < 500) throw new VoiceError(said ? `Bolna said: ${said}` : `Bolna refused the request (${res.status}).`, 'rejected');
  throw new VoiceError('Bolna had a problem. Try again in a minute.', 'unknown');
}

export function readExecution(e: Json): Execution {
  const tel = obj(e.telephony_data);
  const ctx = obj(e.context_details);
  return {
    id: text(e.id),
    agentId: text(e.agent_id) || null,
    status: text(e.status),
    phone: text(e.user_number) || text(tel.to_number) || null,
    seconds: Math.round(num(e.conversation_duration) || num(tel.duration)),
    cents: num(e.total_cost),
    transcript: text(e.transcript),
    summary: text(e.summary),
    recording: !!text(tel.recording_url),
    voicemail: e.answered_by_voice_mail === true,
    error: text(e.error_message) || null,
    ref: text(ctx.zc_ref) || text(obj(ctx.recipient_data).zc_ref) || null,
  };
}

const bolna: VoiceProvider = {
  async account(key) {
    const me = await request(key, 'GET', '/user/me');
    const c = obj(me.concurrency);
    return { name: text(me.name), wallet: typeof me.wallet === 'number' ? me.wallet : null, free: 'max' in c ? Math.max(0, num(c.max) - num(c.current)) : 1 };
  },
  async agent(key, agentId) {
    const a = await request(key, 'GET', `/v2/agent/${encodeURIComponent(agentId)}`);
    const tasks = Array.isArray(a.tasks) ? (a.tasks as Json[]) : [];
    const talk = obj(tasks.find((t) => t.task_type === 'conversation') ?? tasks[0]);
    const welcomes: string[] = [];
    // A language of a multilingual agent can have its own first words, wherever Bolna nests them.
    JSON.stringify(a, (k, v: unknown) => {
      if (k === 'welcome_message' && typeof v === 'string' && v.trim()) welcomes.push(v);
      return v;
    });
    return { id: text(a.id), name: text(a.agent_name), prompt: text(obj(obj(a.agent_prompts).task_1).system_prompt), welcome: typeof a.agent_welcome_message === 'string' ? a.agent_welcome_message : null, languageWelcomes: welcomes, maxSeconds: num(obj(talk.task_config).call_terminate) || null };
  },
  async setUp(key, agentId, i) {
    await request(key, 'PATCH', `/v2/agent/${encodeURIComponent(agentId)}`, {
      agent_config: { agent_welcome_message: i.welcome, webhook_url: i.webhookUrl, calling_guardrails: { call_start_hour: i.startHour, call_end_hour: i.endHour }, call_summary_enabled: true },
      agent_prompts: { task_1: { system_prompt: i.prompt } },
    });
  },
  async call(key, i) {
    // Retries are ours: Bolna's own would not check consent and limits again.
    const r = await request(key, 'POST', '/call', { agent_id: i.agentId, recipient_phone_number: i.to, ...(i.from ? { from_phone_number: i.from } : {}), user_data: i.variables });
    const id = text(r.execution_id);
    if (!id) throw new VoiceError('Bolna gave no call number back.', 'unknown');
    return id;
  },
  execution: async (key, id) => readExecution(await request(key, 'GET', `/executions/${encodeURIComponent(id)}`)),
  async stop(key, id) {
    try {
      return text((await request(key, 'POST', `/call/${encodeURIComponent(id)}/stop`)).status) === 'stopped';
    } catch (err) {
      if (err instanceof VoiceError && err.kind === 'rejected') return false;
      throw err;
    }
  },
  // Needs the API key since 30 Nov 2026. It redirects to a short-lived file address; fetch drops the key there.
  recording: (key, id, range) => fetch(`${BASE}/recordings/call/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${key}`, ...(range ? { Range: range } : {}) }, signal: AbortSignal.timeout(60_000) }),
};

/** Pretends (development and demos): every call is answered and lasts 42 seconds. No real calls. */
export function sandboxVoice(): VoiceProvider {
  const agents = new Map<string, { welcome: string; prompt: string }>();
  const calls = new Map<string, { agentId: string; to: string; ref: string }>();
  let n = 0;
  return {
    account: async () => ({ name: 'Sandbox', wallet: 100, free: 10 }),
    agent: async (_k, id) => ({ id, name: 'Sandbox agent', prompt: agents.get(id)?.prompt ?? '', welcome: agents.get(id)?.welcome ?? '', languageWelcomes: [], maxSeconds: 180 }),
    setUp: async (_k, id, i) => void agents.set(id, { welcome: i.welcome, prompt: i.prompt }),
    call: async (_k, i) => {
      const id = `sandbox-${Date.now()}-${++n}`;
      calls.set(id, { agentId: i.agentId, to: i.to, ref: i.variables.zc_ref ?? '' });
      return id;
    },
    execution: async (_k, id) => ({ id, agentId: calls.get(id)?.agentId ?? null, status: 'completed', phone: calls.get(id)?.to ?? null, seconds: 42, cents: 6, transcript: 'assistant: Sandbox call.\nuser: Thank you.', summary: 'Sandbox call. Nobody was called.', recording: false, voicemail: false, error: null, ref: calls.get(id)?.ref ?? null }),
    stop: async () => false,
    recording: async () => new Response(null, { status: 404 }),
  };
}

let provider: VoiceProvider | undefined;
export const voice = (): VoiceProvider => (provider ??= env.AI_CALL_PROVIDER === 'sandbox' ? sandboxVoice() : bolna);
/** Test hook. */
export const setVoiceProvider = (next: VoiceProvider | undefined): void => void (provider = next);
