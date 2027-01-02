import type { Appearance } from './theme';
/**
 * Thin fetch wrapper. The short-lived access token lives only in memory; the refresh
 * token is an httpOnly cookie the browser sends to /api/auth/refresh automatically.
 */

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, string[]>,
  ) {
    super(message);
  }
}

let accessToken: string | null = null;
let refreshing: Promise<string | null> | null = null;
/** `replaced`: the account logged in on another browser or tab. */
export type SessionEndReason = 'expired' | 'replaced';
let onSessionExpired: ((reason: SessionEndReason) => void) | null = null;
let lastRefreshError: string | null = null;

export function setAccessToken(token: string | null) {
  accessToken = token;
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function setSessionExpiredHandler(handler: (reason: SessionEndReason) => void) {
  onSessionExpired = handler;
}

export interface AuthPayload {
  user: User;
  accessToken: string;
}

/** Business login, step 1 answer: a code was emailed, or (bypass emails) none is needed. */
export type LoginStart = LoginChallenge | { otpRequired: false; challengeToken: string };

export interface LoginChallenge {
  otpRequired: true;
  challengeToken: string;
  /** Masked, e.g. "as****@gmail.com". */
  email: string;
  expiresInSeconds: number;
  resendInSeconds: number;
}

/**
 * Single-flight refresh so parallel 401s trigger only one /refresh call. Across tabs, a Web Lock
 * makes them take turns, so two tabs never send the same refresh cookie at once.
 */
export function refreshAccessToken(): Promise<string | null> {
  const run = () =>
    fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' })
      .then(async (res) => {
        if (!res.ok) {
          // A gateway or server hiccup, or a rate limit, is not a logout.
          if (res.status >= 500 || res.status === 429) {
            lastRefreshError = 'NETWORK';
            return null;
          }
          lastRefreshError = ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code ?? null;
          return null;
        }
        lastRefreshError = null;
        const body = (await res.json()) as AuthPayload;
        accessToken = body.accessToken;
        return body.accessToken;
      })
      .catch(() => {
        lastRefreshError = 'NETWORK';
        return null;
      });
  if (!refreshing) {
    // Web Locks resolves with the callback's own promise result (lib.dom types it as a nested promise).
    const locked = typeof navigator !== 'undefined' && navigator.locks ? (navigator.locks.request('zc-auth-refresh', run) as unknown as Promise<string | null>) : run();
    refreshing = locked.finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

async function request<T>(method: Method, path: string, body?: unknown, retry = true): Promise<T> {
  const headers: Record<string, string> = {};
  const raw = body instanceof Blob;
  if (body !== undefined) headers['Content-Type'] = raw ? body.type : 'application/json';
  // Header values must be ASCII: names like "Photo 10.30 AM.jpg" or Hindi names would make fetch throw.
  if (body instanceof File) headers['X-File-Name'] = encodeURIComponent(body.name);
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  const res = await fetch(`/api${path}`, {
    method,
    headers,
    credentials: 'include',
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });

  if (res.status === 401 && retry && (!path.startsWith('/auth/') || path === '/auth/heartbeat')) {
    const code = ((await res.clone().json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    const token = code === 'SESSION_REPLACED' ? null : await refreshAccessToken();
    if (token) return request<T>(method, path, body, false);
    // Offline or the server is down: keep the session and let the call fail like any other error.
    if (lastRefreshError === 'NETWORK') throw new ApiError(503, 'NETWORK_ERROR', 'Could not reach the server. Check your connection and try again.');
    onSessionExpired?.(code === 'SESSION_REPLACED' || lastRefreshError === 'SESSION_REPLACED' ? 'replaced' : 'expired');
  }

  if (res.status === 204) return undefined as T;

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = data?.error;
    throw new ApiError(res.status, err?.code ?? 'UNKNOWN', err?.message ?? statusMessage(res.status), err?.details);
  }
  return data as T;
}

/** For error responses without our JSON body (proxy errors, timeouts). */
function statusMessage(status: number): string {
  if (status === 413) return 'The file is larger than the server accepts.';
  if (status === 429) return 'Too many requests. Wait a moment and try again.';
  if (status === 502 || status === 503) return 'The server is not responding right now. Try again in a minute.';
  if (status === 504) return 'The server took too long to answer. Try again.';
  return `Request failed (HTTP ${status}).`;
}

/**
 * Uploads a file as the raw request body with progress (fetch has no upload progress).
 * Network failures become an ApiError with code NETWORK_ERROR.
 */
async function uploadWithProgress<T>(path: string, file: File | Blob, onProgress?: (fraction: number) => void, name?: string, retry = true): Promise<T> {
  const fileName = name ?? (file instanceof File ? file.name : 'upload');
  const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api${path}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', file.type);
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(fileName));
    if (accessToken) xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => resolve({ status: xhr.status, body: xhr.responseText });
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK_ERROR', 'Upload failed: could not reach the server. Check your internet connection and retry.'));
    xhr.ontimeout = () => reject(new ApiError(0, 'NETWORK_ERROR', 'Upload timed out. Check your internet connection and retry.'));
    xhr.timeout = 5 * 60_000;
    xhr.send(file);
  });
  if (res.status === 401 && retry && (await refreshAccessToken())) return uploadWithProgress<T>(path, file, onProgress, name, false);
  let data: { error?: { code?: string; message?: string; details?: Record<string, string[]> } } | null = null;
  try {
    data = JSON.parse(res.body);
  } catch {
    data = null;
  }
  if (res.status < 200 || res.status >= 300) {
    const err = data?.error;
    throw new ApiError(res.status, err?.code ?? 'UNKNOWN', err?.message ?? statusMessage(res.status), err?.details);
  }
  return data as T;
}

/** Authenticated file download (e.g. CSV export) that saves via a temporary link. */
async function fetchFile(path: string): Promise<Response> {
  const go = () => fetch(`/api${path}`, { headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {}, credentials: 'include' });
  let res = await go();
  if (res.status === 401 && (await refreshAccessToken())) res = await go();
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, data?.error?.code ?? 'UNKNOWN', data?.error?.message ?? 'Download failed.');
  }
  return res;
}
/** A private picture as a data: address, for <img>. */
async function dataUrl(path: string): Promise<string> {
  const blob = await (await fetchFile(path)).blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the picture.'));
    reader.readAsDataURL(blob);
  });
}
const blob = async (path: string): Promise<Blob> => (await fetchFile(path)).blob();
async function download(path: string, fallbackName: string): Promise<void> {
  const res = await fetchFile(path);
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  delete: <T = void>(path: string, body?: unknown) => request<T>('DELETE', path, body),
  /** Sends a file as the raw request body (Content-Type and X-File-Name from the file). */
  upload: <T>(path: string, file: File) => request<T>('POST', path, file),
  /** Same as upload, with an upload-progress callback (0..1). */
  uploadWithProgress,
  download,
  blob,
  dataUrl,
};

// ---- Shared API types ----

export type Panel = 'general' | 'education' | 'clinic';
export type Role = 'owner' | 'admin' | 'manager' | 'agent' | 'analyst' | 'counsellor' | 'teacher' | 'receptionist' | 'doctor' | 'accountant' | 'principal' | 'admission_manager' | 'front_desk' | 'transport_manager' | 'librarian';
/** Every role; a workspace offers only those of its panel (PANEL_ROLES). */
export const ROLES: Role[] = ['owner', 'admin', 'manager', 'agent', 'analyst', 'counsellor', 'teacher', 'receptionist', 'doctor', 'accountant', 'principal', 'admission_manager', 'front_desk', 'transport_manager', 'librarian'];

