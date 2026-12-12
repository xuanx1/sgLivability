import { NAMESAKE_ELSEWHERE } from '../../shared/model.js';
import { titleCase } from '../lib/format.js';

const STEPS = [
  { floor: 90, label: '90+', alpha: 0.88 },
  { floor: 85, label: '85–90', alpha: 0.68 },
  { floor: 80, label: '80–85', alpha: 0.5 },
  { floor: 70, label: '70–80', alpha: 0.32 },
  { floor: -Infinity, label: 'below 70', alpha: 0.14 },
];

function fillFor(score) {
  if (score == null) return 'hsl(var(--paper-deep))';
  const step = STEPS.find((s) => score >= s.floor);
  return `hsl(var(--accent) / ${step.alpha})`;
}

function Choropleth({ viewBox, areas, selected, hovered, onHover, onSelect }) {
  return (
    <svg viewBox={viewBox} preserveAspectRatio="xMidYMid meet" className="h-full w-full" role="group" aria-label="Livability score by planning area">
      {areas.map((a) => {
        const isSel = a.name === selected;
        const isHov = a.name === hovered;
        const s = a.index?.overall ?? null;
        return (
          <path
            key={a.name}
            d={a.d}
            fill={fillFor(s)}
            stroke={isSel ? 'hsl(var(--ink))' : 'hsl(var(--paper))'}
            strokeWidth={isSel ? 1.6 : 0.7}
            vectorEffect="non-scaling-stroke"
            fillRule="evenodd"
            className="cursor-pointer transition-opacity duration-200"
            style={{ opacity: hovered && !isHov && !isSel ? 0.72 : 1 }}
            onPointerEnter={() => onHover(a.name)}
            onPointerLeave={() => onHover(null)}
            onClick={() => onSelect(a.name)}
          >
            <title>
              {a.name}
              {a.index?.notScored
                ? ` — not scored: ${(a.residents ?? 0).toLocaleString('en-US')} residents, ${Math.round(a.index.coverage)}% of the index measurable${NAMESAKE_ELSEWHERE[a.name] ? `; the ${titleCase(a.name)} estate is in ${titleCase(NAMESAKE_ELSEWHERE[a.name])}` : ''}`
                : s == null ? ' — no reading' : ` — ${s.toFixed(1)}`}
            </title>
          </path>
        );
      })}
    </svg>
  );
}

function Legend() {
  return (
    <div className="mt-3 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-rule pt-2.5">
      <span className="eyebrow">Score</span>
      {[...STEPS].reverse().map((s) => (
        <span key={s.label} className="flex items-center gap-1.5">
          <span className="h-2 w-2.5" style={{ background: `hsl(var(--accent) / ${s.alpha})` }} />
          <span className="text-[9px] uppercase tracking-[0.12em] text-ink-faint">{s.label}</span>
        </span>
      ))}
      <span className="ml-auto flex items-center gap-1.5">
        <span className="h-2 w-2.5 bg-paper-deep" />
        <span className="text-[9px] uppercase tracking-[0.12em] text-ink-faint">not scored · too little measurable</span>
      </span>
    </div>
  );
}

export default function AreaMap({ areaData, loading, error, selected, hovered, onHover, onSelect }) {
  const areas = areaData?.areas ?? [];
  const focus = areas.find((a) => a.name === (hovered ?? selected)) ?? null;
  const score = focus?.index?.overall ?? null;
  return (
    <section className="flex h-full min-h-[420px] flex-col border border-rule bg-card p-4 lg:min-h-0 lg:p-5">
      <div className="flex shrink-0 items-start justify-between gap-4">
        <div className="min-w-0">
          <span className="eyebrow">Planning areas · {areas.length || 55}</span>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="display truncate text-[14px]">{focus ? focus.name : 'Singapore, area by area'}</span>
            {score != null && <span className="numeral shrink-0 text-[14px] tabular-nums">{score.toFixed(1)}</span>}
            {focus?.index?.notScored && <span className="shrink-0 text-[9px] uppercase tracking-[0.12em] text-ink-faint">not scored</span>}
          </div>
        </div>
        <span className="eyebrow shrink-0 pt-0.5 text-right">{focus ? 'tap to pin' : 'tap an area'}</span>
      </div>
      <div className="relative mt-3 flex min-h-0 flex-1 items-center justify-center">
        {loading && (
          <div className="flex flex-col items-center gap-2 text-center">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand" />
            <span className="text-[11px] leading-relaxed text-ink-faint">Drawing 55 planning areas and their live readings…</span>
          </div>
        )}
        {!loading && error && <p className="max-w-[34ch] text-center text-[11px] leading-relaxed text-ink-faint">{error}</p>}
        {!loading && !error && areaData && (
          <Choropleth viewBox={areaData.viewBox} areas={areas} selected={selected} hovered={hovered} onHover={onHover} onSelect={onSelect} />
        )}
      </div>
      <Legend />
    </section>
  );
}
