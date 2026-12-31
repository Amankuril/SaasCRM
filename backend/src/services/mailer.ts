import { escapeHtml, getMailer } from '../lib/mailer.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

const LINK = /https?:\/\/[^\s<]+/g;
/** The same words as the text, with links that can be pressed. */
const toHtml = (text: string) =>
  `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#0f172a">${escapeHtml(text)
    .replace(LINK, (u) => `<a href="${u}">${u}</a>`)
    .replace(/\n/g, '<br>')}</body></html>`;

/** Plain notices (invitations, billing, wallet), sent with the same mail server as login codes. */
export const mailer = {
  async send(message: MailMessage): Promise<void> {
    await getMailer().send({ ...message, html: toHtml(message.text) });
  },
};

/** One notice to several people. One bad address does not stop the others; true when anybody got it. */
export async function sendToAll(to: string[], message: Omit<MailMessage, 'to'>): Promise<boolean> {
  // The mail server's own error is already in the log.
  const results = await Promise.all(to.map((email) => mailer.send({ ...message, to: email }).then(() => true, () => false)));
  return results.includes(true);
}
