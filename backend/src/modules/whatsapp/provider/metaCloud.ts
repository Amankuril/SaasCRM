import { env } from '../../../config/env.js';
import { logger } from '../../../lib/logger.js';
import {
  type PricingPoint,
  ProviderError,
  type OutboundMessage,
  type AccountHealth,
  type BusinessProfile,
  type BusinessProfileUpdate,
  type CatalogRequest,
  type PhoneNumberInfo,
  type ProviderCredentials,
  type ProviderErrorKind,
  type LibraryFilters,
  type LibraryTemplate,
  type LibraryTemplateDraft,
  type ProviderTemplate,
  type TemplateButtonParam,
  type TemplateComponent,
  type TemplateDraft,
  type TemplateMediaParam,
  type TemplateSendParams,
  type WhatsAppProvider,
} from './types.js';

const RATE_LIMIT_CODES = new Set(['4', '80007', '130429', '131048', '131056', '613']);
const TRANSIENT_CODES = new Set(['1', '2', '131000', '133004']);
const REQUEST_TIMEOUT_MS = 15_000;

interface GraphError {
  /** `message` is often just "Invalid parameter"; `error_user_msg` says what is wrong in plain words. */
  error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string; error_data?: { details?: string } };
}

/** Official WhatsApp Business Platform (Cloud API) via the Meta Graph API. */
export class MetaCloudProvider implements WhatsAppProvider {
  readonly name = 'meta_cloud';

  async getPhoneNumber(creds: ProviderCredentials): Promise<PhoneNumberInfo> {
    const data = await this.graph<{
      display_phone_number: string;
      verified_name: string;
      quality_rating?: string;
      messaging_limit_tier?: string;
    }>(creds, 'GET', `/${creds.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier`);
    return {
      displayPhoneNumber: data.display_phone_number,
      verifiedName: data.verified_name,
      qualityRating: data.quality_rating ?? null,
      messagingLimitTier: data.messaging_limit_tier ?? null,
    };
  }

  async getAccountHealth(creds: ProviderCredentials): Promise<AccountHealth> {
    interface Health {
      can_send_message?: string;
      entities?: { entity_type?: string; can_send_message?: string; errors?: { error_description?: string; possible_solution?: string }[]; additional_info?: string[] }[];
    }
    const phone = await this.graph<{
      display_phone_number: string;
      verified_name: string;
      quality_rating?: string;
      messaging_limit_tier?: string;
      name_status?: string;
      status?: string;
      health_status?: Health;
    }>(creds, 'GET', `/${creds.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier,name_status,status,health_status`);
    // The business account and profile are extras: a token without access to them still gets the number's health.
    const [waba, profile] = await Promise.all([
      this.graph<{ name?: string; business_verification_status?: string; account_review_status?: string }>(creds, 'GET', `/${creds.wabaId}?fields=name,business_verification_status,account_review_status`).catch(() => null),
      this.graph<{ data?: { profile_picture_url?: string }[] }>(creds, 'GET', `/${creds.phoneNumberId}/whatsapp_business_profile?fields=profile_picture_url`).catch(() => null),
    ]);
    const ENTITY: Record<string, string> = { PHONE_NUMBER: 'Phone number', WABA: 'WhatsApp Business Account', BUSINESS: 'Business', APP: 'App', MESSAGE_TEMPLATE: 'Template' };
    // Only reported as a note, on an app that is otherwise AVAILABLE.
    const messagesWebhookMissing = (phone.health_status?.entities ?? []).some((e) => e.entity_type === 'APP' && e.additional_info?.some((i) => /not subscribed to the messages? webhook/i.test(i)));
    const issues = (phone.health_status?.entities ?? []).flatMap((e) =>
      e.can_send_message === 'AVAILABLE'
        ? []
        : (e.errors?.length ? e.errors : [{ error_description: e.additional_info?.join(' ') || `Sending is ${String(e.can_send_message ?? 'limited').toLowerCase()}.` }]).map((err) => ({
            entity: ENTITY[e.entity_type ?? ''] ?? e.entity_type ?? 'Account',
            message: err.error_description ?? 'Restricted by Meta.',
            solution: ('possible_solution' in err ? err.possible_solution : null) ?? null,
          })),
    );
    return {
      displayPhoneNumber: phone.display_phone_number,
      verifiedName: phone.verified_name,
      qualityRating: phone.quality_rating ?? null,
      messagingLimitTier: phone.messaging_limit_tier ?? null,
      wabaName: waba?.name ?? null,
      businessVerification: waba?.business_verification_status ?? null,
      accountReview: waba?.account_review_status ?? null,
      nameStatus: phone.name_status ?? null,
      phoneStatus: phone.status ?? null,
      canSendMessage: phone.health_status?.can_send_message ?? null,
      messagesWebhookMissing,
      issues,
      profilePictureUrl: profile?.data?.[0]?.profile_picture_url ?? null,
    };
  }

