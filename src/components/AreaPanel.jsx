import { MIN_COVERAGE, NAMESAKE_ELSEWHERE, bandLabel } from '../../shared/model.js';
import { TINT_BG, clockLabel, hydrate, titleCase } from '../lib/format.js';
import { PillarTip, ScoreRule } from './ui.jsx';

function PillarScores({ pillars, onOpenPillar }) {
  return (
    <ul className="mt-2.5 space-y-2">
      {pillars.map((p) => (
        <li key={p.id}>
          <PillarTip pillar={p} side="right">
            <button type="button" onClick={() => onOpenPillar?.(p.id)} className="block w-full cursor-help text-left outline-none">
              <span className="flex items-baseline justify-between gap-3">
                <span className="truncate text-[11.5px] text-ink-soft">{p.name}</span>
                <span className="text-[11.5px] tabular-nums text-ink">{p.score == null ? '—' : p.score.toFixed(1)}</span>
              </span>
              <span className="mt-1 block h-[2px] w-full bg-rule">
                <span className={`block h-full ${TINT_BG[p.tint]}`} style={{ width: `${p.score == null ? 0 : Math.max(0, Math.min(100, p.score))}%` }} />
              </span>
            </button>
          </PillarTip>
        </li>
      ))}
    </ul>
  );
}

