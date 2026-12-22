/**
 * Readable audit text (#4): turns an audit row's action + details into a plain sentence and a short list of
 * "label: value" lines, in English and Arabic. Every log screen (admin console, Android, iPhone) shows this,
 * never the raw JSON. Display only: the stored rows and their hash chain are untouched.
 *
 * Rules: ids and hashes are never shown; money is KWD with 3 decimals; times are Kuwait time; unknown actions
 * and unknown detail keys still get a readable fallback ("Order · Car out", "Some field: value").
 */

export interface Bi_Text { en: string; ar: string }
export interface Audit_Line { label: Bi_Text; value: Bi_Text }
export interface Audit_Text { title: Bi_Text; lines: Audit_Line[] }

type Details = Record<string, unknown>;
const bi = (en: string, ar: string): Bi_Text => ({ en, ar });

// ---------------------------------------------------------------- values

export function kwd(fils: unknown): Bi_Text {
  const n = Number(fils);
  if (!Number.isFinite(n)) return bi(String(fils), String(fils));
  const [whole, frac] = (Math.abs(n) / 1000).toFixed(3).split('.');
  const text = `${n < 0 ? '-' : ''}${whole.replace(/\B(?=(\d{3})+$)/g, ',')}.${frac}`;
  return bi(`${text} KWD`, `${text} د.ك`);
}

const ISO = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