  async subscribeApp(creds: ProviderCredentials): Promise<void> {
    await this.graph(creds, 'POST', `/${creds.wabaId}/subscribed_apps`);
  }

  async getPricingAnalytics(creds: ProviderCredentials, range: { start: Date; end: Date }): Promise<PricingPoint[]> {
    const unix = (d: Date) => Math.floor(d.getTime() / 1000);
    const field = `pricing_analytics.start(${unix(range.start)}).end(${unix(range.end)}).granularity(DAILY).dimensions(PRICING_CATEGORY,PRICING_TYPE,COUNTRY,PHONE)`;
    type Point = { start: number; end: number; phone_number?: string; phone?: string; country?: string; pricing_type?: string; pricing_category?: string; volume?: number; cost?: number };
    const res = await this.graph<{ pricing_analytics?: { data?: { data_points?: Point[] }[] } }>(creds, 'GET', `/${creds.wabaId}?fields=${field}`);
    return (res.pricing_analytics?.data ?? []).flatMap((d) =>
      (d.data_points ?? []).map((p) => ({
        start: new Date(p.start * 1000),
        end: new Date(p.end * 1000),
        phone: p.phone_number ?? p.phone ?? null,
        country: p.country ?? null,
        type: p.pricing_type?.toLowerCase() ?? null,
        category: p.pricing_category?.toLowerCase() ?? null,
        volume: p.volume ?? 0,
        cost: typeof p.cost === 'number' ? p.cost : null,
      })),
    );
  }

  async getAccountCurrency(creds: ProviderCredentials): Promise<string | null> {
    const res = await this.graph<{ currency?: string }>(creds, 'GET', `/${creds.wabaId}?fields=currency`);
    return res.currency ?? null;
  }

  async getWebhookSetup(creds: ProviderCredentials) {
    const account = await this.graph<{ data?: { whatsapp_business_api_data?: { id?: string } }[] }>(creds, 'GET', `/${creds.wabaId}/subscribed_apps`)
      .then((r) => {
        const ids = (r.data ?? []).map((a) => a.whatsapp_business_api_data?.id);
        return env.META_APP_ID ? ids.includes(env.META_APP_ID) : ids.length > 0;
      })
      .catch(() => null);
    let fields: string[] | null = null;
    let callbackUrl: string | null = null;
    if (env.META_APP_ID && env.META_APP_SECRET) {
      const app = { ...creds, accessToken: `${env.META_APP_ID}|${env.META_APP_SECRET}` };
      const subs = await this.graph<{ data?: { object: string; callback_url?: string; active?: boolean; fields?: { name: string }[] }[] }>(app, 'GET', `/${env.META_APP_ID}/subscriptions`).catch(() => null);
      if (subs) {
        const waba = (subs.data ?? []).find((s) => s.object === 'whatsapp_business_account');
        fields = waba?.active === false ? [] : (waba?.fields ?? []).map((f) => f.name);
        callbackUrl = waba?.callback_url ?? null;
      }
    }
    return { accountSubscribed: account, fields, callbackUrl };
  }

