import type { Types } from 'mongoose';
import { z } from 'zod';
import { conflict } from '../../lib/errors.js';
import { LEAD_FIELDS } from './leadCapture.js';
import { AI_MODELS, AiAgent, AiQuestion, AiVersion, type AiAgentDoc, type AiVersionDoc } from './ai.model.js';

/** The parts of the business form. Every filled part is offered to the AI as a source of its own. */
export const PROFILE_FIELDS = [
  { key: 'offerings', label: { education: 'Courses and batches', clinic: 'Doctors and services', general: 'Products and services' } },
  { key: 'timings', label: 'Timings' },
  { key: 'fees', label: { education: 'Fees', clinic: 'Fees and charges', general: 'Prices' } },
  { key: 'offers', label: 'Current offers' },
  { key: 'address', label: 'Address and directions' },
  { key: 'contact', label: 'Phone, email and website' },
  { key: 'policies', label: 'Policies (refunds, cancellations, documents)' },
] as const;
type ProfileKey = (typeof PROFILE_FIELDS)[number]['key'];
export const profileLabel = (key: string, panel: 'general' | 'education' | 'clinic' = 'general'): string => {
  const label = PROFILE_FIELDS.find((f) => f.key === key)?.label;
  return !label ? key : typeof label === 'string' ? label : label[panel];
};
const profileSchema = z.object(Object.fromEntries(PROFILE_FIELDS.map((f) => [f.key, z.string().trim().max(3000).default('')])) as Record<ProfileKey, z.ZodDefault<z.ZodString>>);

/** Everything a version holds. The on/off mode and the API key are not part of it: they change at once. */
export const configSchema = z.object({
  name: z.string().trim().min(1, 'Give the assistant a name.').max(60),
  tone: z.enum(['friendly', 'professional', 'concise']),
  language: z.string().trim().min(2).max(40),
  businessContext: z.string().trim().max(2000),
  instructions: z.string().trim().max(4000),
  fallbackMessage: z.string().trim().min(1, 'Write a message.').max(500),
  handoffMessage: z.string().trim().min(1, 'Write a message.').max(500),
  escalationKeywords: z.array(z.string().trim().min(1).max(40)).max(30),
  maxRepliesPerConversation: z.number().int().min(1).max(50),
  model: z.enum(AI_MODELS),
  strict: z.boolean(),
  shareRecords: z.boolean(),
  neverSay: z.array(z.string().trim().min(2).max(100)).max(30),
  handoffRules: z.string().trim().max(2000),
  profile: profileSchema,
  // Versions from before this existed have none.
  leadFields: z.array(z.enum(LEAD_FIELDS)).max(LEAD_FIELDS.length).default([]),
});
export type AiConfig = z.infer<typeof configSchema>;
export const CONFIG_KEYS = Object.keys(configSchema.shape) as (keyof AiConfig)[];

/** Rules of the platform. They come after the owner's own text and no setting removes them. */
export const PLATFORM_RULES = [
  'Never give a diagnosis, medicine advice, dosage or a reading of a medical report. Hand off to the team instead.',
  'In an emergency, tell the person to contact emergency services at once and hand off.',
  'Never invent prices, timings, availability or policies. If the knowledge does not have the answer, hand off.',
  'Never promise results, marks, a cure, a job, a discount or a refund.',
  'State dues, appointments or other personal details only when they come from the record of the number this chat is on. Never talk about another person\'s record.',
  'Never ask for passwords, one-time codes, card numbers or UPI PINs.',
  'Only answer questions about this business. You are not a general chatbot.',
  'If someone asks whether they are talking to a person, say that you are an AI assistant.',
] as const;

export const configOf = (agent: AiAgentDoc): AiConfig => {
  const o = agent.toObject() as unknown as Record<string, unknown>;
  return { ...(Object.fromEntries(CONFIG_KEYS.map((k) => [k, o[k]])) as unknown as AiConfig), profile: profileSchema.parse(o.profile ?? {}) };
};

const isDuplicate = (err: unknown) => (err as { code?: number }).code === 11000;

