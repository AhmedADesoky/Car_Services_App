import { BRAND, Branded_Email, brandedLayout, emailButton, esc } from './Invitation_Email';

/**
 * Employee account emails, in the person's language:
 *  - activation (new account) / password link (manager asked for a new password): one-time link, the person chooses
 *    their own password; the link is the only secret.
 *  - "forgot password" code.
 */
export interface Account_Link_Email_Input {
  locale: 'ar' | 'en'; name: string; stationName: string; stationCode: string; username: string;
  link: string; expiresAt: Date; purpose: 'activate' | 'reset';
}

export function accountLinkEmail(i: Account_Link_Email_Input): Branded_Email {
  const ar = i.locale === 'ar';
  const align = ar ? 'right' : 'left';
  const dir = ar ? 'rtl' : 'ltr';
  const until = i.expiresAt.toLocaleString(ar ? 'ar-KW' : 'en-GB', { timeZone: 'Asia/Kuwait', dateStyle: 'medium', timeStyle: 'short' });
  const activate = i.purpose === 'activate';
  const t = ar ? {
    subject: activate ? `حسابك في ${i.stationName} جاهز على ورشتك` : `اختر كلمة مرور جديدة لحسابك في ${i.stationName}`,
    title: activate ? 'فعّل حسابك' : 'كلمة مرور جديدة',
    hello: `مرحباً ${i.name}،`,
    intro: activate
      ? `أنشأت محطة «${i.stationName}» حساباً لك على ورشتك. اضغط الزر واختر كلمة المرور الخاصة بك. لن يعرفها أحد غيرك.`
      : `طلب مدير محطة «${i.stationName}» كلمة مرور جديدة لحسابك. اضغط الزر واختر كلمة مرور جديدة. لن يعرفها أحد غيرك.`,
    button: activate ? 'تفعيل حسابي' : 'اختيار كلمة المرور',
    details: 'بيانات الدخول', code: 'رمز المحطة', user: 'اسم المستخدم',
    expires: `الرابط يعمل مرة واحدة فقط وينتهي في ${until} (بتوقيت الكويت).`,
    fallback: 'الزر لا يعمل؟ انسخ هذا الرابط والصقه في المتصفح:',
    footer: 'إذا لم تكن تعمل في هذه المحطة فتجاهل هذه الرسالة. لن يطلب منك أحد هذا الرابط أو كلمة المرور.',
  } : {
    subject: activate ? `Your ${i.stationName} account is ready on Warshtek` : `Choose a new password for your ${i.stationName} account`,
    title: activate ? 'Activate your account' : 'Choose a new password',
    hello: `Hello ${i.name},`,
    intro: activate
      ? `"${i.stationName}" created a Warshtek account for you. Press the button and choose your own password. Nobody else will know it.`
      : `A manager at "${i.stationName}" asked for a new password for your account. Press the button and choose a new one. Nobody else will know it.`,
    button: activate ? 'Activate my account' : 'Choose my password',
    details: 'Your sign-in details', code: 'Station code', user: 'Username',
    expires: `The link works once and expires on ${until} (Kuwait time).`,
    fallback: 'Button not working? Copy this link into your browser:',
    footer: 'If you do not work at this station, ignore this email. Nobody will ever ask you for this link or your password.',
  };
  const detail = (label: string, value: string) => `<tr>
<td style="padding:5px 0;font-size:13px;color:${BRAND.muted};width:40%" align="${align}">${esc(label)}</td>
<td style="padding:5px 0;font-size:14px;font-weight:600;color:${BRAND.ink}" align="${align}"><span dir="ltr" style="font-family:Consolas,'Courier New',monospace">${esc(value)}</span></td></tr>`;
  const rows = `
<tr><td style="font-size:20px;line-height:28px;font-weight:700;color:${BRAND.ink};padding-bottom:12px" align="${align}">${esc(t.title)}</td></tr>
<tr><td style="font-size:14px;line-height:22px;padding-bottom:20px" align="${align}">${esc(t.hello)}<br>${esc(t.intro)}</td></tr>
<tr><td style="padding-bottom:22px" align="${align}">${emailButton(t.button, i.link)}</td></tr>
<tr><td style="background:${BRAND.soft};border:1px solid ${BRAND.line};border-radius:8px;padding:12px 16px" align="${align}">
  <div style="font-size:11px;font-weight:600;color:${BRAND.muted};padding-bottom:2px">${esc(t.details)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" dir="${dir}">${detail(t.code, i.stationCode)}${detail(t.user, i.username)}</table>
</td></tr>
<tr><td style="padding-top:14px;font-size:13px;line-height:20px;color:${BRAND.muted}" align="${align}">${esc(t.expires)}</td></tr>
<tr><td style="padding-top:20px;border-top:1px solid ${BRAND.line};font-size:12px;line-height:18px;color:${BRAND.muted}" align="${align}">${esc(t.fallback)}<br>
  <a href="${esc(i.link)}" style="color:${BRAND.tealDark};word-break:break-all" dir="ltr">${esc(i.link)}</a></td></tr>`;
  const text = [t.hello, '', t.intro, i.link, '', `${t.code}: ${i.stationCode}`, `${t.user}: ${i.username}`, '', t.expires, '', t.footer, '',
    'Warshtek · ورشتك'].join('\n');
  return { subject: t.subject, text, html: brandedLayout({ locale: i.locale, preheader: t.intro, title: t.title, rows, footerNote: t.footer }), inlineImages: [] };
}

