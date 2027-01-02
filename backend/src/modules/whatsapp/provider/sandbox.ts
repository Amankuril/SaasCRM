import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { parsePricing } from './metaWebhook.js';
import {
  type BusinessProfile,
  type BusinessProfileUpdate,
  type PricingPoint,
  ProviderError,
  type NormalizedEvent,
  type OutboundMessage,
  type ProviderCredentials,
  type LibraryFilters,
  type LibraryTemplate,
  type LibraryTemplateDraft,
  type ProviderTemplate,
  type TemplateComponent,
  type TemplateDraft,
  type WhatsAppProvider,
} from './types.js';

/**
 * Development-only fake WhatsApp so the product can be built and demoed before
 * Meta Tech Provider approval. Accepts any credentials (except the token
 * "invalid"), and simulates delivery receipts and template approval by emitting
 * the same normalized events a real webhook would produce.
 *
 * Demo hooks: sending to a number ending in 0000 fails as "undeliverable".
 */
export const sandboxEvents = new EventEmitter<{ events: [NormalizedEvent[]] }>();

const templatesByWaba = new Map<string, ProviderTemplate[]>();
const flows = new Map<string, { screens: { layout: { children: Record<string, unknown>[] } }[] }>();

/** Plausible answers for a sandbox form submission. */
function sampleAnswers(flowJson: (typeof flows extends Map<string, infer V> ? V : never) | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of flowJson?.screens[0]?.layout.children ?? []) {
    const name = c.name as string | undefined;
    if (!name) continue;
    const options = (c['data-source'] as { id: string }[] | undefined) ?? [];
    switch (c.type) {
      case 'TextInput':
        out[name] = { email: 'test.customer@example.com', phone: '+919811112222', number: '2' }[c['input-type'] as string] ?? 'Test Customer';
        break;
      case 'TextArea':
        out[name] = 'Sandbox submission';
        break;
      case 'Dropdown':
      case 'RadioButtonsGroup':
        out[name] = options[0]?.id ?? '';
        break;
      case 'CheckboxGroup':
        out[name] = options.slice(0, 1).map((o) => o.id);
        break;
      case 'DatePicker':
        out[name] = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
        break;
      case 'OptIn':
        out[name] = true;
        break;
    }
  }
  return out;
}

const SANDBOX_LIBRARY: LibraryTemplate[] = [
  {
    id: 'lib-1',
    name: 'order_confirmation',
    language: 'en_US',
    category: 'UTILITY',
    topic: 'ORDER_MANAGEMENT',
    usecase: 'ORDER_CONFIRMATION',
    industry: ['E_COMMERCE'],
    header: 'Order confirmed',
    body: 'Hi {{1}}, thank you for your order! Your order number is {{2}}. We will let you know once it ships.',
    bodyParams: ['Priya', '#A1234'],
    buttons: [{ type: 'URL', text: 'View order', url: 'https://www.example.com/orders/{{1}}' }],
  },
  {
    id: 'lib-2',
    name: 'delivery_update',
    language: 'en_US',
    category: 'UTILITY',
    topic: 'ORDER_MANAGEMENT',
    usecase: 'DELIVERY_UPDATE',
    industry: ['E_COMMERCE'],
    header: null,
    body: 'Good news {{1}}! Your order {{2}} is out for delivery and should arrive {{3}}.',
    bodyParams: ['Priya', '#A1234', 'today by 6 PM'],
    buttons: [],
  },
  {
    id: 'lib-3',
    name: 'payment_due_reminder',
    language: 'en_US',
    category: 'UTILITY',
    topic: 'PAYMENTS',
    usecase: 'PAYMENT_DUE_REMINDER',
    industry: ['FINANCIAL_SERVICES'],
    header: 'Payment reminder',
    body: 'Hi {{1}}, this is a reminder that your payment of {{2}} is due on {{3}}.',
    bodyParams: ['Priya', '₹2,500', '30 Oct'],
    buttons: [{ type: 'PHONE_NUMBER', text: 'Call us' }],
  },
  {
    id: 'lib-4',
    name: 'feedback_survey',
    language: 'en_US',
    category: 'UTILITY',
    topic: 'CUSTOMER_FEEDBACK',
    usecase: 'FEEDBACK_SURVEY',
    industry: ['E_COMMERCE', 'FINANCIAL_SERVICES'],
    header: null,
    body: 'Hi {{1}}, thanks for choosing {{2}}. We would love to hear about your experience.',
    bodyParams: ['Priya', 'Sharma Store'],
    buttons: [],
  },
];

