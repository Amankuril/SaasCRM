import type { AppointmentSource, AppointmentStatus } from '../../lib/api';

export const SOURCE_LABEL: Record<AppointmentSource, string> = { ai_assistant: 'AI assistant', flow: 'Flow', manual: 'Added by team', api: 'API', booking_page: 'Booking page', calling: 'Calling', whatsapp: 'WhatsApp' };

/** One colour per status, the same in the list and on every calendar. `dot` is for the legend. */
export const STATUS: Record<AppointmentStatus, { label: string; tone: string; dot: string }> = {
  requested: { label: 'Requested', tone: 'bg-amber-50 text-amber-800 ring-amber-200', dot: 'bg-amber-500' },
  scheduled: { label: 'Scheduled', tone: 'bg-sky-50 text-sky-700 ring-sky-200', dot: 'bg-sky-500' },
  confirmed: { label: 'Confirmed', tone: 'bg-emerald-50 text-emerald-700 ring-emerald-200', dot: 'bg-emerald-500' },
  checked_in: { label: 'Arrived', tone: 'bg-emerald-600 text-white ring-emerald-700', dot: 'bg-emerald-600' },
  completed: { label: 'Done', tone: 'bg-slate-200 text-slate-700 ring-slate-300', dot: 'bg-slate-400' },
  cancelled: { label: 'Cancelled', tone: 'bg-red-50 text-red-700 ring-red-200', dot: 'bg-red-500' },
  no_show: { label: 'No-show', tone: 'bg-slate-800 text-white ring-slate-700', dot: 'bg-slate-800' },
};
