import type { Inline_Image } from './Messaging';

/**
 * Warshtek emails: one compact branded layout (dark header, white card, footer) built for phones first (Gmail app,
 * Apple Mail, Outlook): tables, inline styles, no attachments, no tracking. The logo is drawn with HTML (a teal-edged
 * badge with the amber W) so it shows everywhere without "load images"; once the logo is on a public HTTPS address,
 * set EMAIL_LOGO_URL and the real picture is used instead. Arabic emails are right-to-left. Plain text is always sent too.
 */
export interface Branded_Email { subject: string; text: string; html: string; inlineImages: Inline_Image[] }

export const BRAND = { ink: '#0D1B2A', steel: '#14324F', teal: '#19C3B5', tealDark: '#0E8A86', amber: '#F2B544', text: '#1F2D3D', muted: '#5A6B7D', page: '#F1F4F8', soft: '#F5F7FA', line: '#E4E9EF' };

export const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const FONT = "-apple-system,'Segoe UI',Roboto,Tahoma,Arial,Helvetica,sans-serif";

/** The header mark: the hosted logo when EMAIL_LOGO_URL is set, otherwise the badge drawn in HTML. */
function logoMark(): string {
  const url = process.env.EMAIL_LOGO_URL;
  if (url && /^https:\/\//.test(url)) {
    return `<img src="${esc(url)}" width="36" height="36" alt="" style="display:block;border:0;width:36px;height:36px">`;
  }
  return `<div style="width:32px;height:32px;border-radius:9px;background:${BRAND.steel};border:2px solid ${BRAND.teal};color:${BRAND.amber};font-family:${FONT};font-size:18px;font-weight:800;line-height:32px;text-align:center">W</div>`;
}