function emitLater(delayMs: number, events: NormalizedEvent[]) {
  setTimeout(() => sandboxEvents.emit('events', events), delayMs).unref();
}

export class SandboxProvider implements WhatsAppProvider {
  readonly name = 'sandbox';

  async getAccountHealth(creds: ProviderCredentials) {
    return {
      ...(await this.getPhoneNumber(creds)),
      wabaName: 'Sandbox Business',
      businessVerification: 'verified',
      accountReview: 'APPROVED',
      nameStatus: 'APPROVED',
      phoneStatus: 'CONNECTED',
      canSendMessage: 'AVAILABLE',
      messagesWebhookMissing: false,
      issues: [],
      profilePictureUrl: null,
    };
  }

  /** Kept in memory per number, so the editor behaves like the real one. */
  private profiles = new Map<string, BusinessProfile>();

  async getBusinessProfile(creds: ProviderCredentials): Promise<BusinessProfile> {
    return this.profiles.get(creds.phoneNumberId) ?? { about: 'Available', description: '', address: '', email: '', websites: [], photoUrl: null };
  }

  async updateBusinessProfile(creds: ProviderCredentials, { photoHandle: _photo, ...fields }: BusinessProfileUpdate): Promise<void> {
    this.profiles.set(creds.phoneNumberId, { ...(await this.getBusinessProfile(creds)), ...fields });
  }

  async getPhoneNumber(creds: ProviderCredentials) {
    if (creds.accessToken === 'invalid') throw new ProviderError('Invalid OAuth access token.', 'auth', '190', 401);
    const digits = creds.phoneNumberId.replace(/\D/g, '').padStart(10, '0').slice(-10);
    return {
      displayPhoneNumber: `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`,
      verifiedName: 'Sandbox Business',
      qualityRating: 'GREEN',
      messagingLimitTier: 'TIER_1K',
    };
  }

  async subscribeApp() {}

  async getWebhookSetup() {
    return { accountSubscribed: true, fields: ['messages', 'message_template_status_update'], callbackUrl: null };
  }

  async sendMessage(creds: ProviderCredentials, message: OutboundMessage) {
    const providerMessageId = `wamid.sandbox.${randomBytes(12).toString('hex')}`;
    const at = (offsetMs: number) => new Date(Date.now() + offsetMs);
    // Like Meta: templates are billed by their category, free-form replies fall in the free service window.
    const category = message.type === 'template' ? (this.templates(creds.wabaId).find((t) => t.name === message.template.name)?.category ?? 'marketing').toLowerCase() : 'service';
    const raw = { billable: category !== 'service', pricing_model: 'PMP', type: category === 'service' ? 'free_customer_service' : 'regular', category };
    const status = (s: 'sent' | 'delivered' | 'read' | 'failed', offsetMs: number, error: { code: string; title: string; message: string } | null = null) =>
      ({ kind: 'status', phoneNumberId: creds.phoneNumberId, providerMessageId, status: s, timestamp: at(offsetMs), error, pricing: s === 'sent' ? parsePricing(raw) : null }) as const;

    if (message.type === 'flow') {
      // Simulate the customer filling in the form a few seconds later.
      const response = JSON.stringify({ ...sampleAnswers(flows.get(message.flowId)), flow_token: message.flowToken });
      emitLater(3_000, [
        {
          kind: 'message',
          phoneNumberId: creds.phoneNumberId,
          providerMessageId: `wamid.sandbox.form.${randomBytes(8).toString('hex')}`,
          from: message.to.replace(/^\+/, ''),
          profileName: null,
          timestamp: new Date(),
          type: 'interactive',
          content: { interactiveType: 'nfm_reply', title: 'Sent', response },
        },
      ]);
    }
    if (message.to.endsWith('0000')) {
      emitLater(1_000, [status('failed', 1_000, { code: '131026', title: 'Message undeliverable', message: 'Sandbox: recipient cannot receive messages.' })]);
    } else {
      emitLater(1_000, [status('sent', 1_000)]);
      emitLater(2_000, [status('delivered', 2_000)]);
      emitLater(4_000, [status('read', 4_000)]);
    }
    return { providerMessageId };
  }

