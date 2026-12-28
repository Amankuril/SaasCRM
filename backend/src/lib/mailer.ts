import nodemailer, { type Transporter } from 'nodemailer';
import { env, isProd } from '../config/env.js';
import { AppError } from './errors.js';
import { logger } from './logger.js';

/** The product name lives in platform settings; loaded lazily so this module stays dependency-free. */
const appName = async () => (await import('../modules/admin/admin.service.js')).appName();

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Where a reply goes, when not to the sender. */
  replyTo?: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

let transporter: Transporter | undefined;
/** SMTP settings changed in the admin panel: connect again with the new ones on the next send. */
export const resetMailTransport = () => {
  transporter?.close();
  transporter = undefined;
};

const smtpMailer: Mailer = {
  async send(message) {
    if (!env.SMTP_HOST) {
      if (isProd) throw new AppError(503, 'EMAIL_NOT_CONFIGURED', 'Email is not set up on this server yet. Please contact support.');
      // Development without SMTP: the code is printed so logins still work locally.
      logger.warn({ to: message.to, subject: message.subject, text: message.text }, 'SMTP not configured; email printed instead of sent');
      return;
    }
    transporter ??= nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS ?? '' } : undefined,
    });
    try {
      const from = env.MAIL_FROM ?? `"${(await appName()).replace(/"/g, '')}" <${env.SMTP_USER ?? 'no-reply@localhost'}>`;
      await transporter.sendMail({ from, ...message });
    } catch (err) {
      logger.error({ err, to: message.to }, 'Email send failed');
      throw new AppError(502, 'EMAIL_SEND_FAILED', 'We could not send the email. Please try again in a minute.');
    }
  },
};

let mailer: Mailer = smtpMailer;
export const getMailer = () => mailer;
/** Tests capture emails instead of sending them; undefined restores SMTP. */
export function setMailer(m: Mailer | undefined) {
  mailer = m ?? smtpMailer;
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** The login code email: plain text plus a simple, client-safe HTML version. */
export function loginCodeEmail(to: string, name: string, code: string, minutes: number, device: string, brand: { appName: string; brandColor: string }, purpose: 'login' | 'signup' | 'reset' = 'login'): MailMessage {
  const app = escapeHtml(brand.appName);
  const what = { login: 'login code', signup: 'verification code', reset: 'password reset code' }[purpose];
  const lead = {
    login: 'Use this code to finish logging in:',
    signup: `Use this code to verify your email and create your ${app} account:`,
    reset: 'Use this code to set a new password:',
  }[purpose];
  const notYou = {
    login: "If this wasn't you, change your password; someone knows it.",
    signup: "If you didn't sign up, you can ignore this email.",
    reset: "If you didn't ask to reset your password, you can ignore this email. Your password stays the same.",
  }[purpose];
  const text = `Hi ${name},\n\nYour ${brand.appName} ${what} is ${code}.\nIt expires in ${minutes} minutes.\n\nRequested from: ${device}\n\n${notYou}`;
  const html = `<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#ffffff;border-radius:16px;padding:32px">
<tr><td style="font-size:18px;font-weight:bold;color:${brand.brandColor}">${app}</td></tr>
<tr><td style="padding-top:20px;font-size:15px">Hi ${escapeHtml(name)},</td></tr>
<tr><td style="padding-top:8px;font-size:15px;color:#475569">${lead}</td></tr>
<tr><td align="center" style="padding:24px 0"><div style="display:inline-block;font-size:32px;letter-spacing:10px;font-weight:bold;background:#f1f5f9;color:${brand.brandColor};border-radius:12px;padding:14px 22px">${code}</div></td></tr>
<tr><td style="font-size:13px;color:#64748b">It expires in ${minutes} minutes. Requested from ${escapeHtml(device)}.</td></tr>
<tr><td style="padding-top:16px;font-size:13px;color:#64748b">${escapeHtml(notYou)}</td></tr>
</table></td></tr></table></body></html>`;
  return { to, subject: `${code} is your ${brand.appName} ${what}`, text, html };
}
