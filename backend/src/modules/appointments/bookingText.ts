/** What customers read about their bookings, in the three languages a business can choose. */
export const BOOKING_LANGUAGES = ['en', 'hi', 'hinglish'] as const;
export type BookingLanguage = (typeof BOOKING_LANGUAGES)[number];

export const languageOf = (...wanted: (string | null | undefined)[]): BookingLanguage => (wanted.find((l) => BOOKING_LANGUAGES.includes(l as BookingLanguage)) as BookingLanguage | undefined) ?? 'en';

/**
 * WhatsApp allows 20 characters on a button and 24 on a list row.
 * Buttons that carry a booking id are never read as words, so they may start with any word.
 */
const WORDS = {
  appointment: { en: 'appointment', hi: 'अपॉइंटमेंट', hinglish: 'appointment' },
  booked: { en: 'Your appointment is booked: {what}.', hi: 'आपकी बुकिंग हो गई है: {what}।', hinglish: 'Aapki booking ho gayi hai: {what}.' },
  rescheduled: { en: 'Your appointment is moved: {what}.', hi: 'आपकी बुकिंग का समय बदल गया है: {what}।', hinglish: 'Aapki booking ka time badal gaya hai: {what}.' },
  cancelled: { en: 'Your appointment is cancelled: {what}.', hi: 'आपकी बुकिंग रद्द हो गई है: {what}।', hinglish: 'Aapki booking cancel ho gayi hai: {what}.' },
  requested: { en: 'We received your request: {what}. We will confirm it soon.', hi: 'आपका अनुरोध मिल गया है: {what}। हम जल्द ही पुष्टि करेंगे।', hinglish: 'Aapki request mil gayi hai: {what}. Hum jaldi confirm karenge.' },
  what: { en: '{service} on {when}', hi: '{service}, {when}', hinglish: '{service}, {when}' },
  whatWith: { en: '{service} with {staff} on {when}', hi: '{staff} के साथ {service}, {when}', hinglish: '{staff} ke saath {service}, {when}' },
  manage: { en: 'See or change it here: {link}', hi: 'यहाँ देखें या बदलें: {link}', hinglish: 'Yahan dekhein ya badlein: {link}' },
  reminder: { en: 'Hi {name}, a reminder: your {service} is on {when}. Can you make it?', hi: 'नमस्ते {name}, याद दिला दें: आपकी {service} {when} को है। क्या आप आ पाएँगे?', hinglish: 'Hi {name}, reminder: aapki {service} {when} ko hai. Kya aap aa payenge?' },
  confirm: { en: 'Confirm', hi: 'पक्का है', hinglish: 'Confirm' },
  reschedule: { en: 'Reschedule', hi: 'समय बदलें', hinglish: 'Time badlein' },
  cancel: { en: 'Cancel', hi: 'रद्द करें', hinglish: 'Cancel karein' },
  thanks: { en: 'Thank you! Your {service} on {when} is confirmed. See you soon.', hi: 'धन्यवाद! {when} की आपकी {service} पक्की है। जल्द मिलते हैं।', hinglish: 'Thank you! {when} ki aapki {service} confirm hai. Jaldi milte hain.' },
  cancelledRebook: { en: 'Your appointment is cancelled. To book again, use: {link}', hi: 'आपकी बुकिंग रद्द हो गई है। दोबारा बुक करने के लिए: {link}', hinglish: 'Aapki booking cancel ho gayi hai. Dobara book karne ke liye: {link}' },
  pickNew: { en: 'No problem. Pick a new time here: {link} — or our team will call you shortly.', hi: 'कोई बात नहीं। नया समय यहाँ चुनें: {link} — या हमारी टीम आपको कॉल करेगी।', hinglish: 'Koi baat nahi. Naya time yahan chunein: {link} — ya hamari team aapko call karegi.' },
  closed: { en: 'This appointment can no longer be changed.', hi: 'इस बुकिंग को अब बदला नहीं जा सकता।', hinglish: 'Yeh booking ab badli nahi ja sakti.' },
  tooLate: { en: 'Your appointment is too close to change here. Please call us.', hi: 'समय बहुत पास है, इसलिए यहाँ बदलाव नहीं हो सकता। कृपया हमें कॉल करें।', hinglish: 'Time bahut paas hai, isliye yahan change nahi ho sakta. Please humein call karein.' },
  code: { en: '{code} is your code to see your booking at {business}. It works for 10 minutes. Do not share it.', hi: '{business} की बुकिंग देखने का आपका कोड {code} है। यह 10 मिनट तक चलेगा। इसे किसी को न बताएँ।', hinglish: '{business} ki booking dekhne ka aapka code {code} hai. Yeh 10 minute chalega. Kisi ko na batayein.' },
  askService: { en: 'What would you like to book?', hi: 'आप क्या बुक करना चाहते हैं?', hinglish: 'Aap kya book karna chahte hain?' },
  chooseService: { en: 'Choose service', hi: 'सेवा चुनें', hinglish: 'Service chunein' },
  askStaff: { en: 'Who would you like to see?', hi: 'आप किससे मिलना चाहते हैं?', hinglish: 'Aap kisse milna chahte hain?' },
  choose: { en: 'Choose', hi: 'चुनें', hinglish: 'Chunein' },
  anyone: { en: 'Anyone available', hi: 'कोई भी उपलब्ध', hinglish: 'Koi bhi available' },
  askDay: { en: 'Which day works for you?', hi: 'आपके लिए कौन सा दिन ठीक है?', hinglish: 'Aapke liye kaunsa din theek hai?' },
  chooseDate: { en: 'Choose date', hi: 'तारीख चुनें', hinglish: 'Date chunein' },
  askTime: { en: 'Pick a time.', hi: 'समय चुनें।', hinglish: 'Time chunein.' },
  chooseTime: { en: 'Choose time', hi: 'समय चुनें', hinglish: 'Time chunein' },
  moreDates: { en: 'More dates', hi: 'और तारीखें', hinglish: 'Aur dates' },
  moreTimes: { en: 'More times', hi: 'और समय', hinglish: 'Aur times' },
  askMove: { en: 'Your {what}. Which day works better?', hi: 'आपकी बुकिंग: {what}। कौन सा दिन बेहतर रहेगा?', hinglish: 'Aapki booking: {what}. Kaunsa din better rahega?' },
  askCancel: { en: 'Cancel your {what}?', hi: 'क्या यह बुकिंग रद्द करें: {what}?', hinglish: 'Kya yeh booking cancel karein: {what}?' },
  pleaseCancel: { en: 'Please cancel', hi: 'रद्द कर दें', hinglish: 'Cancel kar dein' },
  keep: { en: 'Keep it', hi: 'रहने दें', hinglish: 'Rehne dein' },
  kept: { en: 'Your appointment stays as it is: {what}.', hi: 'आपकी बुकिंग वैसी ही है: {what}।', hinglish: 'Aapki booking waisi hi hai: {what}.' },
  none: { en: 'You have no upcoming appointment.', hi: 'आपकी कोई आने वाली बुकिंग नहीं है।', hinglish: 'Aapki koi aane wali booking nahi hai.' },
  mine: { en: 'Your bookings:', hi: 'आपकी बुकिंग:', hinglish: 'Aapki bookings:' },
  noTime: { en: 'Sorry, there is no free time right now. Our team will get back to you.', hi: 'क्षमा करें, अभी कोई समय खाली नहीं है। हमारी टीम आपसे संपर्क करेगी।', hinglish: 'Sorry, abhi koi time khali nahi hai. Hamari team aapse contact karegi.' },
  offerLeave: { en: 'Hi {name}, we are sorry: we cannot see you for your {what}. Please choose a new time.', hi: 'नमस्ते {name}, क्षमा करें: {what} को हम उपलब्ध नहीं हैं। कृपया नया समय चुनें।', hinglish: 'Hi {name}, sorry: {what} ko hum available nahi hain. Please naya time chunein.' },
  offerNoShow: { en: 'Hi {name}, we missed you on {when}. To choose a new time: {link}', hi: 'नमस्ते {name}, {when} को आप नहीं आ पाए। नया समय चुनें: {link}', hinglish: 'Hi {name}, {when} ko aap nahi aa paye. Naya time chunein: {link}' },
  parentsOnly: { en: 'This meeting is for parents of our present students, with the teacher of their child. Please contact us to book it.', hi: 'यह मीटिंग केवल हमारे मौजूदा छात्रों के अभिभावकों के लिए है। कृपया हमसे संपर्क करें।', hinglish: 'Yeh meeting sirf hamare students ke parents ke liye hai. Please humse contact karein.' },
  gone: { en: 'Sorry, this service can no longer be booked.', hi: 'क्षमा करें, यह सेवा अब बुक नहीं हो सकती।', hinglish: 'Sorry, yeh service ab book nahi ho sakti.' },
  askRemind: { en: 'When should we remind you?', hi: 'हम आपको कब याद दिलाएँ?', hinglish: 'Hum aapko kab yaad dilayein?' },
  chooseRemind: { en: 'Choose reminder', hi: 'रिमाइंडर चुनें', hinglish: 'Reminder chunein' },
  allRemind: { en: 'All reminders', hi: 'सभी रिमाइंडर', hinglish: 'Sabhi reminders' },
  skipRemind: { en: 'Skip reminders', hi: 'रिमाइंडर नहीं चाहिए', hinglish: 'Reminder nahi chahiye' },
  before: { en: '{lead} before', hi: '{lead} पहले', hinglish: '{lead} pehle' },
  check: { en: 'Please check your booking:', hi: 'कृपया अपनी बुकिंग देख लें:', hinglish: 'Please apni booking check karein:' },
  lService: { en: 'Service', hi: 'सेवा', hinglish: 'Service' },
  lWith: { en: 'With', hi: 'किसके साथ', hinglish: 'Kiske saath' },
  lWhen: { en: 'When', hi: 'कब', hinglish: 'Kab' },
  lName: { en: 'Name', hi: 'नाम', hinglish: 'Naam' },
  lWhere: { en: 'Where', hi: 'कहाँ', hinglish: 'Kahan' },
  lReminder: { en: 'Reminder', hi: 'रिमाइंडर', hinglish: 'Reminder' },
  noReminder: { en: 'none', hi: 'नहीं', hinglish: 'nahi' },
  bookIt: { en: 'Book it', hi: 'बुक करें', hinglish: 'Book karein' },
  otherTime: { en: 'Other time', hi: 'दूसरा समय', hinglish: 'Dusra time' },
  startOver: { en: 'Start over', hi: 'फिर से शुरू करें', hinglish: 'Phir se shuru' },
  taken: { en: 'Sorry, that time is no longer free. ', hi: 'क्षमा करें, वह समय अब खाली नहीं है। ', hinglish: 'Sorry, woh time ab khali nahi hai. ' },
  full: { en: 'Sorry, {day} is fully booked. ', hi: 'क्षमा करें, {day} को कोई समय खाली नहीं है। ', hinglish: 'Sorry, {day} ko koi time khali nahi hai. ' },
  askWhichCancel: { en: 'Which appointment do you want to cancel?', hi: 'आप कौन सी बुकिंग रद्द करना चाहते हैं?', hinglish: 'Aap kaunsi booking cancel karna chahte hain?' },
  askWhichMove: { en: 'Which appointment do you want to move?', hi: 'आप किस बुकिंग का समय बदलना चाहते हैं?', hinglish: 'Aap kis booking ka time badalna chahte hain?' },
  newTime: { en: 'Choose new time', hi: 'नया समय चुनें', hinglish: 'Naya time chunein' },
} as const satisfies Record<string, Record<BookingLanguage, string>>;
export type BookingWord = keyof typeof WORDS;

export function say(lang: BookingLanguage, key: BookingWord, values: Record<string, string> = {}): string {
  return WORDS[key][lang].replace(/\{(\w+)\}/g, (all, k: string) => values[k] ?? all);
}

export function whenText(at: Date, tz: string, lang: BookingLanguage): string {
  return new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(at);
}

/** "1 day", "2 hours", "45 minutes". */
export function leadText(minutes: number, lang: BookingLanguage): string {
  const [n, unit] = minutes >= 1440 && minutes % 1440 === 0 ? [minutes / 1440, 'day'] : minutes >= 60 && minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute'];
  if (lang === 'hi') return `${n} ${{ day: 'दिन', hour: n === 1 ? 'घंटा' : 'घंटे', minute: 'मिनट' }[unit as 'day']}`;
  if (lang === 'hinglish') return `${n} ${{ day: 'din', hour: n === 1 ? 'ghanta' : 'ghante', minute: 'minute' }[unit as 'day']}`;
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

/** A clinic never names the treatment in a message: someone else may read the phone. */
export const spokenService = (ws: { panel?: string | null }, service: string, lang: BookingLanguage): string => (ws.panel === 'clinic' ? say(lang, 'appointment') : service);
