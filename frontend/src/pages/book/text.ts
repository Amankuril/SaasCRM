/** The words of the public booking pages. Customers choose the language here, not in the app's settings. */
export type Lang = 'en' | 'hi' | 'hinglish';
export const LANGS: { value: Lang; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'hi', label: 'हिन्दी' },
  { value: 'hinglish', label: 'Hinglish' },
];

const TEXT = {
  titleEducation: ['Book your demo or counselling', 'डेमो या काउंसलिंग बुक करें', 'Apna demo ya counselling book karein'],
  titleClinic: ["Book your doctor's appointment", 'डॉक्टर का अपॉइंटमेंट बुक करें', 'Doctor ka appointment book karein'],
  titleGeneral: ['Book your appointment', 'अपना अपॉइंटमेंट बुक करें', 'Apna appointment book karein'],
  book: ['Book', 'बुक करें', 'Book karein'],
  mine: ['My booking', 'मेरी बुकिंग', 'Meri booking'],
  language: ['Language', 'भाषा', 'Bhasha'],
  service: ['Service', 'सेवा', 'Service'],
  person: ['Person', 'व्यक्ति', 'Person'],
  dateTime: ['Date and time', 'तारीख और समय', 'Date aur time'],
  details: ['Your details', 'आपकी जानकारी', 'Aapki details'],
  askService: ['What do you need?', 'आपको क्या चाहिए?', 'Aapko kya chahiye?'],
  askPerson: ['Whom do you want to meet?', 'आप किससे मिलना चाहते हैं?', 'Aap kisse milna chahte hain?'],
  askDoctor: ['Which doctor do you want to see?', 'आप किस डॉक्टर से मिलना चाहते हैं?', 'Aap kis doctor se milna chahte hain?'],
  askDate: ['Pick a date', 'तारीख चुनें', 'Date chunein'],
  askTime: ['Pick a time', 'समय चुनें', 'Time chunein'],
  anyone: ['Anyone available', 'कोई भी उपलब्ध', 'Koi bhi available'],
  minutes: ['{n} min', '{n} मिनट', '{n} min'],
  free: ['free', 'निःशुल्क', 'free'],
  today: ['Today', 'आज', 'Aaj'],
  tomorrow: ['Tomorrow', 'कल', 'Kal'],
  moreDates: ['More dates', 'और तारीखें', 'Aur dates'],
  noTimes: ['No free time on this day. Please choose another date.', 'इस दिन कोई समय खाली नहीं है। कृपया दूसरी तारीख चुनें।', 'Is din koi time khali nahi hai. Please dusri date chunein.'],
  name: ['Your name', 'आपका नाम', 'Aapka naam'],
  phone: ['WhatsApp number', 'व्हाट्सऐप नंबर', 'WhatsApp number'],
  email: ['Email (optional)', 'ईमेल (वैकल्पिक)', 'Email (optional)'],
  note: ['Anything we should know? (optional)', 'कुछ बताना चाहेंगे? (वैकल्पिक)', 'Kuch batana chahenge? (optional)'],
  more: ['Add email or a note', 'ईमेल या नोट जोड़ें', 'Email ya note jodein'],
  reminders: ['WhatsApp reminders', 'व्हाट्सऐप रिमाइंडर', 'WhatsApp reminders'],
  before: ['{lead} before', '{lead} पहले', '{lead} pehle'],
  payHow: ['Payment', 'भुगतान', 'Payment'],
  payVisit: ['Pay at visit', 'आने पर भुगतान', 'Visit par payment'],
  payNow: ['Pay online now', 'अभी ऑनलाइन भुगतान', 'Abhi online payment'],
  confirm: ['Confirm booking', 'बुकिंग पक्की करें', 'Booking confirm karein'],
  confirmed: ['Booking confirmed', 'बुकिंग हो गई', 'Booking ho gayi'],
  received: ['Request received', 'अनुरोध मिल गया', 'Request mil gayi'],
  willConfirm: ['We will confirm it on WhatsApp soon.', 'हम जल्द ही व्हाट्सऐप पर पुष्टि करेंगे।', 'Hum jaldi WhatsApp par confirm karenge.'],
  with: ['{service} with {name}', '{service}, {name} के साथ', '{service}, {name} ke saath'],
  status: ['Status: {status}', 'स्थिति: {status}', 'Status: {status}'],
  reminderAt: ['WhatsApp reminder {lead} before: {when}', 'व्हाट्सऐप रिमाइंडर {lead} पहले: {when}', 'WhatsApp reminder {lead} pehle: {when}'],
  another: ['Book another', 'एक और बुक करें', 'Ek aur book karein'],
  manage: ['See or change this booking', 'बुकिंग देखें या बदलें', 'Booking dekhein ya badlein'],
  calendar: ['Add to Google Calendar', 'गूगल कैलेंडर में जोड़ें', 'Google Calendar mein jodein'],
  payLink: ['Pay {amount} online', '{amount} ऑनलाइन भुगतान करें', '{amount} online pay karein'],
  paid: ['Paid {amount}', '{amount} का भुगतान हो गया', '{amount} paid'],
  nothing: ['Nothing can be booked online right now. Please contact us.', 'अभी ऑनलाइन बुकिंग उपलब्ध नहीं है। कृपया हमसे संपर्क करें।', 'Abhi online booking available nahi hai. Please humse contact karein.'],
  onWhatsApp: ['Book on WhatsApp', 'व्हाट्सऐप पर बुक करें', 'WhatsApp par book karein'],
  parents: ['This meeting is for parents of our students. Confirm your registered WhatsApp number to see the teachers of your child.', 'यह मीटिंग हमारे छात्रों के अभिभावकों के लिए है। अपने बच्चे के शिक्षक देखने के लिए अपना पंजीकृत व्हाट्सऐप नंबर सत्यापित करें।', 'Yeh meeting hamare students ke parents ke liye hai. Apne bachche ke teachers dekhne ke liye registered WhatsApp number confirm karein.'],
  noTeachers: ['No teacher was found for this number. Please use the number registered with us, or contact us.', 'इस नंबर के लिए कोई शिक्षक नहीं मिला। कृपया पंजीकृत नंबर का उपयोग करें या हमसे संपर्क करें।', 'Is number ke liye koi teacher nahi mila. Please registered number use karein ya humse contact karein.'],
  teacherOf: ['Teacher of {names}', '{names} के शिक्षक', '{names} ke teacher'],
  askPhone: ['Enter the WhatsApp number you booked with. We will send you a code.', 'वह व्हाट्सऐप नंबर लिखें जिससे आपने बुकिंग की थी। हम एक कोड भेजेंगे।', 'Jis WhatsApp number se booking ki thi woh likhein. Hum ek code bhejenge.'],
  sendCode: ['Send code', 'कोड भेजें', 'Code bhejein'],
  codeSent: ['If this number is known to us, a 6-digit code is on its way to WhatsApp.', 'यदि यह नंबर हमारे पास है, तो 6 अंकों का कोड व्हाट्सऐप पर भेजा गया है।', 'Agar yeh number hamare paas hai, to 6-digit code WhatsApp par bheja gaya hai.'],
  noCode: ['No code? Send us any message on WhatsApp first, then ask for a new code.', 'कोड नहीं मिला? पहले हमें व्हाट्सऐप पर कोई संदेश भेजें, फिर नया कोड माँगें।', 'Code nahi mila? Pehle humein WhatsApp par koi message bhejein, phir naya code maangein.'],
  code: ['6-digit code', '6 अंकों का कोड', '6-digit code'],
  check: ['Show my booking', 'मेरी बुकिंग दिखाएँ', 'Meri booking dikhayein'],
  verify: ['Confirm number', 'नंबर सत्यापित करें', 'Number confirm karein'],
  newCode: ['Send a new code', 'नया कोड भेजें', 'Naya code bhejein'],
  otherNumber: ['Use another number', 'दूसरा नंबर इस्तेमाल करें', 'Dusra number use karein'],
  none: ['No booking was found for this number.', 'इस नंबर पर कोई बुकिंग नहीं मिली।', 'Is number par koi booking nahi mili.'],
  reschedule: ['Reschedule', 'समय बदलें', 'Time badlein'],
  cancel: ['Cancel booking', 'बुकिंग रद्द करें', 'Booking cancel karein'],
  sure: ['Cancel this booking?', 'क्या यह बुकिंग रद्द करें?', 'Yeh booking cancel karein?'],
  yesCancel: ['Yes, cancel it', 'हाँ, रद्द करें', 'Haan, cancel karein'],
  keep: ['Keep it', 'रहने दें', 'Rehne dein'],
  moveTo: ['Move to {when}', '{when} पर बदलें', '{when} par badlein'],
  back: ['Back', 'वापस', 'Wapas'],
  movedFrom: ['Moved from {when}', 'पहले {when} पर था', 'Pehle {when} par tha'],
  tooLate: ['It is too close to the time to change this here. Please contact us.', 'समय बहुत पास है, इसे यहाँ नहीं बदला जा सकता। कृपया हमसे संपर्क करें।', 'Time bahut paas hai, ise yahan nahi badla ja sakta. Please humse contact karein.'],
  moved: ['Your booking is moved.', 'आपकी बुकिंग का समय बदल गया है।', 'Aapki booking ka time badal gaya hai.'],
  cancelled: ['Your booking is cancelled.', 'आपकी बुकिंग रद्द हो गई है।', 'Aapki booking cancel ho gayi hai.'],
  linkOld: ['This link does not work any more. Enter your number to see your booking.', 'यह लिंक अब काम नहीं करता। अपनी बुकिंग देखने के लिए नंबर लिखें।', 'Yeh link ab kaam nahi karta. Apni booking dekhne ke liye number likhein.'],
  s_requested: ['Waiting for confirmation', 'पुष्टि बाकी है', 'Confirmation baaki hai'],
  s_scheduled: ['Booked', 'बुक है', 'Booked'],
  s_confirmed: ['Confirmed', 'पक्की है', 'Confirmed'],
  s_checked_in: ['Arrived', 'पहुँच गए', 'Pahunch gaye'],
  s_completed: ['Attended', 'पूरी हुई', 'Attended'],
  s_cancelled: ['Cancelled', 'रद्द', 'Cancelled'],
  s_no_show: ['Missed', 'नहीं आए', 'Missed'],
  e_SLOT_TAKEN: ['Sorry, this time was just taken. Please choose another one.', 'क्षमा करें, यह समय अभी किसी और ने ले लिया। कृपया दूसरा चुनें।', 'Sorry, yeh time abhi kisi aur ne le liya. Please dusra chunein.'],
  e_ALREADY_BOOKED: ['You already have an upcoming booking. Open "My booking" to see or change it.', 'आपकी एक बुकिंग पहले से है। उसे देखने या बदलने के लिए "मेरी बुकिंग" खोलें।', 'Aapki ek booking pehle se hai. Use dekhne ya badalne ke liye "Meri booking" kholein.'],
  e_RATE_LIMITED: ['Too many tries. Please wait a little and try again.', 'बहुत बार कोशिश हुई। कृपया थोड़ी देर बाद फिर करें।', 'Bahut baar try hua. Please thodi der baad phir karein.'],
  e_WRONG_CODE: ['This code is wrong or too old.', 'यह कोड गलत या पुराना है।', 'Yeh code galat ya purana hai.'],
  e_BOOKING_CLOSED: ['This booking can no longer be changed. Please make a new one.', 'यह बुकिंग अब बदली नहीं जा सकती। कृपया नई बुकिंग करें।', 'Yeh booking ab badli nahi ja sakti. Please nayi booking karein.'],
  e_PARENTS_ONLY: ['This meeting is for registered parents, with the teacher of their own child.', 'यह मीटिंग केवल पंजीकृत अभिभावकों के लिए, उनके बच्चे के शिक्षक के साथ है।', 'Yeh meeting sirf registered parents ke liye, unke bachche ke teacher ke saath hai.'],
} as const;
export type Key = keyof typeof TEXT;

