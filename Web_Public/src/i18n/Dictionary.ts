import type { Locale } from '@/config/Brand_Config';

const en = {
  dir: 'ltr' as 'ltr' | 'rtl',
  meta: { title: 'Warshtek — run every bay like clockwork', description: 'One app for vehicle service stations: plate scanning, orders, WhatsApp receipts, face check-in and a private, isolated system for every station. Android and iOS, Arabic and English.' },
  nav: { how: 'How it works', features: 'Features', security: 'Privacy', plans: 'Plans', faq: 'Ask AI', cta: 'Request your station', lang: 'العربية' },
  hero: {
    eyebrow: 'For vehicle service stations in Kuwait',
    title1: 'Run every bay', title2: 'like clockwork.',
    text: 'Scan a plate and the order opens. Finish the work and the receipt reaches the customer on WhatsApp. Workers check in with their face at the station. Your data stays yours.',
    primary: 'Request your station', secondary: 'See how a car moves',
    chips: ['Android & iOS', 'Arabic & English', 'Your own private system'],
    scanLabel: 'Plate recognised', orderLabel: 'Order opened', timer: 'Timer started',
  },
  flow: {
    eyebrow: 'How a car moves through your station', title: 'From the gate to the receipt in four taps',
    steps: [
      { title: 'Scan the plate', text: 'The camera reads Kuwaiti plates — the code and number in Arabic and English digits — in about a second. A returning car shows its owner and full history.' },
      { title: 'Open the order', text: 'Pick the repairs from your price list, assign workers, and the timer starts. Prices and tax are locked at that moment.' },
      { title: 'Finish and check out', text: 'Each worker marks their job done with what they fixed. The receipt is calculated with tax, numbered without gaps.' },
      { title: 'Get paid, send on WhatsApp', text: 'Cash, KNET, card or a mix. The receipt goes to the customer’s WhatsApp from your own business number.' },
    ],
  },
  features: {
    eyebrow: 'Everything a station needs', title: 'One system for every bay, every worker and every pound.',
    items: [
      { title: 'Plate AI', text: 'On-phone recognition built for Kuwaiti plates, with a station-trained model that gets better with every correction.' },
      { title: 'Face + location check-in', text: 'Workers check in only when they are at the branch, with a live-face check so a photo or video cannot cheat.' },
      { title: '2D car service map', text: 'Tap any part of the customer’s car to see what was repaired, replaced or needs attention.' },
      { title: 'WhatsApp receipts', text: 'Arabic or English receipts with your logo, sent from your own WhatsApp Business number.' },
      { title: 'Workers & roles', text: 'Add workers, set shifts and branches, decide exactly who can see and do what.' },
      { title: 'Dashboards & accounting', text: 'Revenue, tax, payments, staff performance and daily cash close — ready for your accountant.' },
      { title: 'Works offline', text: 'Orders keep working when the network drops and sync without duplicates when it returns.' },
      { title: 'Excel in and out', text: 'Bring your customers and price list from Excel; export anything, any time.' },
    ],
  },
  security: {
    eyebrow: 'Privacy by design', title: 'Your station is a vault. Not even we can look inside.',
    text: 'Every station runs in its own isolated space. Your customers, cars, money and workers’ faces are separated from every other station by seven independent walls — and our own staff cannot open them unless you grant time-limited access from your app.',
    walls: ['Your login carries your station', 'Every request is checked', 'The database refuses other stations', 'Your own encryption key', 'Private files and cache', 'Your own AI model', 'Audited staff access'],
  },
  plans: {
    eyebrow: 'Plans', title: 'Pay for your size. Add only what you need.', note: 'Pick a plan by how many workers and branches you have, then add only the features your station uses. Your app shows exactly those.',
    cta: 'Request this plan', popular: 'Most chosen', perMonth: '/ month', priceOnRequest: 'Price confirmed with you', from: 'Base price',
    workers: 'Up to {n} workers', workersAll: 'Unlimited workers', branches: 'Up to {n} branches', branchesAll: 'Unlimited branches', branchOne: '1 branch',
    scans: '{n} plate scans / month', scansAll: 'Unlimited plate scans', fineTune: { quarterly: 'Own AI model, retrained every 3 months', monthly: 'Own AI model, retrained monthly' },
    customRoles: 'Custom roles', featuresTitle: 'Features you add', featuresNote: 'Each feature is switched on only for stations that choose it.',
    needsPlan: 'Needs a plan with AI training', unavailable: 'Plans are being updated. Send a request and our team will call you with prices.',
  },
  form: {
    eyebrow: 'Request your station', title: 'Tell us about your station', text: 'Our team reviews every request and contacts you. When it is approved, the owner receives a private activation link.',
    steps: ['Your business', 'Plan & features', 'Contact'],
    stepHints: ['Name and governorate', 'Size, plan and features', 'Where do we send the activation link?'],
    ticket: 'Your request', ticketEmpty: 'Start typing, your request builds itself here.', perks: ['No payment now', 'Reviewed by a person', 'Private activation link'],
    businessName: 'Business name (English)', businessNameAr: 'Business name (Arabic)', city: 'Governorate', branches: 'Branches', workers: 'Workers', plan: 'Plan',
    contactName: 'Your name', phone: 'Mobile number', email: 'Email (the activation link is sent here)', message: 'Anything else? (optional)',
    ph: {
      businessName: 'e.g. Al-Nour Auto Service', businessNameAr: 'مثال: النور لخدمة السيارات', contactName: 'Full name as on your civil ID',
      phone: '+965 5XXX XXXX', email: 'name@yourcompany.com', message: 'Opening hours, the services you offer, the best time to call…',
    },
    features: 'Features you want', suggested: 'Fits your size', estimate: 'Estimated monthly total', estimateNote: 'Confirmed by our team before anything starts.', planTooSmall: 'This plan is smaller than your station.',
    next: 'Next', back: 'Back', submit: 'Send request', sending: 'Sending…',
    successTitle: 'Request received', successText: 'Thank you. Our team will call you soon. When your station is approved, the activation link is emailed to you.',
    errorGeneric: 'Could not send. Check your connection and try again.', errorRate: 'Too many requests from this network. Try again in a few minutes.',
  },
  faq: {
    title: 'Questions owners ask',
    items: [
      { q: 'Do I need special hardware?', a: 'No. Workers use their Android or iPhone. KNET and card payments use your existing payment terminal.' },
      { q: 'Can my workers fake their attendance?', a: 'Check-in needs the worker’s live face and a real location inside your branch. Photos, videos and fake-GPS apps are refused.' },
      { q: 'Who can see my customers and revenue?', a: 'Only the people you allow inside your station. Our company sees usage totals only, never your business data.' },
      { q: 'Does it work in Arabic?', a: 'Yes. Arabic and English are switched in one tap and the whole app mirrors right-to-left.' },
      { q: 'What happens if the internet drops?', a: 'Orders and jobs keep working offline and sync automatically. Check-in and payments wait for the connection for safety.' },
    ],
  },
  assistant: {
    eyebrow: 'Ask anything', title: 'Your questions, answered in seconds.', text: 'Our AI assistant knows Warshtek inside out — plans, plate scanning, check-in, privacy, how to start. Ask in Arabic or English.',
    name: 'Warshtek assistant', status: 'Online · replies instantly', offline: 'Quick answers', placeholder: 'Ask about plans, check-in, privacy…', send: 'Send', clear: 'New chat',
    hello: 'Hi! I can explain how Warshtek works for your station. What would you like to know?',
    suggestions: ['Which plan fits 3 branches?', 'Can workers fake attendance?', 'Who can see my revenue?', 'How do I get started?'],
    disclaimer: 'AI answers can be imperfect. Prices are always confirmed by our team.', error: 'I couldn’t reach the assistant. Here is the closest answer I know:', busy: 'Too many questions from this network. Wait a few minutes.',
    fallback: 'I don’t have that answer offline. Send a station request and our team will call you.',
  },
  footer: {
    rights: 'All rights reserved.', privacy: 'Privacy', terms: 'Terms', staff: 'Built for owners, workers and accountants.',
    ctaTitle: 'Ready to run every bay like clockwork?', ctaText: 'Tell us about your station. Our team calls you within one working day.',
    product: 'Product', company: 'Company', legal: 'Legal', contact: 'Contact', ask: 'Ask our AI', made: 'Made for service stations in Kuwait',
    status: 'All systems normal',
  },
  activate: {
    title: 'Activate your owner account', checking: 'Checking your link…', invalid: 'This link is invalid, already used or expired. Ask us to send a new one.',
    station: 'Station', username: 'Your username', password: 'Choose a password', confirm: 'Confirm password', passwordPh: 'Create a strong password', confirmPh: 'Type the same password again', submit: 'Activate my account',
    rules: ['At least 10 characters', 'Mix of letters, numbers and symbols', 'Not your username'], mismatch: 'Passwords do not match',
    doneTitle: 'Your station is ready', doneText: 'Open the app on your phone, enter the station code and sign in with your username and new password. You will set up 2-step verification there.',
    code: 'Station code',
  },
};

