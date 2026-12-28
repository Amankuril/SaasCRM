import { env } from '../../../config/env.js';
import { exotel } from './exotel.js';
import { sandbox } from './sandbox.js';
import { twilio } from './twilio.js';
import type { CallingProvider, CallingProviderKey } from './types.js';

export const PROVIDERS: Record<CallingProviderKey, CallingProvider> = { exotel, twilio, sandbox };

/** The company calls go through now: chosen by the platform owner in Super Admin → Configurations. */
export const activeProvider = (): CallingProvider => PROVIDERS[env.CALLING_PROVIDER];
export * from './types.js';
