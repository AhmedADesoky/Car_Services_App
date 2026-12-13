import { BRAND } from '@/config/Brand_Config';
import { Brand_Glyph, Warshtek_Wordmark } from './Warshtek_Logo';

export { Brand_Glyph };

/** Console brand: the Warshtek tile (builds once, tightens on hover) + the typed wordmark. */
export function Brand_Mark({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-3" aria-label={BRAND.consoleName}>
      <Brand_Glyph />
      {!compact && (
        <div className="leading-tight">
          <Warshtek_Wordmark caret={false} tone="light" className="text-[18px]" />
          <div className="text-[11px] uppercase tracking-[0.18em] text-mist">{BRAND.tagline}</div>
        </div>
      )}
    </div>
  );
}