export type Permission =
  | 'workspace:read'
  | 'workspace:update'
  | 'members:read'
  | 'members:manage'
  | 'billing:manage'
  | 'provider:manage'
  | 'templates:manage'
  | 'messages:send'
  | 'conversations:view_all'
  | 'conversations:assign'
  | 'contacts:manage'
  | 'contacts:delete'
  | 'contacts:import'
  | 'contacts:export'
  | 'tags:manage'
  | 'campaigns:manage'
  | 'flows:manage'
  | 'sequences:manage'
  | 'ads:view'
  | 'ads:manage'
  | 'ai:manage'
  | 'forms:manage'
  | 'developer:manage'
  | 'audit:read'
  | 'calling:view'
  | 'calling:manage'
  | 'catalog:manage'
  | 'orders:manage'
  | 'fees:view'
  | 'fees:link'
  | 'fees:manage'
  | 'finance:view'
  | 'fees:approve'
  | 'staff:view'
  | 'staff:manage'
  | 'salary:manage'
  | 'recordings:view'
  | 'students:view'
  | 'students:manage'
  | 'students:archive'
  | 'students:import'
  | 'students:export'
  | 'admissions:approve'
  | 'batches:manage'
  | 'attendance:mark'
  | 'insights:view'
  | 'certificates:manage'
  | 'visitors:manage'
  | 'transport:manage'
  | 'library:manage'
  | 'hostel:manage'
  | 'patients:view'
  | 'patients:manage'
  | 'clinical:view'
  | 'clinical:edit';

export interface User {
  id: string;
  name: string;
  email: string;
  isPlatformAdmin: boolean;
  emailVerified: boolean;
  createdAt: string;
  /** Null until the person changes something in Settings > Appearance. */
  appearance: Partial<Appearance> | null;
  notify: { muted: string[]; email: string[] };
  /** Logs in with an authenticator app. */
  twoFactor?: boolean;
}

export type WorkspaceStatus = 'setup' | 'active' | 'suspended';

/** Parts of a school that not every institute has. */
export type ServiceKey = 'reception' | 'transport' | 'library' | 'hostel';
/** How an education workspace works: wording, layout and the institute's own details. */
export interface Institute {
  mode: 'coaching' | 'school';
  /** The institute layout (hover sidebar, role dashboards). */
  newUi: boolean;
  showCatalog: boolean;
  requirePayment: boolean;
  address: string;
  phone: string;
  email: string;
  website: string;
  workingDays: number[];
  years: { id: string; name: string; start: string; end: string; current: boolean }[];
  departments: string[];
  terms: { id: string; name: string; start: string; end: string }[];
  /** From the highest to the lowest; the last one starts at 0 percent. */
  grades: { name: string; from: number }[];
  passPercent: number;
  /** Families can sign in to their own page. */
  portal: boolean;
  services: Record<ServiceKey, boolean>;
  library: { days: number; finePerDay: number; max: number };
  /** Youngest age to admit (0 = any), consent for everybody under 18, and refunds to those who leave. */
  admission: { minAge: number; needConsent: boolean; refundDays: number; refundKeep: number };
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  country: string;
  /** Industry panel; fixed when the workspace is created. */
  panel: Panel;
  industry: string | null;
  currency: string;
  status: WorkspaceStatus;
  createdAt: string;
  logoUrl: string | null;
  /** Language new message templates start with. */
  language: string;
  /** Null outside education. */
  institute?: Institute | null;
}

export interface WorkspaceSummary extends Workspace {
  role: Role;
  lastUsedAt?: string | null;
  plan?: { name: string; status: SubscriptionStatus } | null;
}

export interface WorkspaceContextPayload {
  workspace: Workspace;
  membership: { id: string; role: Role; /** Name of a custom role; `role` is then the one it is based on. */ roleName?: string | null; permissions: Permission[]; /** Empty: all branches. */ branchIds?: string[] };
  subscription: SubscriptionSummary;
  /** A platform admin inside a business they are not a member of. */
  supportAccess?: boolean;
  /** The business wants an authenticator app from this person by then. */
  twoFactorDeadline?: string | null;
}

export type SubscriptionStatus = 'unpaid' | 'trialing' | 'active' | 'past_due' | 'suspended' | 'cancelled' | 'expired';
export type LimitKey = 'contacts' | 'seats' | 'monthlyMessages' | 'activeFlows' | 'forms' | 'aiRepliesPerMonth' | 'apiRequestsPerMinute' | 'sequenceContactsPerMonth';
export type FeatureKey = 'campaigns' | 'flows' | 'forms' | 'ai' | 'api' | 'fees' | 'aiCalls';

export interface SubscriptionSummary {
  planCode: string;
  planName: string;
  status: SubscriptionStatus;
  access: boolean;
  trialEndsAt: string | null;
  graceEndsAt: string | null;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  features: Record<FeatureKey, boolean>;
}

export interface WhatsAppConnection {
  id: string;
  provider: string;
  wabaId: string;
  phoneNumberId: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  qualityRating: string | null;
  messagingLimitTier: string | null;
  status: 'connected' | 'error';
  lastError: string | null;
  lastErrorReason: 'token_expired' | 'access_revoked' | 'number_changed' | 'unknown' | null;
  lastErrorAt: string | null;
  lastSyncAt: string | null;
  lastWebhookAt: string | null;
  connectedVia: 'embedded_signup' | 'manual';
  registered: boolean;
  /** Also used in the WhatsApp Business app on a phone. */
  onBusinessApp: boolean;
  createdAt: string;
}

export type DashboardRange = 'today' | '7d' | '30d' | '90d';

export interface DashboardData {
  generatedAt: string;
  overview: {
    range: DashboardRange;
    since: string;
    customers: { total: number; new: number; prevNew: number; active: number; optedOut: number; stages: { stage: string; count: number }[] };
    contacts: number;
    newContacts: number;
    conversationsToday: number;
    conversationsWeek: number;
    openChats: number;
    /** `sent` counts every attempt, failed included, exactly as Analytics does. */
    messages: { sent: number; delivered: number; read: number; failed: number; pending: number; deliveryRate: number | null; received: number; prevSent: number };
    activeFlows: number;
    campaignsRunning: number;
    activeReminders: number;
    remindersDue: number;
    keywordTriggers: number;
  };
  /** One entry per day over the range (at least 7), oldest first. */
  trend: { day: string; sent: number; received: number }[];
  activity: { id: string; kind: 'chat' | 'campaign' | 'template' | 'reminder' | 'appointment'; title: string; detail: string; status: string | null; path: string; at: string }[];
  profile: {
    businessName: string;
    logoUrl: string | null;
    displayName: string | null;
    phoneNumber: string | null;
    plan: { name: string; status: SubscriptionStatus; renewsAt: string; trialEndsAt: string | null };
  };
  waba: {
    status: 'connected' | 'disconnected' | 'pending';
    wabaId: string;
    wabaName: string | null;
    businessVerification: string | null;
    accountReview: string | null;
    displayNameStatus: string | null;
    lastError: string | null;
    lastSyncAt: string | null;
  } | null;
  health: {
    qualityRating: string | null;
    phoneStatus: string | null;
    canSendMessage: string | null;
    /** Meta is not delivering customer messages to us: the app lacks the `messages` webhook. */
    messagesWebhookMissing: boolean;
    issues: { entity: string; message: string; solution: string | null }[];
    lastWebhookAt: string | null;
  } | null;
  limits: {
    tier: string | null;
    limit: number | null;
    unlimited: boolean;
    used: number;
    remaining: number | null;
    templates: { total: number; approved: number; pending: number; rejected: number; quota: number };
  };
  connectors: { key: string; name: string; connected: boolean; detail: string; path: string }[];
  /** Set when Meta could not be reached: account widgets then show the last saved values. */
  metaError: string | null;
}

export interface AppNotification {
  id: string;
  tone: 'red' | 'amber' | 'blue';
  title: string;
  detail: string;
  path: string;
  at: string | null;
}

export interface ConnectionPayload {
  connection: WhatsAppConnection | null;
  sandbox: boolean;
  embeddedSignup: { enabled: true; appId: string; configId: string; graphVersion: string } | { enabled: false };
}

export interface TemplateButton {
  type: string;
  text?: string;
  url?: string;
  phone_number?: string;
  example?: string[] | string;
  otp_type?: string;
  flow_id?: string;
  navigate_screen?: string;
}

export interface TemplateComponent {
  type: 'HEADER' | 'BODY' | 'FOOTER' | 'BUTTONS' | 'LIMITED_TIME_OFFER' | 'CAROUSEL' | 'CALL_PERMISSION_REQUEST';
  format?: string;
  text?: string;
  example?: { header_text?: string[]; body_text?: string[][]; header_handle?: string[] };
  buttons?: TemplateButton[];
  cards?: { components: TemplateComponent[] }[];
  limited_time_offer?: { text: string; has_expiration?: boolean };
  add_security_recommendation?: boolean;
  code_expiration_minutes?: number;
}

