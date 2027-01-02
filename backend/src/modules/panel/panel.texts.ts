import type { PanelMessageKey } from './panel.messages.js';

/** The languages of the ready texts. Hinglish is Hindi in Latin letters, the way most families write on WhatsApp. */
export const LANGUAGES = ['en', 'hinglish', 'hi'] as const;
export type TextLanguage = (typeof LANGUAGES)[number];

const EN = 'Thank you,\n{{business}} team';
const HG = 'Dhanyawad,\n{{business}} team';
const HI = 'धन्यवाद,\n{{business}} टीम';
const ASK = { en: 'If you have any question, please reply here.', hinglish: 'Koi sawal ho to yahin reply karein.', hi: 'कोई सवाल हो तो यहीं जवाब दें।' };

const text = (...parts: string[]) => parts.join('\n\n');

/**
 * The ready wording of every message, used inside the 24-hour window and for the templates sent to Meta.
 * Meta's rules hold for all of them: every value once, no value at the start or the end, and more than two
 * words for each value. parentWords.test.ts checks that. A line whose values are all empty is left out.
 */
export const TEXTS: Record<PanelMessageKey, Record<TextLanguage, string>> = {
  fee_due: {
    en: text('Hello {{name}},', 'This is a gentle reminder: {{amount}} for {{title}} is due on {{date}}.', 'To pay: {{link}}', 'Already paid? Then please ignore this message.', EN),
    hinglish: text('Namaste {{name}} ji,', 'Ek chhota sa reminder: {{title}} ke {{amount}} jama karne ki last date {{date}} hai.', 'Payment ke liye: {{link}}', 'Agar aap payment kar chuke hain to is message par dhyan na dein.', HG),
    hi: text('नमस्ते {{name}} जी,', 'एक छोटा सा रिमाइंडर: {{title}} के {{amount}} जमा करने की आखिरी तारीख {{date}} है।', 'पेमेंट के लिए: {{link}}', 'अगर आप पेमेंट कर चुके हैं तो इस मैसेज पर ध्यान न दें।', HI),
  },
  fee_receipt: {
    en: text('Hello {{name}},', 'We have received your payment. Thank you!', 'Amount: {{amount}}\nFor: {{title}}\nReceipt no.: {{receipt}}\nStill to pay: {{balance}}', EN),
    hinglish: text('Namaste {{name}} ji,', 'Aapka payment hamein mil gaya hai. Dhanyawad!', 'Amount: {{amount}}\nKiske liye: {{title}}\nReceipt no.: {{receipt}}\nAb baaki: {{balance}}', HG),
    hi: text('नमस्ते {{name}} जी,', 'आपका पेमेंट हमें मिल गया है। धन्यवाद!', 'रकम: {{amount}}\nकिसके लिए: {{title}}\nरसीद नं.: {{receipt}}\nअब बाकी: {{balance}}', HI),
  },
  autopay_link: {
    en: text('Hello {{name}},', 'You can now let {{business}} collect the bills of {{person}} by UPI AutoPay, up to {{limit}} each time. You will not have to remember the dates any more.', 'To approve it: {{link}}', 'You pay Rs 1 to approve. Your UPI app tells you before every payment, and you can cancel at any time.'),
    hinglish: text('Namaste {{name}} ji,', 'Ab {{business}} mein {{person}} ke bill UPI AutoPay se apne aap bhare ja sakte hain, har baar zyada se zyada {{limit}}. Date yaad rakhne ki zaroorat nahi.', 'Chalu karne ke liye: {{link}}', 'Chalu karne par Rs 1 lagega. Har payment se pehle aapka UPI app aapko batayega, aur aap ise kabhi bhi band kar sakte hain.'),
    hi: text('नमस्ते {{name}} जी,', 'अब {{business}} में {{person}} के बिल UPI AutoPay से अपने आप भरे जा सकते हैं, हर बार ज़्यादा से ज़्यादा {{limit}}। तारीख याद रखने की ज़रूरत नहीं।', 'चालू करने के लिए: {{link}}', 'चालू करने पर 1 रुपया लगेगा। हर पेमेंट से पहले आपका UPI ऐप आपको बताएगा, और आप इसे कभी भी बंद कर सकते हैं।'),
  },
  lead_welcome: {
    en: text('Hello {{name}},', 'Thank you for contacting {{business}}. We are happy to help you.', 'Please write your question here. Our team will reply soon.'),
    hinglish: text('Namaste {{name}} ji,', '{{business}} se sampark karne ke liye dhanyawad. Humein aapki madad karke khushi hogi.', 'Apna sawal yahin likh dein. Hamari team jaldi reply karegi.'),
    hi: text('नमस्ते {{name}} जी,', '{{business}} से संपर्क करने के लिए धन्यवाद। हमें आपकी मदद करके खुशी होगी।', 'अपना सवाल यहीं लिख दें। हमारी टीम जल्दी जवाब देगी।'),
  },
  lead_follow_up: {
    en: text('Hello {{name}},', 'You had contacted {{business}} a few days ago. Do you still need any information?', 'Just reply here and we will help you.'),
    hinglish: text('Namaste {{name}} ji,', 'Aapne kuch din pehle {{business}} se sampark kiya tha. Kya aapko aur koi jaankari chahiye?', 'Bas yahin reply kar dein, hum aapki madad karenge.'),
    hi: text('नमस्ते {{name}} जी,', 'आपने कुछ दिन पहले {{business}} से संपर्क किया था। क्या आपको और कोई जानकारी चाहिए?', 'बस यहीं जवाब दे दें, हम आपकी मदद करेंगे।'),
  },
  call_missed: {
    en: text('Hello {{name}},', 'We called you from {{business}}, but we could not speak to you.', 'Please tell us here what time is good for a call, or write your question.'),
    hinglish: text('Namaste {{name}} ji,', 'Humne {{business}} se aapko call kiya tha, par baat nahi ho paayi.', 'Call ke liye kaun sa time sahi rahega, yahin bata dein. Aap apna sawal likh bhi sakte hain.'),
    hi: text('नमस्ते {{name}} जी,', 'हमने {{business}} से आपको कॉल किया था, पर बात नहीं हो पाई।', 'कॉल के लिए कौन सा समय सही रहेगा, यहीं बता दें। आप अपना सवाल लिख भी सकते हैं।'),
  },
  offer_slot: {
    en: text('Hello {{name}},', 'You can now book your {{what}} at {{business}}.', 'Choose the day and time that suits you: {{link}}', 'We look forward to meeting you.'),
    hinglish: text('Namaste {{name}} ji,', 'Ab aap {{business}} mein apni {{what}} book kar sakte hain.', 'Apni pasand ka din aur time chunein: {{link}}', 'Aapse milne ka intezaar rahega.'),
    hi: text('नमस्ते {{name}} जी,', 'अब आप {{business}} में अपनी {{what}} बुक कर सकते हैं।', 'अपनी पसंद का दिन और समय चुनें: {{link}}', 'आपसे मिलने का इंतज़ार रहेगा।'),
  },
  no_show: {
    en: text('Hello {{name}},', 'We were expecting you at {{business}} on {{date}}, but you could not come. No problem!', 'Choose a new time here: {{link}}', 'We look forward to meeting you.'),
    hinglish: text('Namaste {{name}} ji,', '{{date}} ko {{business}} mein hum aapka intezaar kar rahe the, par aap aa nahi paaye. Koi baat nahi!', 'Naya time yahan se chunein: {{link}}', 'Aapse milne ka intezaar rahega.'),
    hi: text('नमस्ते {{name}} जी,', '{{date}} को {{business}} में हम आपका इंतज़ार कर रहे थे, पर आप आ नहीं पाए। कोई बात नहीं!', 'नया समय यहाँ से चुनें: {{link}}', 'आपसे मिलने का इंतज़ार रहेगा।'),
  },
  summary_education: {
    en: text('Your daily summary for {{date}}', 'New enquiries: {{enquiries}}\nAdmissions: {{admissions}}\nAttendance: {{attendance}}\nFees collected: {{collected}}\nDue today, not paid: {{due}}\nOverdue: {{overdue}}\nMessages not delivered: {{failed}}', 'Open the app for the details.'),
    hinglish: text('Aaj ka hisaab, {{date}}', 'Nayi enquiry: {{enquiries}}\nAdmission: {{admissions}}\nAttendance: {{attendance}}\nFees mili: {{collected}}\nAaj ki fees jo nahi aayi: {{due}}\nPurani baaki fees: {{overdue}}\nMessage jo nahi pahunche: {{failed}}', 'Poori jaankari app mein dekhein.'),
    hi: text('आज का हिसाब, {{date}}', 'नई पूछताछ: {{enquiries}}\nएडमिशन: {{admissions}}\nहाज़िरी: {{attendance}}\nफीस मिली: {{collected}}\nआज की फीस जो नहीं आई: {{due}}\nपुरानी बाकी फीस: {{overdue}}\nमैसेज जो नहीं पहुँचे: {{failed}}', 'पूरी जानकारी ऐप में देखें।'),
  },
  summary_clinic: {
    en: text('Your daily summary for {{date}}', 'New leads: {{leads}}\nVisits: {{visits}}\nNo-shows: {{no_shows}}\nCollected: {{collected}}\nDue today, not paid: {{due}}\nOverdue: {{overdue}}', 'Open the app for the details.'),
    hinglish: text('Aaj ka hisaab, {{date}}', 'Nayi leads: {{leads}}\nVisit: {{visits}}\nJo nahi aaye: {{no_shows}}\nPaise mile: {{collected}}\nAaj ke jo nahi aaye: {{due}}\nPurana baaki: {{overdue}}', 'Poori jaankari app mein dekhein.'),
    hi: text('आज का हिसाब, {{date}}', 'नई लीड: {{leads}}\nविज़िट: {{visits}}\nजो नहीं आए: {{no_shows}}\nपैसे मिले: {{collected}}\nआज के जो नहीं आए: {{due}}\nपुराना बाकी: {{overdue}}', 'पूरी जानकारी ऐप में देखें।'),
  },
  welcome: {
    en: text('Welcome {{student}}!', 'Your admission is confirmed. We are glad to have you with us.', 'Course: {{course}}\nBatch: {{batch}}', ASK.en, EN),
    hinglish: text('Swagat hai {{student}}!', 'Aapka admission pakka ho gaya hai. Humein khushi hai ki aap hamare saath jude.', 'Course: {{course}}\nBatch: {{batch}}', ASK.hinglish, HG),
    hi: text('स्वागत है {{student}}!', 'आपका एडमिशन पक्का हो गया है। हमें खुशी है कि आप हमारे साथ जुड़े।', 'कोर्स: {{course}}\nबैच: {{batch}}', ASK.hi, HI),
  },
  absent: {
    en: text('Dear parent,', '{{student}} did not come to class on {{date}} (batch: {{batch}}).', 'If you know the reason, please tell us here.', EN),
    hinglish: text('Namaste,', '{{student}} {{date}} ko class mein nahi aaye (batch: {{batch}}).', 'Agar koi wajah ho to yahin bata dein.', HG),
    hi: text('नमस्ते,', '{{student}} {{date}} को क्लास में नहीं आए (बैच: {{batch}})।', 'अगर कोई वजह हो तो यहीं बता दें।', HI),
  },
  test_marks: {
    en: text('Dear parent,', 'The test result of {{student}} is out.', 'Test: {{test}}\nBatch: {{batch}}\nMarks: {{marks}}', ASK.en, EN),
    hinglish: text('Namaste,', '{{student}} ke test ka result aa gaya hai.', 'Test: {{test}}\nBatch: {{batch}}\nMarks: {{marks}}', ASK.hinglish, HG),
    hi: text('नमस्ते,', '{{student}} के टेस्ट का रिज़ल्ट आ गया है।', 'टेस्ट: {{test}}\nबैच: {{batch}}\nअंक: {{marks}}', ASK.hi, HI),
  },
  follow_up: {
    en: text('Hello {{name}},', 'Your next visit is due on {{date}}.', 'Book your time here: {{link}}', EN),
    hinglish: text('Namaste {{name}} ji,', 'Aapki agli visit {{date}} ko hai.', 'Apna time yahan se book karein: {{link}}', HG),
    hi: text('नमस्ते {{name}} जी,', 'आपकी अगली विज़िट {{date}} को है।', 'अपना समय यहाँ से बुक करें: {{link}}', HI),
  },
  recall: {
    en: text('Hello {{name}},', 'It is time for your next check-up.', 'Book your time here: {{link}}', EN),
    hinglish: text('Namaste {{name}} ji,', 'Aapke agle check-up ka time ho gaya hai.', 'Apna time yahan se book karein: {{link}}', HG),
    hi: text('नमस्ते {{name}} जी,', 'आपके अगले चेक-अप का समय हो गया है।', 'अपना समय यहाँ से बुक करें: {{link}}', HI),
  },
  report_ready: {
    en: text('Hello {{name}},', 'Your report is ready. You can collect it from us during our opening hours.', EN),
    hinglish: text('Namaste {{name}} ji,', 'Aapki report taiyar hai. Aap ise hamare khulne ke samay mein aakar le sakte hain.', HG),
    hi: text('नमस्ते {{name}} जी,', 'आपकी रिपोर्ट तैयार है। आप इसे हमारे खुलने के समय में आकर ले सकते हैं।', HI),
  },
  ai_call: {
    en: text('Hello {{name}},', 'Thank you for speaking with the AI assistant of {{business}}.', 'What happens next: {{next}}', ASK.en),
    hinglish: text('Namaste {{name}} ji,', '{{business}} ke AI assistant se baat karne ke liye dhanyawad.', 'Aage kya hoga: {{next}}', ASK.hinglish),
    hi: text('नमस्ते {{name}} जी,', '{{business}} के AI असिस्टेंट से बात करने के लिए धन्यवाद।', 'आगे क्या होगा: {{next}}', ASK.hi),
  },
  attendance_corrected: {
    en: text('Dear parent,', 'Our earlier message was wrong: {{student}} was {{status}} on {{date}}.', 'We are sorry for the trouble.', EN),
    hinglish: text('Namaste,', 'Hamara pichhla message galat tha. {{student}} ki {{date}} ki sahi attendance: {{status}}.', 'Pareshani ke liye maaf karein.', HG),
    hi: text('नमस्ते,', 'हमारा पिछला मैसेज गलत था। {{student}} की {{date}} की सही हाज़िरी: {{status}}।', 'परेशानी के लिए माफ़ करें।', HI),
  },
  attendance_present: {
    en: text('Dear parent,', '{{student}} is present in class on {{date}} (batch: {{batch}}).', EN),
    hinglish: text('Namaste,', '{{student}} {{date}} ko class mein pahunch gaye hain (batch: {{batch}}).', HG),
    hi: text('नमस्ते,', '{{student}} {{date}} को क्लास में पहुँच गए हैं (बैच: {{batch}})।', HI),
  },
  low_attendance: {
    en: text('Dear parent,', 'In the last 30 days the attendance of {{student}} is {{percent}}. This is low, and important lessons are being missed.', 'Please help us to make sure no more classes are missed.', EN),
    hinglish: text('Namaste,', 'Pichhle 30 din mein {{student}} ki attendance sirf {{percent}} rahi hai. Isse zaroori padhai chhoot rahi hai.', 'Kripya dhyan dein ki aage classes na chhootein.', HG),
    hi: text('नमस्ते,', 'पिछले 30 दिनों में {{student}} की हाज़िरी सिर्फ़ {{percent}} रही है। इससे ज़रूरी पढ़ाई छूट रही है।', 'कृपया ध्यान दें कि आगे क्लास न छूटें।', HI),
  },
  monthly_report: {
    en: text('Dear parent,', 'Report of {{student}} for {{month}}\nAttendance: {{attendance}}\nTests: {{tests}}', ASK.en, EN),
    hinglish: text('Namaste,', '{{student}} ki {{month}} ki report\nAttendance: {{attendance}}\nTest: {{tests}}', ASK.hinglish, HG),
    hi: text('नमस्ते,', '{{student}} की {{month}} की रिपोर्ट\nहाज़िरी: {{attendance}}\nटेस्ट: {{tests}}', ASK.hi, HI),
  },
  class_change: {
    en: text('Hello,', 'Please note a change in the classes of {{batch}}:', 'What is new: {{change}}', ASK.en, EN),
    hinglish: text('Namaste,', '{{batch}} ki class mein ek badlav hai:', 'Kya badla hai: {{change}}', ASK.hinglish, HG),
    hi: text('नमस्ते,', '{{batch}} की क्लास में एक बदलाव है:', 'क्या बदला है: {{change}}', ASK.hi, HI),
  },
  homework_new: {
    en: text('Hello,', 'There is new homework for {{batch}}.', 'Homework: {{title}}\nLast date: {{date}}', 'See it here: {{link}}', EN),
    hinglish: text('Namaste,', '{{batch}} ke liye naya homework aaya hai.', 'Homework: {{title}}\nLast date: {{date}}', 'Yahan dekhein: {{link}}', HG),
    hi: text('नमस्ते,', '{{batch}} के लिए नया होमवर्क आया है।', 'होमवर्क: {{title}}\nआखिरी तारीख: {{date}}', 'यहाँ देखें: {{link}}', HI),
  },
  homework_due: {
    en: text('Dear parent,', '{{student}} has not handed in "{{title}}" yet.', 'Last date: {{date}}\nHand it in here: {{link}}', 'Please remind them today.', EN),
    hinglish: text('Namaste,', '{{student}} ne homework "{{title}}" abhi tak jama nahi kiya hai.', 'Last date: {{date}}\nYahan jama karein: {{link}}', 'Kripya unhe aaj yaad dila dein.', HG),
    hi: text('नमस्ते,', '{{student}} ने होमवर्क "{{title}}" अभी तक जमा नहीं किया है।', 'आखिरी तारीख: {{date}}\nयहाँ जमा करें: {{link}}', 'कृपया उन्हें आज याद दिला दें।', HI),
  },
  material_new: {
    en: text('Hello,', 'New study material has been added for {{batch}}.', 'Topic: {{title}}\nOpen it here: {{link}}', EN),
    hinglish: text('Namaste,', '{{batch}} ke liye naya study material aaya hai.', 'Topic: {{title}}\nYahan se kholein: {{link}}', HG),
    hi: text('नमस्ते,', '{{batch}} के लिए नया स्टडी मटेरियल आया है।', 'टॉपिक: {{title}}\nयहाँ से खोलें: {{link}}', HI),
  },
  live_class: {
    en: text('Hello,', '{{student}} has a live class.', 'Class: {{title}}\nWhen: {{when}}\nJoin here: {{link}}', 'Please join 5 minutes early.', EN),
    hinglish: text('Namaste,', '{{student}} ki live class hai.', 'Class: {{title}}\nKab: {{when}}\nYahan se judein: {{link}}', 'Kripya 5 minute pehle jud jaayein.', HG),
    hi: text('नमस्ते,', '{{student}} की लाइव क्लास है।', 'क्लास: {{title}}\nकब: {{when}}\nयहाँ से जुड़ें: {{link}}', 'कृपया 5 मिनट पहले जुड़ जाएँ।', HI),
  },
  class_recording: {
    en: text('Hello,', 'The recording of a class is ready for {{student}}.', 'Class: {{title}}\nWatch it here: {{link}}', EN),
    hinglish: text('Namaste,', '{{student}} ke liye class ki recording aa gayi hai.', 'Class: {{title}}\nYahan dekhein: {{link}}', HG),
    hi: text('नमस्ते,', '{{student}} के लिए क्लास की रिकॉर्डिंग आ गई है।', 'क्लास: {{title}}\nयहाँ देखें: {{link}}', HI),
  },
  quiz_new: {
    en: text('Hello,', '{{student}} has an online test.', 'Test: {{title}}\nStart it between: {{from}} and {{to}}\nTime for the test: {{minutes}} minutes', 'Open this link to start: {{link}}', 'Sign in with this WhatsApp number. The clock starts when you press "Start", and the test is handed in by itself when the time is over.', EN),
    hinglish: text('Namaste,', '{{student}} ka online test hai.', 'Test: {{title}}\nKab de sakte hain: {{from}} se {{to}} tak\nTest ka time: {{minutes}} minute', 'Test dene ke liye ye link kholein: {{link}}', 'Isi WhatsApp number se login karein. "Start" dabate hi time shuru hoga, aur time poora hone par test apne aap jama ho jaayega.', HG),
    hi: text('नमस्ते,', '{{student}} का ऑनलाइन टेस्ट है।', 'टेस्ट: {{title}}\nकब दे सकते हैं: {{from}} से {{to}} तक\nटेस्ट का समय: {{minutes}} मिनट', 'टेस्ट देने के लिए यह लिंक खोलें: {{link}}', 'इसी WhatsApp नंबर से लॉगिन करें। "Start" दबाते ही समय शुरू होगा, और समय पूरा होने पर टेस्ट अपने आप जमा हो जाएगा।', HI),
  },
  exam_timetable: {
    en: text('Dear parent,', 'The exam timetable of {{student}} is ready.', 'Exam: {{exam}}\nStarts on: {{date}}\nTimetable and admit card: {{link}}', 'We wish all the best!', EN),
    hinglish: text('Namaste,', '{{student}} ke exam ka timetable aa gaya hai.', 'Exam: {{exam}}\nShuru: {{date}}\nTimetable aur admit card: {{link}}', 'Exam ke liye shubhkamnayein!', HG),
    hi: text('नमस्ते,', '{{student}} की परीक्षा का टाइमटेबल आ गया है।', 'परीक्षा: {{exam}}\nशुरू: {{date}}\nटाइमटेबल और एडमिट कार्ड: {{link}}', 'परीक्षा के लिए शुभकामनाएँ!', HI),
  },
  exam_reminder: {
    en: text('Dear parent,', 'A reminder: {{student}} has an exam.', 'Paper: {{paper}}\nDate: {{date}}\nTime: {{time}}', 'Please come 15 minutes early and bring the admit card. All the best!', EN),
    hinglish: text('Namaste,', 'Yaad dila dein: {{student}} ka exam hai.', 'Paper: {{paper}}\nDate: {{date}}\nTime: {{time}}', 'Kripya 15 minute pehle aayein aur admit card saath laayein. All the best!', HG),
    hi: text('नमस्ते,', 'याद दिला दें: {{student}} की परीक्षा है।', 'पेपर: {{paper}}\nतारीख: {{date}}\nसमय: {{time}}', 'कृपया 15 मिनट पहले आएँ और एडमिट कार्ड साथ लाएँ। शुभकामनाएँ!', HI),
  },
  result_published: {
    en: text('Dear parent,', 'The result of {{student}} is out.', 'Exam: {{exam}}\nResult: {{result}}\nReport card: {{link}}', ASK.en, EN),
    hinglish: text('Namaste,', '{{student}} ka result aa gaya hai.', 'Exam: {{exam}}\nResult: {{result}}\nReport card: {{link}}', ASK.hinglish, HG),
    hi: text('नमस्ते,', '{{student}} का रिज़ल्ट आ गया है।', 'परीक्षा: {{exam}}\nरिज़ल्ट: {{result}}\nरिपोर्ट कार्ड: {{link}}', ASK.hi, HI),
  },
  event_invite: {
    en: text('Hello,', 'You are invited!', 'What: {{title}}\nWhen: {{date}}\nWhere: {{place}}', 'Will you come? Please reply YES or NO.', EN),
    hinglish: text('Namaste,', 'Aap aamantrit hain!', 'Kya: {{title}}\nKab: {{date}}\nKahan: {{place}}', 'Kya aap aayenge? YES ya NO likhkar reply karein.', HG),
    hi: text('नमस्ते,', 'आप आमंत्रित हैं!', 'क्या: {{title}}\nकब: {{date}}\nकहाँ: {{place}}', 'क्या आप आएँगे? YES या NO लिखकर जवाब दें।', HI),
  },
  event_invite_lead: {
    en: text('Hello,', 'You are invited!', 'What: {{title}}\nWhen: {{date}}\nWhere: {{place}}', 'Will you come? Please reply YES or NO.', EN),
    hinglish: text('Namaste,', 'Aap aamantrit hain!', 'Kya: {{title}}\nKab: {{date}}\nKahan: {{place}}', 'Kya aap aayenge? YES ya NO likhkar reply karein.', HG),
    hi: text('नमस्ते,', 'आप आमंत्रित हैं!', 'क्या: {{title}}\nकब: {{date}}\nकहाँ: {{place}}', 'क्या आप आएँगे? YES या NO लिखकर जवाब दें।', HI),
  },
  event_reminder: {
    en: text('Hello,', 'A small reminder:', 'What: {{title}}\nWhen: {{date}}\nWhere: {{place}}', 'We look forward to seeing you.', EN),
    hinglish: text('Namaste,', 'Ek chhota sa reminder:', 'Kya: {{title}}\nKab: {{date}}\nKahan: {{place}}', 'Aapka intezaar rahega.', HG),
    hi: text('नमस्ते,', 'एक छोटा सा रिमाइंडर:', 'क्या: {{title}}\nकब: {{date}}\nकहाँ: {{place}}', 'आपका इंतज़ार रहेगा।', HI),
  },
  event_cancelled: {
    en: text('Hello,', 'We are sorry: {{title}} on {{date}} will not take place.', 'We will tell you if there is a new date.', EN),
    hinglish: text('Namaste,', 'Maaf kijiye, {{date}} ko hone wala {{title}} ab nahi hoga.', 'Nayi date hogi to hum aapko batayenge.', HG),
    hi: text('नमस्ते,', 'माफ़ कीजिए, {{date}} को होने वाला {{title}} अब नहीं होगा।', 'नई तारीख होगी तो हम आपको बताएँगे।', HI),
  },
  notice: {
    en: text('Notice: {{title}}', 'Details: {{text}}', ASK.en, EN),
    hinglish: text('Zaroori soochna: {{title}}', 'Jaankari: {{text}}', ASK.hinglish, HG),
    hi: text('ज़रूरी सूचना: {{title}}', 'जानकारी: {{text}}', ASK.hi, HI),
  },
  transport_notice: {
    en: text('Transport notice for {{route}}', 'Details: {{text}}', ASK.en, EN),
    hinglish: text('Bus/van ki soochna, route: {{route}}', 'Jaankari: {{text}}', ASK.hinglish, HG),
    hi: text('बस/वैन की सूचना, रूट: {{route}}', 'जानकारी: {{text}}', ASK.hi, HI),
  },
  library_due: {
    en: text('Hello,', 'Please give back the library book of {{student}}.', 'Book: {{title}}\nLast date: {{date}}', EN),
    hinglish: text('Namaste,', '{{student}} ki library ki kitaab wapas karni hai.', 'Kitaab: {{title}}\nLast date: {{date}}', HG),
    hi: text('नमस्ते,', '{{student}} की लाइब्रेरी की किताब वापस करनी है।', 'किताब: {{title}}\nआखिरी तारीख: {{date}}', HI),
  },
  birthday: {
    en: text('Happy birthday, {{student}}!', 'We wish you good health, happiness and great success this year.', 'With love,\n{{business}} team'),
    hinglish: text('Janamdin mubarak ho, {{student}}!', 'Ye saal aapke liye khushiyan, achchi sehat aur badi safalta laaye.', 'Pyaar ke saath,\n{{business}} team'),
    hi: text('जन्मदिन मुबारक हो, {{student}}!', 'यह साल आपके लिए खुशियाँ, अच्छी सेहत और बड़ी सफलता लाए।', 'प्यार के साथ,\n{{business}} टीम'),
  },
  leave_decision: {
    en: text('Hello {{name}},', 'There is a decision about your leave for {{dates}}. It was {{decision}}.', 'Note: {{note}}', 'If you have any question, please ask the office.'),
    hinglish: text('Namaste {{name}} ji,', '{{dates}} ki aapki chhutti ka jawab aa gaya hai: {{decision}}.', 'Note: {{note}}', 'Koi sawal ho to office se pooch lein.'),
    hi: text('नमस्ते {{name}} जी,', '{{dates}} की आपकी छुट्टी का जवाब आ गया है: {{decision}}।', 'नोट: {{note}}', 'कोई सवाल हो तो ऑफिस से पूछ लें।'),
  },
  refund_ready: {
    en: text('Dear parent,', 'The fee account of {{student}} ({{course}}) is ready.', 'Paid: {{paid}}\nUsed: {{used}}\nWe will give back: {{refund}}\nBy: {{date}}', ASK.en, EN),
    hinglish: text('Namaste,', '{{student}} ({{course}}) ki fees ka hisaab taiyar hai.', 'Aapne jama kiya: {{paid}}\nIstemal hua: {{used}}\nHum lautayenge: {{refund}}\nKab tak: {{date}}', ASK.hinglish, HG),
    hi: text('नमस्ते,', '{{student}} ({{course}}) की फीस का हिसाब तैयार है।', 'आपने जमा किया: {{paid}}\nइस्तेमाल हुआ: {{used}}\nहम लौटाएँगे: {{refund}}\nकब तक: {{date}}', ASK.hi, HI),
  },
  refund_paid: {
    en: text('Dear parent,', 'We have given back the fees of {{student}}.', 'Amount: {{amount}}\nDate: {{date}}\nPaid by: {{method}}\nReference: {{reference}}', 'If the money has not reached you, please reply here.', EN),
    hinglish: text('Namaste,', '{{student}} ki fees humne lauta di hai.', 'Amount: {{amount}}\nDate: {{date}}\nTareeka: {{method}}\nReference: {{reference}}', 'Agar paise aap tak nahi pahunche to yahin reply karein.', HG),
    hi: text('नमस्ते,', '{{student}} की फीस हमने लौटा दी है।', 'रकम: {{amount}}\nतारीख: {{date}}\nतरीका: {{method}}\nरेफ़रेंस: {{reference}}', 'अगर पैसे आप तक नहीं पहुँचे तो यहीं जवाब दें।', HI),
  },
  consent_ask: {
    en: text('Dear parent,', 'To keep the details of {{student}} with us, we need your permission.', 'Please read it and answer here: {{link}}', 'It takes one minute.', EN),
    hinglish: text('Namaste,', '{{student}} ki jaankari apne paas rakhne ke liye humein aapki permission chahiye.', 'Kripya yahan padhkar jawab dein: {{link}}', 'Isme sirf ek minute lagega.', HG),
    hi: text('नमस्ते,', '{{student}} की जानकारी अपने पास रखने के लिए हमें आपकी अनुमति चाहिए।', 'कृपया यहाँ पढ़कर जवाब दें: {{link}}', 'इसमें सिर्फ़ एक मिनट लगेगा।', HI),
  },
  review: {
    en: text('Hello {{name}},', 'Thank you for choosing {{business}}. Your opinion helps us and other people.', 'Please write a short review here: {{link}}', 'It takes only one minute.'),
    hinglish: text('Namaste {{name}} ji,', '{{business}} ko chunne ke liye dhanyawad. Aapki raay se humein aur doosron ko madad milti hai.', 'Kripya yahan ek chhota sa review likhein: {{link}}', 'Isme sirf ek minute lagega.'),
    hi: text('नमस्ते {{name}} जी,', '{{business}} को चुनने के लिए धन्यवाद। आपकी राय से हमें और दूसरों को मदद मिलती है।', 'कृपया यहाँ एक छोटा सा रिव्यू लिखें: {{link}}', 'इसमें सिर्फ़ एक मिनट लगेगा।'),
  },
};

