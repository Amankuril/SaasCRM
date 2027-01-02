import { Queue, Worker, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';

/**
 * Durable background jobs. Every job name maps to a BullMQ queue; with
 * QUEUE_DRIVER=inline (tests) jobs run immediately in-process instead.
 *
 * Processors signal "try again later" by throwing; permanent failures should be
 * recorded by the processor itself and return normally.
 */
export interface JobPayloads {
  'whatsapp.send': { workspaceId: string; messageId: string };
  'webhook.process': { eventId: string };
  'campaign.dispatch': { workspaceId: string; campaignId: string };
  'flow.resume': { workspaceId: string; executionId: string; token: string };
  'integration.webhook': { workspaceId: string; deliveryId: string; token: string };
  'billing.sweep': Record<string, never>;
  'sheets.poll': Record<string, never>;
  'templates.sync': { workspaceId: string; source: string };
  'templates.reconcile': Record<string, never>;
  'reminders.tick': Record<string, never>;
  'pricing.rollup': Record<string, never>;
  'pricing.meta': Record<string, never>;
  'domain.events': { workspaceId: string; events: import('../modules/events/domainEvents.js').DomainEvent[] };
  'sequences.tick': Record<string, never>;
  'sequences.daily': Record<string, never>;
  'sequence.run': { workspaceId: string; enrollmentId: string; token?: string };
  'sequence.retry': { workspaceId: string; sequenceMessageId: string };
  'fbads.sync': { workspaceId: string };
  'fbads.autosync': Record<string, never>;
  'fbleads.process': { workspaceId: string; leadId: string };
  'appointments.remind': Record<string, never>;
  'calendar.pull': Record<string, never>;
  'rm.event': { workspaceId: string; eventId: string };
  'rm.sync': { workspaceId: string; mode: 'full' | 'delta' };
  'rm.push': { workspaceId: string; pushId: string };
  'rm.tick': Record<string, never>;
  'catalog.sync': { workspaceId: string };
  'notices.email': Record<string, never>;
  'googleads.leads': Record<string, never>;
  'catalog.tick': Record<string, never>;
  'collections.tick': Record<string, never>;
  'autopay.tick': Record<string, never>;
  'panel.automations': Record<string, never>;
  'quiz.tick': Record<string, never>;
  'ai.file': { workspaceId: string; sourceId: string };
  'edu.import': { workspaceId: string; importId: string; action: 'run' | 'undo'; by: string };
  'edu.import.resume': Record<string, never>;
  'edu.tell': { workspaceId: string; kind: 'event' | 'cancelled' | 'notice'; id: string };
  'exam.cards': { workspaceId: string; examId: string };
  'media.save': { workspaceId: string; messageId: string };
  'aicalls.tick': Record<string, never>;
  'privacy.recordings': Record<string, never>;
  'aicalls.result': { workspaceId: string; executionId: string };
  'leadsync.tick': Record<string, never>;
  'ads.guard': Record<string, never>;
  'ads.audiences': Record<string, never>;
  'social.event': { workspaceId: string; eventId: string };
  'social.tick': Record<string, never>;
}
export type JobName = keyof JobPayloads;

export interface JobContext {
  attempt: number;
  maxAttempts: number;
}

type Processor<K extends JobName> = (data: JobPayloads[K], ctx: JobContext) => Promise<void>;

const QUEUE_NAMES: Record<JobName, string> = {
  'whatsapp.send': 'whatsapp-send',
  'webhook.process': 'webhooks',
  'campaign.dispatch': 'campaigns',
  'flow.resume': 'flows',
  'integration.webhook': 'integration-webhooks',
  'billing.sweep': 'billing',
  'sheets.poll': 'sheets',
  'templates.sync': 'templates-sync',
  'templates.reconcile': 'templates-reconcile',
  'reminders.tick': 'reminders',
  'pricing.rollup': 'pricing-rollup',
  'pricing.meta': 'pricing-meta',
  'domain.events': 'domain-events',
  'sequences.tick': 'sequences-tick',
  'sequences.daily': 'sequences-daily',
  'sequence.run': 'sequence-run',
  'sequence.retry': 'sequence-retry',
  'fbads.sync': 'fbads-sync',
  'fbads.autosync': 'fbads-autosync',
  'fbleads.process': 'fbleads-process',
  'appointments.remind': 'appointments-remind',
  'calendar.pull': 'calendar-pull',
  'rm.event': 'rm-events',
  'rm.sync': 'rm-sync',
  'rm.push': 'rm-push',
  'rm.tick': 'rm-tick',
  'catalog.sync': 'catalog-sync',
  'notices.email': 'notices-email',
  'googleads.leads': 'googleads-leads',
  'catalog.tick': 'catalog-tick',
  'collections.tick': 'collections-tick',
  'autopay.tick': 'autopay-tick',
  'panel.automations': 'panel-automations',
  'quiz.tick': 'quiz-tick',
  'ai.file': 'ai-files',
  'edu.import': 'edu-imports',
  'edu.import.resume': 'edu-imports-resume',
  'edu.tell': 'edu-tell',
  'exam.cards': 'exam-cards',
  'media.save': 'media-save',
  'privacy.recordings': 'privacy-recordings',
  'aicalls.tick': 'ai-calls-tick',
  'aicalls.result': 'ai-calls-results',
  'leadsync.tick': 'leadsync-tick',
  'ads.guard': 'ads-guard',
  'ads.audiences': 'ads-audiences',
  'social.event': 'social-events',
  'social.tick': 'social-tick',
};

const CONCURRENCY: Record<JobName, number> = {
  'whatsapp.send': 10,
  'webhook.process': 20,
  'campaign.dispatch': 2,
  'flow.resume': 10,
  'integration.webhook': 20,
  'billing.sweep': 1,
  'sheets.poll': 1,
  'templates.sync': 4,
  'templates.reconcile': 1,
  'reminders.tick': 1,
  'pricing.rollup': 1,
  'pricing.meta': 1,
  'domain.events': 5,
  'sequences.tick': 1,
  'sequences.daily': 1,
  'sequence.run': 10,
  'sequence.retry': 2,
  'fbads.sync': 3,
  'fbads.autosync': 1,
  'fbleads.process': 5,
  'appointments.remind': 1,
  'calendar.pull': 1,
  'rm.event': 10,
  'rm.sync': 2,
  'rm.push': 5,
  'rm.tick': 1,
  'catalog.sync': 3,
  'notices.email': 1,
  'googleads.leads': 1,
  'catalog.tick': 1,
  'collections.tick': 1,
  'autopay.tick': 1,
  'panel.automations': 1,
  'quiz.tick': 1,
  'ai.file': 2,
  'edu.import': 2,
  'edu.import.resume': 1,
  'edu.tell': 2,
  'exam.cards': 2,
  'media.save': 2,
  'aicalls.tick': 1,
  'privacy.recordings': 1,
  'aicalls.result': 5,
  'leadsync.tick': 1,
  'ads.guard': 1,
  'ads.audiences': 1,
  'social.event': 5,
  'social.tick': 1,
};

const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 2_000 },
  removeOnComplete: 1_000,
  removeOnFail: 5_000,
};