function Ranking({ title, rows, onSelect }) {
  return (
    <div>
      <span className="eyebrow">{title}</span>
      <ul className="mt-1.5 space-y-1">
        {rows.map((r) => (
          <li key={r.name}>
            <button
              type="button"
              onClick={() => onSelect?.(r.name)}
              className="flex w-full items-baseline justify-between gap-3 border-b border-rule/70 pb-1 text-left transition-colors hover:text-brand"
            >
              <span className="truncate text-[11px] text-ink-soft">{titleCase(r.name)}</span>
              <span className="shrink-0 text-[11px] tabular-nums text-ink">{r.index.overall.toFixed(1)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function AreaPanel({ areaData, loading, error, focus, onOpenPillar, onSelect }) {
  if (error) {
    return (
      <div className="flex h-full flex-col">
        <span className="eyebrow">By planning area</span>
        <p className="mt-4 text-[11.5px] leading-[1.7] text-ink-soft">{error}</p>
      </div>
    );
  }
  if (loading || !areaData) {
    return (
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between">
          <span className="eyebrow">By planning area</span>
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand" />
        </div>
        <h1 className="display mt-4 text-[1.45rem] leading-[1.14] lg:mt-5 lg:text-[1.7rem]">Where in Singapore?</h1>
        <p className="mt-4 text-[11.5px] leading-[1.65] text-ink-soft">Reading live stations against the URA planning boundaries…</p>
      </div>
    );
  }

  const scored = areaData.areas.filter((a) => a.index?.overall != null);
  const sorted = [...scored].sort((a, b) => a.index.overall - b.index.overall);
  const weakest = sorted.slice(0, 3);
  const strongest = sorted.slice(-3).reverse();
  const med = sorted[Math.floor(sorted.length / 2)] ?? null;

  if (focus?.index?.notScored) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-center justify-between">
          <span className="eyebrow">Planning area</span>
          <span className="eyebrow">{clockLabel(areaData.computedAt)}</span>
        </div>
        <h1 className="display mt-3 text-[1.3rem] leading-[1.14] lg:text-[1.5rem]">{titleCase(focus.name)}</h1>
        <div className="mt-3 flex items-start">
          <span className="numeral text-[clamp(3rem,6vw,4.6rem)] leading-[0.85]">—</span>
        </div>
        <div className="mt-3">
          <span className="text-[10px] uppercase tracking-[0.18em] text-brand">Not scored</span>
        </div>
        <p className="mt-4 text-[11.5px] leading-[1.65] text-ink-soft">
          {`${(focus.residents ?? 0).toLocaleString('en-US')} residents`}
          {focus.present != null && `, ${focus.present.toLocaleString('en-US')} people present at this hour`}. Only{' '}
          {Math.round(focus.index.coverage)}% of the index can be measured here, against the {MIN_COVERAGE}% an area needs to be
          scored: with few or no homes, the walks from home and the housing measures cannot be read, and the area is shown
          rather than ranked on what little is left.
        </p>
        {NAMESAKE_ELSEWHERE[focus.name] && (
          <p className="mt-3 text-[11.5px] leading-[1.65] text-ink-soft">
            {titleCase(focus.name)} MRT station and the homes around it are in the {titleCase(NAMESAKE_ELSEWHERE[focus.name])} planning area, which is scored with them.
            This planning area is the land URA's Master Plan gives the name.
          </p>
        )}
      </div>
    );
  }

  if (focus) {
    const idx = hydrate(focus.index, { area: true });
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-center justify-between">
          <span className="eyebrow">Planning area</span>
          <span className="eyebrow">{clockLabel(areaData.computedAt)}</span>
        </div>
        <h1 className="display mt-3 text-[1.3rem] leading-[1.14] lg:text-[1.5rem]">{titleCase(focus.name)}</h1>
        <div className="mt-3 flex items-start">
          <span className="numeral text-[clamp(3rem,6vw,4.6rem)] leading-[0.85]">{idx.overall == null ? '—' : idx.overall.toFixed(1)}</span>
          <span className="eyebrow ml-2.5 mt-1.5">/ 100</span>
        </div>
        <div className="mt-3">
          <span className="text-[10px] uppercase tracking-[0.18em] text-brand">{bandLabel(idx.overall)}</span>
        </div>
        <ScoreRule score={idx.overall} />
        <p className="mt-4 text-[11.5px] leading-[1.65] text-ink-soft">
          {Math.round(idx.coverage)}% of this area&apos;s index is reporting.
          {focus.residents != null && ` ${focus.residents.toLocaleString('en-US')} residents`}
          {focus.present != null && `, ${focus.present.toLocaleString('en-US')} people present at this hour`}. Weather comes from the
          stations nearest this area. Walks to bus stops, stations and hawker centres are measured from residents&apos; homes; taxis and
          hawker centres are counted per person present. Housing is weighted by where residents live: HDB flats by size,
          condominiums and landed homes.
        </p>
        <div className="mt-auto pt-5">
          <div className="flex items-baseline justify-between">
            <span className="eyebrow">Pillars</span>
            <span className="text-[9px] uppercase tracking-[0.14em] text-ink-faint">score / 100</span>
          </div>
          <PillarScores pillars={idx.pillars} onOpenPillar={onOpenPillar} />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between">
        <span className="eyebrow">By planning area · {scored.length} scored</span>
        <span className="eyebrow">{clockLabel(areaData.computedAt)}</span>
      </div>
      <h1 className="display mt-3 text-[1.35rem] leading-[1.14] lg:text-[1.55rem]">
        The city is not <span className="text-brand">one number.</span>
      </h1>
      <div className="mt-4 flex items-start">
        <span className="numeral text-[clamp(3rem,6vw,4.6rem)] leading-[0.85]">{med?.index.overall == null ? '—' : med.index.overall.toFixed(1)}</span>
        <span className="eyebrow ml-2.5 mt-1.5">/ 100 median</span>
      </div>
      <ScoreRule score={med?.index.overall ?? null} />
      <p className="mt-4 text-[11.5px] leading-[1.65] text-ink-soft">
        {sorted.length > 1
          ? `Readings run from ${weakest[0].index.overall.toFixed(1)} in ${titleCase(weakest[0].name)} to ${strongest[0].index.overall.toFixed(1)} in ${titleCase(strongest[0].name)} — ${(strongest[0].index.overall - weakest[0].index.overall).toFixed(1)} points apart.`
          : 'Waiting for enough areas to compare.'}
      </p>
      <div className="mt-auto grid grid-cols-2 gap-4 pt-5">
        <Ranking title="Strongest" rows={strongest} onSelect={onSelect} />
        <Ranking title="Weakest" rows={weakest} onSelect={onSelect} />
      </div>
    </div>
  );
}
