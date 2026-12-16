import { Schema, model } from 'mongoose';

/**
 * The two-step verification PIN a number was last registered with, kept (encrypted) by
 * phone number id so it outlives Disconnect: Meta keeps the PIN on the number, and a
 * reconnect has to register with the same one. Never sent to the browser.
 */
const registrationPinSchema = new Schema(
  {
    phoneNumberId: { type: String, required: true, unique: true },
    pinEncrypted: { type: String, required: true },
  },
  { timestamps: true },
);

export const RegistrationPin = model('RegistrationPin', registrationPinSchema);