const AT: Record<Lang, number> = { en: 0, hi: 1, hinglish: 2 };
export const say = (lang: Lang, key: Key, values: Record<string, string | number> = {}): string => TEXT[key][AT[lang]]!.replace(/\{(\w+)\}/g, (all, k: string) => (k in values ? String(values[k]) : all));
/** The words for an error code, if the page has its own. */
export const sayError = (lang: Lang, code: string): string | null => (`e_${code}` in TEXT ? say(lang, `e_${code}` as Key) : null);
export const sayStatus = (lang: Lang, status: string): string => (`s_${status}` in TEXT ? say(lang, `s_${status}` as Key) : status);

const locale = (lang: Lang) => (lang === 'hi' ? 'hi-IN' : 'en-IN');
export const whenText = (iso: string, tz: string, lang: Lang) => new Intl.DateTimeFormat(locale(lang), { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));
export const timeText = (iso: string, tz: string, lang: Lang) => new Intl.DateTimeFormat(locale(lang), { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));
export const dayText = (day: string, lang: Lang) => new Intl.DateTimeFormat(locale(lang), { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(`${day}T12:00:00Z`));
export const money = (amount: number, currency = 'INR') => new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: amount % 1 ? 2 : 0 }).format(amount);

/** "1 day", "2 hours", "45 minutes" in the chosen language. */
export function leadText(minutes: number, lang: Lang): string {
  const [n, unit] = minutes >= 1440 && minutes % 1440 === 0 ? [minutes / 1440, 0] : minutes >= 60 && minutes % 60 === 0 ? [minutes / 60, 1] : [minutes, 2];
  const one = n === 1;
  if (lang === 'hi') return `${n} ${['दिन', one ? 'घंटा' : 'घंटे', 'मिनट'][unit]}`;
  if (lang === 'hinglish') return `${n} ${['din', one ? 'ghanta' : 'ghante', 'minute'][unit]}`;
  return `${n} ${['day', 'hour', 'minute'][unit]}${one ? '' : 's'}`;
}
