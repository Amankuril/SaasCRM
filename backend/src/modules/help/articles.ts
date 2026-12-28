/**
 * Help Center content. The single place for it, so other features (such as an assistant)
 * can answer from the same text.
 */

export const HELP_CATEGORIES = [
  { id: 'start', label: 'Getting started' },
  { id: 'messages', label: 'Chats and templates' },
  { id: 'campaigns', label: 'Contacts and campaigns' },
  { id: 'automation', label: 'Automation' },
  { id: 'account', label: 'Account and billing' },
] as const;

export interface HelpArticle {
  id: string;
  category: (typeof HELP_CATEGORIES)[number]['id'];
  kind: 'guide' | 'faq';
  title: string;
  /** Short answer or introduction. */
  text: string;
  steps?: string[];
  /** Shown after the steps. */
  note?: string;
  /** Page of the app this is about, under the workspace. */
  link?: { to: string; label: string };
}

export const HELP_ARTICLES: HelpArticle[] = [
  {
    id: 'connect-whatsapp',
    category: 'start',
    kind: 'guide',
    title: 'Connect your WhatsApp number',
    text: 'You need a Facebook account that manages your business, and the phone that receives the verification code. Only the workspace owner can connect a number.',
    steps: [
      'Open WhatsApp in the menu.',
      'Click "Connect WhatsApp with Facebook". If the number is used in the WhatsApp Business app, click "My number is on the WhatsApp Business app" instead.',
      'Log in with Facebook and choose your business portfolio and WhatsApp Business account.',
      'Choose or add your number and finish every step until the window closes.',
      'Check that the page shows "Connected", then send yourself a test message from the same page.',
    ],
    note: 'If you are shown a two-step verification PIN, save it. Meta asks for it when a number is moved.',
    link: { to: 'whatsapp', label: 'Open WhatsApp' },
  },
  {
    id: 'number-ineligible',
    category: 'start',
    kind: 'faq',
    title: 'My number is not listed, or Facebook shows it as "Ineligible"',
    text: 'The number is usually already used somewhere else: in the WhatsApp Business app, in another business portfolio, or with another provider. Log in with the Facebook account that manages the portfolio that owns the number, and choose the WhatsApp Business account that already has it. For a number on the WhatsApp Business app, use the second button on the WhatsApp page. Do not delete the number or its account to fix this; contact us first.',
    link: { to: 'whatsapp', label: 'Open WhatsApp' },
  },
  {
    id: 'add-contacts',
    category: 'campaigns',
    kind: 'guide',
    title: 'Import contacts from a file',
    text: 'Use a CSV file with one contact per row. Phone numbers should include the country code.',
    steps: ['Open Broadcasts, then Contact lists.', 'Create a list, or open one you already have.', 'Choose to import a file and select your CSV.', 'Match the columns to name, phone and other fields.', 'Confirm the import and check the result for rows that were skipped.'],
    note: 'Only add people who agreed to receive messages from you. Complaints and blocks lower your quality rating.',
    link: { to: 'broadcast', label: 'Open contact lists' },
  },
  {
    id: 'first-campaign',
    category: 'campaigns',
    kind: 'guide',
    title: 'Send your first campaign',
    text: 'A campaign sends one approved template to many contacts.',
    steps: ['Open Broadcasts, then Create campaign.', 'Give the campaign a name.', 'Select the audience: a contact list, a segment or a filter.', 'Choose an approved template and fill in its variables.', 'Send now, or choose a date and time.', 'Review the summary and launch.'],
    note: 'Delivered, read and failed counts appear on the campaign page as WhatsApp reports them.',
    link: { to: 'broadcast/campaigns/new', label: 'Create campaign' },
  },
  {
    id: 'campaign-failed',
    category: 'campaigns',
    kind: 'faq',
    title: 'Why did some campaign messages fail?',
    text: 'Open the campaign to see the reason WhatsApp gave for each contact. Common reasons: the number is not on WhatsApp, WhatsApp limited marketing messages to that person, your daily messaging limit was reached, or there is no working payment method in your Meta account.',
    link: { to: 'broadcast/campaigns', label: 'Open campaigns' },
  },
  {
    id: 'create-template',
    category: 'messages',
    kind: 'guide',
    title: 'Create a template and get it approved',
    text: 'WhatsApp must approve a template before you can send it.',
    steps: ['Open Templates and create a new one.', 'Choose the type, category and language.', 'Write the message. Add an example for every variable such as {{1}}.', 'Upload the header image, video or PDF if you use one.', 'Submit it and wait for approval. The status updates by itself.'],
    note: 'If a template is rejected, the reason is shown on it. Edit the text and submit it again.',
    link: { to: 'templates/new', label: 'Create template' },
  },
  {
    id: 'template-media',
    category: 'messages',
    kind: 'faq',
    title: 'Do I have to upload the template image every time?',
    text: 'No. The image, video or PDF you upload while creating a template is saved with it and sent automatically in chats, campaigns and automations. Use "Change media" to send a different file. For a template made outside this app you may be asked once; keep "Save with this template" ticked and it is reused after that.',
    link: { to: 'templates', label: 'Open templates' },
  },
  {
    id: 'window-24h',
    category: 'messages',
    kind: 'faq',
    title: 'Why can I only send a template to this customer?',
    text: 'WhatsApp allows free-form messages only within 24 hours of the customer\u2019s last message. After that you need an approved template. When the customer replies, the 24 hours start again.',
    link: { to: 'inbox', label: 'Open inbox' },
  },
  {
    id: 'no-incoming',
    category: 'messages',
    kind: 'faq',
    title: 'Customer messages do not appear in the inbox',
    text: 'Open WhatsApp and check that the number shows "Connected" and that "Last webhook" has a recent time. If it says "None yet" although customers have written, send us a request with your number and we will check the connection with Meta.',
    link: { to: 'whatsapp', label: 'Open WhatsApp' },
  },
  {
    id: 'opt-out',
    category: 'campaigns',
    kind: 'faq',
    title: 'How do customers stop receiving messages?',
    text: 'A customer who replies STOP or UNSUBSCRIBE is marked as opted out, and campaigns skip them.',
  },
  {
    id: 'keyword-trigger',
    category: 'automation',
    kind: 'guide',
    title: 'Reply automatically to a keyword',
    text: 'For example, send your price list when a customer writes "price".',
    steps: ['Open Keyword triggers and create one.', 'Add the words customers may write.', 'Choose what to send: a message, a template, a form or a flow.', 'Save it and switch it on.', 'Write the keyword from another phone to test it.'],
    link: { to: 'auto-replies', label: 'Open keyword triggers' },
  },
  {
    id: 'flow-builder',
    category: 'automation',
    kind: 'guide',
    title: 'Build a chat flow',
    text: 'A flow asks questions, branches on the answers and can hand the chat to your team.',
    steps: ['Open Flow builder and create a flow.', 'Drag steps onto the canvas and connect them.', 'Fix anything marked as a problem.', 'Publish the flow.'],
    link: { to: 'flows', label: 'Open flow builder' },
  },
  {
    id: 'book-on-whatsapp',
    category: 'automation',
    kind: 'guide',
    title: 'Let customers book appointments on WhatsApp',
    text: 'Customers choose a free day and time in the chat. They can also move or cancel their appointment. The same time is never given twice.',
    steps: ['Open Customers, then Appointments, then Booking setup.', 'Add your staff, services, working hours and holidays.', 'Turn on the confirmation and the reminders, and choose an approved template for each.', 'Open Keyword triggers and create one with the action "Appointment", or add the "Book Appt." step to a flow.', 'Write the keyword from another phone to test it.'],
    link: { to: 'audience/appointments/setup', label: 'Open booking setup' },
  },
  {
    id: 'google-calendar',
    category: 'automation',
    kind: 'guide',
    title: 'Connect Google Calendar',
    text: 'Appointments booked in the inbox, a flow or the Appointments page then become events in your calendar. If you move or delete such an event in Google, the appointment changes here after a few minutes. Times when your calendar is busy are not offered to customers.',
    steps: ['Open Integrations, then Google Calendar.', 'Click "Connect Google Calendar" and choose your Google account.', 'Allow the calendar permission that Google asks for.', 'Choose the calendar and save.'],
    link: { to: 'integrations/google-calendar', label: 'Open Google Calendar' },
  },
  {
    id: 'devices',
    category: 'account',
    kind: 'faq',
    title: 'Can I use my account on two devices?',
    text: 'Yes. You can stay logged in on two devices at the same time, or more if your provider allows it. When the limit is reached, the login asks which device to log out. You can see and log out your devices under Settings, Security.',
    link: { to: 'settings', label: 'Open settings' },
  },
  {
    id: 'wallet',
    category: 'account',
    kind: 'faq',
    title: 'What is the wallet for?',
    text: 'The wallet pays for your plan here. Add money on the Billing page and choose "Pay from wallet" on a plan; it then renews from the balance. The wallet does not pay Meta for WhatsApp messages.',
    link: { to: 'billing', label: 'Open billing' },
  },
  {
    id: 'message-charges',
    category: 'account',
    kind: 'faq',
    title: 'Who charges me for WhatsApp messages?',
    text: 'Meta charges your own WhatsApp Business account directly, using the payment method you added in Meta. The subscription you pay here is separate and is only for this software.',
    link: { to: 'reports/message-pricing', label: 'Open message pricing' },
  },
  {
    id: 'forgot-password',
    category: 'account',
    kind: 'faq',
    title: 'I forgot my password',
    text: 'On the login page click "Forgot password?", enter your email and type the code we send you. Changing the password logs out every device.',
  },
];