  async listTemplates(creds: ProviderCredentials) {
    return [...this.templates(creds.wabaId)];
  }

  async createTemplate(creds: ProviderCredentials, draft: TemplateDraft) {
    const providerTemplateId = String(Date.now()) + randomBytes(2).toString('hex');
    this.templates(creds.wabaId).push({ ...draft, providerTemplateId, status: 'PENDING', rejectedReason: null });
    this.approveLater(creds.wabaId, providerTemplateId);
    return { providerTemplateId, status: 'PENDING', category: draft.category };
  }

  /** Simulated review: approved a few seconds later. */
  private approveLater(wabaId: string, providerTemplateId: string) {
    setTimeout(() => {
      const t = this.templates(wabaId).find((x) => x.providerTemplateId === providerTemplateId);
      if (t) t.status = 'APPROVED';
      sandboxEvents.emit('events', [{ kind: 'template_status', wabaId, providerTemplateId, name: t?.name ?? null, language: t?.language ?? null, status: 'APPROVED', reason: null }]);
    }, 3_000).unref();
  }

  async editTemplate(creds: ProviderCredentials, providerTemplateId: string, edit: { category?: string; components: TemplateComponent[] }) {
    const t = this.templates(creds.wabaId).find((x) => x.providerTemplateId === providerTemplateId);
    if (!t) throw new ProviderError('Template not found.', 'permanent', '100');
    Object.assign(t, { components: edit.components, status: 'PENDING', ...(edit.category ? { category: edit.category } : {}) });
    this.approveLater(creds.wabaId, providerTemplateId);
  }

  async deleteTemplate(creds: ProviderCredentials, template: { providerTemplateId: string }) {
    const list = this.templates(creds.wabaId);
    const i = list.findIndex((x) => x.providerTemplateId === template.providerTemplateId);
    if (i >= 0) list.splice(i, 1);
  }

  async uploadTemplateMedia(_creds: ProviderCredentials, file: { data: Buffer }) {
    return `sandbox-handle-${file.data.length}-${randomBytes(4).toString('hex')}`;
  }

  async uploadMedia() {
    return `${Date.now()}${randomBytes(3).readUIntBE(0, 3)}`;
  }

