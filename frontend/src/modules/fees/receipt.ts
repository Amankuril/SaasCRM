import { METHOD_LABEL, dayLabel, feeMoney, type FeeInvoice, type FeePayment } from './shared';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Opens a receipt in its own window and prints it. False when the browser blocked the window. */
export function printReceipt(business: string, i: FeeInvoice, p: FeePayment): boolean {
  const w = window.open('', '_blank', 'width=480,height=640');
  if (!w) return false;
  const refund = p.type === 'refund';
  const rows: [string, string][] = [
    ['Receipt no.', String(p.receipt)],
    ['Date', dayLabel(p.day)],
    [refund ? 'Paid back to' : 'Received from', i.subjectName],
    ['For', `${i.title} (bill #${i.number})`],
    ['Method', METHOD_LABEL[p.method]],
    ...(p.reference ? ([['Reference', p.reference]] as [string, string][]) : []),
    ['Bill total', feeMoney(i.total, i.currency)],
    ['Balance today', feeMoney(i.balance, i.currency)],
  ];
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Receipt ${p.receipt}</title><style>
    body{font:14px/1.5 system-ui,sans-serif;color:#111;max-width:420px;margin:32px auto;padding:0 16px}h1{font-size:20px;margin:0}p{margin:4px 0 16px;color:#555}
    table{width:100%;border-collapse:collapse}td{padding:8px 0;border-bottom:1px solid #ddd;vertical-align:top}td+td{text-align:right}.sum td{font-size:18px;font-weight:600;border:0;padding-top:16px}</style></head>
    <body><h1>${esc(business)}</h1><p>${refund ? 'Refund receipt' : 'Payment receipt'}</p><table>${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}
    <tr class="sum"><td>${refund ? 'Refunded' : 'Received'}</td><td>${esc(feeMoney(p.amount, i.currency))}</td></tr></table></body></html>`);
  w.document.close();
  w.focus();
  w.print();
  return true;
}
