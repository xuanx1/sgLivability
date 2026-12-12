import { useState } from 'react';
import { Plus } from 'lucide-react';
import { bandLabel } from '../../shared/model.js';
import { TINT_BG, metricPoints, titleCase } from '../lib/format.js';
import { Sheet, SheetDescription, SheetTitle } from './ui.jsx';

function MetricRow({ metric, pillarWeight, pillarLiveWeight, tint }) {
  const [open, setOpen] = useState(false);
  const missing = metric.raw == null;
  const pts = metricPoints(metric, pillarWeight, pillarLiveWeight);
  return (
    <div className="border-t border-rule/80">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="group flex w-full items-start gap-4 py-4 text-left transition-colors hover:bg-paper-deep/40 md:gap-6"
      >
        <span className="flex-1">
          <span className="block text-[15px] leading-snug text-ink">{metric.name}</span>
          <span className="mt-1 block font-mono text-[10px] uppercase tracking-[0.13em] text-ink-faint">
            {metric.penalty ? 'penalty, only while it happens' : `${metric.weight}% of pillar`}{missing ? ' · awaiting series' : ''}
          </span>
        </span>
        <span className="hidden w-24 shrink-0 pt-2 sm:block">
          <span className="block h-[2px] w-full bg-rule">
            <span className={`block h-full ${TINT_BG[tint]}`} style={{ width: `${metric.score ?? 0}%` }} />
          </span>
        </span>
        <span className="w-[92px] shrink-0 text-right md:w-[110px]">
          <span className="numeral block text-[22px] leading-none text-ink md:text-[26px]">{missing ? '—' : metric.format(metric.raw)}</span>
          <span className="mt-1 block font-mono text-[9.5px] tracking-[0.03em] text-ink-faint">{metric.unit}</span>
        </span>
        <span className="shrink-0 pt-1.5">
          <Plus className={`h-4 w-4 text-ink-faint transition-transform duration-300 ${open ? 'rotate-45' : ''}`} strokeWidth={1.5} />
        </span>
      </button>
      <div className={`grid overflow-hidden transition-all duration-500 ease-out ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
        <div className="min-h-0">
          <div className="grid gap-6 border-t border-rule/60 bg-paper-deep/30 px-0 py-6 sm:grid-cols-3">
            <div>
              <p className="eyebrow">Source</p>
              <p className="mt-2 text-[13.5px] leading-relaxed text-ink-soft">
                {metric.agency}
                <span className="mt-1 block text-ink-faint">{metric.dataset}</span>
              </p>
            </div>
            <div>
              <p className="eyebrow">How it is scored</p>
              <p className="mt-2 text-[13.5px] leading-relaxed text-ink-soft">{metric.method} {metric.normalisation}</p>
            </div>
            <div>
              <p className="eyebrow">Weight &amp; effect</p>
              <p className="mt-2 text-[13.5px] leading-relaxed text-ink-soft">
                {metric.penalty ? `A penalty: it counts only while a flood is reported, at ${metric.weight}% against the pillar's other measures, which carry ${pillarWeight}% of the index.` : `${metric.weight}% of this pillar, which carries ${pillarWeight}% of the index.`}
              </p>
              <p className="mt-2 font-mono text-[11px] tracking-[0.04em] text-ink">
                {pts == null ? "Excluded from today's score" : `${pts.toFixed(1)} pts of the headline number`}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function PillarDialog({ pillar, area, onClose }) {
  if (!pillar) return null;
  return (
    <Sheet onClose={onClose} maxWidth={840}>
      <div className="p-6 md:p-9">
        <span className="eyebrow">
          {pillar.index} · {pillar.weight}% of the index{area ? ` · ${titleCase(area)}` : ''}
        </span>
        <SheetTitle className="display mt-3 text-[1.7rem] leading-[1.08] md:text-[2.1rem]">{pillar.name}</SheetTitle>
        <div className="mt-4 flex items-end gap-3">
          <span className="numeral text-[2.6rem] leading-none">{pillar.score == null ? '—' : pillar.score.toFixed(1)}</span>
          <span className="pb-1 text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">{bandLabel(pillar.score)}</span>
        </div>
        <SheetDescription className="mt-5 max-w-[64ch] text-[13.5px] leading-[1.75] text-ink-soft">{pillar.justification}</SheetDescription>
        <div className="mt-7">
          {pillar.metrics.map((m) => (
            <MetricRow key={m.id} metric={m} tint={pillar.tint} pillarWeight={pillar.weight} pillarLiveWeight={pillar.liveWeight} />
          ))}
          <div className="border-t border-rule/80" />
        </div>
        <p className="mt-5 text-[9.5px] uppercase tracking-[0.15em] text-ink-faint">
          Tap any metric for its agency, dataset, normalisation and point value
        </p>
      </div>
    </Sheet>
  );
}