  async sendMessage(creds: ProviderCredentials, message: OutboundMessage): Promise<{ providerMessageId: string }> {
    const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to: message.to.replace(/^\+/, '') };
    const interactiveParts = (m: { body: string; header?: string; footer?: string }) => ({
      ...(m.header ? { header: { type: 'text', text: m.header } } : {}),
      body: { text: m.body },
      ...(m.footer ? { footer: { text: m.footer } } : {}),
    });
    const body =
      message.type === 'text'
        ? { ...base, type: 'text', text: { body: message.text, preview_url: false } }
        : message.type === 'buttons'
          ? {
              ...base,
              type: 'interactive',
              interactive: {
                type: 'button',
                ...interactiveParts(message),
                action: { buttons: message.buttons.map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title } })) },
              },
            }
          : message.type === 'flow'
            ? {
                ...base,
                type: 'interactive',
                interactive: {
                  type: 'flow',
                  ...interactiveParts(message),
                  action: {
                    name: 'flow',
                    parameters: {
                      flow_message_version: '3',
                      flow_token: message.flowToken,
                      flow_id: message.flowId,
                      flow_cta: message.ctaText,
                      flow_action: 'navigate',
                      flow_action_payload: { screen: message.screen },
                    },
                  },
                },
              }
          : message.type === 'media'
            ? {
                ...base,
                type: message.mediaType,
                [message.mediaType]: {
                  ...(message.id ? { id: message.id } : { link: message.link }),
                  ...(message.caption && message.mediaType !== 'audio' ? { caption: message.caption } : {}),
                  ...(message.filename && message.mediaType === 'document' ? { filename: message.filename } : {}),
                },
              }
          : message.type === 'location'
            ? { ...base, type: 'location', location: { latitude: message.latitude, longitude: message.longitude, name: message.name, address: message.address } }
          : message.type === 'address_request'
            ? {
                ...base,
                type: 'interactive',
                interactive: { type: 'address_message', body: { text: message.body }, action: { name: 'address_message', parameters: { country: message.country } } },
              }
          : message.type === 'list'
            ? {
                ...base,
                type: 'interactive',
                interactive: {
                  type: 'list',
                  ...interactiveParts(message),
                  action: { button: message.buttonText, sections: [{ title: message.buttonText, rows: message.rows.map((r) => ({ id: r.id, title: r.title, ...(r.description ? { description: r.description } : {}) })) }] },
                },
              }
          : message.type === 'contacts'
            ? {
                ...base,
                type: 'contacts',
                contacts: message.contacts.map((c) => ({
                  name: { formatted_name: c.name, first_name: c.name.split(/\s+/)[0] },
                  phones: [{ phone: c.phone, type: 'CELL', wa_id: c.phone.replace(/\D/g, '') }],
                  ...(c.organization ? { org: { company: c.organization } } : {}),
                })),
              }
          : message.type === 'catalog'
            ? {
                ...base,
                type: 'interactive',
                interactive: {
                  type: 'catalog_message',
                  body: { text: message.body },
                  ...(message.footer ? { footer: { text: message.footer } } : {}),
                  action: { name: 'catalog_message', ...(message.thumbnailProductId ? { parameters: { thumbnail_product_retailer_id: message.thumbnailProductId } } : {}) },
                },
              }
          : message.type === 'product'
            ? {
                ...base,
                type: 'interactive',
                interactive: {
                  type: 'product',
                  ...(message.body ? { body: { text: message.body } } : {}),
                  ...(message.footer ? { footer: { text: message.footer } } : {}),
                  action: { catalog_id: message.catalogId, product_retailer_id: message.productId },
                },
              }
          : message.type === 'products'
            ? {
                ...base,
                type: 'interactive',
                interactive: {
                  type: 'product_list',
                  header: { type: 'text', text: message.header },
                  body: { text: message.body },
                  ...(message.footer ? { footer: { text: message.footer } } : {}),
                  action: {
                    catalog_id: message.catalogId,
                    sections: message.sections.map((s) => ({ title: s.title, product_items: s.productIds.map((id) => ({ product_retailer_id: id })) })),
                  },
                },
              }
          : message.type === 'cta_url'
            ? {
                ...base,
                type: 'interactive',
                interactive: {
                  type: 'cta_url',
                  ...interactiveParts(message),
                  action: { name: 'cta_url', parameters: { display_text: message.buttonText, url: message.url } },
                },
              }
            : {
            ...base,
            type: 'template',
            template: {
              name: message.template.name,
              language: { code: message.template.language },
              components: templateComponents(message.template),
            },
          };

    const data = await this.graph<{ messages?: { id: string }[] }>(creds, 'POST', `/${creds.phoneNumberId}/messages`, body);
    const id = data.messages?.[0]?.id;
    if (!id) throw new ProviderError('Provider did not return a message id.', 'transient');
    return { providerMessageId: id };
  }

  async listTemplates(creds: ProviderCredentials): Promise<ProviderTemplate[]> {
    type Row = { id: string; name: string; language: string; category: string; status: string; components?: ProviderTemplate['components']; rejected_reason?: string };
    const templates: ProviderTemplate[] = [];
    let path: string | null = `/${creds.wabaId}/message_templates?fields=id,name,language,category,status,components,rejected_reason&limit=100`;

    while (path) {
      const page: { data: Row[]; paging?: { next?: string } } = await this.graph(creds, 'GET', path);
      for (const t of page.data) {
        templates.push({
          providerTemplateId: t.id,
          name: t.name,
          language: t.language,
          category: t.category,
          status: t.status,
          components: t.components ?? [],
          rejectedReason: t.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : null,
        });
      }
      // `next` is an absolute URL; strip the host + version so it goes through graph().
      path = page.paging?.next ? page.paging.next.replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+/, '') : null;
    }
    return templates;
  }

  async createTemplate(creds: ProviderCredentials, draft: TemplateDraft) {
    const data = await this.graph<{ id: string; status: string; category: string }>(creds, 'POST', `/${creds.wabaId}/message_templates`, draft);
    return { providerTemplateId: data.id, status: data.status, category: data.category };
  }

  async editTemplate(creds: ProviderCredentials, providerTemplateId: string, edit: { category?: string; components: TemplateComponent[] }) {
    await this.graph(creds, 'POST', `/${providerTemplateId}`, edit);
  }

  async deleteTemplate(creds: ProviderCredentials, template: { providerTemplateId: string; name: string }) {
    // hsm_id limits the delete to this one language version.
    const params = new URLSearchParams({ name: template.name, hsm_id: template.providerTemplateId });
    await this.graph(creds, 'DELETE', `/${creds.wabaId}/message_templates?${params}`);
  }

  async getBusinessProfile(creds: ProviderCredentials): Promise<BusinessProfile> {
    interface Row { about?: string; description?: string; address?: string; email?: string; websites?: string[]; profile_picture_url?: string }
    const res = await this.graph<{ data?: Row[] }>(creds, 'GET', `/${creds.phoneNumberId}/whatsapp_business_profile?fields=about,address,description,email,profile_picture_url,websites`);
    const p = res.data?.[0] ?? {};
    return { about: p.about ?? '', description: p.description ?? '', address: p.address ?? '', email: p.email ?? '', websites: p.websites ?? [], photoUrl: p.profile_picture_url ?? null };
  }

  async updateBusinessProfile(creds: ProviderCredentials, { photoHandle, ...fields }: BusinessProfileUpdate): Promise<void> {
    await this.graph(creds, 'POST', `/${creds.phoneNumberId}/whatsapp_business_profile`, { messaging_product: 'whatsapp', ...fields, ...(photoHandle ? { profile_picture_handle: photoHandle } : {}) });
  }

  /** Resumable Upload API: open an upload session on our app, then send the bytes in one go. */
  async uploadTemplateMedia(creds: ProviderCredentials, file: { data: Buffer; mimeType: string; fileName: string }) {
    if (!env.META_APP_ID) throw new ProviderError('META_APP_ID must be set to upload template media.', 'permanent');
    const params = new URLSearchParams({ file_name: file.fileName, file_length: String(file.data.length), file_type: file.mimeType });
    const session = await this.graph<{ id: string }>(creds, 'POST', `/${env.META_APP_ID}/uploads?${params}`);

    let res: Response;
    try {
      res = await fetch(`https://graph.facebook.com/${env.META_GRAPH_VERSION}/${session.id}`, {
        method: 'POST',
        headers: { Authorization: `OAuth ${creds.accessToken}`, file_offset: '0', 'Content-Type': file.mimeType },
        body: new Uint8Array(file.data),
        signal: AbortSignal.timeout(150_000),
      });
    } catch (err) {
      throw new ProviderError(`Could not reach WhatsApp: ${(err as Error).message}`, 'transient');
    }
    const data = (await res.json().catch(() => ({}))) as { h?: string } & GraphError;
    if (!res.ok || !data.h) {
      const code = data.error?.code != null ? String(data.error.code) : null;
      throw new ProviderError(data.error?.message ?? `Media upload failed (HTTP ${res.status}).`, classify(res.status, code), code, res.status);
    }
    return data.h;
  }

  async uploadMedia(creds: ProviderCredentials, file: { data: Buffer; mimeType: string; fileName: string }) {
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', file.mimeType);
    form.set('file', new Blob([new Uint8Array(file.data)], { type: file.mimeType }), file.fileName);
    let res: Response;
    try {
      res = await fetch(`https://graph.facebook.com/${env.META_GRAPH_VERSION}/${creds.phoneNumberId}/media`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${creds.accessToken}` },
        body: form,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      throw new ProviderError(`Could not reach WhatsApp: ${(err as Error).message}`, 'transient');
    }
    const data = (await res.json().catch(() => ({}))) as { id?: string } & GraphError;
    if (!res.ok || !data.id) {
      const code = data.error?.code != null ? String(data.error.code) : null;
      throw new ProviderError(data.error?.message ?? `Media upload failed (HTTP ${res.status}).`, classify(res.status, code), code, res.status);
    }
    return data.id;
  }

  async downloadMedia(creds: ProviderCredentials, mediaId: string, maxBytes: number) {
    const info = await this.graph<{ url?: string; mime_type?: string; file_size?: number | string }>(creds, 'GET', `/${encodeURIComponent(mediaId)}?phone_number_id=${creds.phoneNumberId}`);
    const url = new URL(info.url ?? 'about:blank');
    // The access token goes along, so only to Meta's own file servers.
    if (url.protocol !== 'https:' || !/(^|\.)(fbsbx\.com|whatsapp\.net|fbcdn\.net|facebook\.com)$/i.test(url.hostname)) throw new ProviderError('WhatsApp gave no link for this file.', 'permanent');
    const tooBig = () => new ProviderError('This file is too big.', 'permanent');
    if (Number(info.file_size ?? 0) > maxBytes) throw tooBig();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let type = '';
    try {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${creds.accessToken}` }, redirect: 'error', signal: AbortSignal.timeout(90_000) });
      if (!res.ok || !res.body) throw new ProviderError(`File download failed (HTTP ${res.status}).`, classify(res.status, null), null, res.status);
      type = res.headers.get('content-type') ?? '';
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        total += chunk.byteLength;
        if (total > maxBytes) throw tooBig();
        chunks.push(chunk);
      }
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      throw new ProviderError(`Could not reach WhatsApp: ${(err as Error).message}`, 'transient');
    }
    return { data: Buffer.concat(chunks), mimeType: ((info.mime_type ?? type).split(';')[0] ?? '').trim().toLowerCase() || 'application/octet-stream' };
  }

  async listLibraryTemplates(creds: ProviderCredentials, filters: LibraryFilters): Promise<LibraryTemplate[]> {
    type Row = {
      id: string;
      name: string;
      language: string;
      category: string;
      topic?: string;
      usecase?: string;
      industry?: string[];
      header?: string;
      body: string;
      body_params?: string[];
      buttons?: { type: string; text: string; url?: string; phone_number?: string }[];
    };
    const params = new URLSearchParams({ limit: '200' });
    for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
    const page = await this.graph<{ data: Row[] }>(creds, 'GET', `/message_template_library?${params}`);
    return page.data.map((t) => ({
      id: t.id,
      name: t.name,
      language: t.language,
      category: t.category,
      topic: t.topic ?? null,
      usecase: t.usecase ?? null,
      industry: t.industry ?? [],
      header: t.header ?? null,
      body: t.body,
      bodyParams: t.body_params ?? [],
      buttons: t.buttons ?? [],
    }));
  }

  async createFromLibrary(creds: ProviderCredentials, draft: LibraryTemplateDraft) {
    const data = await this.graph<{ id: string; status: string; category: string }>(creds, 'POST', `/${creds.wabaId}/message_templates`, {
      name: draft.name,
      language: draft.language,
      category: 'UTILITY',
      library_template_name: draft.libraryTemplateName,
      ...(draft.buttonInputs.length ? { library_template_button_inputs: JSON.stringify(draft.buttonInputs) } : {}),
    });
    return { providerTemplateId: data.id, status: data.status, category: data.category };
  }

  async listFlows(creds: ProviderCredentials) {
    const flows: { id: string; name: string; status: string; categories: string[] }[] = [];
    let path: string | null = `/${creds.wabaId}/flows?fields=id,name,status,categories&limit=100`;
    while (path) {
      const page: { data: { id: string; name: string; status: string; categories?: string[] }[]; paging?: { next?: string } } = await this.graph(creds, 'GET', path);
      for (const f of page.data) flows.push({ id: f.id, name: f.name, status: f.status, categories: f.categories ?? [] });
      path = page.paging?.next ? page.paging.next.replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+/, '') : null;
    }
    return flows;
  }

  async getFlowJson(creds: ProviderCredentials, flowId: string) {
    const assets = await this.graph<{ data: { asset_type: string; download_url: string }[] }>(creds, 'GET', `/${flowId}/assets`);
    const url = assets.data.find((a) => a.asset_type === 'FLOW_JSON')?.download_url;
    if (!url) return null;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    }
  }

  async publishFlow(creds: ProviderCredentials, flow: { name: string; flowJson: unknown; categories?: string[] }) {
    const data = await this.graph<{ id: string; validation_errors?: { error?: string; message?: string }[] }>(creds, 'POST', `/${creds.wabaId}/flows`, {
      name: flow.name,
      categories: flow.categories?.length ? flow.categories : ['OTHER'],
      flow_json: JSON.stringify(flow.flowJson),
      publish: true,
    });
    return {
      providerFlowId: data.id,
      validationErrors: (data.validation_errors ?? []).map((e) => e.message ?? e.error ?? 'Invalid flow'),
    };
  }

  async exchangeSignupCode(code: string): Promise<string> {
    if (!env.META_APP_ID || !env.META_APP_SECRET) throw new ProviderError('META_APP_ID and META_APP_SECRET must be set for Embedded Signup.', 'permanent');
    const params = new URLSearchParams({ client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, code });
    let res: Response;
    try {
      res = await fetch(`https://graph.facebook.com/${env.META_GRAPH_VERSION}/oauth/access_token?${params}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (err) {
      throw new ProviderError(`Could not reach Meta: ${(err as Error).message}`, 'transient');
    }
    const data = (await res.json().catch(() => ({}))) as { access_token?: string } & GraphError;
    if (!res.ok || !data.access_token) {
      // Usually an expired (30s) or already-used code.
      throw new ProviderError(data.error?.message ?? `Meta rejected the signup code (HTTP ${res.status}).`, 'auth', data.error?.code != null ? String(data.error.code) : null, res.status);
    }
    return data.access_token;
  }

  async listSharedAccounts(accessToken: string): Promise<string[]> {
    const params = new URLSearchParams({ input_token: accessToken });
    const app = { accessToken: `${env.META_APP_ID}|${env.META_APP_SECRET}`, wabaId: '', phoneNumberId: '' };
    const { data } = await this.graph<{ data?: { granular_scopes?: { scope: string; target_ids?: string[] }[] } }>(app, 'GET', `/debug_token?${params}`);
    const scopes = (data?.granular_scopes ?? []).filter((s) => s.scope === 'whatsapp_business_management' || s.scope === 'whatsapp_business_messaging');
    return [...new Set(scopes.flatMap((s) => s.target_ids ?? []))];
  }

  async listAccountNumbers(creds: Omit<ProviderCredentials, 'phoneNumberId'>) {
    type Row = { id: string; display_phone_number: string; verified_name?: string };
    const page = await this.graph<{ data?: Row[] }>({ ...creds, phoneNumberId: '' }, 'GET', `/${creds.wabaId}/phone_numbers?fields=id,display_phone_number,verified_name&limit=100`);
    return (page.data ?? []).map((n) => ({ phoneNumberId: n.id, displayPhoneNumber: n.display_phone_number, verifiedName: n.verified_name ?? null }));
  }

  async isOnBusinessApp(creds: ProviderCredentials) {
    // Extra information only: a failure here must not stop the connect.
    const n = await this.graph<{ is_on_biz_app?: boolean }>(creds, 'GET', `/${creds.phoneNumberId}?fields=is_on_biz_app,platform_type`).catch(() => null);
    return n?.is_on_biz_app ?? null;
  }

  async listOtherApps(creds: ProviderCredentials) {
    const r = await this.graph<{ data?: { whatsapp_business_api_data?: { id?: string; name?: string } }[] }>(creds, 'GET', `/${creds.wabaId}/subscribed_apps`).catch(() => null);
    return (r?.data ?? []).flatMap(({ whatsapp_business_api_data: a }) => (a?.name && a.id !== env.META_APP_ID ? [a.name] : []));
  }

  async registerPhone(creds: ProviderCredentials, pin: string): Promise<void> {
    await this.graph(creds, 'POST', `/${creds.phoneNumberId}/register`, { messaging_product: 'whatsapp', pin });
  }

  async markRead(creds: ProviderCredentials, providerMessageId: string): Promise<void> {
    await this.graph(creds, 'POST', `/${creds.phoneNumberId}/messages`, { messaging_product: 'whatsapp', status: 'read', message_id: providerMessageId });
  }

  async listCatalogs(creds: ProviderCredentials) {
    const res = await this.graph<{ data?: { id: string; name?: string }[] }>(creds, 'GET', `/${creds.wabaId}/product_catalogs?fields=id,name`);
    return (res.data ?? []).map((c) => ({ id: c.id, name: c.name ?? c.id }));
  }

  async connectCatalog(creds: ProviderCredentials, catalogId: string): Promise<void> {
    if (!(await this.listCatalogs(creds)).some((c) => c.id === catalogId)) await this.graph(creds, 'POST', `/${creds.wabaId}/product_catalogs`, { catalog_id: catalogId });
    // Showing the catalog and cart is a convenience: product messages work without it.
    await this.graph(creds, 'POST', `/${creds.phoneNumberId}/whatsapp_commerce_settings?is_catalog_visible=true&is_cart_enabled=true`).catch((err: Error) => logger.warn({ err: err.message }, 'Could not show the catalog on the number'));
  }

  async syncProducts(creds: ProviderCredentials, catalogId: string, requests: CatalogRequest[]) {
    const res = await this.graph<{ handles?: string[]; validation_status?: { retailer_id?: string; errors?: { message?: string }[] }[] }>(creds, 'POST', `/${catalogId}/items_batch`, {
      item_type: 'PRODUCT_ITEM',
      allow_upsert: true,
      requests: requests.map((r) =>
        r.method === 'DELETE'
          ? { method: 'DELETE', data: { id: r.id } }
          : {
              method: 'UPDATE',
              data: {
                id: r.item.id,
                title: r.item.title,
                description: r.item.description,
                availability: r.item.availability,
                condition: r.item.condition,
                price: r.item.price,
                sale_price: r.item.salePrice,
                link: r.item.link,
                image: r.item.images.map((url) => ({ url })),
                brand: r.item.brand,
                ...(r.item.category ? { product_type: r.item.category } : {}),
              },
            },
      ),
    });
    return { handles: res.handles ?? [], rejected: (res.validation_status ?? []).flatMap((v) => (v.retailer_id && v.errors?.length ? [{ id: v.retailer_id, message: v.errors.map((e) => e.message).join(' ') }] : [])) };
  }

  async checkProductBatch(creds: ProviderCredentials, catalogId: string, handle: string) {
    const res = await this.graph<{ data?: { status?: string; errors?: { id?: string; message?: string }[] }[] }>(creds, 'GET', `/${catalogId}/check_batch_request_status?handle=${encodeURIComponent(handle)}`);
    const b = res.data?.[0];
    return { finished: !b || /finished|error|canceled/i.test(b.status ?? ''), errors: (b?.errors ?? []).flatMap((e) => (e.id ? [{ id: String(e.id), message: e.message ?? 'Meta rejected this product.' }] : [])) };
  }

  private async graph<T = unknown>(creds: ProviderCredentials, method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`https://graph.facebook.com/${env.META_GRAPH_VERSION}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${creds.accessToken}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new ProviderError(`Could not reach WhatsApp: ${(err as Error).message}`, 'transient');
    }

    const data = (await res.json().catch(() => ({}))) as T & GraphError;
    if (!res.ok || data.error) {
      const code = data.error?.code != null ? String(data.error.code) : null;
      const message = data.error?.error_data?.details || data.error?.error_user_msg || data.error?.message || `WhatsApp API error (HTTP ${res.status})`;
      throw new ProviderError(message, classify(res.status, code), code, res.status);
    }
    return data;
  }
}