export function kuwaitTime(value: unknown): Bi_Text {
  const s = value instanceof Date ? value.toISOString() : String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T12:00:00Z`);
    const f = (loc: string) => new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kuwait', numberingSystem: 'latn' }).format(d);
    return bi(f('en-GB'), f('ar-KW'));
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return bi(s, s);
  const f = (loc: string) => new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    hour12: false, timeZone: 'Asia/Kuwait', numberingSystem: 'latn' }).format(d);
  return bi(f('en-GB'), f('ar-KW'));
}

function minutesText(v: unknown): Bi_Text {
  const m = Math.round(Number(v));
  if (!Number.isFinite(m)) return bi(String(v), String(v));
  const h = Math.floor(m / 60), r = m % 60;
  if (h === 0) return bi(`${r} min`, `${r} دقيقة`);
  return bi(r ? `${h} h ${r} min` : `${h} h`, r ? `${h} ساعة ${r} دقيقة` : `${h} ساعة`);
}

/** Codes that appear as detail VALUES (reasons, channels, methods, plans, statuses...). */
const WORDS: Record<string, Bi_Text> = {
  sms: bi('SMS', 'رسالة نصية'), email: bi('email', 'البريد الإلكتروني'), whatsapp: bi('WhatsApp', 'واتساب'),
  cash: bi('cash', 'نقدًا'), knet: bi('KNET', 'كي نت'), card: bi('card', 'بطاقة'), transfer: bi('bank transfer', 'تحويل بنكي'),
  in: bi('check-in', 'تسجيل حضور'), out: bi('check-out', 'تسجيل انصراف'),
  face: bi('face', 'الوجه'), location: bi('location', 'الموقع'), manual: bi('by hand', 'يدويًا'),
  free: bi('Free', 'المجانية'), basic: bi('Basic', 'الأساسية'), pro: bi('Pro', 'الاحترافية'), business: bi('Business', 'الأعمال'), enterprise: bi('Enterprise', 'المؤسسات'),
  declined: bi('card declined', 'رُفضت البطاقة'), mismatch: bi('amount did not match', 'المبلغ غير مطابق'),
  pdf: bi('PDF', 'PDF'), xlsx: bi('Excel', 'إكسل'), csv: bi('CSV', 'CSV'), xbrl: bi('XBRL', 'XBRL'),
  check_in_at: bi('check-in time', 'وقت الحضور'), check_out_at: bi('check-out time', 'وقت الانصراف'),
  approved: bi('approved', 'مقبول'), rejected: bi('rejected', 'مرفوض'), pending: bi('pending', 'قيد المراجعة'), accepted: bi('accepted', 'مقبول'),
  plate: bi('plate', 'لوحة'), plates: bi('plates', 'لوحات'), faces: bi('faces', 'وجوه'), all: bi('all', 'الكل'),
  outside_geofence: bi('outside the branch area', 'خارج نطاق الفرع'), face_mismatch: bi('face did not match', 'الوجه غير مطابق'),
  liveness_failed: bi('liveness check failed', 'فشل التحقق من الحيوية'), no_face: bi('no face found', 'لم يُعثر على وجه'),
  not_scheduled: bi('no shift today', 'لا توجد وردية اليوم'), already_checked_in: bi('already checked in', 'مسجل حضور بالفعل'),
  mock_location: bi('fake location app', 'تطبيق موقع مزيف'), low_accuracy: bi('GPS not accurate enough', 'دقة الموقع غير كافية'),
  bad_password: bi('wrong password', 'كلمة مرور خاطئة'), unknown_user: bi('unknown username', 'اسم مستخدم غير معروف'),
  suspended: bi('suspended', 'موقوف'), active: bi('active', 'نشط'), invited: bi('invited', 'مدعو'),
  finance_summary: bi('finance summary', 'الملخص المالي'), orders: bi('orders', 'الطلبات'), receipts: bi('receipts', 'الإيصالات'),
  attendance: bi('attendance', 'الحضور'), customers: bi('customers', 'العملاء'), vehicles: bi('vehicles', 'المركبات'), workers: bi('workers', 'العمال'),
  income_statement: bi('income statement', 'قائمة الدخل'), balance_sheet: bi('balance sheet', 'الميزانية العمومية'),
  trial_balance: bi('trial balance', 'ميزان المراجعة'), cash_flow: bi('cash flow', 'التدفقات النقدية'), journal: bi('journal', 'اليومية'),
  tax_report: bi('tax report', 'تقرير الضريبة'), general_ledger: bi('general ledger', 'دفتر الأستاذ'),
  renewal: bi('renewal', 'تجديد'), new: bi('new plan', 'خطة جديدة'), upgrade: bi('upgrade', 'ترقية'),
};

function humanize(code: string): string {
  const s = code.replace(/(Fils|At)$/, '').replace(/[._]/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function word(v: unknown): Bi_Text {
  const s = String(v);
  const w = WORDS[s] ?? WORDS[s.toLowerCase()];
  if (w) return w;
  const h = /^[a-z][a-z0-9_]*$/.test(s) ? humanize(s).toLowerCase() : /^[A-Z][A-Z0-9_]+$/.test(s) ? humanize(s.toLowerCase()) : s;
  return bi(h, h);
}

// ---------------------------------------------------------------- labels

const LABELS: Record<string, Bi_Text> = {
  number: bi('Number', 'الرقم'), order: bi('Order', 'الطلب'), receipt: bi('Receipt', 'الإيصال'), refund: bi('Refund number', 'رقم الاسترداد'),
  reason: bi('Reason', 'السبب'), channel: bi('Sent by', 'أُرسل عبر'), sentBy: bi('Sent by', 'أُرسل عبر'), invitedBy: bi('Invitation sent by', 'أُرسلت الدعوة عبر'),
  methods: bi('Paid by', 'طرق الدفع'), plan: bi('Plan', 'الخطة'), planCode: bi('Plan', 'الخطة'),
  fromPlan: bi('Previous plan', 'الخطة السابقة'), features: bi('Features', 'الميزات'), hiddenFeatures: bi('Features now hidden', 'الميزات المخفية الآن'),
  changed: bi('Changed', 'ما تغيّر'), name: bi('Name', 'الاسم'), code: bi('Code', 'الرمز'), employeeCode: bi('Employee code', 'رمز الموظف'),
  items: bi('Items', 'البنود'), minutes: bi('Time', 'المدة'), billedHours: bi('Hours charged', 'الساعات المحتسبة'),
  period: bi('Period', 'الفترة'), date: bi('Date', 'التاريخ'), from: bi('From', 'من'), to: bi('To', 'إلى'),
  dataset: bi('Report', 'التقرير'), format: bi('Format', 'الصيغة'), rows: bi('Rows', 'عدد الصفوف'),
  ratePct: bi('Tax rate', 'نسبة الضريبة'), pricesIncludeTax: bi('Prices include tax', 'الأسعار شاملة الضريبة'), effectiveFrom: bi('Starts', 'يبدأ من'),
  radiusM: bi('Check-in radius', 'نطاق تسجيل الحضور'), polygonPoints: bi('Area corners', 'نقاط حدود المنطقة'),
  kind: bi('Type', 'النوع'), field: bi('Field', 'الحقل'), oldValue: bi('Old value', 'القيمة السابقة'), newValue: bi('New value', 'القيمة الجديدة'),
  at: bi('Time', 'الوقت'), checkOutAt: bi('Check-out', 'الانصراف'), endDate: bi('Last day', 'آخر يوم'), reassigned: bi('Jobs handed over', 'المهام المنقولة'),
  branches: bi('Branches', 'الفروع'), entries: bi('Shifts', 'الورديات'), immediate: bi('Applies today', 'يُطبق اليوم'),
  roles: bi('Roles', 'الأدوار'), permissions: bi('Permissions', 'الصلاحيات'), engine: bi('Face model', 'نموذج الوجه'), frames: bi('Photos taken', 'الصور الملتقطة'),
  minutesAllowed: bi('Minutes', 'الدقائق'), readOnly: bi('Read only', 'قراءة فقط'), includeMoney: bi('Includes money', 'يشمل الأموال'),
  version: bi('Version', 'الإصدار'), samples: bi('Samples', 'العينات'), baseVersion: bi('Based on', 'مبني على'),
  textVersion: bi('Consent text', 'نص الموافقة'), removedSamples: bi('Samples removed', 'العينات المحذوفة'), removedPhotos: bi('Photos removed', 'الصور المحذوفة'),
  hasPhone: bi('Has phone number', 'لديه رقم هاتف'), whatsappOptIn: bi('WhatsApp receipts', 'إيصالات واتساب'), vehicles: bi('Vehicles moved', 'المركبات المنقولة'),
  stations: bi('Stations', 'المحطات'), plates: bi('Plates', 'اللوحات'), faces: bi('Faces', 'الوجوه'), skipped: bi('Skipped', 'تم تخطيها'),
  scope: bi('Scope', 'النطاق'), bytes: bi('Size', 'الحجم'), photos: bi('Photos', 'الصور'), status: bi('Status', 'الحالة'),
  stationCode: bi('Station code', 'رمز المحطة'), email: bi('Email', 'البريد الإلكتروني'), resetMfa: bi('2-step reset', 'إعادة ضبط التحقق بخطوتين'),
  eligible: bi('Ready to use', 'جاهز للاستخدام'), reasons: bi('Notes', 'ملاحظات'), files: bi('Files', 'الملفات'),
  graceDays: bi('Grace days', 'أيام السماح'), endsAt: bi('Trial ends', 'تنتهي التجربة'), paidUntil: bi('Paid until', 'مدفوع حتى'),
  periodStart: bi('Period starts', 'تبدأ الفترة'), expiresAt: bi('Expires', 'ينتهي'), type: bi('File type', 'نوع الملف'),
  priceFils: bi('Price', 'السعر'), totalFils: bi('Total', 'الإجمالي'), amountFils: bi('Amount', 'المبلغ'), stayFils: bi('Time-at-station charge', 'رسوم المدة في المحطة'),
  expectedFils: bi('Expected in drawer', 'المتوقع في الدرج'), countedFils: bi('Counted', 'المعدود'), differenceFils: bi('Difference', 'الفرق'),
  method: bi('Method', 'الطريقة'), reversal: bi('Reversal entry', 'قيد العكس'), replacement: bi('New entry', 'القيد الجديد'),
  intoId: bi('Merged into', 'دُمج في'), plateKey: bi('Plate', 'اللوحة'), consentId: bi('Consent', 'الموافقة'), message: bi('Message', 'الرسالة'),
  level: bi('Level', 'المستوى'), preferences: bi('Settings', 'الإعدادات'), price: bi('Price', 'السعر'),
  enabled: bi('On', 'مفعّل'), isPublic: bi('Shown on the website', 'ظاهرة في الموقع'), sortOrder: bi('Order on the page', 'الترتيب في الصفحة'),
  nameEn: bi('Name (English)', 'الاسم (إنجليزي)'), nameAr: bi('Name (Arabic)', 'الاسم (عربي)'), taglineEn: bi('Tagline (English)', 'الشعار (إنجليزي)'),
  taglineAr: bi('Tagline (Arabic)', 'الشعار (عربي)'), displayName: bi('Name', 'الاسم'), displayNameEn: bi('Name (English)', 'الاسم (إنجليزي)'),
  displayNameAr: bi('Name (Arabic)', 'الاسم (عربي)'), phone: bi('Phone', 'الهاتف'), governorate: bi('Governorate', 'المحافظة'),
  workers: bi('Workers', 'العمال'), plateScansMonth: bi('Plate scans a month', 'مسح اللوحات شهريًا'), fineTune: bi('Own AI model training', 'تدريب نموذج خاص'),
  customRoles: bi('Custom roles', 'أدوار مخصصة'), limits: bi('Limits', 'الحدود'), monthlyFils: bi('Monthly price', 'السعر الشهري'),
  trialDays: bi('Trial days', 'أيام التجربة'), title: bi('Job title', 'المسمى الوظيفي'), roleId: bi('Role', 'الدور'),
  taxMode: bi('Tax mode', 'نوع الضريبة'), taxEnabled: bi('Tax on', 'الضريبة مفعّلة'), taxRatePct: bi('Tax rate', 'نسبة الضريبة'),
};

/** Values that are internal references: never shown. */
const HIDDEN = /(^id$|Id$|Ids$|^hash$|^ip$|^deviceId$|^userAgent$|^counts$|^platformUserId$)/;

function label(key: string): Bi_Text {
  return LABELS[key] ?? bi(humanize(key), humanize(key));
}

function value(key: string, v: unknown): Bi_Text | null {
  if (v === null || v === undefined || v === '') return null;
  if (/Fils$/.test(key)) return kwd(v);
  if (key === 'minutes') return minutesText(v);
  if (key === 'ratePct' || key === 'taxRatePct') return bi(`${v}%`, `${v}٪`);
  if (key === 'radiusM') return bi(`${v} m`, `${v} م`);
  if (key === 'bytes') { const kb = Math.round(Number(v) / 1024); return bi(kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`, kb >= 1024 ? `${(kb / 1024).toFixed(1)} م.ب` : `${kb} ك.ب`); }
  if (typeof v === 'boolean') return v ? bi('Yes', 'نعم') : bi('No', 'لا');
  if (typeof v === 'number') return bi(String(v), String(v));
  if (v instanceof Date || (typeof v === 'string' && ISO.test(v))) return kuwaitTime(v);
  if (Array.isArray(v)) {
    if (v.length === 0) return bi('none', 'لا شيء');
    if (v.every((x) => typeof x === 'string' || typeof x === 'number')) {
      const parts = v.map((x) => (key === 'changed' ? label(String(x)) : word(x)));
      return bi(parts.map((p) => p.en).join(', '), parts.map((p) => p.ar).join('، '));
    }
    return bi(`${v.length} items`, `${v.length} عناصر`);
  }
  if (typeof v === 'object') {
    const parts = Object.entries(v as Details).filter(([k, x]) => !HIDDEN.test(k) && x !== null && x !== undefined && typeof x !== 'object')
      .map(([k, x]) => { const l = label(k), val = value(k, x)!; return bi(`${l.en}: ${val.en}`, `${l.ar}: ${val.ar}`); });
    if (!parts.length) return null;
    return bi(parts.map((p) => p.en).join(' · '), parts.map((p) => p.ar).join(' · '));
  }
  return word(v);
}

