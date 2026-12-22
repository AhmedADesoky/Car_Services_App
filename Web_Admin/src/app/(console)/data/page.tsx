'use client';
import { motion } from 'motion/react';
import { Check, Download, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Empty, Page_Header, riseItem, Skeleton, Stagger, Status_Badge, Toast } from '@/components/Ui';
import { api, problemText, useApi, type Api_Problem } from '@/lib/Use_Api';

type Kind = 'plate' | 'liveness';
type Status = 'new' | 'accepted' | 'rejected' | 'all';
const ATTACKS = ['print', 'screen', 'replay', 'mask', 'other'] as const;

interface Kind_Counts {
  total: number; new: number; accepted: number; rejected: number; exported: number;
  corrected?: number; night?: number; live?: number; spoof?: number; unknown?: number;
}
interface Summary { plate: Kind_Counts; liveness: Kind_Counts; donors: number; people: number; lastCollectedAt: string | null }
interface Sample {
  id: string; kind: Kind; status: 'new' | 'accepted' | 'rejected'; exported: boolean; month: string; person: string | null; createdAt: string;
  label: { plateKey?: string; predicted?: string | null; corrected?: boolean | null; ranOn?: string;
           live?: 'live' | 'spoof' | 'unknown'; attack?: string | null; result?: string; reason?: string | null; modelOutcome?: string; spoofScore?: number | null; model?: string };
  conditions: { time?: string; light?: string };
}

/**
 * The company's anonymised training-data pool (permission ai.data). Stations donate (owner switch; faces also need
 * the worker's own switch); "Collect" copies new donations in without station, worker, place, time or photo metadata.
 * Staff check each label, then download a dataset zip the Kaggle notebooks read as is.
 */