const mediaObject = (m: TemplateMediaParam) => ({ type: m.type, [m.type]: { ...(m.id ? { id: m.id } : { link: m.link }), ...(m.filename ? { filename: m.filename } : {}) } });
const textParams = (values: string[]) => values.map((text) => ({ type: 'text', text }));

function buttonComponent(b: TemplateButtonParam) {
  const base = { type: 'button', index: String(b.index) };
  switch (b.subType) {
    case 'url':
      return { ...base, sub_type: 'url', parameters: [{ type: 'text', text: b.text }] };
    case 'copy_code':
      return { ...base, sub_type: 'copy_code', parameters: [{ type: 'coupon_code', coupon_code: b.couponCode }] };
    case 'quick_reply':
      return { ...base, sub_type: 'quick_reply', parameters: [{ type: 'payload', payload: b.payload }] };
    case 'flow':
      return { ...base, sub_type: 'flow', parameters: [{ type: 'action', action: { flow_token: b.flowToken } }] };
    case 'catalog':
      return { ...base, sub_type: 'CATALOG', parameters: [{ type: 'action', action: { thumbnail_product_retailer_id: b.thumbnail } }] };
    case 'mpm':
      return {
        ...base,
        sub_type: 'mpm',
        parameters: [
          {
            type: 'action',
            action: {
              thumbnail_product_retailer_id: b.thumbnail,
              sections: b.sections.map((s) => ({ title: s.title, product_items: s.items.map((id) => ({ product_retailer_id: id })) })),
            },
          },
        ],
      };
  }
}