const processors = new Map<JobName, Processor<JobName>>();
/** Jobs the scheduler runs on an interval (durable: BullMQ job schedulers live in Redis). */
const repeating = new Map<JobName, number>();
const queues = new Map<JobName, Queue>();
const workers: Worker[] = [];
let connection: Redis | undefined;

function redis(): Redis {
  // BullMQ requires maxRetriesPerRequest: null for blocking worker connections.
  connection ??= new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  return connection;
}

export function registerProcessor<K extends JobName>(name: K, processor: Processor<K>): void {
  processors.set(name, processor as Processor<JobName>);
}

export function registerRepeating(name: JobName, everyMs: number): void {
  repeating.set(name, everyMs);
}

export async function enqueue<K extends JobName>(
  name: K,
  data: JobPayloads[K],
  opts: { jobId?: string; delayMs?: number } = {},
): Promise<void> {
  if (env.QUEUE_DRIVER === 'inline') {
    // Delayed jobs (schedules, next batch) are not run inline; tests drive them explicitly.
    if (opts.delayMs && opts.delayMs > 0) return;
    const processor = processors.get(name);
    if (!processor) throw new Error(`No processor registered for ${name}`);
    try {
      await processor(data, { attempt: 1, maxAttempts: 1 });
    } catch (err) {
      logger.warn({ err, job: name }, 'Inline job failed');
    }
    return;
  }

  let queue = queues.get(name);
  if (!queue) {
    queue = new Queue(QUEUE_NAMES[name], { connection: redis(), defaultJobOptions: DEFAULT_JOB_OPTIONS });
    queues.set(name, queue);
  }
  await queue.add(name, data, { jobId: opts.jobId, delay: opts.delayMs });
}

export function startWorkers(): void {
  if (env.QUEUE_DRIVER === 'inline') return;
  for (const [name, processor] of processors) {
    const worker = new Worker(
      QUEUE_NAMES[name],
      (job) => processor(job.data, { attempt: job.attemptsMade + 1, maxAttempts: job.opts.attempts ?? 1 }),
      { connection: redis(), concurrency: CONCURRENCY[name] },
    );
    worker.on('failed', (job, err) => {
      logger.warn({ job: name, jobId: job?.id, attempt: job?.attemptsMade, err: err.message }, 'Job attempt failed');
    });
    workers.push(worker);
  }
  for (const [name, every] of repeating) {
    let queue = queues.get(name);
    if (!queue) {
      queue = new Queue(QUEUE_NAMES[name], { connection: redis(), defaultJobOptions: DEFAULT_JOB_OPTIONS });
      queues.set(name, queue);
    }
    void queue.upsertJobScheduler(`${name}-every`, { every }, { name, data: {} }).catch((err) => logger.error({ err, job: name }, 'Could not schedule repeating job'));
  }
  logger.info({ queues: [...processors.keys()] }, 'Queue workers started');
}

/** Job counts per queue for the ops dashboard (null with the inline driver). */
export async function queueStats(): Promise<Record<string, Record<string, number>> | null> {
  if (env.QUEUE_DRIVER === 'inline') return null;
  const out: Record<string, Record<string, number>> = {};
  for (const name of Object.keys(QUEUE_NAMES) as JobName[]) {
    let queue = queues.get(name);
    if (!queue) {
      queue = new Queue(QUEUE_NAMES[name], { connection: redis(), defaultJobOptions: DEFAULT_JOB_OPTIONS });
      queues.set(name, queue);
    }
    out[name] = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
  }
  return out;
}

export async function closeQueues(): Promise<void> {
  await Promise.all([...workers.map((w) => w.close()), ...[...queues.values()].map((q) => q.close())]);
  await connection?.quit();
}
