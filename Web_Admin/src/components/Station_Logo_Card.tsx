'use client';
import { AnimatePresence, motion } from 'motion/react';
import { ImagePlus, Loader2, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, Api_Problem, problemText } from '@/lib/Use_Api';

const SIZE = 512;

/** Centre-crops the picked image to a square and redraws it at 512 px as PNG (keeps transparency, strips metadata). */
async function squarePng(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.min(SIZE, side);
  const g = canvas.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode'))), 'image/png'));
}

/** Station logo: shown on the station's own sign-in screen in the apps. Drop or pick an image; it uploads at once. */
export function Station_Logo_Card({ stationId, name, url, canEdit, onChanged, onMessage }: {
  stationId: string; name: string; url: string | null; canEdit: boolean;
  onChanged: () => void; onMessage: (text: string, tone: 'ok' | 'error') => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const initials = name.split(/[\s-]+/).filter((w) => w && !['al', 'the'].includes(w.toLowerCase())).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
  const shown = preview ?? url;

  async function upload(file: File | undefined) {
    if (!file || busy) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return onMessage('Use a PNG, JPEG or WebP image.', 'error');
    if (file.size > 10 * 1024 * 1024) return onMessage('That image is over 10 MB. Pick a smaller one.', 'error');
    setBusy(true);
    try {
      const png = await squarePng(file);
      setPreview(URL.createObjectURL(png));
      const res = await fetch(`/api/logo/${stationId}`, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: png });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw { status: res.status, code: data?.code ?? 'ERROR', detail: data?.detail } satisfies Api_Problem;
      onMessage('Logo updated. Phones show it the next time the sign-in screen opens.', 'ok');
      onChanged();
    } catch (e) {
      setPreview(null);
      const p = e as Api_Problem;
      onMessage(p?.detail ?? problemText(p) ?? 'Could not read that image.', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await api(`stations/${stationId}/logo`, { method: 'DELETE' });
      setPreview(null);
      onMessage('Logo removed. The apps show the station initials again.', 'ok');
      onChanged();
    } catch (e) {
      onMessage(problemText(e as Api_Problem) ?? 'Error', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel p-6">
      <h2 className="mb-1 font-display text-lg font-semibold text-white">Station logo</h2>
      <p className="mb-4 text-sm text-mist">Shown at the top of the station&apos;s sign-in screen on every phone.</p>
      <div
        onDragOver={(e) => { if (canEdit) { e.preventDefault(); setDrag(true); } }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); if (canEdit) void upload(e.dataTransfer.files[0]); }}
        className={`flex items-center gap-4 rounded-2xl border border-dashed p-4 transition-colors ${drag ? 'border-glow bg-glow/10' : 'border-line bg-ink/40'}`}>
        <div className="relative h-20 w-20 shrink-0">
          <motion.span aria-hidden className="absolute -inset-1 rounded-[22px] bg-[conic-gradient(from_0deg,transparent,#19C3B5,#F2B544,transparent)] opacity-70"
            animate={{ rotate: 360 }} transition={{ duration: 8, repeat: Infinity, ease: 'linear' }} />
          <div className="relative flex h-full w-full items-center justify-center overflow-hidden rounded-[18px] bg-gradient-to-br from-[#0E8A86] to-[#0B2545]">
            <AnimatePresence mode="wait">
              {shown ? (
                <motion.img key={shown} src={shown} alt={`${name} logo`} className="h-full w-full object-cover"
                  initial={{ opacity: 0, scale: 0.85 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} />
              ) : (
                <motion.span key="initials" className="font-display text-2xl font-extrabold text-white" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>{initials || '?'}</motion.span>
              )}
            </AnimatePresence>
            {busy && <div className="absolute inset-0 flex items-center justify-center bg-ink/60"><Loader2 className="animate-spin text-white" size={22} /></div>}
          </div>
        </div>
        <div className="min-w-0 flex-1 text-sm">
          {canEdit ? (
            <>
              <p className="text-fog">{drag ? 'Drop to upload' : 'Drag an image here, or'}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button suppressHydrationWarning className="btn btn-ghost" disabled={busy} onClick={() => input.current?.click()}>{url ? <Upload size={16} /> : <ImagePlus size={16} />} {url ? 'Replace' : 'Choose image'}</button>
                {url && <button suppressHydrationWarning className="btn btn-danger" disabled={busy} onClick={() => void remove()}><Trash2 size={16} /> Remove</button>}
              </div>
              <p className="mt-2 text-xs text-mist">Square works best. It is cropped to a square and saved at 512 px.</p>
            </>
          ) : <p className="text-mist">{url ? 'Logo set.' : 'No logo yet: the apps show the station initials.'}</p>}
        </div>
      </div>
      <input suppressHydrationWarning ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
    </section>
  );
}
