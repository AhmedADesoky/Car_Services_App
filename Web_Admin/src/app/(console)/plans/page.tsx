'use client';
import { motion } from 'motion/react';
import { Eye, EyeOff, Pencil, Plus, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { can, useMe } from '@/components/Console_Shell';
import { Field, Modal, Page_Header, riseItem, Skeleton, Stagger, Toast } from '@/components/Ui';
import { money } from '@/lib/Pricing';
import type { Plan, Plan_Feature } from '@/lib/Types';
import { api, Api_Problem, problemText, useApi } from '@/lib/Use_Api';

const show = (v: unknown) => (v === null || v === undefined ? 'Unlimited' : v === true ? 'Yes' : v === false ? 'No' : String(v));
const FINE_TUNE = [['', 'Not allowed'], ['quarterly', 'Every 3 months'], ['monthly', 'Every month']] as const;

interface Plan_Form {
  code: string; name: string; nameAr: string; taglineEn: string; taglineAr: string; price: string; workers: string; branches: string;
  scans: string; fineTune: string; customRoles: boolean; highlight: boolean; isPublic: boolean; isActive: boolean; sortOrder: string;
  orders: string; trialDays: string; included: string[];
}
const blank: Plan_Form = { code: '', name: '', nameAr: '', taglineEn: '', taglineAr: '', price: '0', workers: '10', branches: '1', scans: '3000',
  fineTune: '', customRoles: false, highlight: false, isPublic: true, isActive: true, sortOrder: '10', orders: '', trialDays: '30', included: [] };
const toForm = (p: Plan): Plan_Form => ({
  code: p.code, name: p.name, nameAr: p.name_ar ?? '', taglineEn: p.tagline_en ?? '', taglineAr: p.tagline_ar ?? '', price: p.price_monthly,
  workers: p.limits.workers == null ? '' : String(p.limits.workers), branches: p.limits.branches == null ? '' : String(p.limits.branches),
  scans: p.limits.plate_scans_month == null ? '' : String(p.limits.plate_scans_month), fineTune: typeof p.limits.fine_tune === 'string' ? p.limits.fine_tune : '',
  customRoles: p.limits.custom_roles === true, highlight: p.highlight, isPublic: p.is_public, isActive: p.is_active, sortOrder: String(p.sort_order),
  orders: p.limits.orders_month == null ? '' : String(p.limits.orders_month), trialDays: String(p.trial_days ?? 30), included: p.included_features ?? [],
});
/** Empty box = unlimited. */
const limit = (v: string) => (v.trim() === '' ? null : Math.max(1, Math.floor(Number(v))));

/**
 * Plans (size: workers, branches, plate scans) + features (what the station gets). Everything here is what the PUBLIC website shows,
 * within about a minute of saving, and what the station API enforces.
 */
export default function PlansPage() {
  const me = useMe();
  const plans = useApi<Plan[]>('plans');
  const features = useApi<Plan_Feature[]>('plan-features');
  const [form, setForm] = useState<Plan_Form | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [feature, setFeature] = useState<Plan_Feature | null>(null);
  const [fForm, setFForm] = useState({ nameEn: '', nameAr: '', descriptionEn: '', descriptionAr: '', price: '0', isActive: true });
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const manage = can(me, 'plans.manage');
  const set = <K extends keyof Plan_Form>(k: K, v: Plan_Form[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  async function savePlan() {
    if (!form) return;
    setBusy(true);
    const body = {
      name: form.name.trim(), nameAr: form.nameAr.trim(), taglineEn: form.taglineEn.trim(), taglineAr: form.taglineAr.trim(),
      priceMonthly: Number(form.price) || 0, sortOrder: Number(form.sortOrder) || 0, highlight: form.highlight, isPublic: form.isPublic, isActive: form.isActive,
      limits: { workers: limit(form.workers), branches: limit(form.branches), plate_scans_month: limit(form.scans), orders_month: limit(form.orders),
        fine_tune: form.fineTune === '' ? false : form.fineTune, custom_roles: form.customRoles },
      trialDays: Math.min(180, Math.max(0, Math.floor(Number(form.trialDays) || 0))), includedFeatures: form.included,
    };
    try {
      if (isNew) await api('plans', { method: 'POST', body: { ...body, code: form.code.trim().toLowerCase() } });
      else await api(`plans/${form.code}`, { method: 'PATCH', body });
      setForm(null);
      setToast({ text: 'Saved. The public website shows it within a minute.', tone: 'ok' });
      await plans.reload();
    } catch (e) {
      setToast({ text: problemText(e as Api_Problem) ?? (e as Api_Problem).detail ?? 'Error', tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  async function saveFeature() {
    if (!feature) return;
    setBusy(true);
    try {
      await api(`plan-features/${feature.code}`, { method: 'PATCH', body: {
        nameEn: fForm.nameEn.trim(), nameAr: fForm.nameAr.trim(), descriptionEn: fForm.descriptionEn.trim(), descriptionAr: fForm.descriptionAr.trim(),
        priceMonthly: Number(fForm.price) || 0, isActive: fForm.isActive } });
      setFeature(null);
      setToast({ text: 'Feature saved. The public website shows it within a minute.', tone: 'ok' });
      await features.reload();
    } catch (e) {
      setToast({ text: problemText(e as Api_Problem) ?? (e as Api_Problem).detail ?? 'Error', tone: 'error' });
    } finally {
      setBusy(false);
    }
  }

  const planValid = form && form.name.trim().length >= 2 && form.nameAr.trim().length >= 2 && (!isNew || /^[a-z][a-z0-9_]{1,29}$/.test(form.code.trim().toLowerCase()));

  return (
    <>
      <Page_Header title="Plans & billing"
        subtitle="A station picks a plan by size, then only the features it needs. What you save here is what the public website shows and what the API enforces."
        actions={manage ? <button suppressHydrationWarning className="btn btn-primary" onClick={() => { setIsNew(true); setForm(blank); }}><Plus size={16} /> New plan</button> : undefined} />

      <h2 className="mb-3 font-display text-lg text-white">Plans (size)</h2>
      {!plans.data ? <Skeleton className="h-80" /> : (
        <Stagger className="grid gap-4 lg:grid-cols-3">
          {plans.data.map((p) => (
            <motion.article key={p.code} variants={riseItem} whileHover={{ y: -4 }}
              className={`panel relative overflow-hidden p-6 ${p.highlight ? 'border-glow/50' : ''} ${p.is_active ? '' : 'opacity-60'}`}>
              <div className="absolute right-4 top-4 flex gap-1.5">
                {p.highlight && <span className="rounded-full bg-glow px-2.5 py-0.5 text-xs font-bold text-ink">Most chosen</span>}
                <span className="flex items-center gap-1 rounded-full border border-line px-2 py-0.5 text-xs text-fog">
                  {p.is_public && p.is_active ? <><Eye size={12} /> On website</> : <><EyeOff size={12} /> Hidden</>}
                </span>
              </div>
              <h2 className="font-display text-2xl font-bold text-white">{p.name} <span className="text-base font-normal text-mist" dir="rtl">{p.name_ar}</span></h2>
              <div className="text-xs text-mist">{p.code} · {p.tagline_en}</div>
              <div className="mt-2 flex items-baseline gap-1"><span className="font-display text-3xl font-bold text-glow">{money(p.price_monthly, p.currency)}</span><span className="text-mist">/ month</span></div>
              <div className="mt-1 text-xs text-mist">{p.stations} station(s) on this plan</div>
              <ul className="mt-5 space-y-2 text-sm">
                {([['workers', 'Workers'], ['branches', 'Branches'], ['plate_scans_month', 'Plate scans / month'], ['orders_month', 'Orders / month'], ['fine_tune', 'Own AI model training'], ['custom_roles', 'Custom roles']] as const).map(([key, label]) => (
                  <li key={key} className="flex justify-between border-b border-line/60 pb-2"><span className="text-mist">{label}</span><span className="text-white">{show(p.limits[key] === false && key === 'fine_tune' ? 'No' : p.limits[key])}</span></li>
                ))}
                <li className="flex justify-between border-b border-line/60 pb-2"><span className="text-mist">Free trial</span><span className="text-white">{p.trial_days ? `${p.trial_days} days` : 'None'}</span></li>
              </ul>
              {p.included_features?.length > 0 && (
                <div className="mt-3 text-xs text-mist">Included free: {p.included_features.map((c) => features.data?.find((f) => f.code === c)?.name_en ?? c).join(', ')}</div>
              )}
              {p.code === 'free' && <div className="mt-2 text-xs text-glow">Stations move here when a trial ends without a subscription.</div>}
              {manage && <button suppressHydrationWarning className="btn btn-ghost mt-5 w-full" onClick={() => { setIsNew(false); setForm(toForm(p)); }}><Pencil size={16} /> Edit plan</button>}
            </motion.article>
          ))}
        </Stagger>
      )}

      <h2 className="mb-3 mt-10 font-display text-lg text-white">Features (what a station gets)</h2>
      <p className="mb-4 text-sm text-mist">Each station subscribes to the features it needs. A station without a feature does not see its screens in the app, and the API refuses it.</p>
      {!features.data ? <Skeleton className="h-60" /> : (
        <div className="panel divide-y divide-line">
          {features.data.map((f) => (
            <div key={f.code} className={`flex flex-wrap items-center justify-between gap-3 p-4 ${f.is_active ? '' : 'opacity-60'}`}>
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-white"><Sparkles size={14} className="text-glow" />{f.name_en} <span className="text-mist" dir="rtl">· {f.name_ar}</span></div>
                <div className="text-xs text-mist">{f.description_en}{f.needs_limit === 'fine_tune' ? ' · only on plans that allow AI training' : ''} · {f.stations} station(s)</div>
              </div>
              <div className="flex items-center gap-3">
                <span className="font-display text-lg text-glow">{money(f.price_monthly)}<span className="text-xs text-mist"> / month</span></span>
                {!f.is_active && <span className="rounded-full border border-line px-2 py-0.5 text-xs text-fog">Not offered</span>}
                {manage && <button suppressHydrationWarning className="btn btn-ghost" onClick={() => {
                  setFeature(f);
                  setFForm({ nameEn: f.name_en, nameAr: f.name_ar, descriptionEn: f.description_en, descriptionAr: f.description_ar, price: f.price_monthly, isActive: f.is_active });
                }}><Pencil size={16} /> Edit</button>}
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal open={!!form} onClose={() => setForm(null)} title={isNew ? 'New plan' : `Edit ${form?.name ?? ''}`} wide>
        {form && (
          <div className="grid gap-3 sm:grid-cols-2">
            {isNew && <Field label="Code (never changes)" hint="e.g. starter"><input suppressHydrationWarning className="field" value={form.code} onChange={(e) => set('code', e.target.value)} /></Field>}
            <Field label="Monthly base price (KWD)"><input suppressHydrationWarning className="field" type="number" min={0} step="0.001" value={form.price} onChange={(e) => set('price', e.target.value)} /></Field>
            <Field label="Name (English)"><input suppressHydrationWarning className="field" value={form.name} onChange={(e) => set('name', e.target.value)} /></Field>
            <Field label="Name (Arabic)"><input suppressHydrationWarning className="field" dir="rtl" value={form.nameAr} onChange={(e) => set('nameAr', e.target.value)} /></Field>
            <Field label="Who it is for (English)"><input suppressHydrationWarning className="field" value={form.taglineEn} onChange={(e) => set('taglineEn', e.target.value)} /></Field>
            <Field label="Who it is for (Arabic)"><input suppressHydrationWarning className="field" dir="rtl" value={form.taglineAr} onChange={(e) => set('taglineAr', e.target.value)} /></Field>
            <Field label="Workers" hint="Empty = unlimited"><input suppressHydrationWarning className="field" type="number" min={1} value={form.workers} onChange={(e) => set('workers', e.target.value)} /></Field>
            <Field label="Branches" hint="Empty = unlimited"><input suppressHydrationWarning className="field" type="number" min={1} value={form.branches} onChange={(e) => set('branches', e.target.value)} /></Field>
            <Field label="Plate scans per month" hint="Empty = unlimited"><input suppressHydrationWarning className="field" type="number" min={1} value={form.scans} onChange={(e) => set('scans', e.target.value)} /></Field>
            <Field label="Own AI model training">
              <select suppressHydrationWarning className="field" value={form.fineTune} onChange={(e) => set('fineTune', e.target.value)}>
                {FINE_TUNE.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </Field>
            <Field label="Orders per month" hint="Empty = unlimited"><input suppressHydrationWarning className="field" type="number" min={1} value={form.orders} onChange={(e) => set('orders', e.target.value)} /></Field>
            <Field label="Free trial length (days)" hint="Default for new stations on this plan; 0 = no trial"><input suppressHydrationWarning className="field" type="number" min={0} max={180} value={form.trialDays} onChange={(e) => set('trialDays', e.target.value)} /></Field>
            <Field label="Order on the website"><input suppressHydrationWarning className="field" type="number" min={0} value={form.sortOrder} onChange={(e) => set('sortOrder', e.target.value)} /></Field>
            <div className="flex flex-col justify-end gap-2 text-sm text-fog">
              {([['customRoles', 'Custom roles allowed'], ['highlight', 'Mark as "Most chosen"'], ['isPublic', 'Show on the public website'], ['isActive', 'Active (can be sold)']] as const).map(([k, l]) => (
                <label key={k} className="flex items-center gap-2"><input suppressHydrationWarning type="checkbox" checked={form[k]} onChange={(e) => set(k, e.target.checked)} />{l}</label>
              ))}
            </div>
            <div className="sm:col-span-2">
              <div className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-mist">Features included in the price</div>
              <p className="mb-2 text-xs text-mist">For the Free plan: what a station keeps after its trial. Everything else is hidden until it subscribes.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {(features.data ?? []).map((f) => (
                  <label key={f.code} className={`flex items-center gap-2 rounded-xl border p-2.5 text-sm ${form.included.includes(f.code) ? 'border-glow bg-glow/10 text-white' : 'border-line text-fog'}`}>
                    <input suppressHydrationWarning type="checkbox" checked={form.included.includes(f.code)}
                      onChange={() => set('included', form.included.includes(f.code) ? form.included.filter((c) => c !== f.code) : [...form.included, f.code])} />{f.name_en}
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button suppressHydrationWarning className="btn btn-ghost" onClick={() => setForm(null)}>Cancel</button>
          <button suppressHydrationWarning className="btn btn-primary" disabled={!planValid || busy} onClick={savePlan}>Save</button>
        </div>
      </Modal>

      <Modal open={!!feature} onClose={() => setFeature(null)} title={`Edit ${feature?.name_en ?? ''}`} wide>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name (English)"><input suppressHydrationWarning className="field" value={fForm.nameEn} onChange={(e) => setFForm({ ...fForm, nameEn: e.target.value })} /></Field>
          <Field label="Name (Arabic)"><input suppressHydrationWarning className="field" dir="rtl" value={fForm.nameAr} onChange={(e) => setFForm({ ...fForm, nameAr: e.target.value })} /></Field>
          <Field label="Description (English)"><textarea suppressHydrationWarning className="field min-h-20" value={fForm.descriptionEn} onChange={(e) => setFForm({ ...fForm, descriptionEn: e.target.value })} /></Field>
          <Field label="Description (Arabic)"><textarea suppressHydrationWarning className="field min-h-20" dir="rtl" value={fForm.descriptionAr} onChange={(e) => setFForm({ ...fForm, descriptionAr: e.target.value })} /></Field>
          <Field label="Monthly price (KWD)"><input suppressHydrationWarning className="field" type="number" min={0} step="0.001" value={fForm.price} onChange={(e) => setFForm({ ...fForm, price: e.target.value })} /></Field>
          <label className="flex items-end gap-2 pb-3 text-sm text-fog"><input suppressHydrationWarning type="checkbox" checked={fForm.isActive} onChange={(e) => setFForm({ ...fForm, isActive: e.target.checked })} />Offered to new stations</label>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button suppressHydrationWarning className="btn btn-ghost" onClick={() => setFeature(null)}>Cancel</button>
          <button suppressHydrationWarning className="btn btn-primary" disabled={busy || fForm.nameEn.trim().length < 2 || fForm.nameAr.trim().length < 2} onClick={saveFeature}>Save</button>
        </div>
      </Modal>
      <Toast message={toast?.text ?? null} tone={toast?.tone} onDone={() => setToast(null)} />
    </>
  );
}