/** before/after (or before/change) objects become one "Field: old → new" line per changed field. */
const isPlain = (v: unknown): v is Details => !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);

function changeLines(before: unknown, after: unknown, depth = 0): Audit_Line[] {
  if (!isPlain(after)) return [];
  const b = isPlain(before) ? before : {}, a = after;
  const lines: Audit_Line[] = [];
  for (const key of Object.keys(a)) {
    if (HIDDEN.test(key)) continue;
    // nested settings (plan limits, tax...): only the fields that really changed, one line each
    if (isPlain(a[key]) && depth < 2) { lines.push(...changeLines(b[key], a[key], depth + 1)); continue; }
    const nv = value(key, a[key]);
    if (!nv) continue;
    const ov = value(key, b[key]) ?? bi('—', '—');
    if (ov.en === nv.en) continue;
    lines.push({ label: label(key), value: bi(`${ov.en} → ${nv.en}`, `${ov.ar} ← ${nv.ar}`) });
  }
  return lines;
}

// ---------------------------------------------------------------- sentences

type Sentence = (d: Details) => Bi_Text;
const s = (en: string, ar: string): Sentence => () => bi(en, ar);
const n = (d: Details, k = 'number') => (d[k] !== undefined && d[k] !== null ? ` ${d[k]}` : '');

