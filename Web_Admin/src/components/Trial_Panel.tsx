'use client';
import { motion } from 'motion/react';
import { BadgeCheck, CalendarClock, Gift, Hourglass, TimerReset } from 'lucide-react';
import { useState } from 'react';
import { Fancy_Select } from '@/components/Fancy_Select';
import { Field, formatDate, Modal } from '@/components/Ui';
import { money } from '@/lib/Pricing';
import type { Plan, Plan_Feature, Trial_State } from '@/lib/Types';
import { api, Api_Problem, problemText, useApi } from '@/lib/Use_Api';

type Dialog = 'set' | 'free' | 'paid' | null;

const PHASE_TEXT: Record<Trial_State['phase'], { label: string; tone: string }> = {
  trial: { label: 'In trial', tone: 'border-glow/60 bg-glow/10 text-white' },
  grace: { label: 'Grace period', tone: 'border-amber/60 bg-amber/10 text-amber' },
  ended: { label: 'Ended - moving to Free', tone: 'border-orange/60 bg-orange/10 text-orange' },
  none: { label: 'Not in trial', tone: 'border-line text-mist' },
};

/**
 * "Trial & plan" panel on the station page (company Admin Console): how long the trial runs, the grace period,
 * which features the station tries, and what it keeps on the Free plan afterwards. Every change needs a reason
 * (company audit log). The station's app reacts at once: features outside the Free plan disappear after the grace period.
 */
