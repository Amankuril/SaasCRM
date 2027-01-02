/**
 * Provider-independent WhatsApp contract. Business logic only talks to this
 * interface, so Meta Cloud API can be swapped for a BSP (360dialog, Gupshup...)
 * without touching campaigns, inbox or flows.
 */

export interface ProviderCredentials {
  accessToken: string;
  wabaId: string;
  phoneNumberId: string;
}

export interface PhoneNumberInfo {
  displayPhoneNumber: string;
  verifiedName: string;
  qualityRating: string | null;
  messagingLimitTier: string | null;
}

/** Live account status for the dashboard (WABA, number health, restrictions). */
export interface AccountHealth extends PhoneNumberInfo {
  wabaName: string | null;
  /** verified | pending | not_verified | rejected … (lowercase, as Meta reports it). */
  businessVerification: string | null;
  /** APPROVED | PENDING | REJECTED */
  accountReview: string | null;
  /** Display name review: APPROVED | PENDING_REVIEW | DECLINED | AVAILABLE_WITHOUT_REVIEW | NONE … */
  nameStatus: string | null;
  /** The number itself: CONNECTED | PENDING | DISCONNECTED | FLAGGED | RESTRICTED | BANNED … */
  phoneStatus: string | null;
  /** AVAILABLE | LIMITED | BLOCKED */
  canSendMessage: string | null;
  /** Meta says our app is not subscribed to the `messages` webhook: customer messages never reach us. */
  messagesWebhookMissing: boolean;
  /** Meta warnings and restrictions, in plain words. */
  issues: { entity: string; message: string; solution: string | null }[];
  profilePictureUrl: string | null;
}

/** What customers see when they open the business's WhatsApp profile. */
export interface BusinessProfile {
  about: string;
  description: string;
  address: string;
  email: string;
  websites: string[];
  photoUrl: string | null;
}

export type BusinessProfileUpdate = Partial<Omit<BusinessProfile, 'photoUrl'>> & { /** From `uploadTemplateMedia`. */ photoHandle?: string };

export interface TemplateMediaParam {
  type: 'image' | 'video' | 'document';
  /** A public https URL, or the id of media uploaded to WhatsApp. */
  link?: string;
  id?: string;
  filename?: string;
}

export interface TemplateLocationParam {
  latitude: number;
  longitude: number;
  name?: string;
  address?: string;
}

/** Per-send values for a template button, addressed by its position. */
export type TemplateButtonParam =
  | { index: number; subType: 'url'; text: string }
  | { index: number; subType: 'copy_code'; couponCode: string }
  | { index: number; subType: 'quick_reply'; payload: string }
  | { index: number; subType: 'flow'; flowToken: string }
  | { index: number; subType: 'catalog'; thumbnail: string }
  | { index: number; subType: 'mpm'; thumbnail: string; sections: { title: string; items: string[] }[] };

export interface TemplateCardParams {
  media: TemplateMediaParam;
  bodyParams: string[];
  buttons: TemplateButtonParam[];
}

export interface TemplateSendParams {
  name: string;
  language: string;
  headerParams: string[];
  bodyParams: string[];
  headerMedia?: TemplateMediaParam;
  headerLocation?: TemplateLocationParam;
  buttons?: TemplateButtonParam[];
  /** Limited-time offer expiry (epoch ms). */
  offerExpiresAt?: number;
  cards?: TemplateCardParams[];
}

export interface InteractiveParts {
  body: string;
  header?: string;
  footer?: string;
}

