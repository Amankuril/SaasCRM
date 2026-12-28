/** One adapter per calling company. Adding another means one more file here and an entry in index.ts. */

export type CallingProviderKey = 'exotel' | 'twilio' | 'sandbox';

/** What a business types in Calling → Settings; stored encrypted, never sent back. */
export type CallingCredentials = Record<string, string>;

export interface CredentialField {
  key: string;
  label: string;
  hint: string;
  secret: boolean;
  required: boolean;
  options?: { value: string; label: string }[];
}

export interface StartCallInput {
  /** Rung first: the staff member's own phone. */
  agentPhone: string;
  customerPhone: string;
  record: boolean;
  /** Said (Twilio) or played (Exotel, an audio file link) to the customer before they are connected. */
  announcementText: string | null;
  announcementAudioUrl: string | null;
  /** Where the provider reports back. Already carries the call's own secret. */
  callbackUrl: (step: CallbackStep) => string;
  reference: string;
}
export type CallbackStep = 'connect' | 'announce' | 'dialed' | 'status' | 'recording';

export type CallState = 'ringing' | 'in_progress' | 'completed' | 'busy' | 'no_answer' | 'failed' | 'agent_no_answer';
export const FINAL_STATES: CallState[] = ['completed', 'busy', 'no_answer', 'failed', 'agent_no_answer'];

export interface CallUpdate {
  state?: CallState;
  /** Seconds the customer and the caller talked. */
  talkSeconds?: number;
  recordingUrl?: string;
  recordingSeconds?: number;
}

export interface CallbackResult {
  update: CallUpdate | null;
  /** Twilio asks what to do next and expects TwiML. */
  xml?: string;
}

export interface CallingProvider {
  key: CallingProviderKey;
  label: string;
  fields: CredentialField[];
  /** Throws an AppError with a plain-language message when the keys do not work. */
  test(creds: CallingCredentials): Promise<{ message: string }>;
  startCall(creds: CallingCredentials, input: StartCallInput): Promise<{ providerCallId: string }>;
  /** False when the request was not signed by the provider. */
  verifyCallback?(creds: CallingCredentials, req: { url: string; signature: string | undefined; params: Record<string, string> }): boolean;
  handleCallback(step: CallbackStep, params: Record<string, unknown>, input: StartCallInput & { callerId: string }): CallbackResult;
  /** Asks the provider how a call went, for callbacks that never arrived. */
  fetchCall(creds: CallingCredentials, providerCallId: string): Promise<CallUpdate | null>;
  /** Address and headers to stream a recording, or null when the link is not the provider's own. */
  recordingRequest(creds: CallingCredentials, recordingUrl: string): { url: string; headers: Record<string, string> } | null;
}
