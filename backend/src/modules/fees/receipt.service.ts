import { logger } from '../../lib/logger.js';
import { wrap, writePdf, type PdfText } from '../../lib/pdf.js';
import { formatMoney } from '../commerce/money.js';
import type { ContactDoc } from '../contacts/contact.model.js';
import { isInServiceWindow } from '../contacts/contact.service.js';
import { queueOutboundMessage } from '../messages/message.service.js';
import { credentialsOf, getConnection } from '../whatsapp/connection.service.js';
import { whatsappProvider } from '../whatsapp/provider/index.js';
import { instituteOf, type WorkspaceDoc } from '../workspaces/workspace.model.js';
import type { FeeInvoiceDoc, FeePaymentDoc } from './fees.model.js';
import { balanceOf, dayLabel } from './fees.service.js';

const METHOD: Record<string, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', bank: 'Bank transfer', online: 'Online', cheque: 'Cheque' };
export const receiptFileName = (p: Pick<FeePaymentDoc, 'receipt'>) => `receipt-${p.receipt}.pdf`;

export function receiptPdf(ws: WorkspaceDoc, invoice: FeeInvoiceDoc, p: FeePaymentDoc): Buffer {
  const money = (n: number) => formatMoney(n, invoice.currency);
  const place = ws.panel === 'education' ? instituteOf(ws) : null;
  const refund = p.type === 'refund';
  const heading = p.mistake ? 'REVERSAL OF A PAYMENT' : refund ? 'REFUND RECEIPT' : ws.panel === 'education' ? 'FEE RECEIPT' : 'PAYMENT RECEIPT';
  const t: PdfText[] = [];
  const lines: { y: number }[] = [];
  let y = 60;
  for (const l of wrap(ws.name, 420, 18).slice(0, 2)) {
    t.push({ x: 50, y, text: l, size: 18, bold: true });
    y += 22;
  }
  for (const l of [...wrap(place?.address ?? '', 480, 9).slice(0, 3), [place?.phone, place?.email].filter(Boolean).join('   ')].filter(Boolean)) {
    t.push({ x: 50, y, text: l, size: 9, grey: true });
    y += 13;
  }
  y += 8;
  lines.push({ y });
  y += 28;
  t.push({ x: 50, y, text: heading, size: 13, bold: true }, { x: 360, y, text: `No. ${p.receipt}`, size: 13, bold: true });
  y += 26;
  const row = (label: string, value: string, bold = false) => {
    const parts = wrap(value, 330);
    t.push({ x: 50, y, text: label, grey: true });
    for (const [i, part] of (parts.length ? parts : ['-']).entries()) t.push({ x: 200, y: y + i * 14, text: part, bold });
    y += 18 + Math.max(0, parts.length - 1) * 14;
  };
  row('Date', dayLabel(p.day));
  row(invoice.subjectType === 'student' ? 'Student' : 'Patient', invoice.subjectName, true);
  row('For', invoice.title);
  row('Bill no.', String(invoice.number));
  y += 4;
  lines.push({ y });
  y += 22;
  t.push({ x: 50, y, text: 'Item', grey: true }, { x: 430, y, text: 'Amount', grey: true });
  y += 18;
  const items = invoice.items.slice(0, 15);
  for (const i of items) {
    t.push({ x: 50, y, text: wrap(`${i.name}${i.quantity > 1 ? ` x ${i.quantity}` : ''}`, 360)[0] ?? '' }, { x: 430, y, text: money(i.price * i.quantity) });
    y += 16;
  }
  if (invoice.items.length > items.length) {
    t.push({ x: 50, y, text: `and ${invoice.items.length - items.length} more`, grey: true });
    y += 16;
  }
  for (const [label, n] of [['Discount', -invoice.discount], ['Late fee', invoice.lateFee]] as const) {
    if (!n) continue;
    t.push({ x: 50, y, text: label }, { x: 430, y, text: n < 0 ? `- ${money(-n)}` : money(n) });
    y += 16;
  }
  t.push({ x: 50, y, text: 'Bill total', bold: true }, { x: 430, y, text: money(invoice.total), bold: true });
  y += 12;
  lines.push({ y });
  y += 26;
  t.push({ x: 50, y, text: p.mistake ? 'Reversed' : refund ? 'Given back' : 'Received', size: 13, bold: true }, { x: 430, y, text: money(p.amount), size: 13, bold: true });
  y += 24;
  row('Paid by', METHOD[p.method] ?? p.method);
  if (p.reference) row('Reference', p.reference);
  row('Balance now', money(balanceOf(invoice)));
  if (p.by) row('Entered by', p.by);
  y += 14;
  t.push({ x: 50, y, text: 'This receipt was made by computer and needs no signature.', size: 8, grey: true });
  return writePdf(`Receipt ${p.receipt}`, t, lines);
}

/** Sends the receipt as a file. Only inside the 24-hour window: a file outside it needs its own template. */
export const sendReceiptFile = (ws: WorkspaceDoc, contact: ContactDoc, invoice: FeeInvoiceDoc, p: FeePaymentDoc, key: string): Promise<boolean> =>
  sendPdfFile(ws, contact, { data: () => receiptPdf(ws, invoice, p), fileName: receiptFileName(p), caption: `Receipt no. ${p.receipt}: ${formatMoney(p.amount, invoice.currency)} for ${invoice.title}` }, key);

/** A PDF as a WhatsApp file, inside the 24-hour window only. False when it was not sent. */
export async function sendPdfFile(ws: WorkspaceDoc, contact: ContactDoc, file: { data: () => Buffer; fileName: string; caption: string }, key: string): Promise<boolean> {
  if (!isInServiceWindow(contact)) return false;
  try {
    const conn = await getConnection(ws._id, true);
    if (conn?.status !== 'connected') return false;
    const id = await whatsappProvider().uploadMedia(credentialsOf(conn), { data: file.data(), mimeType: 'application/pdf', fileName: file.fileName });
    await queueOutboundMessage(ws, null, { to: contact.phoneE164, type: 'media', mediaType: 'document', id, filename: file.fileName, caption: file.caption }, key);
    return true;
  } catch (err) {
    logger.warn({ err, key }, 'Could not send a file');
    return false;
  }
}