export type OutboundMessage =
  | { type: 'text'; to: string; text: string }
  | { type: 'template'; to: string; template: TemplateSendParams }
  // Reply buttons (max 3); taps come back as inbound "interactive" messages with the button id.
  | ({ type: 'buttons'; to: string; buttons: { id: string; title: string }[] } & InteractiveParts)
  // A single call-to-action button that opens a URL.
  | ({ type: 'cta_url'; to: string; buttonText: string; url: string } & InteractiveParts)
  // Opens a published WhatsApp Flow (our forms). The token comes back with the submission.
  | ({ type: 'flow'; to: string; flowId: string; flowToken: string; ctaText: string; screen: string } & InteractiveParts)
  // An image, video, document or audio file (by WhatsApp media id or public link).
  | { type: 'media'; to: string; mediaType: 'image' | 'video' | 'document' | 'audio'; link?: string; id?: string; caption?: string; filename?: string }
  | ({ type: 'location'; to: string } & TemplateLocationParam)
  // Asks the customer to fill in a delivery address form (India / Singapore numbers).
  | { type: 'address_request'; to: string; body: string; country: 'IN' | 'SG' }
  // A menu of up to 10 options; the pick comes back as an inbound "interactive" message with the row id.
  | ({ type: 'list'; to: string; buttonText: string; rows: { id: string; title: string; description?: string }[] } & InteractiveParts)
  // Contact cards the customer can save.
  | { type: 'contacts'; to: string; contacts: { name: string; phone: string; organization?: string }[] }
  // Opens the catalogue connected to the WhatsApp Business account.
  | { type: 'catalog'; to: string; body: string; footer?: string; thumbnailProductId?: string }
  // One product from a catalogue, with its photo and price.
  | { type: 'product'; to: string; body?: string; footer?: string; catalogId: string; productId: string }
  // Several products from a catalogue in one message (multi-product message).
  | { type: 'products'; to: string; header: string; body: string; footer?: string; catalogId: string; sections: { title: string; productIds: string[] }[] };

export interface PublishedFlow {
  providerFlowId: string;
  /** Problems Meta reported; empty when the flow is live. */
  validationErrors: string[];
}

export interface ProviderTemplate {
  providerTemplateId: string;
  name: string;
  language: string;
  category: string;
  status: string;
  components: TemplateComponent[];
  rejectedReason: string | null;
}

/** A template button, Meta-shaped (fields depend on `type`). */
export interface TemplateButton {
  type: string;
  /** Absent on COPY_CODE buttons (WhatsApp shows a fixed label). */
  text?: string;
  url?: string;
  phone_number?: string;
  example?: string[] | string;
  otp_type?: string;
  autofill_text?: string;
  supported_apps?: { package_name: string; signature_hash: string }[];
  flow_id?: string;
  navigate_screen?: string;
  flow_action?: string;
}

/** Meta-shaped template components (also what we store locally). */
export interface TemplateComponent {
  type: 'HEADER' | 'BODY' | 'FOOTER' | 'BUTTONS' | 'LIMITED_TIME_OFFER' | 'CAROUSEL' | 'CALL_PERMISSION_REQUEST';
  format?: string;
  text?: string;
  example?: Record<string, unknown>;
  buttons?: TemplateButton[];
  cards?: { components: TemplateComponent[] }[];
  limited_time_offer?: { text: string; has_expiration?: boolean };
  add_security_recommendation?: boolean;
  code_expiration_minutes?: number;
}

/** A ready-made template from Meta's Template Library. */
export interface LibraryTemplate {
  id: string;
  name: string;
  language: string;
  category: string;
  topic: string | null;
  usecase: string | null;
  industry: string[];
  header: string | null;
  body: string;
  bodyParams: string[];
  buttons: { type: string; text: string; url?: string; phone_number?: string }[];
}

export interface LibraryFilters {
  search?: string;
  name?: string;
  topic?: string;
  usecase?: string;
  industry?: string;
  language?: string;
}

export interface LibraryTemplateDraft {
  name: string;
  language: string;
  libraryTemplateName: string;
  buttonInputs: ({ type: 'URL'; url: { base_url: string; url_suffix_example?: string } } | { type: 'PHONE_NUMBER'; phone_number: string })[];
}

export interface TemplateDraft {
  name: string;
  language: string;
  category: string;
  components: TemplateComponent[];
}

export interface WebhookSetup {
  /** Our app is subscribed to this business account. */
  accountSubscribed: boolean | null;
  /** Webhook fields the app receives for WhatsApp accounts. */
  fields: string[] | null;
  callbackUrl: string | null;
}

export interface AccountNumber {
  phoneNumberId: string;
  displayPhoneNumber: string;
  verifiedName: string | null;
}

/** Meta's own charges for delivered messages: one row per day, number, country, type and category. */
export interface PricingPoint {
  start: Date;
  end: Date;
  phone: string | null;
  country: string | null;
  type: string | null;
  category: string | null;
  volume: number;
  /** In the account's currency; null when Meta returns no cost (accounts on a partner's credit line). */
  cost: number | null;
}

