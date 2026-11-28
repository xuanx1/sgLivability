import { bandLabel } from '../../shared/model.js';
import { TINT_BG, truncate } from '../lib/format.js';
import { PillarTip } from './ui.jsx';

export default function PillarCard({ pillar, onOpen }) {
  const top = [...pillar.metrics].sort((a, b) => b.weight - a.weight).slice(0, 3);
  return (
    <div className="group flex h-full min-h-0 min-w-0 flex-col overflow-hidden border border-rule p-4 transition-colors hover:border-ink/25">
      <div className="flex shrink-0 items-center justify-between">
        <PillarTip pillar={pillar} side="top">
          <span className="eyebrow cursor-help border-b border-dotted border-ink/25 pb-px outline-none" tabIndex={0}>
            {pillar.index} · {pillar.weight}% of index
          </span>
        </PillarTip>
        <span className={`h-1.5 w-1.5 shrink-0 ${TINT_BG[pillar.tint]}`} />
      </div>
      <h2 className="display mt-1.5 shrink-0 text-[1.02rem] leading-[1.15] lg:text-[1.16rem]">{pillar.name}</h2>
      <div className="mt-2 flex shrink-0 items-end gap-2">
        <span className="numeral text-[1.7rem] leading-none lg:text-[1.9rem]">{pillar.score == null ? '—' : pillar.score.toFixed(1)}</span>
        <span className="pb-0.5 text-[9px] uppercase tracking-[0.15em] text-ink-faint">{bandLabel(pillar.score)}</span>
      </div>
      <div className="mt-1.5 h-[2px] w-full shrink-0 bg-rule">
        <div className={`h-full transition-[width] duration-700 ${TINT_BG[pillar.tint]}`} style={{ width: `${pillar.score ?? 0}%` }} />
      </div>
      <div className="mt-2 min-h-0 flex-1 overflow-hidden">
        {top.map((m, i) => (
          <div
            key={m.id}
            className={`flex items-baseline justify-between gap-3 border-b border-rule/50 py-1 ${i === 2 ? '[@media(max-height:760px)]:hidden' : i === 1 ? '[@media(max-height:700px)]:hidden' : ''}`}
          >
            <span className="truncate text-[11.5px] text-ink-soft">{truncate(m.name, 30)}</span>
            <span className="numeral shrink-0 text-[12.5px] text-ink">{m.raw == null ? '—' : m.format(m.raw)}</span>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={() => onOpen(pillar.id)}
        className="mt-2 flex shrink-0 items-center justify-between border-t border-rule/70 pt-2 text-[9px] uppercase tracking-[0.15em] text-ink-faint transition-colors hover:text-ink"
      >
        <span>Why {pillar.weight}%</span>
        <span className="transition-transform group-hover:translate-x-0.5">All metrics →</span>
      </button>
    </div>
  );
}