/** Cloud API `template.components` for a send: header, offer, body, buttons and carousel cards. */
export function templateComponents(t: TemplateSendParams): Record<string, unknown>[] {
  const components: Record<string, unknown>[] = [];
  if (t.headerMedia) components.push({ type: 'header', parameters: [mediaObject(t.headerMedia)] });
  else if (t.headerLocation) components.push({ type: 'header', parameters: [{ type: 'location', location: t.headerLocation }] });
  else if (t.headerParams.length) components.push({ type: 'header', parameters: textParams(t.headerParams) });
  if (t.offerExpiresAt) {
    components.push({ type: 'limited_time_offer', parameters: [{ type: 'limited_time_offer', limited_time_offer: { expiration_time_ms: t.offerExpiresAt } }] });
  }
  if (t.bodyParams.length) components.push({ type: 'body', parameters: textParams(t.bodyParams) });
  for (const b of t.buttons ?? []) components.push(buttonComponent(b));
  if (t.cards?.length) {
    components.push({
      type: 'carousel',
      cards: t.cards.map((card, i) => ({
        card_index: i,
        components: [
          { type: 'header', parameters: [mediaObject(card.media)] },
          ...(card.bodyParams.length ? [{ type: 'body', parameters: textParams(card.bodyParams) }] : []),
          ...card.buttons.map(buttonComponent),
        ],
      })),
    });
  }
  return components;
}

function classify(httpStatus: number, code: string | null): ProviderErrorKind {
  if (httpStatus === 401 || code === '190') return 'auth';
  if (httpStatus === 429 || (code && RATE_LIMIT_CODES.has(code))) return 'rate_limit';
  if (httpStatus >= 500 || (code && TRANSIENT_CODES.has(code))) return 'transient';
  return 'permanent';
}