export function Trial_Panel({ stationId, canEdit, plans, features, onChanged, onMessage }: {
  stationId: string; canEdit: boolean; plans: Plan[]; features: Plan_Feature[];
  onChanged: () => void; onMessage: (text: string, tone: 'ok' | 'error') => void;
}) {
  const { data: t, reload } = useApi<Trial_State>(`stations/${stationId}/trial`);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [mode, setMode] = useState<'days' | 'date'>('days');
  const [days, setDays] = useState(30);
  const [date, setDate] = useState('');
  const [grace, setGrace] = useState(7);
  const [chosen, setChosen] = useState<string[]>([]);
  const [plan, setPlan] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  if (!t) return <section className="panel h-56 animate-pulse p-6" />;
  const phase = PHASE_TEXT[t.phase];
  const total = t.startedAt && t.endsAt ? Math.max(1, (new Date(t.endsAt).getTime() - new Date(t.startedAt).getTime()) / 86_400_000) : 0;
  const used = t.startedAt ? Math.min(total, (Date.now() - new Date(t.startedAt).getTime()) / 86_400_000) : 0;
  const name = (code: string) => features.find((f) => f.code === code)?.name_en ?? code;
  const paidPlans = plans.filter((p) => p.is_active && p.code !== 'free');

  function open(d: Dialog) {
    setReason('');
    setGrace(t?.graceDays ?? 7);
    setChosen(t?.features ?? []);
    setDays(t?.phase === 'trial' && t.daysLeft ? Math.max(1, t.daysLeft) : 30);
    setDate(t?.endsAt ? new Date(t.endsAt).toISOString().slice(0, 10) : '');
    setPlan(paidPlans.find((p) => p.code === t?.plan)?.code ?? paidPlans[0]?.code ?? '');
    setDialog(d);
  }

  async function send(path: string, body: unknown, ok: string) {
    setBusy(true);
    try {
      await api(path, { method: 'POST', body });
      onMessage(ok, 'ok');
      setDialog(null);
      await reload();
      onChanged();
    } catch (e) {
      onMessage(problemText(e as Api_Problem) ?? 'Error', 'error');
    } finally {
      setBusy(false);
    }
  }

  const endsAtIso = mode === 'date' && date ? new Date(`${date}T23:59:00+03:00`).toISOString() : undefined;

  return (
    <section className="panel p-6">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="flex items-center gap-2 font-display text-lg font-semibold text-white"><Hourglass size={18} className="text-glow" /> Trial &amp; plan</h2>
        <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${phase.tone}`}>{phase.label}</span>
      </div>

      {t.phase !== 'none' ? (
        <>
          <div className="mb-1 flex justify-between text-xs text-mist"><span>{formatDate(t.startedAt)}</span><span>{formatDate(t.endsAt)}</span></div>
          <div className="h-2 overflow-hidden rounded-full bg-line">
            <motion.div className={`h-full ${t.phase === 'trial' ? 'bg-glow' : 'bg-amber'}`} initial={{ width: 0 }}
              animate={{ width: `${total ? Math.min(100, (used / total) * 100) : 100}%` }} transition={{ duration: 0.8 }} />
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
            <div><div className="text-xs uppercase tracking-wider text-mist">Days left</div>
              <div className="font-display text-2xl font-bold text-white">{t.phase === 'trial' ? t.daysLeft : 0}</div></div>
            <div><div className="text-xs uppercase tracking-wider text-mist">Grace until</div>
              <div className="mt-1 text-white">{formatDate(t.graceEndsAt)} <span className="text-mist">({t.graceDays} d)</span></div></div>
          </div>
          {t.remindersSent.length > 0 && <p className="mt-2 text-xs text-mist">Owner reminded: {t.remindersSent.map((d) => (d === 0 ? 'end day' : `${d} d before`)).join(', ')}</p>}
        </>
      ) : (
        <p className="text-sm text-mist">
          {t.outcome === 'paid' ? `Subscribed to ${t.plan} after the trial (${formatDate(t.endedAt)}).`
            : t.outcome === 'free' ? `Trial ended ${formatDate(t.endedAt)}; the station is on the Free plan.` : `Plan: ${t.plan}.`}
        </p>
      )}

      {t.phase !== 'none' && t.hiddenAfterTrial.length > 0 && (
        <div className="mt-4 rounded-xl border border-line bg-ink/40 p-3 text-xs text-mist">
          <div className="mb-1.5 font-semibold text-fog">Hidden after the trial (until the station subscribes)</div>
          <div className="flex flex-wrap gap-1.5">{t.hiddenAfterTrial.map((f) => <span key={f} className="rounded-full border border-line px-2 py-0.5">{name(f)}</span>)}</div>
          <div className="mb-1.5 mt-2 font-semibold text-fog">Kept on the Free plan</div>
          <div className="flex flex-wrap gap-1.5">{t.freeFeatures.length ? t.freeFeatures.map((f) => <span key={f} className="rounded-full border border-glow/50 px-2 py-0.5 text-white">{name(f)}</span>)
            : <span>only the basics (orders, customers, checkout)</span>}</div>
        </div>
      )}

      {canEdit && (
        <div className="mt-4 grid gap-2">
          <button suppressHydrationWarning className="btn btn-ghost" onClick={() => open('set')}>
            {t.phase === 'none' ? <><CalendarClock size={16} /> Start a trial</> : <><TimerReset size={16} /> Change trial (length, grace, features)</>}
          </button>
          {t.phase !== 'none' && <button suppressHydrationWarning className="btn btn-primary" onClick={() => open('paid')}><BadgeCheck size={16} /> Convert to a paid plan</button>}
          {t.phase !== 'none' && <button suppressHydrationWarning className="btn btn-danger" onClick={() => open('free')}><Gift size={16} /> End trial now (move to Free)</button>}
        </div>
      )}

      <Modal open={dialog === 'set'} onClose={() => setDialog(null)} title={t.phase === 'none' ? 'Start a trial' : 'Change the trial'} wide>
        <div className="mb-3 inline-flex rounded-xl border border-line p-1 text-sm">
          {(['days', 'date'] as const).map((m) => (
            <button suppressHydrationWarning key={m} className={`rounded-lg px-3 py-1.5 ${mode === m ? 'bg-glow/20 text-white' : 'text-mist'}`} onClick={() => setMode(m)}>
              {m === 'days' ? 'Days from today' : 'End date'}</button>))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {mode === 'days'
            ? <Field label="Trial length (days from today)" hint="1-180"><input suppressHydrationWarning className="field" type="number" min={1} max={180} value={days} onChange={(e) => setDays(Number(e.target.value))} /></Field>
            : <Field label="Trial ends on (Kuwait time)"><input suppressHydrationWarning className="field" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>}
          <Field label="Grace period (days)" hint="Features stay on while the owner decides (0-30)">
            <input suppressHydrationWarning className="field" type="number" min={0} max={30} value={grace} onChange={(e) => setGrace(Number(e.target.value))} /></Field>
        </div>
        <div className="mb-1.5 mt-4 text-xs font-semibold uppercase tracking-wider text-mist">Features to try</div>
        <div className="grid gap-2 sm:grid-cols-2">
          {features.filter((f) => f.is_active || chosen.includes(f.code)).map((f) => (
            <label key={f.code} className={`flex items-center gap-2 rounded-xl border p-3 text-sm ${chosen.includes(f.code) ? 'border-glow bg-glow/10 text-white' : 'border-line text-fog'}`}>
              <input suppressHydrationWarning type="checkbox" checked={chosen.includes(f.code)} onChange={() => setChosen((c) => (c.includes(f.code) ? c.filter((x) => x !== f.code) : [...c, f.code]))} />
              <span className="flex-1">{f.name_en}</span>
              {t.freeFeatures.includes(f.code) && <span className="text-xs text-glow">also free</span>}
            </label>
          ))}
        </div>
        <Field label="Reason (kept in the audit log)"><textarea suppressHydrationWarning className="field mt-3 min-h-20" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div className="mt-4 flex justify-end gap-2"><button suppressHydrationWarning className="btn btn-ghost" onClick={() => setDialog(null)}>Cancel</button>
          <button suppressHydrationWarning className="btn btn-primary" disabled={busy || reason.trim().length < 3 || (mode === 'date' ? !date : !(days >= 1 && days <= 180))}
            onClick={() => send(`stations/${stationId}/trial`, { ...(mode === 'days' ? { days } : { endsAt: endsAtIso }), graceDays: grace, features: chosen, reason },
              t.phase === 'none' ? 'Trial started' : 'Trial updated')}>Save</button></div>
      </Modal>

      <Modal open={dialog === 'paid'} onClose={() => setDialog(null)} title="Convert to a paid plan">
        <p className="mb-3 text-sm text-mist">The trial ends and the station keeps the features below on the chosen plan.</p>
        <Field label="Plan"><Fancy_Select theme="dark" value={plan} onChange={(v) => setPlan(v)}
          options={paidPlans.map((p) => ({ value: p.code, label: `${p.name} · ${money(p.price_monthly, p.currency)}` }))} /></Field>
        <Field label="Reason (kept in the audit log)"><textarea suppressHydrationWarning className="field mt-3 min-h-20" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div className="mt-4 flex justify-end gap-2"><button suppressHydrationWarning className="btn btn-ghost" onClick={() => setDialog(null)}>Cancel</button>
          <button suppressHydrationWarning className="btn btn-primary" disabled={busy || !plan || reason.trim().length < 3}
            onClick={() => send(`stations/${stationId}/trial/end`, { to: 'paid', planCode: plan, reason }, 'Station subscribed')}>Convert</button></div>
      </Modal>

      <Modal open={dialog === 'free'} onClose={() => setDialog(null)} title="End the trial now">
        <p className="mb-3 text-sm text-mist">The station moves to the Free plan at once. Its data is kept; {t.hiddenAfterTrial.length} feature(s) are hidden until it subscribes.</p>
        <Field label="Reason (kept in the audit log)"><textarea suppressHydrationWarning className="field min-h-20" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div className="mt-4 flex justify-end gap-2"><button suppressHydrationWarning className="btn btn-ghost" onClick={() => setDialog(null)}>Cancel</button>
          <button suppressHydrationWarning className="btn btn-danger" disabled={busy || reason.trim().length < 3}
            onClick={() => send(`stations/${stationId}/trial/end`, { to: 'free', reason }, 'Moved to the Free plan')}>End trial</button></div>
      </Modal>
    </section>
  );
}
