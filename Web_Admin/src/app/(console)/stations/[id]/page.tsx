'use client';
import { Fancy_Select } from '@/components/Fancy_Select';
import { motion } from 'motion/react';
import { ArrowLeft, Lock, Mail, PauseCircle, PlayCircle, Send, Sparkles, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { Animated_Number } from '@/components/Animated_Number';
import { can, useMe } from '@/components/Console_Shell';
import { Station_Logo_Card } from '@/components/Station_Logo_Card';
import { Trial_Panel } from '@/components/Trial_Panel';
import { Field, formatDate, Modal, Page_Header, Skeleton, Status_Badge, Toast } from '@/components/Ui';
import { featureAllowed, money, monthlyTotal } from '@/lib/Pricing';
import type { Plan, Plan_Feature, Station_Detail } from '@/lib/Types';
import { api, Api_Problem, problemText, useApi } from '@/lib/Use_Api';

type Action = 'suspend' | 'reactivate' | 'schedule-deletion' | 'plan' | 'resend' | null;

export default function StationDetailPage() {
  const { id } = useParams<{ id: string }>();
  const me = useMe();
  const { data, reload } = useApi<Station_Detail>(`stations/${id}`);
  const [action, setAction] = useState<Action>(null);
  const [reason, setReason] = useState('');
  const [plan, setPlan] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [ownerEmail, setOwnerEmail] = useState('');
  const plans = useApi<Plan[]>('plans');
  const catalog = useApi<Plan_Feature[]>('plan-features');
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);

  async function run(path: string, body: unknown, method = 'POST', ok = 'Saved') {
    try {
      const result = await api<{ devActivationLink?: string; invitationSentBy?: string }>(path, { method, body });
      const how = result?.invitationSentBy === 'email' ? ' by email' : result?.invitationSentBy === 'sms' ? ' by SMS' : '';
      setToast(result?.invitationSentBy === 'failed' ? { text: 'The link was created but could not be sent. Check the email settings.', tone: 'error' }
        : { text: `${ok}${how}.${result?.devActivationLink ? ' Dev link printed in the backend log.' : ''}`, tone: 'ok' });
      setAction(null);
      setReason('');
      await reload();
    } catch (e) {
      setToast({ text: problemText(e as Api_Problem) ?? 'Error', tone: 'error' });
    }
  }

  if (!data) return <Skeleton className="h-96" />;
  const s = data.station;
  const inv = data.ownerInvitation;
  const selectedPlan = plans.data?.find((p) => p.code === (action === 'plan' ? plan : s.plan_code));
  const features = catalog.data ?? [];
  const total = monthlyTotal(plans.data?.find((p) => p.code === s.plan_code), features, s.features ?? []);
  const ownerState = !inv ? 'none' : inv.owner_status === 'active' ? 'active' : inv.used_at ? 'active' : new Date(inv.expires_at) < new Date() ? 'expired' : 'invited';

  return (
    <>
      <Link href="/stations" className="mb-4 inline-flex items-center gap-2 text-sm text-mist hover:text-white"><ArrowLeft size={16} /> All stations</Link>
      <Page_Header title={s.display_name} subtitle={`${s.legal_name} · code ${s.station_code}`} actions={<Status_Badge status={s.status} />} />

      <div className="grid gap-4 sm:grid-cols-3">
        {[['Active users', data.counts?.active_users ?? 0], ['Invited users', data.counts?.invited_users ?? 0], ['Devices', data.counts?.devices ?? 0]].map(([label, value], i) => (
          <motion.div key={label as string} className="panel p-5" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.06 }}>
            <div className="text-sm text-mist">{label}</div>
            <Animated_Number value={value as number} className="mt-2 block font-display text-3xl font-bold text-white" />
          </motion.div>
        ))}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.5fr_1fr]">
        <section className="panel p-6">
          <h2 className="mb-4 font-display text-lg font-semibold text-white">Station details</h2>
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2 text-sm">
            {[['Plan', `${s.plan_name} (${s.plan_code})`], ['Country / currency', `${s.country} / ${s.currency}`], ['Time zone', s.time_zone],
              ['Language', s.default_locale === 'ar' ? 'Arabic' : 'English'], ['Tax registration', s.tax_reg_no ?? '-'], ['Created', formatDate(s.created_at)],
              ['Contact', s.contact_name ?? '-'], ['Contact phone', s.contact_phone ?? '-'], ['Contact email', s.contact_email ?? '-'], ['Owner email', s.owner_email ?? '-'],
              ['Deletion scheduled', s.deletion_scheduled_at ? formatDate(s.deletion_scheduled_at) : '-']].map(([k, v]) => (
              <div key={k}><dt className="text-xs uppercase tracking-wider text-mist">{k}</dt><dd className="mt-1 text-white">{v}</dd></div>
            ))}
          </dl>
          <h3 className="mb-2 mt-6 flex items-center gap-2 text-sm font-semibold text-white"><Sparkles size={14} className="text-glow" /> Subscribed features · {money(total)} / month</h3>
          <div className="flex flex-wrap gap-2">
            {features.map((f) => (
              <span key={f.code} className={`rounded-full border px-3 py-1 text-xs ${s.features?.includes(f.code) ? 'border-glow/60 bg-glow/10 text-white' : 'border-line text-mist line-through'}`}>{f.name_en}</span>
            ))}
          </div>
          <div className="mt-6 flex items-start gap-3 rounded-xl border border-line bg-ink/40 p-4 text-sm text-mist">
            <Lock size={18} className="mt-0.5 shrink-0 text-glow" />
            Customers, cars, orders, payments, worker profiles, faces and locations are private to this station. Support can only see them if the owner grants time-limited access from the app.
          </div>
        </section>

        <aside className="flex flex-col gap-4">
          <Station_Logo_Card stationId={s.id} name={s.display_name} url={data.logo?.url ?? null} canEdit={can(me, 'stations.update')}
            onChanged={() => void reload()} onMessage={(text, tone) => setToast({ text, tone })} />
          <Trial_Panel stationId={s.id} canEdit={can(me, 'stations.update')} plans={plans.data ?? []} features={features}
            onChanged={() => void reload()} onMessage={(text, tone) => setToast({ text, tone })} />
          <section className="panel p-6">
            <h2 className="mb-3 font-display text-lg font-semibold text-white">Owner account</h2>
            {inv ? (
              <div className="space-y-2 text-sm">
                <div className="flex items-center justify-between"><span className="text-mist">Username</span><span className="font-mono text-white">{inv.username}</span></div>
                <div className="flex items-center justify-between"><span className="text-mist">Name</span><span className="text-white">{inv.display_name}</span></div>
                <div className="flex items-center justify-between"><span className="text-mist">State</span><Status_Badge status={ownerState === 'expired' ? 'suspended' : ownerState} /></div>
                <div className="flex items-center justify-between"><span className="text-mist">Link expires</span><span className="text-fog">{formatDate(inv.expires_at)}</span></div>
                {ownerState !== 'active' && can(me, 'stations.create') && (
                  <button suppressHydrationWarning className="btn btn-ghost mt-3 w-full" onClick={() => { setOwnerEmail(s.owner_email ?? s.contact_email ?? ''); setAction('resend'); }}><Send size={16} /> Resend invitation</button>
                )}
              </div>
            ) : <p className="text-sm text-mist">No owner invitation.</p>}
          </section>

          <section className="panel flex flex-col gap-2 p-6">
            <h2 className="mb-1 font-display text-lg font-semibold text-white">Actions</h2>
            {can(me, 'stations.update') && <button suppressHydrationWarning className="btn btn-ghost" onClick={() => { setPlan(s.plan_code); setChosen(s.features ?? []); setAction('plan'); }}><Mail size={16} /> Change plan & features</button>}
            {can(me, 'stations.suspend') && s.status !== 'suspended' && <button suppressHydrationWarning className="btn btn-danger" onClick={() => setAction('suspend')}><PauseCircle size={16} /> Suspend</button>}
            {can(me, 'stations.suspend') && (s.status === 'suspended' || s.status === 'pending_deletion') && <button suppressHydrationWarning className="btn btn-ghost" onClick={() => setAction('reactivate')}><PlayCircle size={16} /> Reactivate</button>}
            {can(me, 'stations.delete') && s.status !== 'pending_deletion' && <button suppressHydrationWarning className="btn btn-danger" onClick={() => setAction('schedule-deletion')}><Trash2 size={16} /> Schedule deletion (30 days)</button>}
          </section>
        </aside>
      </div>

      <Modal open={action === 'plan'} onClose={() => setAction(null)} title="Change plan & features" wide>
        <Field label="Plan (size)"><Fancy_Select theme="dark" value={plan} onChange={(v) => setPlan(v)}
          options={(plans.data ?? []).filter((p) => p.is_active || p.code === s.plan_code).map((p) => ({ value: p.code, label: `${p.name} · ${money(p.price_monthly, p.currency)}` }))} /></Field>
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {features.filter((f) => f.is_active || chosen.includes(f.code)).map((f) => {
            const allowed = featureAllowed(f, selectedPlan);
            return (
              <label key={f.code} className={`flex items-center gap-2 rounded-xl border p-3 text-sm ${chosen.includes(f.code) && allowed ? 'border-glow bg-glow/10 text-white' : 'border-line text-fog'} ${allowed ? '' : 'opacity-50'}`}>
                <input suppressHydrationWarning type="checkbox" disabled={!allowed} checked={chosen.includes(f.code) && allowed}
                  onChange={() => setChosen((c) => (c.includes(f.code) ? c.filter((x) => x !== f.code) : [...c, f.code]))} />
                <span className="flex-1">{f.name_en}</span><span className="text-glow">{money(f.price_monthly)}</span>
              </label>
            );
          })}
        </div>
        <p className="mt-3 text-sm text-mist">New monthly total: <b className="text-white">{money(monthlyTotal(selectedPlan, features, chosen.filter((c) => features.some((f) => f.code === c && featureAllowed(f, selectedPlan)))))}</b>.
          Changes apply in the station&apos;s app at once; removed features disappear from its screens.</p>
        <div className="mt-4 flex justify-end gap-2"><button suppressHydrationWarning className="btn btn-ghost" onClick={() => setAction(null)}>Cancel</button>
          <button suppressHydrationWarning className="btn btn-primary" onClick={() => run(`stations/${id}`, { planCode: plan, features: chosen.filter((c) => features.some((f) => f.code === c && featureAllowed(f, selectedPlan))) }, 'PATCH', 'Subscription changed')}>Save</button></div>
      </Modal>
      <Modal open={action === 'resend'} onClose={() => setAction(null)} title="Resend activation link">
        <p className="mb-3 text-sm text-mist">The old link stops working. A new one-time link (48 h) is emailed to the owner.</p>
        <Field label="Owner email"><input suppressHydrationWarning className="field" type="email" value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)} /></Field>
        <div className="mt-4 flex justify-end gap-2"><button suppressHydrationWarning className="btn btn-ghost" onClick={() => setAction(null)}>Cancel</button>
          <button suppressHydrationWarning className="btn btn-primary" disabled={!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail.trim())} onClick={async () => {
            if (ownerEmail.trim() !== (s.owner_email ?? '')) await api(`stations/${id}`, { method: 'PATCH', body: { ownerEmail: ownerEmail.trim() } }).catch(() => undefined);
            await run(`stations/${id}/resend-invitation`, { email: ownerEmail.trim() }, 'POST', 'New activation link sent');
          }}><Send size={16} /> Send</button></div>
      </Modal>
      <Modal open={action === 'suspend' || action === 'reactivate' || action === 'schedule-deletion'} onClose={() => setAction(null)}
        title={action === 'suspend' ? 'Suspend station' : action === 'reactivate' ? 'Reactivate station' : 'Schedule deletion'}>
        <p className="mb-4 text-sm text-mist">
          {action === 'suspend' ? 'Everyone at this station is signed out immediately. Data is kept unchanged.' : action === 'schedule-deletion'
            ? 'The station is blocked now and its data is destroyed after 30 days (owner can export before). This can be undone during the 30 days.' : 'The station can sign in again.'}
        </p>
        <Field label="Reason (kept in the audit log)"><textarea suppressHydrationWarning className="field min-h-24" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div className="mt-4 flex justify-end gap-2"><button suppressHydrationWarning className="btn btn-ghost" onClick={() => setAction(null)}>Cancel</button>
          <button suppressHydrationWarning className={action === 'reactivate' ? 'btn btn-primary' : 'btn btn-danger'} disabled={reason.trim().length < 3}
            onClick={() => run(`stations/${id}/${action}`, { reason }, 'POST', 'Station updated')}>Confirm</button></div>
      </Modal>
      <Toast message={toast?.text ?? null} tone={toast?.tone} onDone={() => setToast(null)} />
    </>
  );
}