const VALUE = /\{\{(\w+)\}\}/g;
export const valuesIn = (t: string): string[] => [...new Set([...t.matchAll(VALUE)].map((m) => m[1]!))];

/** Puts the values into a text. A line that only had empty values ("Note: ") is left out. */
export function fillText(t: string, values: Record<string, string>): string {
  return t
    .split('\n')
    .filter((line) => {
      const used = valuesIn(line);
      return !used.length || used.some((v) => values[v]?.trim());
    })
    .join('\n')
    .replace(VALUE, (_, k: string) => values[k] ?? '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The same text as Meta wants it: {{1}}, {{2}}… in the order of `values`. */
export const numbered = (t: string, values: readonly string[]): string => t.replace(VALUE, (_, k: string) => `{{${values.indexOf(k) + 1}}}`);

/** Why Meta would refuse this text as a template, or null. */
export function metaProblem(t: string): string | null {
  const used = [...t.matchAll(VALUE)];
  if (/^\s*\{\{\w+\}\}/.test(t)) return 'Begin with a word, for example "Hello". WhatsApp does not allow a value at the start.';
  if (/\{\{\w+\}\}[\s\p{P}]*$/u.test(t)) return 'End with a word, for example "Thank you". WhatsApp does not allow a value at the end.';
  const words = t.replace(VALUE, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  return words <= 2 * used.length ? 'Write a few more words. WhatsApp refuses a text that is mostly values.' : null;
}