export type TemplateType = 'CUSTOM' | 'FLOW' | 'AUTHENTICATION' | 'LIMITED_TIME_OFFER' | 'CAROUSEL' | 'CATALOG' | 'MULTI_PRODUCT' | 'CALL_PERMISSION';

export interface MessageTemplate {
  id: string;
  providerTemplateId: string | null;
  /** Meta no longer lists it under the connected account; kept locally, cannot be sent. */
  notSyncedSince?: string | null;
  name: string;
  language: string;
  category: string;
  status: string;
  rejectedReason: string | null;
  components: TemplateComponent[];
  variables: { header: number; body: number };
  requirements: SendRequirements;
  type: TemplateType;
  /** Raw builder input of a DRAFT. */
  draft: Record<string, unknown> | null;
  isFavorite: boolean;
  libraryTemplateName: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  usage: { campaigns: number; flows: number; reminders: number } | null;
  statusUpdatedAt: string | null;
  statusHistory: { status: string; at: string; source: 'submit' | 'webhook' | 'reconcile' | 'manual' | 'connect'; reason: string | null }[];
  wabaId: string | null;
  syncedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One place the user is logged in. */
export interface Device {
  id: string;
  device: string;
  ip: string | null;
  lastSeenAt: string;
  createdAt: string;
  current: boolean;
}

/** A file uploaded once to the workspace and reused in automations. */
export interface StoredFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'video' | 'document';
  /** Public https link WhatsApp downloads it from. */
  url: string;
  createdAt: string;
}

/** What a template needs at send time beyond header/body text variables. */
export interface SendRequirements {
  header: number;
  body: number;
  headerMedia: 'IMAGE' | 'VIDEO' | 'DOCUMENT' | null;
  headerLocation: boolean;
  /** LOCATION headers: the place saved with the template, used unless a send picks another. */
  defaultLocation?: { latitude: number; longitude: number; name?: string; address?: string } | null;
  buttons: { index: number; type: 'URL' | 'COPY_CODE'; text: string }[];
  offer: { expires: boolean } | null;
  products: 'CATALOG' | 'MPM' | null;
  otp: boolean;
  cards: { media: 'IMAGE' | 'VIDEO'; body: number; buttons: { index: number; type: 'URL'; text: string }[] }[];
  /** Files kept with the template and attached to every send that brings no other. */
  savedMedia?: { header: SavedMedia | null; cards: (SavedMedia | null)[] };
}

export interface SavedMedia {
  id: string;
  link: string;
  filename: string;
}

export interface TemplateMediaInput {
  link?: string;
  id?: string;
  filename?: string;
}

export interface TemplateExtras {
  headerMedia?: TemplateMediaInput;
  headerLocation?: { latitude: number; longitude: number; name?: string; address?: string };
  offerExpiresAt?: string;
  offerExpiresInMinutes?: number;
  products?: { thumbnail: string; items: string[] };
  otpCode?: string;
  cards?: { media: TemplateMediaInput; bodyParams: string[]; buttonParams: string[] }[];
}

export interface TemplatePage {
  templates: MessageTemplate[];
  total: number;
  page: number;
  limit: number;
}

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

export interface CommunityTemplate {
  id: string;
  name: string;
  language: string;
  category: string;
  type: TemplateType;
  components: TemplateComponent[];
  contributorName: string;
  mine: boolean;
  uses: number;
  createdAt: string;
}

export type MessageStatus = 'queued' | 'submitted' | 'sent' | 'delivered' | 'read' | 'failed' | 'received';

export interface ChatMessage {
  id: string;
  contactId: string;
  contact: { phone: string; name: string | null } | null;
  direction: 'inbound' | 'outbound';
  type: string;
  content: Record<string, unknown>;
  status: MessageStatus;
  error: { code: string; title: string; message: string } | null;
  createdAt: string;
}

/** Key of one of the workspace's pipeline stages. */
export type LifecycleStage = string;
export type ConsentStatus = 'unknown' | 'opted_in' | 'opted_out';
export type TagColor = 'gray' | 'red' | 'amber' | 'green' | 'blue' | 'violet' | 'pink';

export interface Tag {
  id: string;
  name: string;
  color: TagColor;
  contactCount?: number;
}

export interface Contact {
  id: string;
  phone: string;
  name: string | null;
  profileName: string | null;
  displayName: string;
  email: string | null;
  tags: string[];
  lists: string[];
  lifecycleStage: LifecycleStage;
  ownerId: string | null;
  customFields: Record<string, string>;
  consent: { status: ConsentStatus; source: string | null; updatedAt: string | null; /** Opted out of offers only, or of everything. */ scope?: 'offers' | 'all' | null };
  source: string | null;
  attribution: { source: ChatSource; campaignId: string | null; campaignName: string | null; adTitle: string | null; at: string | null } | null;
  lastInboundAt: string | null;
  /** Blocked from the inbox: no alerts or automations, nothing can be sent. */
  blocked: boolean;
  createdAt: string;
}

export type ConversationStatus = 'open' | 'pending' | 'resolved';

export interface ConversationSummary {
  id: string;
  status: ConversationStatus;
  priority: 'normal' | 'high';
  botPaused: boolean;
  /** Starred by the current user. */
  starred: boolean;
  snoozedUntil: string | null;
  /** Handed over by the AI agent or a flow; no teammate has replied yet. */
  awaitingHuman: boolean;
  handoffSource: 'ai' | 'flow' | 'fb_lead' | null;
  aiHandled: boolean;
  aiReplyCount: number;
  unreadCount: number;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  lastMessageDirection: 'inbound' | 'outbound' | null;
  serviceWindowOpen: boolean;
  /** When the 24-hour customer service window closes. */
  serviceWindowEndsAt: string | null;
  /** AI agent in this chat: answers itself, only suggests, or stays out. */
  aiMode: 'auto' | 'copilot' | 'off';
  openedAt: string;
  contact: { id: string; phone: string; name: string; tags: string[] } | null;
  assignee: { id: string; name: string } | null;
}

export type TimelineItem =
  | {
      kind: 'message';
      id: string;
      createdAt: string;
      direction: 'inbound' | 'outbound';
      type: string;
      content: Record<string, unknown>;
      /** A photo, video, voice note or document that can be opened. */
      hasFile?: boolean;
      status: MessageStatus;
      error: { code: string; title: string; message: string } | null;
      sentBy: string | null;
    }
  | { kind: 'note'; id: string; createdAt: string; body: string; author: string };

export interface Member {
  id: string;
  userId: string;
  name: string;
  email: string | null;
  role: Role;
  joinedAt: string;
}

export interface AudienceFilter {
  tagsAny: string[];
  listsAny?: string[];
  sources?: (ChatSource | 'none')[];
  campaignIds?: string[];
  ownerIds?: string[];
  unassigned?: boolean;
  addedWithinDays?: number | null;
  excludeTags: string[];
  stages: LifecycleStage[];
  requireOptIn: boolean;
}

export interface VariableSpec {
  source: 'static' | 'field';
  value: string;
  fallback: string;
}

export type RetargetOutcome = 'read' | 'delivered' | 'sent' | 'failed';

export type CampaignStatus = 'draft' | 'scheduled' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed';

export interface Campaign {
  id: string;
  name: string;
  status: CampaignStatus;
  templateId: string | null;
  templateName: string | null;
  headerVariables: VariableSpec[];
  bodyVariables: VariableSpec[];
  buttonVariables: VariableSpec[];
  templateExtras: TemplateExtras | null;
  audience: {
    type: 'all' | 'segment' | 'filter' | 'list' | 'retarget';
    segmentId: string | null;
    filter: AudienceFilter;
    retarget?: { campaignId: string | null; outcomes: RetargetOutcome[] };
  };
  assigneeIds: string[];
  sendRatePerMinute: number;
  quietHours: { enabled: boolean; start: string; end: string };
  scheduledAt: string | null;
  launchedAt: string | null;
  completedAt: string | null;
  failureReason: string | null;
  createdAt: string;
  stats: Partial<Record<'total' | 'pending' | 'queued' | 'submitted' | 'sent' | 'delivered' | 'read' | 'failed' | 'skipped' | 'replied', number>>;
}