async function addVersion(workspaceId: Types.ObjectId, config: AiConfig, meta: { kind: AiVersionDoc['kind']; by: string | null; note?: string; restoredFrom?: number }): Promise<AiVersionDoc> {
  for (let i = 0; i < 20; i++) {
    const last = await AiVersion.findOne({ workspaceId }).sort({ number: -1 }).select('number').lean();
    try {
      return await AiVersion.create({ workspaceId, number: (last?.number ?? 0) + 1, config, kind: meta.kind, by: meta.by, note: meta.note ?? '', restoredFrom: meta.restoredFrom ?? null });
    } catch (err) {
      if (!isDuplicate(err)) throw err;
    }
  }
  throw conflict('AI_BUSY', 'Someone else is publishing right now. Try again.');
}

/** What was live before versions existed becomes version 1, unchanged. Safe to call any time. */
export async function ensureFirstVersion(workspaceId: Types.ObjectId): Promise<void> {
  const agent = await AiAgent.findOne({ workspaceId });
  if (!agent || agent.publishedVersion || (await AiVersion.exists({ workspaceId }))) return;
  await AiVersion.create({ workspaceId, number: 1, config: configOf(agent), kind: 'initial', note: 'Your settings before versions' }).catch((err) => {
    if (!isDuplicate(err)) throw err;
  });
  await AiAgent.updateOne({ workspaceId, publishedVersion: null }, { $set: { publishedVersion: 1 } });
}

/** A change made directly through the settings API is live at once; it is written down as a version too. */
export async function recordSettingsChange(agent: AiAgentDoc, by: string): Promise<void> {
  const v = await addVersion(agent.workspaceId, configOf(agent), { kind: 'settings', by });
  await AiAgent.updateOne({ _id: agent._id, workspaceId: agent.workspaceId, $or: [{ publishedVersion: null }, { publishedVersion: { $lt: v.number } }] }, { $set: { publishedVersion: v.number } });
}

/** Makes a configuration live. With two people publishing at once, the later version wins. */
export async function publishConfig(workspaceId: Types.ObjectId, config: AiConfig, meta: { kind: 'publish' | 'restore'; by: string; note?: string; restoredFrom?: number }): Promise<AiVersionDoc> {
  await ensureFirstVersion(workspaceId);
  const v = await addVersion(workspaceId, config, meta);
  await AiAgent.updateOne({ workspaceId }, { $setOnInsert: { workspaceId } }, { upsert: true, setDefaultsOnInsert: true }).catch((err) => {
    if (!isDuplicate(err)) throw err;
  });
  await AiAgent.updateOne({ workspaceId, $or: [{ publishedVersion: null }, { publishedVersion: { $lt: v.number } }] }, { $set: { ...config, publishedVersion: v.number, draft: null } });
  return v;
}

/** The draft, or a copy of what is live to start one from. Studio versions always answer from knowledge only. */
export function draftOf(agent: AiAgentDoc): AiConfig {
  const live = configOf(agent);
  const draft = { ...live, ...((agent.draft ?? {}) as Partial<AiConfig>) };
  return { ...draft, strict: true, profile: profileSchema.parse(draft.profile ?? {}) };
}

/** An agent document that behaves like the draft. Never saved. */
export function draftAgent(agent: AiAgentDoc): AiAgentDoc {
  const copy = new AiAgent({ ...agent.toObject(), ...draftOf(agent) });
  copy.apiKeyEncrypted = agent.apiKeyEncrypted;
  return copy;
}

const questionKey = (q: string) => q.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim().slice(0, 300);

/** Lists a question for the owner. A question that was answered and still fails comes back. */
export async function recordUnanswered(workspaceId: Types.ObjectId, input: { question: string; reason: string; conversationId: Types.ObjectId | null }): Promise<void> {
  const key = questionKey(input.question);
  if (key.length < 3) return;
  const set = { reason: input.reason.slice(0, 500), lastAskedAt: new Date(), conversationId: input.conversationId };
  const write = () => AiQuestion.updateOne({ workspaceId, key }, { $set: set, $inc: { count: 1 }, $setOnInsert: { workspaceId, question: input.question.slice(0, 500) } }, { upsert: true });
  await write().catch((err) => (isDuplicate(err) ? write() : Promise.reject(err as Error)));
  await AiQuestion.updateOne({ workspaceId, key, status: 'answered' }, { $set: { status: 'open' } });
}