/** SMS text for the same link: short (one or two SMS parts), no password, the link is single use. */
export function accountLinkSms(i: Omit<Account_Link_Email_Input, 'expiresAt' | 'name'> & { hours: number }): string {
  const ar = i.locale === 'ar';
  if (i.purpose === 'activate') {
    return ar
      ? `${i.stationName}: حسابك على ورشتك جاهز. رمز المحطة ${i.stationCode}، اسم المستخدم ${i.username}. اختر كلمة المرور خلال ${i.hours} ساعة: ${i.link}`
      : `${i.stationName}: your Warshtek account is ready. Station code ${i.stationCode}, username ${i.username}. Choose your password within ${i.hours}h: ${i.link}`;
  }
  return ar
    ? `${i.stationName}: اختر كلمة مرور جديدة لحسابك (${i.username}) خلال ${i.hours} ساعة: ${i.link}`
    : `${i.stationName}: choose a new password for your account (${i.username}) within ${i.hours}h: ${i.link}`;
}

export interface Reset_Code_Email_Input { locale: 'ar' | 'en'; name: string; stationName: string; code: string; minutes: number }

/** "Forgot password" code by email. */
export function resetCodeEmail(i: Reset_Code_Email_Input): Branded_Email {
  const ar = i.locale === 'ar';
  const align = ar ? 'right' : 'left';
  const t = ar ? {
    subject: `${i.code} رمز استعادة كلمة المرور في ورشتك`, title: 'استعادة كلمة المرور', hello: `مرحباً ${i.name}،`,
    intro: `أدخل هذا الرمز في تطبيق ورشتك لاختيار كلمة مرور جديدة لحسابك في ${i.stationName}.`,
    expires: `ينتهي الرمز خلال ${i.minutes} دقائق ويُستخدم مرة واحدة.`,
    warn: 'إذا لم تطلب ذلك فتجاهل الرسالة؛ كلمة المرور الحالية لم تتغير.', footer: 'فريق ورشتك لن يطلب منك هذا الرمز أبداً.',
  } : {
    subject: `${i.code} is your Warshtek password reset code`, title: 'Reset your password', hello: `Hi ${i.name},`,
    intro: `Enter this code in the Warshtek app to choose a new password for your ${i.stationName} account.`,
    expires: `This code expires in ${i.minutes} minutes and can be used once.`,
    warn: "If you didn't ask for this, ignore this email; your password has not changed.", footer: 'Warshtek will never ask you for this code.',
  };
  const rows = `
<tr><td style="font-size:20px;line-height:28px;font-weight:700;color:${BRAND.ink};padding-bottom:12px" align="${align}">${esc(t.title)}</td></tr>
<tr><td style="font-size:14px;line-height:22px;padding-bottom:20px" align="${align}">${esc(t.hello)}<br>${esc(t.intro)}</td></tr>
<tr><td align="center" style="background:${BRAND.soft};border:1px solid ${BRAND.line};border-radius:8px;padding:16px 8px">
  <span dir="ltr" style="font-family:Consolas,'SF Mono',Menlo,'Courier New',monospace;font-size:30px;line-height:36px;font-weight:700;letter-spacing:8px;color:${BRAND.ink}">${esc(i.code)}</span></td></tr>
<tr><td align="center" style="padding:10px 0 18px;font-size:13px;line-height:20px;color:${BRAND.muted}">${esc(t.expires)}</td></tr>
<tr><td style="border-top:1px solid ${BRAND.line};padding-top:14px;font-size:13px;line-height:21px;color:${BRAND.muted}" align="${align}">${esc(t.warn)}</td></tr>`;
  const text = [t.hello, '', t.intro, '', i.code, '', t.expires, t.warn, '', 'Warshtek · ورشتك'].join('\n');
  return { subject: t.subject, text, html: brandedLayout({ locale: i.locale, preheader: t.expires, title: t.title, rows, footerNote: t.footer }), inlineImages: [] };
}
