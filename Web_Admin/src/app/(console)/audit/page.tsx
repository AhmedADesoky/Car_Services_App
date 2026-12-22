'use client';
import { Fancy_Select } from '@/components/Fancy_Select';
import { AnimatePresence, motion } from 'motion/react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { formatDate, Page_Header, Skeleton } from '@/components/Ui';
import type { Audit_Row } from '@/lib/Types';
import { api, useApi } from '@/lib/Use_Api';

export default function AuditPage() {
  const [action, setAction] = useState('');
  const { data, setData } = useApi<Audit_Row[]>(`audit-logs${action ? `?action=${encodeURIComponent(action)}` : ''}`);
  const [verify, setVerify] = useState<{ checked: number; brokenAt: number | null } | null>(null);
  const [checking, setChecking] = useState(false);
  const [more, setMore] = useState(true);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  async function loadMore() {
    if (!data?.length) return;
    const next = await api<Audit_Row[]>(`audit-logs?before=${data[data.length - 1].seq}${action ? `&action=${encodeURIComponent(action)}` : ''}`);
    setMore(next.length === 100);
    setData([...data, ...next]);
  }

  return (
    <>
      <Page_Header title="Audit log" subtitle="Append-only and hash-chained: any edit or deletion in the database breaks the chain."
        actions={<button suppressHydrationWarning className="btn btn-ghost" disabled={checking} onClick={async () => { setChecking(true); setVerify(await api('audit-logs/verify')); setChecking(false); }}>
          <ShieldCheck size={16} /> {checking ? 'Verifying…' : 'Verify chain'}</button>} />

      <AnimatePresence>
        {verify && (
          <motion.div initial={{ opacity: 0, y: -8, height: 0 }} animate={{ opacity: 1, y: 0, height: 'auto' }} exit={{ opacity: 0 }}
            className={`mb-5 flex items-center gap-3 rounded-2xl border p-4 ${verify.brokenAt === null ? 'border-teal/50 bg-teal/10 text-glow' : 'border-danger/50 bg-danger/10 text-[#ffb3b3]'}`}>
            {verify.brokenAt === null ? <ShieldCheck /> : <ShieldAlert />}
            {verify.brokenAt === null ? `Chain intact — ${verify.checked} entries verified.` : `Chain broken at entry #${verify.brokenAt}. Investigate immediately.`}
          </motion.div>
        )}
      </AnimatePresence>

      <div className="mb-4 max-w-xs"><Fancy_Select theme="dark" label="Filter" value={action} onChange={(v) => setAction(v)} options={[{ value: '', label: 'All actions' }, { value: 'station.', label: 'Stations' }, { value: 'request.', label: 'Requests' }, { value: 'staff.', label: 'Staff' }, { value: 'role.', label: 'Roles' }, { value: 'plan.', label: 'Plans' }, { value: 'session.', label: 'Sign-ins' }]} /></div>

      {!data ? <Skeleton className="h-96" /> : (
        <ol className="relative space-y-2 border-l border-line pl-6">
          {data.map((row, i) => (
            <motion.li key={row.seq} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: Math.min(i, 12) * 0.025 }}
              className="panel relative p-4">
              <span className="absolute -left-[31px] top-5 h-3 w-3 rounded-full border-2 border-ink bg-glow" />
              <div className="flex flex-wrap items-start justify-between gap-2">
                <span className="text-[15px] font-semibold text-white">{row.text?.title.en ?? readableAction(row.action)}</span>
                <span className="text-xs text-mist">{formatDate(row.at)}</span>
              </div>
              <div className="mt-1 text-sm text-fog">
                By {row.actor_email ?? 'the system'}{row.station_name ? <> · Station <span className="text-white">{row.station_name}</span></> : null}
              </div>
              {!!row.text?.lines.length && (
                <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
                  {row.text.lines.map((line, k) => (
                    <div key={k} className="contents">
                      <dt className="text-mist">{line.label.en}</dt>
                      <dd className="text-fog">{line.value.en}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <button suppressHydrationWarning type="button" className="mt-3 text-xs text-mist underline-offset-2 hover:text-glow hover:underline"
                onClick={() => setOpen((o) => ({ ...o, [row.seq]: !o[row.seq] }))}>
                {open[row.seq] ? 'Hide technical details' : 'Technical details'}
              </button>
              {open[row.seq] && (
                <dl className="mt-2 grid gap-x-6 gap-y-1 rounded-lg bg-ink/50 p-3 text-xs text-mist sm:grid-cols-[max-content_1fr]">
                  <dt>Entry</dt><dd className="font-mono">#{row.seq}</dd>
                  <dt>Action code</dt><dd className="font-mono">{row.action}</dd>
                  <dt>Target</dt><dd className="font-mono">{row.target_type}{row.target_id ? ` ${row.target_id}` : ''}</dd>
                  {row.ip && <><dt>IP address</dt><dd className="font-mono">{row.ip}</dd></>}
                </dl>
              )}
            </motion.li>
          ))}
        </ol>
      )}
      {data && data.length >= 100 && more && <div className="mt-4 flex justify-center"><button suppressHydrationWarning className="btn btn-ghost" onClick={loadMore}>Load older</button></div>}
    </>
  );
}

/** Only for rows from an older backend without `text`: "station.trial_start" -> "Station · Trial start". */
function readableAction(action: string) {
  const [group, ...rest] = action.split('.');
  const nice = (w: string) => w.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  return rest.length ? `${nice(group)} · ${nice(rest.join(' '))}` : nice(group);
}
