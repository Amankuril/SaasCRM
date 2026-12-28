import { Types } from 'mongoose';
import { onDomainEvents } from '../events/domainEvents.js';
import { Contact } from '../contacts/contact.model.js';
import { RmIntegration, RmRule } from './rm.model.js';
import { queueLeadPush } from './rm.push.js';
import { runRules } from './rm.automation.js';

/**
 * New contacts made in Zeta Connect (ads lead forms, website forms, WhatsApp,
 * API, online booking) go into RMDialer's calling list and run "New lead" rules.
 * Contacts that came from RMDialer itself, imports and broadcasts do not.
 */
const NOT_LEADS = new Set(['rmdialer', 'calling', 'manual', 'manual_send', 'date_reminder', 'google_sheets', 'import', 'csv_import', 'broadcast']);

onDomainEvents(
  async (workspaceId: Types.ObjectId, events) => {
    for (const e of events) {
      if (e.type !== 'contact.created' || NOT_LEADS.has(e.source ?? '')) continue;
      const contactId = new Types.ObjectId(e.contactId);
      // Already a calling lead that just joined Audience: nothing new for the callers.
      if (await Contact.exists({ _id: contactId, workspaceId, 'rm.callCount': { $gt: 0 } })) continue;
      await queueLeadPush(workspaceId, contactId, 'create');
      const contact = await Contact.findOne({ _id: contactId, workspaceId });
      if (contact) await runRules(workspaceId, 'new_lead', { contact, eventKey: `lead-${contact._id}` });
    }
  },
  async (workspaceId) => !!(await RmIntegration.exists({ workspaceId, status: { $ne: 'paused' } })) || !!(await RmRule.exists({ workspaceId, trigger: 'new_lead', active: true })),
);