/** A product as Meta's catalog wants it. */
export interface CatalogItem {
  id: string;
  title: string;
  description: string;
  availability: 'in stock' | 'out of stock';
  condition: 'new';
  /** "499.00 INR" */
  price: string;
  salePrice: string;
  link: string;
  images: string[];
  brand: string;
  category: string;
}
export type CatalogRequest = { method: 'UPDATE'; item: CatalogItem } | { method: 'DELETE'; id: string };

export interface WhatsAppProvider {
  readonly name: string;
  getPhoneNumber(creds: ProviderCredentials): Promise<PhoneNumberInfo>;
  /** Number + business account health in one go (dashboard). */
  getAccountHealth(creds: ProviderCredentials): Promise<AccountHealth>;
  getBusinessProfile(creds: ProviderCredentials): Promise<BusinessProfile>;
  updateBusinessProfile(creds: ProviderCredentials, update: BusinessProfileUpdate): Promise<void>;
  /** Subscribes our app to the business account so its webhooks reach us. */
  subscribeApp(creds: ProviderCredentials): Promise<void>;
  /** Whether template webhooks can reach us; null parts could not be checked. */
  getWebhookSetup?(creds: ProviderCredentials): Promise<WebhookSetup>;
  sendMessage(creds: ProviderCredentials, message: OutboundMessage): Promise<{ providerMessageId: string }>;
  listTemplates(creds: ProviderCredentials): Promise<ProviderTemplate[]>;
  createTemplate(creds: ProviderCredentials, draft: TemplateDraft): Promise<{ providerTemplateId: string; status: string; category: string }>;
  /** Edits a submitted template's content; it goes back into review. */
  editTemplate(creds: ProviderCredentials, providerTemplateId: string, edit: { category?: string; components: TemplateComponent[] }): Promise<void>;
  /** Deletes one language version of a template. */
  deleteTemplate(creds: ProviderCredentials, template: { providerTemplateId: string; name: string }): Promise<void>;
  /** Uploads a sample media file for a template header/card; returns the handle Meta expects in `header_handle`. */
  uploadTemplateMedia(creds: ProviderCredentials, file: { data: Buffer; mimeType: string; fileName: string }): Promise<string>;
  /** Uploads a file for sending (e.g. a template header image); returns the WhatsApp media id. */
  uploadMedia(creds: ProviderCredentials, file: { data: Buffer; mimeType: string; fileName: string }): Promise<string>;
  /** The file of a message, sent or received. Fails for good when it is bigger than `maxBytes` or WhatsApp has deleted it. */
  downloadMedia(creds: ProviderCredentials, mediaId: string, maxBytes: number): Promise<{ data: Buffer; mimeType: string }>;
  /** Browses Meta's pre-approved Template Library. */
  listLibraryTemplates(creds: ProviderCredentials, filters: LibraryFilters): Promise<LibraryTemplate[]>;
  createFromLibrary(creds: ProviderCredentials, draft: LibraryTemplateDraft): Promise<{ providerTemplateId: string; status: string; category: string }>;
  /** Creates and publishes a WhatsApp Flow (forms). */
  publishFlow(creds: ProviderCredentials, flow: { name: string; flowJson: unknown; categories?: string[] }): Promise<PublishedFlow>;
  /** WhatsApp Flows already in the business account (for Sync). */
  listFlows(creds: ProviderCredentials): Promise<{ id: string; name: string; status: string; categories: string[] }[]>;
  /** A flow's current Flow JSON, or null when it has none. */
  getFlowJson(creds: ProviderCredentials, flowId: string): Promise<unknown | null>;
  /** Embedded Signup: swaps the short-lived (30s) code for the business's access token. */
  exchangeSignupCode(code: string): Promise<string>;
  /** Embedded Signup: ids of the WhatsApp Business accounts the business shared with our app. */
  listSharedAccounts(accessToken: string): Promise<string[]>;
  /** The numbers of one WhatsApp Business account. */
  listAccountNumbers(creds: Omit<ProviderCredentials, 'phoneNumberId'>): Promise<AccountNumber[]>;
  /** Whether the number is also used in the WhatsApp Business app; null when Meta does not say. */
  isOnBusinessApp(creds: ProviderCredentials): Promise<boolean | null>;
  /** Other apps connected to the same WhatsApp Business account (they receive its messages too). */
  listOtherApps(creds: ProviderCredentials): Promise<string[]>;
  /** Daily charges and volume of the business account (`pricing_analytics`, about a year back). */
  getPricingAnalytics(creds: ProviderCredentials, range: { start: Date; end: Date }): Promise<PricingPoint[]>;
  /** The currency Meta bills the business account in; null when it does not say. */
  getAccountCurrency(creds: ProviderCredentials): Promise<string | null>;
  /** Meta Commerce catalogs connected to the WhatsApp Business account. */
  listCatalogs(creds: ProviderCredentials): Promise<{ id: string; name: string }[]>;
  /** Connects a catalog to the account and shows it, with the cart, on the number. */
  connectCatalog(creds: ProviderCredentials, catalogId: string): Promise<void>;
  /** Adds, updates and deletes products. Meta checks them afterwards: see `checkProductBatch`. */
  syncProducts(creds: ProviderCredentials, catalogId: string, requests: CatalogRequest[]): Promise<{ handles: string[]; rejected: { id: string; message: string }[] }>;
  checkProductBatch(creds: ProviderCredentials, catalogId: string, handle: string): Promise<{ finished: boolean; errors: { id: string; message: string }[] }>;
  /** Registers the number for Cloud API messaging and sets its two-step verification PIN. */
  registerPhone(creds: ProviderCredentials, pin: string): Promise<void>;
  /** Sends a read receipt (blue ticks) for an inbound message. */
  markRead?(creds: ProviderCredentials, providerMessageId: string): Promise<void>;
}

