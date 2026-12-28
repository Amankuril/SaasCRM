import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAiProvider, type StructuredRequest, type StructuredResult } from '../src/modules/ai/provider.js';
import { Contact } from '../src/modules/contacts/contact.model.js';
import { AssistantChat, QUESTIONS_PER_HOUR, searchArticles } from '../src/modules/help/assistant.service.js';
import { FakeAi, aiError } from './fakeAi.js';
import { addMember, api, createWorkspace, signup } from './helpers.js';

class FakeAssistant extends FakeAi {
  asked: StructuredRequest<unknown>[] = [];
  reply: () => unknown = () => ({ answer: 'Open Templates.', unsure: false, article_ids: ['create-template', 'made-up'] });
  async structured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    this.asked.push(req as StructuredRequest<unknown>);
    return { data: req.parse(this.reply()), model: req.model, inputTokens: 10, outputTokens: 5 };
  }
}
let ai: FakeAssistant;
beforeEach(() => setAiProvider((ai = new FakeAssistant())));
afterEach(() => setAiProvider(undefined));

/** Common questions of a business owner, in English, Hinglish and Hindi. */
const QUESTIONS: [string, string][] = [
  ['How do I connect my WhatsApp number?', 'connect-whatsapp'],
  ['whatsapp number kaise jode', 'connect-whatsapp'],
  ['व्हाट्सएप नंबर कैसे जोड़ें?', 'connect-whatsapp'],
  ['Why does my number show ineligible?', 'number-ineligible'],
  ['How can I make a new template?', 'create-template'],
  ['template kaise banaye', 'create-template'],
  ['टेम्पलेट कैसे बनाएं', 'create-template'],
  ['my template was rejected', 'create-template'],
  ['How do I import contacts from excel?', 'add-contacts'],
  ['sabko ek saath message kaise bheje', 'first-campaign'],
  ['how to send a bulk broadcast', 'first-campaign'],
  ['campaign message fail kyu hua', 'campaign-failed'],
  ['Why can I only send a template after 24 hours?', 'window-24h'],
  ['customer ke message inbox me nahi aa rahe', 'no-incoming'],
  ['How can customers book an appointment on WhatsApp?', 'book-on-whatsapp'],
  ['online booking link share karna hai', 'booking-page'],
  ['google calendar connect', 'google-calendar'],
  ['auto reply on keyword', 'keyword-trigger'],
  ['how do I build a chatbot', 'flow-builder'],
  ['turn on the AI agent', 'ai-agent'],
  ['aaj kitna kharcha hua', 'daily-spend'],
  ['आज कितना खर्च हुआ', 'daily-spend'],
  ['difference between marketing and utility', 'message-categories'],
  ['change my whatsapp profile photo', 'whatsapp-profile'],
  ['how to assign a chat to a teammate', 'chat-assign'],
  ['dark mode kaise kare', 'dark-mode'],
  ['download analytics as pdf', 'analytics'],
  ['birthday message bhejna hai', 'date-reminders'],
  ['password bhul gaya', 'forgot-password'],
  ['how do I cancel my plan', 'plans'],
  ['move a lead to another stage in the pipeline', 'pipeline'],
  ['google sheet new row message', 'google-sheets'],
  ['where is my api key', 'developer-api'],
  ['add payment method for meta', 'meta-payment'],
];

async function setup() {
  const owner = await signup();
  const ws = await createWorkspace(owner);
  const as = { Authorization: `Bearer ${owner.token}` };
  const base = `/api/workspaces/${ws.id}/assistant`;
  return { owner, ws, as, base, ask: (question: string, auth = as) => api().post(base).set(auth).send({ question }) };
}

describe('help assistant', () => {
  it.each(QUESTIONS)('finds the right article for "%s"', (question, id) => {
    expect(searchArticles(question, 3).map((a) => a.id)).toContain(id);
  });

  it('answers from the articles with the platform key and cheap model, and logs the question', async () => {
    const { ws, base, as, ask } = await setup();
    const { body } = await ask('How do I create a template?').expect(201);
    expect(body.chat).toMatchObject({ outcome: 'answered', answer: 'Open Templates.', articles: [{ id: 'create-template', link: { to: 'templates/new' } }] });
    expect(ai.asked[0]).toMatchObject({ apiKey: null, model: 'claude-haiku-5-5' });
    expect(ai.asked[0]!.user).toContain('<article id="create-template">');
    expect(await AssistantChat.countDocuments({ workspaceId: ws.id, inputTokens: 10 })).toBe(1);
    expect((await api().get(base).set(as).expect(200)).body.chats).toHaveLength(1);
    // The next question carries the chat so far.
    await ask('and then?').expect(201);
    expect(ai.asked[1]!.user).toContain('User: How do I create a template?');
    expect(ai.asked[1]!.user).toContain('<article id="create-template">');
  });

  it('never sends customer data to the model and never shows the questions of someone else', async () => {
    const a = await setup();
    const b = await setup();
    await Contact.create({ workspaceId: a.ws.id, phoneE164: '+919811112222', name: 'Secret Customer' });
    await a.ask('Show me my customers').expect(201);
    await b.ask('Show me the customers of the other business').expect(201);
    expect(ai.asked.map((r) => r.system + r.user).join()).not.toMatch(/Secret Customer|9811112222/);
    expect(ai.asked[1]!.user).not.toContain('Show me my customers');
    expect((await api().get(b.base).set(b.as).expect(200)).body.chats.map((c: { question: string }) => c.question)).toEqual(['Show me the customers of the other business']);
    await api().get(a.base).set(b.as).expect(404);
    await a.ask('hello there', b.as).expect(404);
    // A teammate in the same workspace does not see them either.
    const mate = await signup();
    await addMember(a.owner, a.ws.id, mate, 'agent');
    expect((await api().get(a.base).set('Authorization', `Bearer ${mate.token}`).expect(200)).body.chats).toEqual([]);
  });

  it('says when it is unsure, and falls back to the articles when the AI is down', async () => {
    const { ask } = await setup();
    ai.reply = () => ({ answer: 'I am not sure.', unsure: true, article_ids: ['wallet'] });
    expect((await ask('What is the weather?').expect(201)).body.chat).toMatchObject({ outcome: 'unsure', articles: [] });
    ai.reply = aiError('not_configured');
    const { chat } = (await ask('How do I create a template?').expect(201)).body;
    expect(chat.outcome).toBe('search');
    expect(chat.articles.map((x: { id: string }) => x.id)).toContain('create-template');
  });

  it('limits questions per person and hour', async () => {
    const { ws, owner, ask } = await setup();
    await AssistantChat.insertMany(Array.from({ length: QUESTIONS_PER_HOUR - 1 }, () => ({ workspaceId: ws.id, userId: owner.id, question: 'x', outcome: 'answered' })));
    const codes = await Promise.all([ask('one more'), ask('two more')]).then((r) => r.map((x) => x.status));
    expect(codes).toContain(429);
    await ask('again').then((r) => expect([201, 429]).toContain(r.status));
    expect(await AssistantChat.countDocuments({ workspaceId: ws.id })).toBeLessThanOrEqual(QUESTIONS_PER_HOUR);
    await ask('x').expect(400);
  });
});