  /** A one-pixel picture stands in for every file. */
  async downloadMedia() {
    return { data: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), mimeType: 'image/png' };
  }

  async listLibraryTemplates(_creds: ProviderCredentials, filters: LibraryFilters) {
    const q = filters.search?.toLowerCase();
    return SANDBOX_LIBRARY.filter(
      (t) =>
        (!q || `${t.name} ${t.body}`.toLowerCase().includes(q)) &&
        (!filters.topic || t.topic === filters.topic) &&
        (!filters.usecase || t.usecase === filters.usecase) &&
        (!filters.industry || t.industry.includes(filters.industry)) &&
        (!filters.language || t.language === filters.language),
    );
  }

  async createFromLibrary(creds: ProviderCredentials, draft: LibraryTemplateDraft) {
    const lib = SANDBOX_LIBRARY.find((t) => t.name === draft.libraryTemplateName);
    if (!lib) throw new ProviderError('Library template not found.', 'permanent', '100');
    return this.createTemplate(creds, {
      name: draft.name,
      language: draft.language,
      category: 'UTILITY',
      components: [
        ...(lib.header ? [{ type: 'HEADER' as const, format: 'TEXT', text: lib.header }] : []),
        { type: 'BODY' as const, text: lib.body },
      ],
    });
  }

  async listFlows() {
    return [...flows.keys()].map((id) => ({ id, name: `Sandbox flow ${id.slice(-4)}`, status: 'PUBLISHED', categories: ['OTHER'] }));
  }

  async getFlowJson(_creds: ProviderCredentials, flowId: string) {
    return flows.get(flowId) ?? null;
  }

  async publishFlow(_creds: ProviderCredentials, flow: { name: string; flowJson: unknown }) {
    const providerFlowId = `sandbox-flow-${randomBytes(4).toString('hex')}`;
    flows.set(providerFlowId, flow.flowJson as typeof flows extends Map<string, infer V> ? V : never);
    return { providerFlowId, validationErrors: [] };
  }

  async exchangeSignupCode(code: string): Promise<string> {
    return `sandbox-token-${code}-${randomBytes(8).toString('hex')}`;
  }

  /** Made-up but stable charges, so the billing report can be tried without Meta. */
  async getPricingAnalytics(_creds: ProviderCredentials, { start, end }: { start: Date; end: Date }): Promise<PricingPoint[]> {
    const DAY = 86_400_000;
    const points: PricingPoint[] = [];
    for (let t = Math.floor(start.getTime() / DAY) * DAY; t < Math.min(end.getTime(), Date.now()); t += DAY) {
      const n = (Math.floor(t / DAY) * 7) % 11;
      const base = { start: new Date(t), end: new Date(t + DAY), phone: '915224292200' };
      points.push({ ...base, country: 'IN', type: 'regular', category: 'marketing', volume: 20 + n * 4, cost: (20 + n * 4) * 0.8631 });
      points.push({ ...base, country: 'IN', type: 'regular', category: 'utility', volume: 10 + n, cost: (10 + n) * 0.115 });
      if (n % 3 === 0) points.push({ ...base, country: 'AE', type: 'regular', category: 'marketing', volume: 3, cost: 3 * 3.9 });
      points.push({ ...base, country: 'IN', type: 'free_customer_service', category: 'service', volume: 15 + n, cost: 0 });
    }
    return points;
  }

  async getAccountCurrency() {
    return 'INR';
  }

  async listSharedAccounts(): Promise<string[]> {
    return ['102290129340398'];
  }

  async listAccountNumbers() {
    return [{ phoneNumberId: '106540352242922', displayPhoneNumber: '+91 52242 922', verifiedName: 'Sandbox Business' }];
  }

  async isOnBusinessApp() {
    return false;
  }

  async listOtherApps(): Promise<string[]> {
    return [];
  }

  async listCatalogs() {
    return [{ id: '100200300400500', name: 'Sandbox catalog' }];
  }

  async connectCatalog(): Promise<void> {}

  async syncProducts() {
    return { handles: [`sandbox-${randomBytes(4).toString('hex')}`], rejected: [] };
  }

  async checkProductBatch() {
    return { finished: true, errors: [] };
  }

  async registerPhone(): Promise<void> {}

  async markRead(): Promise<void> {}

  private templates(wabaId: string): ProviderTemplate[] {
    let list = templatesByWaba.get(wabaId);
    if (!list) {
      list = [
        {
          providerTemplateId: `${wabaId}-hello`,
          name: 'hello_world',
          language: 'en_US',
          category: 'UTILITY',
          status: 'APPROVED',
          rejectedReason: null,
          components: [
            { type: 'HEADER', format: 'TEXT', text: 'Hello World' },
            { type: 'BODY', text: 'Welcome and congratulations!! This message demonstrates your ability to send a WhatsApp message notification.' },
            { type: 'FOOTER', text: 'WhatsApp Business Platform sample message' },
          ],
        },
      ];
      templatesByWaba.set(wabaId, list);
    }
    return list;
  }
}