export interface Segment {
  id: string;
  name: string;
  filter: AudienceFilter;
}

export interface CampaignPreview {
  matched: number;
  eligible: number;
  skipped: Record<string, number>;
  samples: { contact: string; phone: string; preview: string }[];
}

export type FlowNodeType =
  | 'trigger'
  | 'send_text'
  | 'send_template'
  | 'send_buttons'
  | 'send_cta'
  | 'ask'
  | 'condition'
  | 'delay'
  | 'update_contact'
  | 'send_form'
  | 'ai_answer'
  | 'http_request'
  | 'handoff'
  | 'exit'
  | 'send_list'
  | 'send_media'
  | 'send_location'
  | 'send_contacts'
  | 'send_catalog'
  | 'send_image'
  | 'send_document'
  | 'send_file'
  | 'send_products'
  | 'rating'
  | 'ask_address'
  | 'wait_reply'
  | 'time_check'
  | 'add_tags'
  | 'set_stage'
  | 'set_field'
  | 'loop'
  | 'book_appointment'
  | 'create_ticket'
  | 'resolve_chat'
  | 'google_sheets';

export interface FlowGraphNode {
  id: string;
  type: FlowNodeType;
  position: { x: number; y: number };
  data: Record<string, unknown>;
}

export interface FlowGraphEdge {
  id: string;
  source: string;
  sourceHandle: string;
  target: string;
}

export interface FlowGraph {
  nodes: FlowGraphNode[];
  edges: FlowGraphEdge[];
}

export type FlowStatus = 'draft' | 'active' | 'inactive';

export interface FlowSummary {
  id: string;
  name: string;
  description: string;
  status: FlowStatus;
  publishedVersion: number;
  trigger: { event: string | null; keywords: string[] } | null;
  hasUnpublishedChanges: boolean;
  draftUpdatedAt: string;
  createdAt: string;
  updatedAt: string;
  stats30d?: Partial<Record<'running' | 'waiting' | 'completed' | 'exited' | 'failed', number>>;
}

export interface FlowDetail extends FlowSummary {
  draftGraph: FlowGraph;
  settings: { allowReentry: boolean; exitOnReply: boolean };
}

export interface FlowAnalytics {
  range: { from: string; to: string };
  totals: { flows: number; activeFlows: number; runs: number; runsInRange: number; replies: number; appointments: number; dataEntries: number };
  series: { date: string; runs: number; replies: number }[];
  flows: { id: string; name: string; status: FlowStatus; runs: number; replies: number; completionRate: number | null; dropOffRate: number | null; lastRunAt: string | null }[];
}

export interface FlowRun {
  id: string;
  flow: { id: string; name: string };
  contact: { id: string; name: string; phone: string } | null;
  status: 'running' | 'waiting' | 'completed' | 'exited' | 'failed';
  steps: number;
  lastStep: { type: string | null; outcome: string | null; detail: string | null } | null;
  droppedOff: boolean;
  handedOff: boolean;
  exitReason: string | null;
  error: string | null;
  trigger: string | null;
  startedAt: string;
  endedAt: string | null;
}

export interface FlowDataRow {
  id: string;
  flow: { id: string; name: string };
  contact: { id: string; name: string; phone: string } | null;
  data: Record<string, string>;
  collectedAt: string;
}

export interface FlowAdsReport {
  range: { from: string; to: string };
  totals: { ads: number; leads: number; flowRuns: number; replies: number };
  ads: { id: string; headline: string; body: string; sourceUrl: string | null; sourceType: string | null; leads: number; messages: number; flowRuns: number; replies: number; flows: string[]; lastLeadAt: string }[];
}

export interface FlowIssue {
  nodeId: string | null;
  message: string;
}

export interface FlowExecution {
  id: string;
  status: 'running' | 'waiting' | 'completed' | 'exited' | 'failed';
  currentNodeId: string | null;
  waiting: { kind: 'delay' | 'reply'; nodeId: string; until: string } | null;
  trigger: { type?: string; text?: string };
  stepCount: number;
  error: string | null;
  exitReason: string | null;
  goal: string | null;
  log: { nodeId: string; type: string; outcome: string; detail?: string; at: string }[];
  createdAt: string;
  endedAt: string | null;
  contact?: { name: string; phone: string } | null;
}

export type AiModel = 'claude-opus-5-5' | 'claude-sonnet-5-5' | 'claude-haiku-5-5';

export interface AiSettings {
  enabled: boolean;
  autoReply: boolean;
  name: string;
  tone: 'friendly' | 'professional' | 'concise';
  language: string;
  businessContext: string;
  instructions: string;
  fallbackMessage: string;
  handoffMessage: string;
  escalationKeywords: string[];
  maxRepliesPerConversation: number;
  model: AiModel;
  apiKey: { source: 'workspace' | 'platform'; last4: string | null } | null;
}

export interface KnowledgeSource {
  id: string;
  type: 'text' | 'faq' | 'url' | 'file';
  title: string;
  url: string | null;
  status: 'processing' | 'ready' | 'failed';
  error: string | null;
  chunkCount: number;
  preview: string;
  lastIngestedAt: string | null;
  createdAt: string;
}

export interface AgentDecision {
  outcome: 'answered' | 'handoff';
  answer: string;
  reason: string;
  sources: { id: string; title: string }[];
  error: string | null;
}

export type FormFieldType = 'short_text' | 'long_text' | 'email' | 'phone' | 'number' | 'dropdown' | 'radio' | 'checkbox' | 'date' | 'opt_in';

export interface FormField {
  key: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  options: { id: string; title: string }[];
  saveTo: string | null;
}

export type FormComponentType =
  | 'heading'
  | 'subheading'
  | 'caption'
  | 'body'
  | 'text_input'
  | 'text_area'
  | 'single_choice'
  | 'multi_choice'
  | 'dropdown'
  | 'date'
  | 'image'
  | 'opt_in'
  | 'link';

export interface FormComponent {
  id: string;
  type: FormComponentType;
  key?: string;
  label?: string;
  text?: string;
  required?: boolean;
  inputType?: 'text' | 'email' | 'phone' | 'number' | 'password' | 'passcode';
  helperText?: string;
  options?: { id: string; title: string }[];
  /** Base64 image data without the data: prefix. */
  image?: string;
  height?: number;
  url?: string;
  saveTo?: string | null;
}

export interface FormScreen {
  id: string;
  title: string;
  footerLabel: string;
  components: FormComponent[];
}

export const FORM_CATEGORIES = ['SIGN_UP', 'SIGN_IN', 'APPOINTMENT_BOOKING', 'LEAD_GENERATION', 'CONTACT_US', 'CUSTOMER_SUPPORT', 'SURVEY', 'OTHER'] as const;
export type FormCategory = (typeof FORM_CATEGORIES)[number];

export interface WaForm {
  id: string;
  name: string;
  status: 'draft' | 'published' | 'failed';
  category: FormCategory;
  screens: FormScreen[];
  /** Imported Flow JSON the builder can't edit visually. */
  rawFlowJson: Record<string, unknown> | null;
  providerFlowId: string | null;
  intro: string;
  ctaText: string;
  screenTitle: string;
  submitLabel: string;
  successMessage: string;
  fields: FormField[];
  version: number;
  publishError: string | null;
  publishedAt: string | null;
  hasUnpublishedChanges: boolean;
  submissions?: number;
  updatedAt: string;
}

export interface ApiKeyInfo {
  id: string;
  name: string;
  hint: string;
  scopes: string[];
  state: 'active' | 'revoked' | 'expired';
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  rolled: boolean;
}

export interface WebhookInfo {
  id: string;
  url: string;
  description: string;
  events: string[];
  status: 'active' | 'paused' | 'disabled';
  disabledReason: string | null;
  consecutiveFailures: number;
  lastDeliveryAt: string | null;
  lastDeliveryStatus: 'succeeded' | 'failed' | null;
  secretRotating: boolean;
  createdAt: string;
}

