/**
 * Meta Embedded Signup ("Connect WhatsApp with Facebook") in the browser.
 * The popup reports the chosen WhatsApp account and number through a window
 * message, and the FB.login callback carries a code (valid once, for a few minutes) that the
 * server exchanges for the business's token.
 */

interface FacebookSdk {
  init(options: { appId: string; autoLogAppEvents?: boolean; xfbml?: boolean; version: string }): void;
  login(
    callback: (response: { authResponse?: { code?: string } | null; status?: string }) => void,
    options: { config_id: string; response_type: 'code'; override_default_response_type: boolean; extras: Record<string, unknown> },
  ): void;
}

declare global {
  interface Window {
    FB?: FacebookSdk;
    fbAsyncInit?: () => void;
  }
}

let sdk: Promise<FacebookSdk> | null = null;

export function loadFacebookSdk(appId: string, version: string): Promise<FacebookSdk> {
  sdk ??= new Promise<FacebookSdk>((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(window.FB!);
    };
    const script = document.createElement('script');
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.async = true;
    script.defer = true;
    script.crossOrigin = 'anonymous';
    script.onerror = () => {
      sdk = null;
      reject(new Error('Could not load Facebook. Check your connection or ad blocker and try again.'));
    };
    document.body.appendChild(script);
  });
  return sdk;
}

export interface SignupResult {
  code: string;
  /** Missing when Facebook does not name them; the server then looks them up. */
  wabaId?: string;
  phoneNumberId?: string;
  onBusinessApp: boolean;
}

/** Facebook reports the number as the popup finishes; this long after the login code, it is not coming. */
const NUMBER_WAIT_MS = 8_000;

export class SignupCancelled extends Error {}

/** The popup reported a problem. The details go to our log. */
export class SignupFailed extends Error {
  constructor(
    message: string,
    public readonly details: { code?: string; sessionId?: string; step?: string } = {},
  ) {
    super(message);
  }
}

const APP_NOT_READY = 'This app is not allowed to do this in Meta yet. Contact support and share this message.';
const KNOWN_ERRORS: Record<string, string> = { '3441107': APP_NOT_READY, '3441126': APP_NOT_READY, '2655111': APP_NOT_READY };

interface SignupEvent {
  type?: string;
  event?: string;
  data?: { phone_number_id?: string; waba_id?: string; current_step?: string; error_message?: string; error_code?: string | number; error_id?: string | number; session_id?: string };
}

/**
 * Opens the Embedded Signup popup and resolves with the login code, plus the chosen account
 * and number when Facebook names them. `businessApp`: connect a number that stays in use in
 * the WhatsApp Business app (coexistence); Facebook then only returns the account.
 */
export async function launchEmbeddedSignup(opts: { appId: string; configId: string; version: string; businessApp?: boolean }): Promise<SignupResult> {
  const FB = await loadFacebookSdk(opts.appId, opts.version);

  return new Promise<SignupResult>((resolve, reject) => {
    let code: string | null = null;
    let chosen: Omit<SignupResult, 'code'> | null = null;
    let waiting: ReturnType<typeof setTimeout> | undefined;

    const done = (fn: () => void) => {
      clearTimeout(waiting);
      window.removeEventListener('message', onMessage);
      fn();
    };
    const maybeResolve = () => {
      if (code && chosen) done(() => resolve({ code: code!, ...chosen! }));
    };

    function onMessage(event: MessageEvent) {
      if (!/^https:\/\/([\w-]+\.)*facebook\.com$/.test(event.origin)) return;
      let msg: SignupEvent;
      try {
        msg = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (msg?.type !== 'WA_EMBEDDED_SIGNUP') return;
      const d = msg.data ?? {};
      if (msg.event?.startsWith('FINISH')) {
        chosen = { wabaId: d.waba_id, phoneNumberId: d.phone_number_id, onBusinessApp: msg.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' };
        maybeResolve();
      } else if (msg.event === 'ERROR' || (msg.event === 'CANCEL' && d.error_message)) {
        const errorCode = d.error_code ?? d.error_id;
        const known = errorCode != null ? KNOWN_ERRORS[String(errorCode)] : undefined;
        const text = d.error_message ?? 'Facebook reported an error during signup.';
        const details = { code: errorCode != null ? String(errorCode) : undefined, sessionId: d.session_id, step: d.current_step };
        done(() => reject(new SignupFailed(`${known ? `${known} ` : ''}Facebook said: ${text}${errorCode != null ? ` (code ${errorCode})` : ''}`, details)));
      } else if (msg.event === 'CANCEL') {
        done(() => reject(new SignupCancelled(`The Facebook window was closed before finishing${d.current_step ? ` (at step: ${d.current_step.toLowerCase().replaceAll('_', ' ')})` : ''}.`)));
      }
    }
    window.addEventListener('message', onMessage);

    FB.login(
      (response) => {
        const c = response.authResponse?.code;
        if (!c) {
          done(() => reject(new SignupCancelled('The Facebook window was closed before finishing.')));
          return;
        }
        code = c;
        // No number reported: the server asks Meta which account was shared.
        if (!chosen) waiting = setTimeout(() => done(() => resolve({ code: c, onBusinessApp: !!opts.businessApp })), NUMBER_WAIT_MS);
        maybeResolve();
      },
      {
        config_id: opts.configId,
        response_type: 'code',
        override_default_response_type: true,
        extras: opts.businessApp ? { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' } : { setup: {}, sessionInfoVersion: '3' },
      },
    );
  });
}
