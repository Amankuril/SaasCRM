import type { CallingProvider } from './types.js';

/** Pretends to call (development and demos): every call is answered and lasts 42 seconds. */
export const sandbox: CallingProvider = {
  key: 'sandbox',
  label: 'Sandbox',
  fields: [{ key: 'callerId', label: 'Caller ID', hint: 'Any number', secret: false, required: true }],
  test: async () => ({ message: 'Sandbox calling is ready. No real calls are made.' }),
  startCall: async (_c, input) => ({ providerCallId: `sandbox-${input.reference}` }),
  handleCallback: () => ({ update: null }),
  fetchCall: async () => ({ state: 'completed', talkSeconds: 42 }),
  recordingRequest: () => null,
};