export interface WebhookDeliveryInfo {
  id: string;
  eventId: string;
  eventType: string;
  status: 'pending' | 'retrying' | 'succeeded' | 'dead';
  attempts: { at: string; statusCode: number | null; durationMs: number; error: string | null; responseSnippet: string | null }[];
  nextAttemptAt: string | null;
  createdAt: string;
  payload: unknown;
}

export interface DeveloperCatalog {
  apiVersion: string;
  scopes: { id: string; description: string }[];
  events: { id: string; description: string }[];
}

export interface PlanInfo {
  code: string;
  panel: Panel;
  name: string;
  description: string;
  currency: string;
  priceMonthly: number;
  priceYearly: number;
  limits: Record<LimitKey, number | null>;
  features: Record<FeatureKey, boolean>;
  trialDays: number;
  graceDays: number;
  isPublic: boolean;
  purchasable: { monthly: boolean; yearly: boolean };
}

export interface SubscriptionInfo {
  planCode: string;
  status: SubscriptionStatus;
  access: boolean;
  cycle: 'monthly' | 'yearly';
  discountPct: number;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  trialEndsAt: string | null;
  graceEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  endedAt: string | null;
  provider: 'razorpay' | 'sandbox' | 'manual' | 'wallet' | 'none';
  pending: { planCode: string; cycle: string; checkoutUrl: string; providerSubscriptionId: string; discountPct: number; createdAt: string } | null;
  lastPaymentAt: string | null;
}

export interface InvoiceInfo {
  id: string;
  number: string;
  planCode: string;
  cycle: string;
  amount: number;
  currency: string;
  status: 'paid' | 'failed';
  periodStart: string | null;
  periodEnd: string | null;
  failureReason: string | null;
  paidAt: string | null;
  createdAt: string;
}

/** Prepaid balance for this platform's own fees (never for Meta's charges). Amounts in paise. */
export interface WalletInfo {
  balance: number;
  currency: string;
  lowBalanceAt: number | null;
  low: boolean;
  minRecharge: number;
  maxRecharge: number;
  transactions: { id: string; type: 'recharge' | 'plan_payment' | 'refund'; amount: number; status: 'pending' | 'success' | 'failed'; balanceAfter: number | null; description: string; reference: string | null; createdAt: string }[];
  total: number;
  pages: number;
}

export interface MetaPaymentStatus {
  status: 'problem' | 'working' | 'unknown' | 'not_connected';
  lastChargedAt: string | null;
  lastErrorAt: string | null;
  manageUrl: string | null;
}

export interface BillingOverview {
  subscription: SubscriptionInfo;
  plan: PlanInfo;
  usage: Record<Exclude<LimitKey, 'apiRequestsPerMinute'>, number> & { apiRequests: number };
  plans: PlanInfo[];
  /** Percent off a plan bought now: the second industry panel of the same owner. */
  discountPct: number;
  provider: 'razorpay' | 'sandbox';
  razorpayKeyId: string | null;
  invoices: InvoiceInfo[];
}

export interface DurationStats {
  count: number;
  avgMs: number | null;
  medianMs: number | null;
}

export interface Analytics {
  range: { days: number; since: string; until: string; timezone: string };
  contacts: { total: number; new: number };
  messages: {
    inbound: number;
    outbound: Record<string, number>;
    deliveryRate: number | null;
    readRate: number | null;
    failureRate: number | null;
    daily: { day: string; inbound: number; outbound: number }[];
  };
  inbox: {
    openNow: number;
    pendingNow: number;
    unassignedOpen: number;
    resolved: number;
    firstResponse: DurationStats;
    resolution: DurationStats;
    agents: { userId: string; name: string; open: number; resolved: number; firstResponse: DurationStats }[];
  };
  campaigns: { id: string; name: string; status: string; launchedAt: string; total: number; delivered: number; read: number; replied: number; failed: number; skipped: number }[];
  automation: {
    flowId: string;
    name: string;
    started: number;
    completed: number;
    active: number;
    exited: number;
    failed: number;
    goals: number;
    dropOffs: { nodeId: string; type: string; label: string | null; status: string; count: number }[];
  }[];
  ai: { total: number; answered: number; handedOff: number; errors: number; resolvedRate: number | null; avgLatencyMs: number | null; inputTokens: number; outputTokens: number };
}

// ---- Auto replies (keyword triggers) ----

export type AutoReplyMatch = 'equals' | 'contains' | 'event';
export type AutoReplyEvent = 'first_message' | 'any_message';
export type MessageSource = 'ad' | 'broadcast' | 'direct';
export type AutoReplyActionType =
  | 'text'
  | 'file'
  | 'quick_reply'
  | 'cta_url'
  | 'form'
  | 'chatbot'
  | 'ai_chatbot'
  | 'location'
  | 'address'
  | 'template'
  | 'appointment'
  | 'unsubscribe';

export interface AutoReplyAction {
  type: AutoReplyActionType;
  config: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- shape depends on type
}

