import type { Types } from 'mongoose';
import { listStages } from '../audience/stage.service.js';
import { ContactEvent } from '../contacts/contactEvent.model.js';
import { setStageWithEvents } from '../contacts/contactEvents.js';
import { Contact } from '../contacts/contact.model.js';
import { Workspace } from '../workspaces/workspace.model.js';
import { publish } from '../../realtime/bus.js';

const ORDER = ['new', 'contacted', 'booked', 'visited', 'treatment_plan', 'converted'];

/** Moves a lead forward in the clinic pipeline, never back. A stage the clinic removed or made itself is left alone. */
export async function advanceLead(workspaceId: Types.ObjectId, contactId: Types.ObjectId, to: 'booked' | 'visited' | 'treatment_plan' | 'converted'): Promise<void> {
  const contact = await Contact.findOne({ _id: contactId, workspaceId }).select('lifecycleStage').lean();
  if (!contact) return;
  const from = contact.lifecycleStage;
  // Someone who was lost and comes back starts moving again.
  if (from !== 'lost' && (!ORDER.includes(from) || ORDER.indexOf(from) >= ORDER.indexOf(to))) return;
  if (!(await listStages(workspaceId)).some((s) => s.key === to)) return;
  if (!(await setStageWithEvents(workspaceId, { workspaceId, _id: contactId, lifecycleStage: from }, to))) return;
  await ContactEvent.create({ workspaceId, contactId, type: 'stage_changed', from, to });
  publish(String(workspaceId), { type: 'contacts.changed' });
}

/** Bookings from any channel move the lead, in clinic workspaces only. */
export async function leadFollowsAppointment(workspaceId: Types.ObjectId, contactId: Types.ObjectId, status: string, isNew: boolean): Promise<void> {
  if (!(await Workspace.exists({ _id: workspaceId, panel: 'clinic' }))) return;
  publish(String(workspaceId), { type: 'panel.changed' });
  const to = status === 'completed' || status === 'checked_in' ? 'visited' : isNew && ['requested', 'scheduled', 'confirmed'].includes(status) ? 'booked' : null;
  if (to) await advanceLead(workspaceId, contactId, to);
}
