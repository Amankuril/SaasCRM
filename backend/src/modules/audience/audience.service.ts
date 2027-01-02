import { AiCall, AiCallConsent, AiCallRun } from '../aicalls/aicalls.model.js';
import type { Types } from 'mongoose';
import { Contact } from '../contacts/contact.model.js';
import { Conversation } from '../inbox/conversation.model.js';
import { ConversationNote } from '../inbox/note.model.js';
import { Message } from '../messages/message.model.js';
import { deleteChatMedia } from '../messages/messageMedia.service.js';
import { FollowUp } from './followUp.model.js';

/** Removes people and their conversation history, notes and follow-ups from a workspace. */
export async function deleteContactsData(workspaceId: Types.ObjectId, contactIds: Types.ObjectId[]): Promise<number> {
  const contactId = { $in: contactIds };
  await deleteChatMedia(workspaceId, contactIds);
  await Promise.all([
    Message.deleteMany({ workspaceId, contactId }),
    ConversationNote.deleteMany({ workspaceId, contactId }),
    Conversation.deleteMany({ workspaceId, contactId }),
    FollowUp.deleteMany({ workspaceId, contactId }),
    AiCall.deleteMany({ workspaceId, contactId }),
    AiCallConsent.deleteMany({ workspaceId, contactId }),
    AiCallRun.updateMany({ workspaceId, contactIds: contactId }, { $pullAll: { contactIds } }),
  ]);
  return (await Contact.deleteMany({ workspaceId, _id: contactId })).deletedCount;
}