export interface AutoReply {
  id: string;
  name: string;
  active: boolean;
  match: AutoReplyMatch;
  keywords: string[];
  event: AutoReplyEvent | null;
  sources: MessageSource[];
  cooldownMinutes: number;
  action: AutoReplyAction;
  firedCount: number;
  lastFiredAt: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TryResult {
  outcome: 'auto_reply' | 'flow' | 'ai' | 'parent_word' | 'none';
  /** With parent_word: the built-in keyword that answers. */
  word?: string;
  label?: string;
  matchedBy?: string | null;
  matchedKeyword?: string | null;
  autoReply: AutoReply | null;
  flow: { id: string; name: string } | null;
  notes: string[];
}

// ---- Contact lists (Broadcast) ----

export interface ContactList {
  id: string;
  name: string;
  count: number;
  /** Latest message to or from any member. */
  lastActivityAt: string | null;
  tags: { id: string; name: string; color: TagColor }[];
  createdAt: string;
}

export interface ListImportReport {
  total: number;
  created: number;
  added: number;
  alreadyInList: number;
  invalid: { row: number; reason: string }[];
}

// ---- Audience ----

export type ChatSource = 'broadcast' | 'ad' | 'direct';
export type StageColor = 'green' | 'orange' | 'amber' | 'yellow' | 'blue' | 'indigo' | 'violet' | 'pink' | 'red' | 'teal' | 'gray';

export interface PipelineStage {
  id: string;
  key: string;
  name: string;
  color: StageColor;
  order: number;
  count?: number;
}

export interface CustomFieldDef {
  id: string;
  key: string;
  label: string;
  type: 'text' | 'number' | 'date';
  order: number;
}

export interface FollowUp {
  id: string;
  contactId: string;
  dueAt: string;
  note: string;
  assigneeId: string | null;
  status: 'open' | 'done';
  completedAt: string | null;
  createdAt: string;
  contact?: { id: string; name: string; phone: string } | null;
}

export interface AudienceRow extends Contact {
  owner: { id: string; name: string } | null;
  nextFollowUp: FollowUp | null;
  openFollowUps: number;
}

export interface AudienceQuery {
  q?: string;
  filter: Partial<AudienceFilter>;
  addedFrom?: string;
  addedTo?: string;
  consent?: ConsentStatus;
  followUp?: 'overdue' | 'today' | 'upcoming' | 'any' | 'none';
  sort: 'createdAt' | 'name' | 'phone' | 'stage' | 'lastInboundAt';
  dir: 'asc' | 'desc';
  page: number;
  limit: number;
}

// ---- Ticket / Task Board ----

export type TaskType = 'task' | 'ticket';
export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent';

export interface TaskColumn {
  id: string;
  key: string;
  name: string;
  color: StageColor;
  order: number;
  isDone: boolean;
}

export interface BoardTask {
  id: string;
  number: number;
  type: TaskType;
  title: string;
  description: string;
  status: string;
  priority: TaskPriority;
  assignee: { id: string; name: string } | null;
  contact: { id: string; name: string; phone: string } | null;
  dueAt: string | null;
  position: number;
  completedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

// ---- Appointments ----

export type AppointmentStatus = 'requested' | 'scheduled' | 'confirmed' | 'checked_in' | 'completed' | 'cancelled' | 'no_show';
export type AppointmentSource = 'ai_assistant' | 'flow' | 'manual' | 'api' | 'booking_page' | 'calling' | 'whatsapp';

export interface Appointment {
  id: string;
  contact: { id: string; name: string; phone: string } | null;
  service: string;
  startAt: string;
  durationMinutes: number;
  status: AppointmentStatus;
  source: AppointmentSource;
  notes: string;
  assignee: { id: string; name: string } | null;
  doctor: { id: string; name: string } | null;
  createdAt: string;
  serviceId?: string | null;
  reply?: 'confirmed' | 'cancelled' | 'reschedule' | null;
  rescheduledFrom?: string | null;
  reminders?: { key: string; templateId: string | null }[] | null;
  history?: { at: string; kind: 'booked' | 'rescheduled' | 'cancelled' | 'status'; from: string | null; to: string | null; status: AppointmentStatus | null; by: string | null }[];
  payment?: { status: string; amount: number; currency: string } | null;
}

export type ReminderStepKind = 'booked' | 'rescheduled' | 'cancelled' | 'before';
export interface ReminderFlowStep {
  key: string;
  kind: ReminderStepKind;
  /** Minutes before the appointment ("before" steps). */
  minutes: number;
  enabled: boolean;
  templateId: string | null;
  text: string;
}
/** The WhatsApp messages around an appointment. */
export interface ReminderFlow {
  active: boolean;
  steps: ReminderFlowStep[];
}
export interface ReminderLogItem {
  id: string;
  contact: { id: string; name: string; phone: string } | null;
  kind: ReminderStepKind;
  minutes: number;
  service: string;
  startAt: string;
  at: string;
  status: 'queued' | 'submitted' | 'sent' | 'delivered' | 'read' | 'failed' | 'skipped';
  reason: string;
}

/** Services, staff and hours customers book with. */
export interface BookingSetup {
  doctors: { id: string; name: string; specialty: string; active: boolean }[];
  services: { id: string; name: string; durationMinutes: number; price: number | null; doctorIds: string[]; active: boolean }[];
}

// ---- Google Sheets integration ----

export interface SheetVariable {
  source: 'column' | 'static';
  value: string;
  fallback?: string | null;
}

export type SheetRowState = 'skipped' | 'waiting' | 'queued' | 'sent' | 'delivered' | 'read' | 'failed';
export type SheetCounts = Record<SheetRowState, number> & { messages: number };

export interface SheetCampaign {
  id: string;
  name: string;
  status: 'draft' | 'active' | 'paused';
  /** What the list shows: `error` when the last check failed. */
  state: 'draft' | 'active' | 'paused' | 'error';
  step: 'start' | 'link' | 'connect' | 'select' | 'map' | 'settings';
  sheetUrl: string;
  spreadsheetTitle: string;
  access: 'link' | 'google';
  googleAccount: { id: string; email: string } | null;
  tab: { gid: string; title: string } | null;
  headers: string[];
  phoneColumn: string | null;
  nameColumn: string | null;
  templateId: string | null;
  template: { id: string; name: string; category: string; language: string; status: string } | null;
  headerVariables: SheetVariable[];
  bodyVariables: SheetVariable[];
  buttonVariables: SheetVariable[];
  templateExtras: TemplateExtras | null;
  sendDelayMinutes: number;
  startFrom: 'new' | 'all';
  lastSyncAt: string | null;
  lastError: string | null;
  rowCount: number;
  invalidRows: number;
  waitingRows: number;
  counts: SheetCounts | null;
  createdAt: string;
}

export interface SheetSyncResult {
  rows: number;
  added: number;
  skipped: number;
  waiting: number;
  invalid: number;
  sent: number;
}

// ---- Team inbox ----

export type InboxView = 'all' | 'mine' | 'mentions' | 'unassigned' | 'starred' | 'waiting' | 'ai';

export interface InboxCounts {
  all: number;
  /** Chats inside the 24-hour service window ("Open chats"). */
  windowOpen: number;
  mine: number;
  unassigned: number;
  mentions: number;
  starred: number;
  waiting: number;
  snoozed: number;
  ai: { all: number; active: number; escalated: number };
  /** Chats with unread messages (overall and per list) and the total of unread messages. */
  unread: { chats: number; messages: number; open: number; windowOpen: number; mine: number; unassigned: number };
}

export interface TeamMate {
  id: string;
  name: string;
  email: string;
}

export interface CannedReply {
  id: string;
  shortcut: string;
  body: string;
  useCount: number;
  updatedAt: string;
}

export interface JourneyItem {
  at: string;
  type: string;
  title: string;
  detail?: string | null;
}

export interface ContactJourney {
  items: JourneyItem[];
  stageHistory: { at: string; from: string | null; to: string | null; fromName: string; toName: string; by: string | null }[];
}

// ---- Template status sync ----

export interface TemplateSyncStatus {
  connected: boolean;
  wabaId: string | null;
  lastSyncedAt: string | null;
  lastAttemptAt: string | null;
  lastSource: string | null;
  lastError: string | null;
  lastErrorCode: string | null;
  lastWebhookAt: string | null;
  running: boolean;
  inReview: number;
  checkEveryMinutes: number;
}

export interface TemplateSyncCheck {
  ok: boolean;
  items: { key: string; label: string; state: 'ok' | 'missing' | 'unknown'; detail: string }[];
}

// ---- Date reminders ----

export type ReminderRecurrence = 'none' | 'weekly' | 'monthly' | 'quarterly' | 'half_yearly' | 'yearly' | 'custom_days';
export interface ReminderRule {
  when: 'before' | 'on' | 'after';
  value: number;
  unit: 'minute' | 'hour' | 'day' | 'week';
}
export interface ReminderField {
  key: string;
  label: string;
  type: 'text' | 'amount' | 'select';
  options?: string[];
  required?: boolean;
  example: string;
  aliases?: string[];
}
export interface ReminderCategory {
  key: string;
  name: string;
  description: string;
  person: string;
  dateLabel: string;
  dateAliases: string[];
  dateKind: 'date' | 'datetime';
  yearOptional?: boolean;
  fields: ReminderField[];
  recurrences: ReminderRecurrence[];
  defaultRules: ReminderRule[];
  followUps: boolean;
  doneLabel: string | null;
  sample: string;
}
export interface ReminderCounts {
  contacts: number;
  active: number;
  paused: number;
  completed: number;
  nextRunAt: string | null;
  sent: number;
  pending: number;
  failed: number;
  skipped: number;
}
export interface ReminderVariable {
  source: 'field' | 'static';
  value: string;
  fallback?: string | null;
}
export interface ReminderSetup {
  id: string;
  category: string;
  name: string;
  status: 'draft' | 'active' | 'paused';
  eventLabel: string | null;
  extraFields: { key: string; label: string }[];
  fields: ReminderField[];
  variables: { key: string; label: string; example: string }[];
  /** per_contact: "X days before" each contact's date; fixed: one date and time for everyone. */
  timingMode: 'per_contact' | 'fixed';
  fixedDate: string | null;
  recurrence: ReminderRecurrence;
  everyDays: number;
  rules: ReminderRule[];
  sendTime: string;
  sendMissedToday: boolean;
  templateId: string | null;
  template: { id: string; name: string; language: string; category: string; status: string; components: TemplateComponent[] } | null;
  headerVariables: ReminderVariable[];
  bodyVariables: ReminderVariable[];
  buttonVariables: ReminderVariable[];
  templateExtras: TemplateExtras | null;
  lastError: string | null;
  activatedAt: string | null;
  counts: ReminderCounts;
  /** What is still needed before it can go live. */
  missing: Record<string, string[]>;
  createdAt: string;
  updatedAt: string;
}
export interface ReminderOffer {
  enabled: boolean;
  paid: boolean;
  title: string;
  price: number;
  comparePrice: number;
  currency: string;
  discountPercent: number;
  benefits: string[];
  buttonLabel: string;
  scope: 'workspace' | 'owner';
}
export interface ReminderAccess {
  enabled: boolean;
  unlocked: boolean;
  source: 'purchase' | 'granted' | null;
  unlockedAt: string | null;
  offer: ReminderOffer;
}
export interface ReminderOverview {
  categories: (ReminderCategory & { setups: number; live: number; contacts: number })[];
  setups: ReminderSetup[];
  totals: ReminderCounts & { setups: number; live: number };
  access: ReminderAccess;
  timezone: string;
}
export interface ReminderRecord {
  id: string;
  phone: string;
  name: string;
  eventDate: string;
  eventDateLabel: string;
  eventTime: string | null;
  eventTimeLabel: string | null;
  fields: Record<string, string>;
  endDate: string | null;
  maxCycles: number | null;
  recurrence: ReminderRecurrence | null;
  doneThrough: string | null;
  status: 'active' | 'waiting' | 'paused' | 'completed';
  nextRunAt: string | null;
  nextOccurrence: string | null;
  nextRuleId: string | null;
}
export interface ReminderLog {
  id: string;
  name: string;
  phone: string;
  status: 'upcoming' | 'pending' | 'sent' | 'failed' | 'skipped';
  ruleId: string | null;
  occurrence: string | null;
  scheduledFor: string | null;
  sentAt: string | null;
  delivery: string | null;
  error: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  retryable: boolean;
}
export interface ReminderPreview {
  values: Record<string, string>;
  missing: string[];
  record: { id: string; name: string; phone: string } | null;
  nextRunAt: string | null;
  contacts: number;
}
export interface ReminderImportReport {
  total: number;
  valid: number;
  created: number;
  updated: number;
  duplicates: number;
  invalid: { row: number; reason: string }[];
  sample: { row: number; phone: string; name: string; eventDate: string; eventTime: string | null; fields: Record<string, string> }[];
}

export interface MessagePricingReport {
  range: { from: string; to: string; timezone: string; group: 'daily' | 'weekly' | 'monthly' };
  currency: 'INR';
  markupPct: number;
  totals: { total: number; incoming: number; outgoing: number; billable: number; estCost: number; unpricedBillable: number };
  series: { date: string; incoming: number; outgoing: number; billable: number; estCost: number }[];
  breakdown: { type: string; category: string; total: number; billable: number; estCost: number; unpricedBillable: number }[];
}

export interface CostBucket {
  key: string;
  label: string;
  volume: number;
  cost: number;
}
/** What Meta reports it charged (approximate; the Meta invoice is final). */
export type MetaCostReport =
  | { connected: false; range: MessagePricingReport['range'] }
  | {
      connected: true;
      range: MessagePricingReport['range'];
      currency: string | null;
      costAvailable: boolean;
      withoutCost: number;
      syncedAt: string | null;
      error: string | null;
      missingDays: number;
      totals: { cost: number; volume: number; paid: number; free: number };
      series: { date: string; cost: number; volume: number; categories: Record<string, number> }[];
      byCategory: CostBucket[];
      byCountry: CostBucket[];
      byNumber: CostBucket[];
      byTemplate: CostBucket[];
      byCampaign: CostBucket[];
      unpricedMessages: number;
    };

export interface RateCard {
  id: string;
  market: string;
  category: string;
  priceInr: number;
  validFrom: string;
  validTo: string | null;
  note: string | null;
  updatedAt: string;
}

// ---- Sequences ----

export type SequenceStatus = 'draft' | 'active' | 'paused' | 'archived';
export type SequenceTriggerType = 'manual' | 'tag_added' | 'lifecycle_changed' | 'list_added' | 'new_contact' | 'field_changed' | 'date_field' | 'inactive';

export interface SequenceTrigger {
  type: SequenceTriggerType | null;
  tagIds: string[];
  stages: string[];
  listIds: string[];
  sources: string[];
  fieldKey: string | null;
  fieldOp: 'any' | 'equals';
  fieldValue: string | null;
  offsetDays: number;
  direction: 'before' | 'on' | 'after';
  time: string;
  repeatYearly: boolean;
  days: number;
}

export type SeqCondition =
  | { kind: 'tag'; op: 'has' | 'not_has'; tagId: string }
  | { kind: 'stage'; op: 'is' | 'is_not'; stage: string }
  | { kind: 'field'; key: string; op: 'equals' | 'not_equals' | 'contains' | 'is_set' | 'not_set'; value: string }
  | { kind: 'data'; key: string; op: 'equals' | 'not_equals' | 'contains' | 'is_set' | 'not_set'; value: string }
  | { kind: 'last_message'; op: 'read' | 'delivered' | 'not_read' }
  | { kind: 'replied'; op: 'replied' | 'not_replied' | 'contains'; value: string }
  | { kind: 'split'; percent: number };

export interface SeqVariable {
  source: 'contact' | 'field' | 'data' | 'today' | 'text';
  value: string;
  fallback: string;
}

export type SeqStep =
  | { id: string; type: 'message'; note: string; templateId: string | null; headerVariables: SeqVariable[]; bodyVariables: SeqVariable[]; mediaUrl: string | null; filter: SeqCondition[]; freeIfWindowOpen: boolean }
  | { id: string; type: 'wait'; amount: number; unit: 'minutes' | 'hours' | 'days' | 'weeks' }
  | { id: string; type: 'wait_until_date'; offsetDays: number; time: string }
  | ({ id: string; type: 'action' } & (
      | { action: 'add_tag' | 'remove_tag'; tagId: string }
      | { action: 'set_lifecycle'; stage: string }
      | { action: 'add_to_list'; listId: string }
      | { action: 'start_sequence'; sequenceId: string }
      | { action: 'assign_chat'; userId: string | null }
      | { action: 'webhook'; url: string; secret: string | null }
    ))
  | { id: string; type: 'branch'; ways: { id: string; label: string; conditions: SeqCondition[]; steps: SeqStep[] }[] };

export interface SeqOutcomeRule {
  type: 'none' | 'replied' | 'tag_added' | 'lifecycle';
  tagIds: string[];
  stages: string[];
}

export interface SequenceRules {
  joinOnce: boolean;
  reentryDays: number;
  maxEnrollments: number | null;
  stopOnReply: boolean;
  quietHours: { enabled: boolean; start: string; end: string };
  days: number[];
  timezone: 'workspace' | 'contact';
  sendAfterDelivered: boolean;
  retryEcosystemLimit: boolean;
  maxPerContactPerDay: number;
}

export interface SequenceCounts {
  inProgress: number;
  needsAttention: number;
  replied: number;
  completed: number;
  stopped: number;
}

export interface SequenceSummary {
  id: string;
  name: string;
  status: SequenceStatus;
  trigger: SequenceTrigger;
  startingPoint: string | null;
  published: boolean;
  publishedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  counts?: SequenceCounts;
}

export interface ChecklistItem {
  key: string;
  message: string;
  stepId?: string;
  publishOnly?: boolean;
}

export interface SequenceDetail extends SequenceSummary {
  entryFilter: SeqCondition[];
  dateMode: 'none' | 'fixed' | 'per_contact';
  fixedDate: string | null;
  dateKey: string | null;
  goal: SeqOutcomeRule;
  stopConditions: SeqOutcomeRule[];
  rules: SequenceRules;
  draftGraph: { steps: SeqStep[] };
  live: { versionNo: number; publishedAt: string; changedSincePublish: boolean } | null;
  checklist: ChecklistItem[];
}

export interface SequenceUsage {
  used: number;
  limit: number | null;
  periodStart: string;
  periodEnd: string;
}

export interface StartingPoint {
  key: string;
  name: string;
  description: string;
  icon: string;
  summary: string[];
  triggerType: SequenceTriggerType;
}

export type EnrollmentStatus = 'in_progress' | 'needs_attention' | 'completed' | 'dropped' | 'error';

export interface SequenceContactRow {
  enrollmentId: string;
  contact: { id: string; name: string | null; phone: string } | null;
  status: EnrollmentStatus;
  outcome: string | null;
  currentStep: string | null;
  nextRunAt: string | null;
  attention: { code: string; message: string; since: string } | null;
  enrolledAt: string;
  exitedAt: string | null;
  exitReason: string | null;
  joinedVia: string;
}

export interface SequenceFunnelStep {
  stepId: string;
  label: string;
  sent: number;
  delivered: number;
  read: number;
  replied: number;
  failed: number;
}

// ---- Facebook Ads ----

export type FbKind = 'campaign' | 'adset' | 'ad' | 'creative' | 'audience' | 'pixel';

export interface FbConnectionInfo {
  status: 'pending' | 'connected' | 'error';
  fbUserName: string | null;
  adAccountId: string | null;
  adAccountName: string | null;
  currency: string | null;
  timezone: string | null;
  accountStatus: number | null;
  tokenExpiresAt: string | null;
  lastError: string | null;
  connectedAt: string | null;
  lastVerifiedAt: string | null;
  sync: { status: 'idle' | 'queued' | 'running' | 'failed'; startedAt: string | null; finishedAt: string | null; error: string | null };
}

export interface FbAdsHome {
  connection: FbConnectionInfo | null;
  counts: { campaigns: number; activeCampaigns: number; adsets: number; ads: number; rejectedAds: number };
  provider: 'meta' | 'sandbox';
}

export interface FbAdAccount {
  id: string;
  name: string;
  currency: string;
  timezone: string;
  status: number;
}

export interface FbRow {
  id: string;
  kind: FbKind;
  name: string;
  status: string | null;
  effectiveStatus: string | null;
  deleted: boolean;
  objective: string | null;
  buyingType: string | null;
  dailyBudget: number | null;
  lifetimeBudget: number | null;
  campaign: { id: string; name: string | null } | null;
  adset: { id: string; name: string | null } | null;
  creative: { id: string; name: string | null } | null;
  optimizationGoal: string | null;
  targetingSummary: string | null;
  reviewStatus: string | null;
  thumbnailUrl: string | null;
  creativeType: string | null;
  headline: string | null;
  callToAction: string | null;
  subtype: string | null;
  approxCount: number | null;
  lastFiredAt: string | null;
  updatedAt: string;
}

// ---- Lead Ads (Instant Forms) ----

export type LeadFormMode = 'auto' | 'draft' | 'off';

export interface LeadForm {
  id: string;
  pageId: string | null;
  name: string;
  status: string | null;
  mode: LeadFormMode;
  templateId: string | null;
  bodyParams: string[];
  leads?: number;
  lastLeadAt?: string | null;
}

export interface LeadSetup {
  connected: boolean;
  connectionStatus: string | null;
  pages: { id: string; name: string; subscribed: boolean; subscribedAt: string | null }[];
  forms: LeadForm[];
  credits: { used: number; limit: number | null; remaining: number | null };
  webhookUrl: string;
  provider: 'meta' | 'sandbox';
}

export interface LeadTemplate {
  id: string;
  name: string;
  language: string;
  category: string;
  body: string;
  variables: number;
  problem: string | null;
}

export type LeadWaStatus = 'none' | 'draft' | 'queued' | 'spam' | 'no_phone' | 'opted_out' | 'no_template' | 'off' | 'failed';

export interface LeadRow {
  id: string;
  leadgenId: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  form: { id: string; name: string } | null;
  ad: string | null;
  campaign: string | null;
  qualityScore: number | null;
  spam: boolean | null;
  language: string | null;
  status: 'received' | 'processing' | 'done' | 'failed';
  aiStatus: 'pending' | 'done' | 'no_credits' | 'failed';
  waStatus: LeadWaStatus;
  messageStatus: string | null;
  waError: string | null;
  error: string | null;
  isTest: boolean;
  contactId: string | null;
  createdAt: string;
}

export interface LeadDetail extends LeadRow {
  fields: { name: string; value: string }[];
  spamReason: string | null;
  qualityReason: string | null;
  aiDraft: string | null;
  canSendText: boolean;
  formSettings: LeadForm | null;
  conversationId: string | null;
}

export interface InsightMetrics {
  reach: number;
  impressions: number;
  spend: number;
  clicks: number;
  ctr: number;
  cpc: number | null;
  leads: number;
  costPerLead: number | null;
}

export interface FbInsights {
  currency: string;
  timezone: string | null;
  totals: InsightMetrics;
  series: { date: string; spend: number; clicks: number; leads: number; impressions: number }[];
  rows: (InsightMetrics & { id: string; name: string; campaign: string | null })[];
}

// ---- Help assistant, WhatsApp page, dashboard summary, analytics details, contact profile ----

export interface AssistantChat {
  id: string;
  question: string;
  answer: string;
  /** search: the AI could not be used, only matching articles are shown. */
  outcome: 'answered' | 'unsure' | 'search';
  articles: { id: string; title: string; link: { to: string; label: string } | null }[];
  createdAt: string;
}

export interface WhatsAppOverview {
  checkedAt: string | null;
  error: string | null;
  wabaName: string | null;
  businessVerification: string | null;
  accountReview: string | null;
  nameStatus: string | null;
  phoneStatus: string | null;
  canSendMessage: string | null;
  issues: { entity: string; message: string; solution: string | null }[];
  limit: { tier: string | null; max: number | null; unlimited: boolean; used: number };
  templates: { total: number; approved: number; pending: number; rejected: number; other: number };
  webhook: { lastEventAt: string | null; accountSubscribed: boolean | null; messagesSubscribed: boolean | null; received24h: number; failed24h: number };
}

export interface BusinessProfile {
  about: string;
  description: string;
  address: string;
  email: string;
  websites: string[];
  photoUrl: string | null;
}

export interface LeadReport {
  total: number;
  won: number;
  conversion: number | null;
  funnel: { step: string; value: number }[];
  bySource: { source: string; leads: number; won: number }[];
}

export interface JourneyCard {
  contactId: string;
  name: string;
  at: string;
  note?: string;
  service?: string;
  status?: string;
}
export interface DashboardSummary {
  /** Appointments made in the range, whatever their date. */
  booked: { total: number; prevTotal: number };
  journey: Record<'enquiries' | 'followUps' | 'booked', { count: number; items: JourneyCard[] }>;
  range: { from: string; to: string; days: number };
  leads: LeadReport;
  calls: { total: number; connected: number; missed: number; prevTotal: number } | null;
  spend: {
    currency: string | null;
    costAvailable: boolean;
    error: string | null;
    today: number;
    yesterday: number;
    total: number;
    series: Extract<MetaCostReport, { connected: true }>['series'];
    byCategory: Extract<MetaCostReport, { connected: true }>['byCategory'];
  } | null;
  appointments: { count: number; items: { id: string; contactId: string; name: string; service: string; startAt: string; status: string }[] };
  unread: { count: number; items: { id: string; contactId: string; name: string; unread: number; preview: string | null; at: string | null }[] };
  followUps: { count: number; items: { id: string; contactId: string; name: string; dueAt: string; note: string | null }[] };
}

export interface AnalyticsDetails {
  range: { from: string; to: string; timezone: string };
  currency: string | null;
  spend: number | null;
  failures: { code: string | null; reason: string; count: number }[];
  customers: { messaged: number; replied: number };
  templates: { id: string; name: string; category: string | null; sent: number; delivered: number; read: number; failed: number; cost: number | null; costPerRead: number | null }[];
  campaignCosts: Record<string, number>;
  leads: LeadReport;
  calls: {
    total: number;
    connected: number;
    missed: number;
    talkSeconds: number;
    agents: { id: string; name: string; calls: number; connected: number; missed: number; talkSeconds: number }[];
    daily: { day: string; connected: number; missed: number }[];
  } | null;
  appointments: { total: number; completed: number; cancelled: number; noShow: number; open: number; daily: { day: string; count: number }[] };
  /** `sales` has one formatted amount per currency. */
  orders: { total: number; sales: string[]; daily: { day: string; count: number }[] };
}

export interface ContactProfile {
  chat: { id: string; status: ConversationStatus; unread: number; lastMessageAt: string | null; lastMessagePreview: string | null; sent: number; received: number } | null;
  /** The chat belongs to a teammate and this person may not read it. */
  chatHidden: boolean;
  callCount: number;
  calls: { id: string; type: string; at: string; seconds: number; connected: boolean; by: string | null }[];
  appointments: { id: string; service: string; startAt: string; status: string }[];
  orders: { id: string; number: string; items: number; total: string; status: string; at: string }[];
  followUps: { id: string; dueAt: string; note: string | null; status: 'open' | 'done' }[];
  notes: { id: string; body: string; by: string; at: string }[];
}