const SENTENCES: Record<string, Sentence> = {
  // sign-in and accounts
  'auth.password_change': s('Changed their password', 'غيّر كلمة المرور'),
  'auth.password_reset': s('Reset their password', 'أعاد تعيين كلمة المرور'),
  'auth.password_reset_requested': (d) => { const c = word(d.channel ?? 'sms'); return bi(`Asked for a password reset code by ${c.en}`, `طلب رمز إعادة تعيين كلمة المرور عبر ${c.ar}`); },
  'auth.password_link_used': s('Set a new password from the link', 'عيّن كلمة مرور جديدة من الرابط'),
  'auth.account_activated': s('Activated their account and chose a password', 'فعّل حسابه واختار كلمة مرور'),
  'auth.mfa_enable': s('Turned on 2-step sign-in', 'فعّل تسجيل الدخول بخطوتين'),
  'auth.recovery_code_used': s('Signed in with a recovery code', 'سجّل الدخول برمز استرداد'),
  'auth.logout_all': s('Signed out on all devices', 'سجّل الخروج من جميع الأجهزة'),
  'user.sign_out': s('Signed a user out of all devices', 'أخرج مستخدمًا من جميع الأجهزة'),
  'user.unlock': s('Unlocked a user after too many wrong passwords', 'ألغى قفل مستخدم بعد محاولات خاطئة كثيرة'),
  'user.roles_update': s("Changed a user's roles", 'غيّر أدوار مستخدم'),
  'me.profile_update': s('Updated their own profile', 'حدّث ملفه الشخصي'),
  // team
  'worker.create': (d) => { const c = word(d.invitedBy ?? 'sms'); return bi(`Added a new worker and sent the activation link by ${c.en}`, `أضاف عاملًا جديدًا وأرسل رابط التفعيل عبر ${c.ar}`); },
  'worker.update': s("Updated a worker's details", 'حدّث بيانات عامل'),
  'worker.branches_update': s("Changed a worker's branches", 'غيّر فروع عامل'),
  'worker.schedule_update': s("Changed a worker's weekly schedule", 'غيّر الجدول الأسبوعي لعامل'),
  'worker.password_link': (d) => { const c = word(d.sentBy ?? 'sms'); return bi(`Sent a worker a new-password link by ${c.en}`, `أرسل لعامل رابط كلمة مرور جديدة عبر ${c.ar}`); },
  'worker.invitation_resend': (d) => { const c = word(d.sentBy ?? 'sms'); return bi(`Sent the activation link again by ${c.en}`, `أعاد إرسال رابط التفعيل عبر ${c.ar}`); },
  'worker.suspend': s('Suspended a worker', 'أوقف عاملًا'),
  'worker.reactivate': s('Reactivated a worker', 'أعاد تفعيل عامل'),
  'worker.deactivate': s('Ended a worker’s employment', 'أنهى خدمة عامل'),
  'worker.device_sign_out': s("Signed a worker out of a phone", 'أخرج عاملًا من أحد الهواتف'),
  'worker.face_enrolled': s("Registered a worker's face for check-in", 'سجّل وجه عامل لتسجيل الحضور'),
  'worker.face_removed': s("Removed a worker's face data", 'حذف بيانات وجه عامل'),
  'role.create': (d) => bi(`Created the role “${d.name ?? ''}”`, `أنشأ الدور «${d.name ?? ''}»`),
  'role.delete': (d) => bi(`Deleted the role “${d.name ?? ''}”`, `حذف الدور «${d.name ?? ''}»`),
  'role.permissions_update': s("Changed a role's permissions", 'غيّر صلاحيات دور'),
  'role.update': s("Changed a role's permissions", 'غيّر صلاحيات دور'),
  // attendance
  'attendance.check_in': s('Checked in', 'سجّل الحضور'),
  'attendance.check_out': s('Checked out', 'سجّل الانصراف'),
  'attendance.manual_check_in': s('Recorded a check-in by hand', 'سجّل حضورًا يدويًا'),
  'attendance.manual_check_out': s('Recorded a check-out by hand', 'سجّل انصرافًا يدويًا'),
  'attendance.corrected': s('Corrected an attendance time', 'صحّح وقت حضور'),
  'attendance.auto_closed': s('Closed an open shift automatically at the end of the day', 'أُغلقت وردية مفتوحة تلقائيًا في نهاية اليوم'),
  'attendance.refused': (d) => { const r = word(d.reason ?? ''); return bi(`A check-in was refused${d.reason ? `: ${r.en}` : ''}`, `رُفض تسجيل حضور${d.reason ? `: ${r.ar}` : ''}`); },
  // orders and money
  'order.create': (d) => bi(`Opened order${n(d)}`, `فتح الطلب${n(d)}`),
  'order.ready': (d) => bi(`Marked order${n(d)} ready to pay`, `جعل الطلب${n(d)} جاهزًا للدفع`),
  'order.car_out': (d) => bi(`Car left the station (order${n(d)})`, `خرجت السيارة من المحطة (الطلب${n(d)})`),
  'order.cancel': (d) => bi(`Cancelled order${n(d)}`, `ألغى الطلب${n(d)}`),
  'receipt.issue': (d) => { const t = kwd(d.totalFils); return bi(`Issued receipt${n(d)} for ${t.en}`, `أصدر الإيصال${n(d)} بمبلغ ${t.ar}`); },
  'receipt.refund': (d) => { const t = kwd(d.amountFils); return bi(`Refunded ${t.en} on receipt${n(d, 'receipt')}`, `استرد ${t.ar} من الإيصال${n(d, 'receipt')}`); },
  'cash.drawer_close': (d) => { const t = kwd(d.differenceFils ?? 0); return bi(`Closed the cash drawer (difference ${t.en})`, `أغلق درج النقدية (الفرق ${t.ar})`); },
  'journal.confirm': s('Confirmed a journal entry', 'اعتمد قيد يومية'),
  'journal.correct': s('Corrected a journal entry', 'صحّح قيد يومية'),
  'journal.period_lock': (d) => bi(`Locked the accounting period${d.period ? ` ${d.period}` : ''}`, `أقفل الفترة المحاسبية${d.period ? ` ${d.period}` : ''}`),
  'data.export': (d) => { const r = word(d.dataset ?? 'data'), f = word(d.format ?? ''); return bi(`Downloaded the ${r.en} report${d.format ? ` as ${f.en}` : ''}`, `نزّل تقرير ${r.ar}${d.format ? ` بصيغة ${f.ar}` : ''}`); },
  // customers and cars
  'customer.create': s('Added a customer', 'أضاف عميلًا'),
  'customer.update': s("Updated a customer's details", 'حدّث بيانات عميل'),
  'customer.merge': s('Merged two customer records', 'دمج سجلي عميلين'),
  'customer.anonymize': s("Erased a customer's personal data", 'مسح البيانات الشخصية لعميل'),
  'customer.whatsapp_opt_in': s('Customer agreed to WhatsApp receipts', 'وافق العميل على إيصالات واتساب'),
  'customer.whatsapp_opt_out': s('Customer stopped WhatsApp receipts', 'أوقف العميل إيصالات واتساب'),
  'vehicle.create': (d) => bi(`Added a car${d.plateKey ? ` (plate ${d.plateKey})` : ''}`, `أضاف سيارة${d.plateKey ? ` (لوحة ${d.plateKey})` : ''}`),
  'vehicle.update': s("Updated a car's details", 'حدّث بيانات سيارة'),
  'vehicle.transfer': s('Moved a car to another customer', 'نقل سيارة إلى عميل آخر'),
  // catalog and settings
  'service.create': (d) => bi(`Added a service${d.priceFils != null ? ` at ${kwd(d.priceFils).en}` : ''}`, `أضاف خدمة${d.priceFils != null ? ` بسعر ${kwd(d.priceFils).ar}` : ''}`),
  'service.update': s('Updated a service', 'حدّث خدمة'),
  'service.price_set': (d) => bi(`Set a service price to ${kwd(d.priceFils).en}`, `حدّد سعر خدمة بـ ${kwd(d.priceFils).ar}`),
  'service.retire': s('Stopped offering a service', 'أوقف تقديم خدمة'),
  'service.unretire': s('Started offering a service again', 'أعاد تقديم خدمة'),
  'tax.rate_set': (d) => bi(`Set the tax rate to ${d.ratePct ?? 0}%`, `حدّد نسبة الضريبة بـ ${d.ratePct ?? 0}٪`),
  'branch.create': (d) => bi(`Added the branch “${d.name ?? ''}”`, `أضاف الفرع «${d.name ?? ''}»`),
  'branch.update': s("Updated a branch's details", 'حدّث بيانات فرع'),
  'branch.geofence_update': s("Changed a branch's check-in area", 'غيّر نطاق تسجيل الحضور لفرع'),
  'station.profile_update': s("Updated the station's details", 'حدّث بيانات المحطة'),
  'station.tax_update': s('Changed the tax settings', 'غيّر إعدادات الضريبة'),
  'station.settings_update': s('Changed the station settings', 'غيّر إعدادات المحطة'),
  'station.setup_complete': s('Finished the station set-up', 'أكمل إعداد المحطة'),
  'station.logo_update': s('Uploaded a new logo', 'رفع شعارًا جديدًا'),
  'station.logo_remove': s('Removed the logo', 'حذف الشعار'),
  'support.access_grant': (d) => bi(`Let Warshtek support access the station for ${d.minutes ?? '?'} minutes`, `سمح لدعم ورشتك بالدخول إلى المحطة لمدة ${d.minutes ?? '?'} دقيقة`),
  'support.access_revoke': s('Ended Warshtek support access', 'أنهى وصول دعم ورشتك'),
  // plan and billing
  'billing.free_plan': (d) => { const p = word(d.from ?? ''); return bi(`Switched to the Free plan${d.from ? ` from ${p.en}` : ''}`, `انتقل إلى الخطة المجانية${d.from ? ` من ${p.ar}` : ''}`); },
  'billing.invoice': (d) => { const t = kwd(d.amountFils); return bi(`Created invoice${n(d)} for ${t.en}`, `أنشأ الفاتورة${n(d)} بمبلغ ${t.ar}`); },
  'billing.paid': (d) => { const t = kwd(d.amountFils); return bi(`Invoice${n(d)} paid: ${t.en}`, `دُفعت الفاتورة${n(d)}: ${t.ar}`); },
  'billing.payment_failed': (d) => { const r = word(d.reason ?? ''); return bi(`Payment for invoice${n(d)} failed${d.reason ? ` (${r.en})` : ''}`, `فشل دفع الفاتورة${n(d)}${d.reason ? ` (${r.ar})` : ''}`); },
  // AI and data
  'ai.data_donation.on': s('Agreed to share anonymous data to improve the AI', 'وافق على مشاركة بيانات مجهولة لتحسين الذكاء الاصطناعي'),
  'ai.data_donation.off': s('Stopped sharing data for the AI', 'أوقف مشاركة البيانات للذكاء الاصطناعي'),
  'ai.face_data.on': s('Agreed to share their face photos for the AI', 'وافق على مشاركة صور وجهه للذكاء الاصطناعي'),
  'ai.face_data.off': s('Stopped sharing their face photos', 'أوقف مشاركة صور وجهه'),
  'ai.plate_training.consent_on': s("Agreed to use the station's plate photos for training", 'وافق على استخدام صور لوحات المحطة للتدريب'),
  'ai.plate_training.consent_off': s('Stopped using plate photos for training', 'أوقف استخدام صور اللوحات للتدريب'),
  'ai.training.requested': s('Asked for a plate reader trained on this station', 'طلب قارئ لوحات مدرّبًا على هذه المحطة'),
  'ai.training.cancelled': s('Cancelled a training request', 'ألغى طلب تدريب'),
  'ai.training.bundle': s('Downloaded a station training set', 'نزّل مجموعة تدريب لمحطة'),
  'ai.training.package': s('Uploaded a trained plate model', 'رفع نموذج لوحات مدرّبًا'),
  'ai.training.failed': s('Marked a training job as failed', 'سجّل فشل مهمة تدريب'),
  'ai.model.promoted': (d) => bi(`Started using plate model ${d.version ?? ''}`.trim(), `بدأ استخدام نموذج اللوحات ${d.version ?? ''}`.trim()),
  'ai.model.rejected': s('Rejected a new plate model', 'رفض نموذج لوحات جديد'),
  'ai.model.rolled_back': (d) => bi(`Went back to plate model ${d.to ?? ''}`.trim(), `عاد إلى نموذج اللوحات ${d.to ?? ''}`.trim()),
  'ai.data.collect': s('Collected newly shared AI data', 'جمع بيانات الذكاء الاصطناعي المشتركة حديثًا'),
  'ai.data.review': s('Reviewed an AI data sample', 'راجع عينة بيانات للذكاء الاصطناعي'),
  'ai.data.export': s('Downloaded an AI dataset', 'نزّل مجموعة بيانات للذكاء الاصطناعي'),
  // company (admin console)
  'session.login': s('Signed in to the admin console', 'سجّل الدخول إلى لوحة الإدارة'),
  'staff.create': s('Added a staff member', 'أضاف موظفًا للشركة'),
  'staff.update': s("Updated a staff member's details", 'حدّث بيانات موظف'),
  'staff.suspend': s('Suspended a staff member', 'أوقف موظفًا'),
  'staff.reactivate': s('Reactivated a staff member', 'أعاد تفعيل موظف'),
  'staff.reset_password': s("Reset a staff member's password", 'أعاد تعيين كلمة مرور موظف'),
  'staff.password_change': s('Changed their password', 'غيّر كلمة المرور'),
  'staff.mfa_enabled': s('Turned on 2-step sign-in', 'فعّل تسجيل الدخول بخطوتين'),
  'department.create': s('Created a department', 'أنشأ قسمًا'),
  'plan.create': s('Created a plan', 'أنشأ خطة'),
  'plan.update': s('Changed a plan', 'غيّر خطة'),
  'plan_feature.update': s('Changed a feature', 'غيّر ميزة'),
  'station.create': (d) => bi(`Created the station ${d.stationCode ?? ''}`.trim(), `أنشأ المحطة ${d.stationCode ?? ''}`.trim()),
  'station.created': s('Station account created', 'أُنشئ حساب المحطة'),
  'station.update': s("Changed a station's plan or status", 'غيّر خطة أو حالة محطة'),
  'station.owner_invitation_resent': s("Sent the owner's activation link again", 'أعاد إرسال رابط التفعيل للمالك'),
  'station.trial_start': s('Started a free trial', 'بدأ فترة تجربة مجانية'),
  'station.trial_change': s('Changed the free trial', 'عدّل فترة التجربة المجانية'),
  'station.trial_converted': (d) => { const p = word(d.plan ?? ''); return bi(`Moved the station from the trial to the ${p.en} plan`, `نقل المحطة من التجربة إلى خطة ${p.ar}`); },
  'station.trial_ended': s('Free trial ended: moved to the Free plan', 'انتهت التجربة المجانية: انتقلت إلى الخطة المجانية'),
  'station.renewal_invoice': (d) => bi(`Sent renewal invoice${n(d)} (${kwd(d.amountFils).en})`, `أرسل فاتورة التجديد${n(d)} (${kwd(d.amountFils).ar})`),
  'station.subscription_ended': s('Renewal not paid: moved to the Free plan', 'لم يُدفع التجديد: انتقلت إلى الخطة المجانية'),
  'request.approved': s('Approved a station request', 'وافق على طلب محطة'),
  'request.rejected': s('Rejected a station request', 'رفض طلب محطة'),
};

