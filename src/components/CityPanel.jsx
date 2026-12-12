import { PILLARS, bandLabel } from '../../shared/model.js';
import { TINT_BG, clockLabel, periodLabel } from '../lib/format.js';
import { PillarTip, ScoreRule } from './ui.jsx';

export default function CityPanel({ index, onOpenPillar }) {
  const score = index?.overall ?? null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="eyebrow">Live reading · Singapore</span>
          <span className="eyebrow">{clockLabel(index?.computedAt)} · {periodLabel(index?.computedAt)}</span>
        </div>
        <h1 className="display mt-3 text-[1.45rem] leading-[1.14] lg:mt-4 lg:text-[1.7rem]">
          How liveable is Singapore, <span className="text-brand">right now?</span>
        </h1>
        <div className="mt-3 flex items-start lg:mt-4">
          <span className="numeral text-[clamp(3.2rem,6vw,5.2rem)] leading-[0.85]">{score == null ? '—' : score.toFixed(1)}</span>
          <span className="eyebrow ml-2.5 mt-1.5">/ 100</span>
        </div>
        <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-[10px] uppercase tracking-[0.18em] text-brand">{bandLabel(score)}</span>
          {index?.delta != null && (
            <span className="text-[10.5px] tracking-[0.04em] text-ink-faint">
              {index.delta > 0 ? '↑' : index.delta < 0 ? '↓' : '→'} {Math.abs(index.delta).toFixed(1)} vs yesterday{index.deltaAt ? ` ${clockLabel(index.deltaAt)}` : ''}
            </span>
          )}
        </div>
        <ScoreRule score={score} />
        <p className="mt-3 text-[11.5px] leading-[1.65] text-ink-soft">
          {Math.round(index?.coverage ?? 0)}% of the index is reporting. A series that is unavailable is redistributed, never guessed.
        </p>
        <p className="mt-2 text-[11px] leading-[1.6] text-ink-faint [@media(max-height:780px)]:hidden">
          Read at {periodLabel(index?.computedAt).toLowerCase()}. The hour runs through the live feeds: air, heat, rain, road traffic, taxis,
          car parks and food places open now. Networks, housing costs, walks and shelter are structural.
        </p>
      </div>
      <div className="shrink-0 pt-4">
        <div className="flex items-baseline justify-between">
          <span className="eyebrow">Weightage</span>
          <span className="text-[9px] uppercase tracking-[0.14em] text-ink-faint">100 pts</span>
        </div>
        <ul className="mt-2 space-y-1.5">
          {PILLARS.map((p) => (
            <li key={p.id}>
              <PillarTip pillar={p} side="right">
                <button type="button" onClick={() => onOpenPillar?.(p.id)} className="block w-full cursor-help text-left outline-none">
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-[11.5px] text-ink-soft">{p.name}</span>
                    <span className="border-b border-dotted border-ink/30 text-[11.5px] tabular-nums text-ink">{p.weight}%</span>
                  </span>
                  <span className="mt-1 block h-[2px] w-full bg-rule">
                    <span className={`block h-full ${TINT_BG[p.tint]}`} style={{ width: `${p.weight}%` }} />
                  </span>
                </button>
              </PillarTip>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
