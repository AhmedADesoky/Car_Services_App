import { BRAND, Branded_Email, brandedLayout, esc } from './Invitation_Email';

export interface Login_Code_Email_Input { name: string; code: string; minutes: number; ip: string; at: Date }

/** Admin console sign-in code (step 2). Shows where and when it was asked for, so a stranger's attempt stands out. */
export function loginCodeEmail(i: Login_Code_Email_Input): Branded_Email {
  const when = i.at.toLocaleString('en-GB', { timeZone: 'Asia/Kuwait', dateStyle: 'medium', timeStyle: 'short' });
  const subject = `${i.code} is your Warshtek sign-in code`;
  const rows = `
<tr><td style="font-size:20px;line-height:28px;font-weight:700;color:${BRAND.ink};padding-bottom:12px">Your sign-in code</td></tr>
<tr><td style="font-size:14px;line-height:22px;padding-bottom:20px">Hi ${esc(i.name)},<br>Enter this code to finish signing in to the Warshtek admin console.</td></tr>
<tr><td align="center" style="background:${BRAND.soft};border:1px solid ${BRAND.line};border-radius:8px;padding:16px 8px">
  <span style="font-family:Consolas,'SF Mono',Menlo,'Courier New',monospace;font-size:30px;line-height:36px;font-weight:700;letter-spacing:8px;color:${BRAND.ink};padding-left:8px">${esc(i.code)}</span></td></tr>
<tr><td align="center" style="padding:10px 0 22px;font-size:13px;line-height:20px;color:${BRAND.muted}">This code expires in ${i.minutes} minutes and can be used once.</td></tr>
<tr><td style="border-top:1px solid ${BRAND.line};padding-top:16px;font-size:13px;line-height:21px;color:${BRAND.muted}">
  Requested on ${esc(when)} (Kuwait time) from IP <span dir="ltr">${esc(i.ip)}</span>.<br>
  If you didn't try to sign in, someone may know your password. Don't share this code, and change your password.</td></tr>`;
  const text = [`Hi ${i.name},`, '', `Your Warshtek admin sign-in code: ${i.code}`, `It expires in ${i.minutes} minutes and can be used once.`, '',
    `Requested on ${when} (Kuwait time) from IP ${i.ip}.`, "If you didn't try to sign in, someone may know your password. Don't share this code, and change your password.", '', 'Warshtek · ورشتك'].join('\n');
  const html = brandedLayout({ locale: 'en', preheader: `Your code is ${i.code}. It expires in ${i.minutes} minutes.`, title: 'Your sign-in code', rows,
    footerNote: 'Warshtek staff will never ask you for this code.' });
  return { subject, text, html, inlineImages: [] };
}

export interface Station_Code_Email_Input { locale: 'ar' | 'en'; name: string; stationName: string; code: string; minutes: number; purpose: 'setup' | 'signin' }

/** Station app code: turning on 2-step verification (setup) or signing in (signin). In the user's language. */
export function stationCodeEmail(i: Station_Code_Email_Input): Branded_Email {
  const ar = i.locale === 'ar';
  const align = ar ? 'right' : 'left';
  const t = ar ? {
    subject: `${i.code} رمز التحقق في ورشتك`,
    title: i.purpose === 'setup' ? 'فعّل التحقق بخطوتين' : 'رمز تسجيل الدخول',
    hello: `مرحباً ${i.name}،`,
    intro: i.purpose === 'setup'
      ? `أدخل هذا الرمز في تطبيق ورشتك لتفعيل التحقق بخطوتين لحسابك في ${i.stationName}.`
      : `أدخل هذا الرمز في تطبيق ورشتك لإكمال تسجيل الدخول إلى ${i.stationName}.`,
    expires: `ينتهي الرمز خلال ${i.minutes} دقائق ويُستخدم مرة واحدة.`,
    warn: 'إذا لم تحاول تسجيل الدخول، فقد يكون شخص آخر يعرف كلمة المرور. لا تشارك هذا الرمز، وغيّر كلمة المرور.',
    footer: 'فريق ورشتك لن يطلب منك هذا الرمز أبداً.',
  } : {
    subject: `${i.code} is your Warshtek verification code`,
    title: i.purpose === 'setup' ? 'Turn on 2-step verification' : 'Your sign-in code',
    hello: `Hi ${i.name},`,
    intro: i.purpose === 'setup'
      ? `Enter this code in the Warshtek app to turn on 2-step verification for your ${i.stationName} account.`
      : `Enter this code in the Warshtek app to finish signing in to ${i.stationName}.`,
    expires: `This code expires in ${i.minutes} minutes and can be used once.`,
    warn: "If you didn't try to sign in, someone may know your password. Don't share this code, and change your password.",
    footer: 'Warshtek will never ask you for this code.',
  };
  const rows = `
<tr><td style="font-size:20px;line-height:28px;font-weight:700;color:${BRAND.ink};padding-bottom:12px" align="${align}">${esc(t.title)}</td></tr>
<tr><td style="font-size:14px;line-height:22px;padding-bottom:20px" align="${align}">${esc(t.hello)}<br>${esc(t.intro)}</td></tr>
<tr><td align="center" style="background:${BRAND.soft};border:1px solid ${BRAND.line};border-radius:8px;padding:16px 8px">
  <span dir="ltr" style="font-family:Consolas,'SF Mono',Menlo,'Courier New',monospace;font-size:30px;line-height:36px;font-weight:700;letter-spacing:8px;color:${BRAND.ink};padding-left:8px">${esc(i.code)}</span></td></tr>
<tr><td align="center" style="padding:10px 0 22px;font-size:13px;line-height:20px;color:${BRAND.muted}">${esc(t.expires)}</td></tr>
<tr><td style="border-top:1px solid ${BRAND.line};padding-top:16px;font-size:13px;line-height:21px;color:${BRAND.muted}" align="${align}">${esc(t.warn)}</td></tr>`;
  const text = [t.hello, '', t.intro, '', i.code, '', t.expires, '', t.warn, '', 'Warshtek · ورشتك'].join('\n');
  const html = brandedLayout({ locale: i.locale, preheader: `${i.code} · ${t.expires}`, title: t.title, rows, footerNote: t.footer });
  return { subject: t.subject, text, html, inlineImages: [] };
}