const GROUPS: Record<string, Bi_Text> = {
  auth: bi('Sign-in', 'تسجيل الدخول'), user: bi('User', 'مستخدم'), me: bi('Profile', 'الملف الشخصي'), worker: bi('Worker', 'عامل'),
  role: bi('Role', 'دور'), attendance: bi('Attendance', 'الحضور'), order: bi('Order', 'طلب'), receipt: bi('Receipt', 'إيصال'),
  cash: bi('Cash', 'النقدية'), journal: bi('Journal', 'اليومية'), data: bi('Data', 'البيانات'), customer: bi('Customer', 'عميل'),
  vehicle: bi('Car', 'سيارة'), service: bi('Service', 'خدمة'), tax: bi('Tax', 'الضريبة'), branch: bi('Branch', 'فرع'),
  station: bi('Station', 'المحطة'), support: bi('Support', 'الدعم'), billing: bi('Billing', 'الفوترة'), ai: bi('AI', 'الذكاء الاصطناعي'),
  session: bi('Sign-in', 'تسجيل الدخول'), staff: bi('Staff', 'موظف'), department: bi('Department', 'قسم'), plan: bi('Plan', 'خطة'),
  plan_feature: bi('Feature', 'ميزة'), request: bi('Request', 'طلب'),
};

/** Fallback for an action with no sentence: "Order · Car out". */
function fallbackTitle(action: string): Bi_Text {
  const [group, ...rest] = action.split('.');
  const g = GROUPS[group] ?? bi(humanize(group), humanize(group));
  const what = rest.length ? humanize(rest.join(' ')) : '';
  return bi(what ? `${g.en} · ${what}` : g.en, what ? `${g.ar} · ${what}` : g.ar);
}