export type Dictionary = typeof en;

const ar: Dictionary = {
  dir: 'rtl',
  meta: { title: 'ورشتك — أدِر كل ورشة بدقة الساعة', description: 'تطبيق واحد لمحطات خدمة السيارات: قراءة اللوحات، الطلبات، إيصالات واتساب، الحضور بالوجه، ونظام خاص ومعزول لكل محطة. أندرويد وآيفون، عربي وإنجليزي.' },
  nav: { how: 'كيف يعمل', features: 'المميزات', security: 'الخصوصية', plans: 'الباقات', faq: 'اسأل المساعد', cta: 'اطلب محطتك', lang: 'English' },
  hero: {
    eyebrow: 'لمحطات خدمة السيارات في الكويت',
    title1: 'أدِر كل ورشة', title2: 'بدقة الساعة.',
    text: 'امسح اللوحة فيُفتح الطلب. أنهِ العمل فيصل الإيصال للعميل على واتساب. العمال يسجلون حضورهم بالوجه داخل المحطة. وبياناتك تبقى ملكك.',
    primary: 'اطلب محطتك', secondary: 'شاهد رحلة السيارة',
    chips: ['أندرويد وآيفون', 'عربي وإنجليزي', 'نظام خاص بمحطتك'],
    scanLabel: 'تم التعرف على اللوحة', orderLabel: 'تم فتح الطلب', timer: 'بدأ المؤقت',
  },
  flow: {
    eyebrow: 'رحلة السيارة داخل محطتك', title: 'من البوابة حتى الإيصال في أربع لمسات',
    steps: [
      { title: 'امسح اللوحة', text: 'الكاميرا تقرأ اللوحات الكويتية — الرمز والرقم بالأرقام العربية والإنجليزية — في حوالي ثانية. السيارة العائدة تظهر بصاحبها وتاريخها كاملاً.' },
      { title: 'افتح الطلب', text: 'اختر الإصلاحات من قائمة أسعارك، وعيّن العمال، فيبدأ المؤقت. السعر والضريبة يُثبتان في تلك اللحظة.' },
      { title: 'أنهِ العمل واحسب الفاتورة', text: 'كل عامل يُنهي مهمته ويكتب ما أصلحه. الإيصال يُحسب بالضريبة وبترقيم متسلسل بلا فجوات.' },
      { title: 'استلم المبلغ وأرسل على واتساب', text: 'نقداً أو كي نت أو بطاقة أو مزيج منها. الإيصال يصل لواتساب العميل من رقم نشاطك التجاري.' },
    ],
  },
  features: {
    eyebrow: 'كل ما تحتاجه المحطة', title: 'نظام واحد. لكل ورشة وكل عامل وكل جنيه.',
    items: [
      { title: 'ذكاء قراءة اللوحات', text: 'قراءة على الهاتف مصممة للوحات الكويتية، ونموذج خاص بمحطتك يتحسن مع كل تصحيح.' },
      { title: 'حضور بالوجه والموقع', text: 'العامل يسجل حضوره فقط داخل الفرع، مع فحص الوجه الحي فلا تنفع صورة أو فيديو.' },
      { title: 'خريطة صيانة ثنائية الأبعاد', text: 'المس أي جزء من سيارة العميل لترى ما تم إصلاحه أو تغييره أو ما يحتاج متابعة.' },
      { title: 'إيصالات واتساب', text: 'إيصالات بالعربي أو الإنجليزي بشعارك، تُرسل من رقم واتساب الأعمال الخاص بك.' },
      { title: 'العمال والصلاحيات', text: 'أضف العمال وحدد الورديات والفروع، وقرر بدقة من يرى ماذا ومن يفعل ماذا.' },
      { title: 'لوحات تحكم ومحاسبة', text: 'الإيرادات والضرائب والمدفوعات وأداء العمال وإقفال الخزينة اليومي — جاهزة لمحاسبك.' },
      { title: 'يعمل بدون إنترنت', text: 'الطلبات تستمر عند انقطاع الشبكة وتتزامن دون تكرار عند عودتها.' },
      { title: 'إكسل دخولاً وخروجاً', text: 'استورد عملاءك وقائمة أسعارك من إكسل، وصدّر أي شيء في أي وقت.' },
    ],
  },
  security: {
    eyebrow: 'الخصوصية من الأساس', title: 'محطتك خزنة. حتى نحن لا نرى ما بداخلها.',
    text: 'كل محطة تعمل في مساحة معزولة خاصة بها. عملاؤك وسياراتك وأموالك ووجوه عمالك مفصولة عن أي محطة أخرى بسبعة جدران مستقلة — وموظفونا لا يستطيعون الدخول إلا إذا منحتهم إذناً مؤقتاً من تطبيقك.',
    walls: ['دخولك يحمل محطتك', 'كل طلب يُفحص', 'قاعدة البيانات ترفض المحطات الأخرى', 'مفتاح تشفير خاص بك', 'ملفات وذاكرة خاصة', 'نموذج ذكاء خاص بك', 'وصول موظفين مُراقَب'],
  },
  plans: {
    eyebrow: 'الباقات', title: 'ادفع حسب حجمك. وأضف ما تحتاجه فقط.', note: 'اختر الباقة حسب عدد العمال والفروع، ثم أضف المميزات التي تستخدمها محطتك فقط. تطبيقك يعرض هذه المميزات فقط.',
    cta: 'اطلب هذه الباقة', popular: 'الأكثر اختياراً', perMonth: '/ شهرياً', priceOnRequest: 'السعر يُحدد معك', from: 'السعر الأساسي',
    workers: 'عدد العمال: حتى {n}', workersAll: 'عدد غير محدود من العمال', branches: 'حتى {n} فروع', branchesAll: 'فروع بلا حدود', branchOne: 'فرع واحد',
    scans: '{n} قراءة لوحة شهرياً', scansAll: 'قراءات لوحات بلا حدود', fineTune: { quarterly: 'نموذج ذكاء خاص يُدرّب كل 3 أشهر', monthly: 'نموذج ذكاء خاص يُدرّب شهرياً' },
    customRoles: 'أدوار مخصصة', featuresTitle: 'المميزات التي تضيفها', featuresNote: 'كل ميزة تُفعّل فقط للمحطات التي تختارها.',
    needsPlan: 'تحتاج باقة تشمل تدريب الذكاء', unavailable: 'يتم تحديث الباقات الآن. أرسل طلبك وسيتصل بك فريقنا بالأسعار.',
  },
  form: {
    eyebrow: 'اطلب محطتك', title: 'أخبرنا عن محطتك', text: 'فريقنا يراجع كل طلب ويتواصل معك. عند الموافقة يصل للمالك رابط تفعيل خاص.',
    steps: ['نشاطك', 'الباقة والمميزات', 'التواصل'],
    stepHints: ['الاسم والمحافظة', 'الحجم والباقة والمميزات', 'أين نرسل رابط التفعيل؟'],
    ticket: 'طلبك', ticketEmpty: 'ابدأ الكتابة، وسيتكوّن طلبك هنا.', perks: ['بدون دفع الآن', 'مراجعة بشرية', 'رابط تفعيل خاص'],
    businessName: 'اسم النشاط (إنجليزي)', businessNameAr: 'اسم النشاط (عربي)', city: 'المحافظة', branches: 'الفروع', workers: 'العمال', plan: 'الباقة',
    contactName: 'اسمك', phone: 'رقم الهاتف', email: 'البريد الإلكتروني (يُرسل إليه رابط التفعيل)', message: 'أي تفاصيل أخرى؟ (اختياري)',
    ph: {
      businessName: 'e.g. Al-Nour Auto Service', businessNameAr: 'مثال: النور لخدمة السيارات', contactName: 'الاسم الكامل كما في البطاقة المدنية',
      phone: '+965 5XXX XXXX', email: 'name@yourcompany.com', message: 'ساعات العمل، الخدمات التي تقدمها، أفضل وقت للاتصال…',
    },
    features: 'المميزات التي تريدها', suggested: 'تناسب حجمك', estimate: 'الإجمالي الشهري التقديري', estimateNote: 'يؤكده فريقنا قبل أن يبدأ أي شيء.', planTooSmall: 'هذه الباقة أصغر من حجم محطتك.',
    next: 'التالي', back: 'رجوع', submit: 'إرسال الطلب', sending: 'جارٍ الإرسال…',
    successTitle: 'تم استلام طلبك', successText: 'شكراً لك. سيتواصل معك فريقنا قريباً. عند الموافقة على محطتك يصلك رابط التفعيل على بريدك الإلكتروني.',
    errorGeneric: 'تعذّر الإرسال. تحقق من الاتصال وحاول مرة أخرى.', errorRate: 'طلبات كثيرة من هذه الشبكة. حاول بعد دقائق.',
  },
  faq: {
    title: 'أسئلة يطرحها أصحاب المحطات',
    items: [
      { q: 'هل أحتاج أجهزة خاصة؟', a: 'لا. العمال يستخدمون هواتف أندرويد أو آيفون. الدفع بـ كي نت أو البطاقة عبر جهاز الدفع الموجود لديك.' },
      { q: 'هل يستطيع العمال تزوير الحضور؟', a: 'تسجيل الحضور يحتاج وجه العامل الحي وموقعاً حقيقياً داخل الفرع. الصور والفيديو وتطبيقات الموقع المزيف مرفوضة.' },
      { q: 'من يستطيع رؤية عملائي وإيراداتي؟', a: 'فقط من تسمح لهم داخل محطتك. شركتنا ترى إجماليات الاستخدام فقط، ولا ترى بيانات نشاطك أبداً.' },
      { q: 'هل يعمل بالعربي؟', a: 'نعم. العربي والإنجليزي بلمسة واحدة، والتطبيق كله ينعكس من اليمين لليسار.' },
      { q: 'ماذا يحدث عند انقطاع الإنترنت؟', a: 'الطلبات والمهام تعمل بدون إنترنت وتتزامن تلقائياً. الحضور والدفع ينتظران الاتصال من أجل الأمان.' },
    ],
  },
  assistant: {
    eyebrow: 'اسأل أي شيء', title: 'أسئلتك، بإجابة في ثوانٍ.', text: 'مساعدنا الذكي يعرف ورشتك بالتفصيل — الباقات، قراءة اللوحات، الحضور، الخصوصية، وكيف تبدأ. اسأل بالعربي أو الإنجليزي.',
    name: 'مساعد ورشتك', status: 'متصل · يرد فوراً', offline: 'إجابات سريعة', placeholder: 'اسأل عن الباقات، الحضور، الخصوصية…', send: 'إرسال', clear: 'محادثة جديدة',
    hello: 'أهلاً وسهلاً! أستطيع أن أشرح لك كيف يعمل ورشتك في محطتك. ماذا تود أن تعرف؟',
    suggestions: ['أي باقة تناسب ٣ فروع؟', 'هل يستطيع العامل التلاعب بالحضور؟', 'من يستطيع رؤية إيراداتي؟', 'كيف أبدأ؟'],
    disclaimer: 'إجابات الذكاء الاصطناعي قد لا تكون دقيقة دائماً. الأسعار يؤكدها فريقنا.', error: 'تعذّر الوصول للمساعد. هذه أقرب إجابة أعرفها:', busy: 'أسئلة كثيرة من هذه الشبكة. انتظر بضع دقائق.',
    fallback: 'لا أملك هذه الإجابة بدون اتصال. أرسل طلب محطتك وسيتصل بك فريقنا.',
  },
  footer: {
    rights: 'جميع الحقوق محفوظة.', privacy: 'الخصوصية', terms: 'الشروط', staff: 'مصمم لأصحاب المحطات والعمال والمحاسبين.',
    ctaTitle: 'جاهز تدير كل مكان في محطتك بدقة الساعة؟', ctaText: 'أخبرنا عن محطتك. فريقنا يتصل بك خلال يوم عمل واحد.',
    product: 'المنتج', company: 'الشركة', legal: 'قانوني', contact: 'تواصل', ask: 'اسأل المساعد الذكي', made: 'صُمم لمحطات الخدمة في الكويت',
    status: 'كل الأنظمة تعمل',
  },
  activate: {
    title: 'فعّل حساب المالك', checking: 'جارٍ التحقق من الرابط…', invalid: 'هذا الرابط غير صالح أو مستخدم أو منتهي. اطلب منا رابطاً جديداً.',
    station: 'المحطة', username: 'اسم المستخدم', password: 'اختر كلمة مرور', confirm: 'أكد كلمة المرور', passwordPh: 'أنشئ كلمة مرور قوية', confirmPh: 'اكتب كلمة المرور نفسها مرة أخرى', submit: 'فعّل حسابي',
    rules: ['10 أحرف على الأقل', 'مزيج من حروف وأرقام ورموز', 'لا تحتوي على اسم المستخدم'], mismatch: 'كلمتا المرور غير متطابقتين',
    doneTitle: 'محطتك جاهزة', doneText: 'افتح التطبيق على هاتفك، أدخل كود المحطة وسجّل الدخول باسم المستخدم وكلمة المرور الجديدة. ستفعّل التحقق بخطوتين هناك.',
    code: 'كود المحطة',
  },
};

export const DICTIONARIES: Record<Locale, Dictionary> = { en, ar };