/**
 * - auth: token invalid/expired -> pause sending, owner must reconnect
 * - rate_limit / transient: retry with backoff
 * - permanent: bad recipient/template/params -> do not retry
 */
export type ProviderErrorKind = 'auth' | 'rate_limit' | 'transient' | 'permanent';

export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly kind: ProviderErrorKind,
    public readonly code: string | null = null,
    public readonly httpStatus: number | null = null,
  ) {
    super(message);
    this.name = 'ProviderError';
  }

  get retryable(): boolean {
    return this.kind === 'rate_limit' || this.kind === 'transient';
  }
}

// ---- Normalized webhook events ----

export type MessageStatus = 'sent' | 'delivered' | 'read' | 'failed';

export interface InboundMessageEvent {
  kind: 'message';
  phoneNumberId: string;
  providerMessageId: string;
  from: string; // E.164 without "+"
  profileName: string | null;
  timestamp: Date;
  type: string;
  content: Record<string, unknown>;
}

export interface StatusEvent {
  kind: 'status';
  phoneNumberId: string;
  providerMessageId: string;
  status: MessageStatus;
  timestamp: Date;
  error: { code: string; title: string; message: string } | null;
  /** Meta's `pricing` object, when this receipt carries one (usually sent/delivered). */
  pricing?: StatusPricing | null;
}

/** What Meta says about how an outbound message is charged, normalized to lowercase. */
export interface StatusPricing {
  /** Null when Meta did not say. Derived from `type` under per-message pricing. */
  billable: boolean | null;
  /** PMP (per-message, from July 2025) or CBP (conversation-based, before). */
  model: string | null;
  /** regular | free_customer_service | free_entry_point … */
  type: string | null;
  /** marketing | utility | authentication | authentication_international | service … */
  category: string | null;
  /** The object exactly as Meta sent it, so it can be re-mapped later. */
  raw: Record<string, unknown>;
}

export interface TemplateStatusEvent {
  kind: 'template_status';
  wabaId: string;
  providerTemplateId: string;
  name: string | null;
  language: string | null;
  status: string;
  reason: string | null;
}

export interface TemplateCategoryEvent {
  kind: 'template_category';
  wabaId: string;
  providerTemplateId: string;
  name: string | null;
  language: string | null;
  category: string;
}

/** Something about the account's templates changed; details must be read from the API. */
export interface TemplateChangedEvent {
  kind: 'template_changed';
  wabaId: string;
}

export type NormalizedEvent = InboundMessageEvent | StatusEvent | TemplateStatusEvent | TemplateCategoryEvent | TemplateChangedEvent;