/** Detail keys already said by the sentence, so they are not repeated as a line. */
const IN_SENTENCE: Record<string, string[]> = {
  'order.create': ['number'], 'order.ready': ['number'], 'order.car_out': ['number'], 'order.cancel': ['number'],
  'receipt.issue': ['number', 'totalFils'], 'receipt.refund': ['receipt', 'amountFils'], 'billing.invoice': ['number', 'amountFils'],
  'billing.paid': ['number', 'amountFils'], 'billing.payment_failed': ['number', 'reason'], 'billing.free_plan': ['from'],
  'role.create': ['name'], 'role.delete': ['name'], 'branch.create': ['name'], 'service.price_set': ['priceFils'], 'service.create': ['priceFils'],
  'tax.rate_set': ['ratePct'], 'attendance.refused': ['reason'], 'data.export': ['dataset', 'format'], 'journal.period_lock': ['period'],
  'worker.create': ['invitedBy'], 'worker.password_link': ['sentBy'], 'worker.invitation_resend': ['sentBy'],
  'auth.password_reset_requested': ['channel'], 'vehicle.create': ['plateKey'], 'support.access_grant': ['minutes'],
  'station.create': ['stationCode'], 'station.trial_converted': ['plan'], 'station.renewal_invoice': ['number', 'amountFils'],
  'ai.model.promoted': ['version'], 'ai.model.rolled_back': ['to'], 'cash.drawer_close': ['differenceFils'],
};

/** The readable form of one audit row. */
export function describeAudit(action: string, details: Details | null | undefined): Audit_Text {
  const d = details ?? {};
  const sentence = SENTENCES[action] ?? (action.startsWith('request.') ? s(`${fallbackTitle(action).en}`, fallbackTitle(action).ar) : null);
  const title = sentence ? sentence(d) : fallbackTitle(action);
  const skip = new Set(IN_SENTENCE[action] ?? []);
  const lines: Audit_Line[] = [];

  // before/after pairs first, as "old → new"
  const after = d.after ?? d.change;
  const paired = d.before && after && typeof after === 'object' && !Array.isArray(after);
  if (paired) lines.push(...changeLines(d.before, after));

  for (const [key, raw] of Object.entries(d)) {
    if (skip.has(key) || HIDDEN.test(key)) continue;
    if (paired && (key === 'before' || key === 'after' || key === 'change')) continue;
    if (key === 'changed' && paired) continue;
    const v = value(key, raw);
    if (!v) continue;
    lines.push({ label: label(key), value: v });
  }
  return { title, lines: lines.slice(0, 12) };
}
