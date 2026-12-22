'use client';
import { motion } from 'motion/react';
import { Download, FlaskConical, ShieldAlert, Upload, XCircle } from 'lucide-react';
import { useRef, useState } from 'react';
import { Empty, Field, formatDate, Modal, Page_Header, riseItem, Skeleton, Stagger, Status_Badge, Toast } from '@/components/Ui';
import { api, problemText, useApi, type Api_Problem } from '@/lib/Use_Api';
import type { Training_Job } from '@/lib/Types';

/**
 * Phase 9 - per-station plate model training (permission ai.training). Training runs on Kaggle with notebook
 * 07_Plate_Station_Fine_Tuning; this page only moves the files: bundle out, package in.
 */
export default function TrainingPage() {
  const { data, loading, reload } = useApi<Training_Job[]>('training/jobs');
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const [failing, setFailing] = useState<Training_Job | null>(null);
  const [reason, setReason] = useState('');
  const fileFor = useRef<Training_Job | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  async function download(job: Training_Job) {
    setBusy(job.id);
    try {
      const r = await fetch(`/api/training/${job.tenant_id}/${job.id}/bundle`);
      if (!r.ok) {
        const p = await r.json().catch(() => ({}));
        throw { status: r.status, code: p.code ?? 'ERROR', detail: p.detail } satisfies Api_Problem;
      }
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `plate_job_${job.id.slice(0, 8)}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      setToast({ text: 'Bundle downloaded. Upload it to Kaggle as a PRIVATE dataset.', tone: 'ok' });
      await reload();
    } catch (e) {
      setToast({ text: problemText(e as Api_Problem) ?? (e as Api_Problem).detail ?? 'Download failed', tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  async function upload(file: File) {
    const job = fileFor.current;
    if (!job) return;
    setBusy(job.id);
    try {
      const r = await fetch(`/api/training/${job.tenant_id}/${job.id}/package`, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file });
      const p = await r.json().catch(() => ({}));
      if (!r.ok) throw { status: r.status, code: p.code ?? 'ERROR', detail: p.detail } satisfies Api_Problem;
      setToast({ text: p.eligible ? `Model ${p.version} registered - the owner can now choose "Use it".` : `Model ${p.version} registered but NOT eligible (${(p.reasons ?? []).join(', ')}).`, tone: p.eligible ? 'ok' : 'error' });
      await reload();
    } catch (e) {
      setToast({ text: (e as Api_Problem).detail ?? problemText(e as Api_Problem) ?? 'Upload failed', tone: 'error' });
    } finally {
      setBusy(null);
      if (picker.current) picker.current.value = '';
    }
  }

  async function markFailed() {
    if (!failing) return;
    setBusy(failing.id);
    try {
      await api(`training/jobs/${failing.tenant_id}/${failing.id}/fail`, { method: 'POST', body: { reason: reason.trim() } });
      setFailing(null); setReason('');
      await reload();
    } catch (e) {
      setToast({ text: problemText(e as Api_Problem) ?? 'Could not update the job', tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  const open = (data ?? []).filter((j) => j.status === 'queued' || j.status === 'exported');
  const done = (data ?? []).filter((j) => j.status !== 'queued' && j.status !== 'exported');

  return (
    <>
      <Page_Header title="AI training" subtitle="Station owners ask for their own plate reader. Download the bundle, train on Kaggle (notebook 07), upload the package." />
      <input suppressHydrationWarning ref={picker} type="file" accept=".zip,application/zip" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />

      <div className="panel mb-6 flex gap-3 p-4 text-sm text-fog">
        <ShieldAlert size={18} className="mt-0.5 shrink-0 text-amber" />
        <div>
          These are a customer&apos;s photos, shared under the owner&apos;s consent for training only. On Kaggle keep the dataset and notebook
          <b className="text-white"> private</b>, attach the platform package named in <code>job.json</code>, and <b className="text-white">delete the dataset</b> after uploading the package.
          Every download and upload is in the audit log.
        </div>
      </div>

      {loading ? (
        <div className="grid gap-4 md:grid-cols-2">{[0, 1].map((i) => <Skeleton key={i} className="h-40" />)}</div>
      ) : !data?.length ? (
        <Empty title="No training requests" text="When a station owner taps “Train my model” (S8, needs 300 new confirmed plate photos), the request appears here." />
      ) : (
        <>
          <h2 className="mb-3 font-display text-lg text-white">Open ({open.length})</h2>
          <Stagger className="mb-8 grid gap-4 md:grid-cols-2">
            {open.map((j) => (
              <motion.div key={j.id} variants={riseItem} className="panel p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate font-display text-lg font-semibold text-white">{j.station_name}</div>
                    <div className="text-xs text-mist">{j.station_code} · job {j.id.slice(0, 8)} · asked {formatDate(j.created_at)}</div>
                  </div>
                  <Status_Badge status={j.status} />
                </div>
                <div className="mt-3 text-sm text-fog">
                  {j.samples} photos (train {j.train_samples} · val {j.val_samples} · test {j.test_samples}) · start from <b className="text-white">{j.base_version}</b>
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  <button suppressHydrationWarning className="btn btn-primary" disabled={busy === j.id} onClick={() => download(j)}><Download size={16} /> {j.status === 'exported' ? 'Download again' : 'Download bundle'}</button>
                  {j.status === 'exported' && (
                    <button suppressHydrationWarning className="btn btn-primary" disabled={busy === j.id} onClick={() => { fileFor.current = j; picker.current?.click(); }}><Upload size={16} /> Upload package</button>
                  )}
                  <button suppressHydrationWarning className="btn btn-ghost" disabled={busy === j.id} onClick={() => setFailing(j)}><XCircle size={16} /> Mark failed</button>
                </div>
              </motion.div>
            ))}
            {!open.length && <div className="text-sm text-mist">Nothing waiting.</div>}
          </Stagger>

          <h2 className="mb-3 font-display text-lg text-white">Finished</h2>
          <div className="panel divide-y divide-line">
            {done.map((j) => (
              <div key={j.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                <div className="min-w-0">
                  <div className="text-white">{j.station_name} <span className="text-mist">· {j.station_code}</span></div>
                  <div className="text-xs text-mist">job {j.id.slice(0, 8)} · {j.samples} photos · {formatDate(j.finished_at ?? j.created_at)}{j.error ? ` · ${j.error}` : ''}</div>
                </div>
                <div className="flex items-center gap-2">
                  {j.model_version && (
                    <span className="flex items-center gap-1.5 rounded-full border border-line px-2.5 py-0.5 text-xs text-fog">
                      <FlaskConical size={12} /> {j.model_version} · {j.model_eligible ? 'eligible' : 'not eligible'} · {j.model_status}
                    </span>
                  )}
                  <Status_Badge status={j.status} />
                </div>
              </div>
            ))}
            {!done.length && <div className="p-4 text-sm text-mist">None yet.</div>}
          </div>
        </>
      )}

      <Modal open={!!failing} onClose={() => setFailing(null)} title="Mark training as failed">
        <p className="mb-3 text-sm text-fog">The job closes and its photos count as new again for the station&apos;s next request.</p>
        <Field label="Reason (kept in the audit log)"><textarea suppressHydrationWarning className="field min-h-24" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div className="mt-5 flex justify-end gap-2">
          <button suppressHydrationWarning className="btn btn-ghost" onClick={() => setFailing(null)}>Cancel</button>
          <button suppressHydrationWarning className="btn btn-primary" disabled={reason.trim().length < 3 || busy === failing?.id} onClick={markFailed}>Mark failed</button>
        </div>
      </Modal>
      <Toast message={toast?.text ?? null} tone={toast?.tone} onDone={() => setToast(null)} />
    </>
  );
}