export default function DataPage() {
  const [kind, setKind] = useState<Kind>('plate');
  const [status, setStatus] = useState<Status>('new');
  const summary = useApi<Summary>('data/summary');
  const list = useApi<Sample[]>(`data/samples?kind=${kind}&status=${status}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const fail = (e: unknown, fallback: string) => setToast({ text: (e as Api_Problem).detail ?? problemText(e as Api_Problem) ?? fallback, tone: 'error' });

  async function collect() {
    setBusy('collect');
    try {
      const r = await api<{ stations: number; plates: number; faces: number; skipped: number }>('data/collect', { method: 'POST', body: {} });
      setToast({ text: `Collected ${r.plates} plate photos and ${r.faces} face pictures from ${r.stations} donating stations${r.skipped ? ` (${r.skipped} unreadable, skipped)` : ''}.`, tone: 'ok' });
      await Promise.all([summary.reload(), list.reload()]);
    } catch (e) { fail(e, 'Collection failed'); } finally { setBusy(null); }
  }

  async function review(s: Sample, body: Record<string, unknown>) {
    setBusy(s.id);
    try {
      const r = await api<{ status: Sample['status']; label: Sample['label'] }>(`data/samples/${s.id}`, { method: 'PATCH', body });
      list.setData((rows) => (rows ?? []).map((x) => (x.id === s.id ? { ...x, status: r.status, label: r.label } : x))
        .filter((x) => status === 'all' || x.status === status || x.id !== s.id || r.status === status));
      void summary.reload();
    } catch (e) { fail(e, 'Could not save'); } finally { setBusy(null); }
  }

  async function download(scope: 'new' | 'all') {
    setBusy('export');
    try {
      const r = await fetch(`/api/data/export?kind=${kind}&scope=${scope}`);
      if (!r.ok) { const p = await r.json().catch(() => ({})); throw { status: r.status, code: p.code ?? 'ERROR', detail: p.detail } satisfies Api_Problem; }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await r.blob());
      a.download = `warshtek_${kind}_data.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      setToast({ text: 'Dataset downloaded. Upload it to Kaggle as a PRIVATE dataset and delete it after training.', tone: 'ok' });
      void summary.reload();
    } catch (e) { fail(e, 'Download failed'); } finally { setBusy(null); }
  }

  const c = summary.data?.[kind];
  const tiles = useMemo(() => !c ? [] : kind === 'plate'
    ? [['Plate photos', c.total], ['To review', c.new], ['Accepted', c.accepted], ['Reader was wrong', c.corrected ?? 0], ['At night', c.night ?? 0], ['In a dataset', c.exported]]
    : [['Face pictures', c.total], ['To review', c.new], ['Real', c.live ?? 0], ['Fake (attack)', c.spoof ?? 0], ['Not sure yet', c.unknown ?? 0], ['In a dataset', c.exported]], [c, kind]);

  return (
    <>
      <Page_Header title="Data" subtitle="Anonymised plate and face pictures donated by stations to make the AI models stronger."
        actions={<button suppressHydrationWarning className="btn btn-primary" disabled={busy === 'collect'} onClick={collect}><RefreshCw size={16} className={busy === 'collect' ? 'animate-spin' : ''} /> Collect new data</button>} />

      <div className="panel mb-6 flex gap-3 p-4 text-sm text-fog">
        <ShieldCheck size={18} className="mt-0.5 shrink-0 text-teal" />
        <div>
          Only stations whose owner switched on <b className="text-white">“Help improve Warshtek”</b> donate. Face pictures also need each worker&apos;s
          own agreement on their phone. The pool keeps the picture and its label only: <b className="text-white">no station, worker, branch, location,
          exact time or photo metadata</b>. “Person” is a code that keeps one person&apos;s pictures together, nothing more. Switching donation off deletes
          everything not yet in a dataset.
          {summary.data && <span className="text-mist"> · {summary.data.donors} donating stations · {summary.data.people} people · last collected {summary.data.lastCollectedAt ? new Date(summary.data.lastCollectedAt).toLocaleString() : 'never'}</span>}
        </div>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {(['plate', 'liveness'] as Kind[]).map((k) => (
          <button suppressHydrationWarning key={k} className={`btn ${kind === k ? 'btn-primary' : 'btn-ghost'}`} onClick={() => { setKind(k); setEdits({}); }}>{k === 'plate' ? 'Plates' : 'Faces (liveness)'}</button>
        ))}
        <span className="mx-2 h-6 w-px bg-line" />
        {(['new', 'accepted', 'rejected', 'all'] as Status[]).map((s) => (
          <button suppressHydrationWarning key={s} className={`btn ${status === s ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setStatus(s)}>{s === 'new' ? 'To review' : s[0].toUpperCase() + s.slice(1)}</button>
        ))}
        <div className="ml-auto flex gap-2">
          <button suppressHydrationWarning className="btn btn-ghost" disabled={busy === 'export' || !c?.accepted} onClick={() => download('new')}><Download size={16} /> Download new accepted</button>
          <button suppressHydrationWarning className="btn btn-ghost" disabled={busy === 'export' || !c?.accepted} onClick={() => download('all')}>All accepted</button>
        </div>
      </div>

      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-6">
        {summary.loading && !c ? [0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-20" />) : tiles.map(([t, n]) => (
          <div key={t} className="panel p-4"><div className="text-xs text-mist">{t}</div><div className="font-display text-2xl text-white">{n}</div></div>
        ))}
      </div>

      {list.loading && !list.data ? (
        <div className="grid gap-4 md:grid-cols-3 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-72" />)}</div>
      ) : !list.data?.length ? (
        <Empty title="Nothing here" text={status === 'new' ? 'No new donations to check. Press “Collect new data” to bring in what stations shared since the last run.' : 'No pictures in this list.'} />
      ) : (
        <Stagger className="grid gap-4 md:grid-cols-3 xl:grid-cols-4">
          {list.data.map((s) => (
            <motion.div key={s.id} variants={riseItem} className="panel overflow-hidden">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/data/image/${s.id}`} alt="" loading="lazy" className={`w-full bg-black/40 object-contain ${s.kind === 'plate' ? 'h-40' : 'h-56'}`} />
              <div className="space-y-2 p-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-mist">{s.month}{s.conditions.time ? ` · ${s.conditions.time}` : ''}{s.conditions.light ? ` · ${s.conditions.light} light` : ''}</span>
                  <Status_Badge status={s.exported ? 'exported' : s.status} />
                </div>
                {s.kind === 'plate' ? (
                  <>
                    <div className="flex items-center gap-2">
                      <input suppressHydrationWarning className="field h-9 font-mono" value={edits[s.id] ?? s.label.plateKey ?? ''} onChange={(e) => setEdits({ ...edits, [s.id]: e.target.value.trim() })} />
                      {edits[s.id] && edits[s.id] !== s.label.plateKey && (
                        <button suppressHydrationWarning className="btn btn-ghost h-9" disabled={busy === s.id || !/^[1-9][0-9]?-[0-9]{1,5}$/.test(edits[s.id])}
                          onClick={() => review(s, { plateKey: edits[s.id] })}>Save</button>
                      )}
                    </div>
                    <div className="text-xs text-mist">Reader said <b className="font-mono text-fog">{s.label.predicted ?? '—'}</b>{s.label.corrected ? ' · worker corrected it' : ''} · {s.label.ranOn}</div>
                  </>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-1.5">
                      {(['live', 'spoof'] as const).map((v) => (
                        <button suppressHydrationWarning key={v} className={`btn h-8 px-3 ${s.label.live === v ? 'btn-primary' : 'btn-ghost'}`} disabled={busy === s.id}
                          onClick={() => review(s, { live: v })}>{v === 'live' ? 'Real face' : 'Fake'}</button>
                      ))}
                      {s.label.live === 'spoof' && (
                        <select suppressHydrationWarning className="field h-8 w-auto py-0" value={s.label.attack ?? 'other'} disabled={busy === s.id}
                          onChange={(e) => review(s, { attack: e.target.value })}>
                          {ATTACKS.map((a) => <option key={a} value={a}>{a}</option>)}
                        </select>
                      )}
                    </div>
                    <div className="text-xs text-mist">
                      Check-in {s.label.result}{s.label.reason ? ` (${s.label.reason})` : ''} · model said {s.label.modelOutcome}
                      {typeof s.label.spoofScore === 'number' ? ` · spoof ${s.label.spoofScore.toFixed(2)}` : ''} · person {s.person?.slice(2, 8)}
                    </div>
                  </>
                )}
                <div className="flex gap-2 pt-1">
                  <button suppressHydrationWarning className="btn btn-primary h-9 flex-1" disabled={busy === s.id || s.status === 'accepted' || (s.kind === 'liveness' && s.label.live === 'unknown')}
                    onClick={() => review(s, { status: 'accepted' })}><Check size={15} /> Accept</button>
                  <button suppressHydrationWarning className="btn btn-ghost h-9 flex-1" disabled={busy === s.id || s.status === 'rejected'} onClick={() => review(s, { status: 'rejected' })}><X size={15} /> Reject</button>
                </div>
              </div>
            </motion.div>
          ))}
        </Stagger>
      )}
      <Toast message={toast?.text ?? null} tone={toast?.tone} onDone={() => setToast(null)} />
    </>
  );
}