/** A "bulletproof" button (a table cell, so it keeps its colour in Outlook too). */
export function emailButton(label: string, href: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td style="background:${BRAND.tealDark};border-radius:8px;mso-padding-alt:12px 24px">
<a href="${esc(href)}" style="display:inline-block;padding:12px 24px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px">${esc(label)}</a>
</td></tr></table>`;
}

/** Wraps body rows (each a <tr>) in the Warshtek frame. */
export function brandedLayout(o: { locale: 'ar' | 'en'; preheader: string; title: string; rows: string; footerNote: string }): string {
  const ar = o.locale === 'ar';
  const dir = ar ? 'rtl' : 'ltr';
  const align = ar ? 'right' : 'left';
  const year = new Date().getFullYear();
  return `<!doctype html>
<html lang="${o.locale}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting"><meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light"><title>${esc(o.title)}</title></head>
<body style="margin:0;padding:0;background:${BRAND.page};-webkit-text-size-adjust:100%;text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${esc(o.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BRAND.page}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;max-width:520px" dir="${dir}">

<tr><td style="background:${BRAND.ink};border-radius:12px 12px 0 0;padding:16px 24px;border-bottom:3px solid ${BRAND.teal}" align="${align}">
  <table role="presentation" cellpadding="0" cellspacing="0" dir="ltr"><tr>
    <td style="padding-right:10px;vertical-align:middle">${logoMark()}</td>
    <td style="vertical-align:middle;font-family:${FONT};font-size:20px;line-height:24px;font-weight:700;color:#ffffff;white-space:nowrap">Warsh<span style="color:${BRAND.teal}">tek</span></td>
  </tr></table>
</td></tr>

<tr><td style="background:#ffffff;border-radius:0 0 12px 12px;padding:28px 24px;font-family:${FONT};color:${BRAND.text}" align="${align}" dir="${dir}">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" dir="${dir}">${o.rows}</table>
</td></tr>

<tr><td style="padding:20px 16px 4px;font-family:${FONT};font-size:12px;line-height:18px;color:#8593A3" align="center" dir="${dir}">
  ${esc(o.footerNote)}<br><br>
  <span style="color:${BRAND.steel};font-weight:600">Warshtek · ورشتك</span> &nbsp;·&nbsp; ${ar ? 'الكويت' : 'Kuwait'} &nbsp;·&nbsp; © ${year}
</td></tr>

</table></td></tr></table></body></html>`;
}

export interface Invitation_Email_Input {
  locale: 'ar' | 'en';
  ownerName: string;
  stationName: string;
  stationCode: string;
  username: string;
  link: string;
  expiresAt: Date;
}

/** Owner activation email (the station's default language). The link is the only secret: single use, 48 h. */
export function invitationEmail(i: Invitation_Email_Input): Branded_Email {
  const ar = i.locale === 'ar';
  const until = i.expiresAt.toLocaleString(ar ? 'ar-KW' : 'en-GB', { timeZone: 'Asia/Kuwait', dateStyle: 'medium', timeStyle: 'short' });
  const t = ar ? {
    subject: `فعّل حساب مالك محطة ${i.stationName} على ورشتك`,
    preheader: 'محطتك جاهزة. فعّل حسابك خلال 48 ساعة.',
    title: 'مرحباً بك في ورشتك',
    hello: `مرحباً ${i.ownerName}،`,
    intro: `تمت الموافقة على طلبك، ومحطة «${i.stationName}» جاهزة الآن على ورشتك. اضغط الزر لتفعيل حساب المالك واختيار كلمة المرور الخاصة بك.`,
    button: 'تفعيل حسابي',
    details: 'بيانات الدخول', station: 'المحطة', code: 'رمز المحطة', user: 'اسم المستخدم',
    expires: `الرابط يعمل مرة واحدة فقط وينتهي في ${until} (بتوقيت الكويت).`,
    nextTitle: 'الخطوات التالية',
    steps: ['فعّل حسابك واختر كلمة مرور قوية.', 'نزّل تطبيق ورشتك على هاتف المحطة.', 'أدخل رمز المحطة، ثم سجّل الدخول باسم المستخدم.', 'فعّل التحقق بخطوتين لحماية حسابك.'],
    fallback: 'الزر لا يعمل؟ انسخ هذا الرابط والصقه في المتصفح:',
    footer: 'وصلتك هذه الرسالة لأنه تم إنشاء محطة على ورشتك باسمك. إذا لم تطلب ذلك فتجاهلها، ولن يتم تفعيل الحساب.',
  } : {
    subject: `Activate your Warshtek owner account for ${i.stationName}`,
    preheader: 'Your station is ready. Activate your account within 48 hours.',
    title: 'Welcome to Warshtek',
    hello: `Hello ${i.ownerName},`,
    intro: `Your request was approved and "${i.stationName}" is now live on Warshtek. Press the button to activate the owner account and choose your own password.`,
    button: 'Activate my account',
    details: 'Your sign-in details', station: 'Station', code: 'Station code', user: 'Username',
    expires: `The link works once and expires on ${until} (Kuwait time).`,
    nextTitle: 'What happens next',
    steps: ['Activate your account and choose a strong password.', 'Install the Warshtek app on the station phone.', 'Enter the station code, then sign in with your username.', 'Turn on 2-step verification to protect your account.'],
    fallback: 'Button not working? Copy this link into your browser:',
    footer: 'You received this email because a Warshtek station was created in your name. If you did not ask for it, ignore this email and the account stays inactive.',
  };
  const align = ar ? 'right' : 'left';
  const dir = ar ? 'rtl' : 'ltr';
  const detail = (label: string, value: string, code = true) => `<tr>
<td style="padding:5px 0;font-size:13px;color:${BRAND.muted};width:40%" align="${align}">${esc(label)}</td>
<td style="padding:5px 0;font-size:14px;font-weight:600;color:${BRAND.ink}" align="${align}">${code ? `<span dir="ltr" style="font-family:Consolas,'Courier New',monospace;letter-spacing:0.5px">${esc(value)}</span>` : esc(value)}</td></tr>`;
  const step = (n: number, s: string) => `<tr>
<td width="30" style="padding:5px 0;vertical-align:top"><div style="width:20px;height:20px;border-radius:10px;background:${BRAND.soft};border:1px solid ${BRAND.line};color:${BRAND.tealDark};font-size:11px;font-weight:700;line-height:20px;text-align:center">${n}</div></td>
<td style="padding:6px 0 4px;font-size:14px;line-height:20px;color:${BRAND.text}" align="${align}">${esc(s)}</td></tr>`;

  const rows = `
<tr><td style="font-size:20px;line-height:28px;font-weight:700;color:${BRAND.ink};padding-bottom:12px" align="${align}">${esc(t.title)}</td></tr>
<tr><td style="font-size:14px;line-height:22px;padding-bottom:20px" align="${align}">${esc(t.hello)}<br>${esc(t.intro)}</td></tr>
<tr><td style="padding-bottom:22px" align="${align}">${emailButton(t.button, i.link)}</td></tr>
<tr><td style="background:${BRAND.soft};border:1px solid ${BRAND.line};border-radius:8px;padding:12px 16px" align="${align}">
  <div style="font-size:11px;font-weight:600;letter-spacing:0.6px;text-transform:uppercase;color:${BRAND.muted};padding-bottom:2px">${esc(t.details)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" dir="${dir}">
    ${detail(t.station, i.stationName, false)}${detail(t.code, i.stationCode)}${detail(t.user, i.username)}
  </table>
</td></tr>
<tr><td style="padding-top:14px" align="${align}"><div style="font-size:13px;line-height:20px;color:${BRAND.muted}">${esc(t.expires)}</div></td></tr>
<tr><td style="padding-top:22px;font-size:15px;font-weight:600;color:${BRAND.ink}" align="${align}">${esc(t.nextTitle)}</td></tr>
<tr><td style="padding-top:6px" align="${align}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" dir="${dir}">${t.steps.map((s, n) => step(n + 1, s)).join('')}</table></td></tr>
<tr><td style="padding-top:20px;border-top:1px solid ${BRAND.line};font-size:12px;line-height:18px;color:${BRAND.muted}" align="${align}">${esc(t.fallback)}<br>
  <a href="${esc(i.link)}" style="color:${BRAND.tealDark};word-break:break-all" dir="ltr">${esc(i.link)}</a></td></tr>`;

  const text = [t.hello, '', t.intro, i.link, '', `${t.station}: ${i.stationName}`, `${t.code}: ${i.stationCode}`, `${t.user}: ${i.username}`, '',
    t.expires, '', `${t.nextTitle}:`, ...t.steps.map((s, n) => `${n + 1}. ${s}`), '', t.footer, '', 'Warshtek · ورشتك'].join('\n');
  const html = brandedLayout({ locale: i.locale, preheader: t.preheader, title: t.title, rows, footerNote: t.footer });
  return { subject: t.subject, text, html, inlineImages: [] };
}
