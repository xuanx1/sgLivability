import { useMemo, useState } from 'react';
import { titleCase } from '../lib/format.js';
import { Sparkline } from './ui.jsx';

const SORTS = [
  { id: 'avg', label: 'Average' },
  { id: 'latest', label: 'Latest' },
  { id: 'change', label: 'Change' },
];

const fmt = (v) => (v == null ? '—' : v.toFixed(1));
const signed = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(1)}`);

/** Ranks the planning areas across every day the record holds area scores for. */
export default function AreaRecord({ snapshots }) {
  const [sort, setSort] = useState('avg');
  const [all, setAll] = useState(false);

  const days = useMemo(() => (snapshots ?? []).filter((s) => s.areas), [snapshots]);

  const rows = useMemo(() => {
    const names = new Set(days.flatMap((s) => Object.keys(s.areas)));
    return [...names].map((name) => {
      const series = days.map((s) => s.areas[name] ?? null);
      const vals = series.filter((v) => typeof v === 'number');
      const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
      const latest = vals.length ? vals[vals.length - 1] : null;
      const change = vals.length > 1 ? latest - vals[0] : null;
      // Days this area ranked in the top five of all areas.
      const topDays = days.filter((s) => {
        const v = s.areas[name];
        if (typeof v !== 'number') return false;
        return Object.values(s.areas).filter((x) => typeof x === 'number' && x > v).length < 5;
      }).length;
      return { name, series, avg, latest, change, topDays, n: vals.length };
    }).filter((r) => r.n > 0);
  }, [days]);

  const sorted = useMemo(
    () => [...rows].sort((a, b) => (b[sort] ?? -Infinity) - (a[sort] ?? -Infinity)),
    [rows, sort],
  );

  if (!days.length) {
    return (
      <div className="mt-8 border border-rule bg-paper-deep/40 p-6">
        <p className="eyebrow">Planning areas over the record</p>
        <p className="mt-3 max-w-[56ch] text-[12.5px] leading-[1.75] text-ink-soft">
          Area scores are being added to the record. They are rebuilt from the same historical feeds as each day&apos;s city
          reading, so this ranking fills in within a few minutes of the server starting.
        </p>
      </div>
    );
  }

  const withChange = rows.filter((r) => r.change != null);
  const improved = [...withChange].sort((a, b) => b.change - a.change)[0];
  const fell = [...withChange].sort((a, b) => a.change - b.change)[0];
  const shown = all ? sorted : sorted.slice(0, 10);

  return (
    <div className="mt-8">
      <div className="flex flex-wrap items-baseline justify-between gap-3 pb-2">
        <p className="text-[11px] uppercase tracking-[0.16em] text-ink">Planning areas over the record</p>
        <p className="text-[10px] text-ink-faint">
          {days.length} {days.length === 1 ? 'day' : 'days'} of area scores · {rows.length} areas
        </p>
      </div>

      {days.length > 1 && improved && fell && (
        <p className="max-w-[72ch] pb-3 text-[12px] leading-[1.7] text-ink-soft">
          Most improved since the record began: <span className="text-ink">{titleCase(improved.name)}</span> ({signed(improved.change)}).
          Biggest fall: <span className="text-ink">{titleCase(fell.name)}</span> ({signed(fell.change)}).
        </p>
      )}

      <div className="flex items-center gap-2 pb-3">
        <span className="eyebrow">Rank by</span>
        <div className="flex items-center gap-0.5 border border-rule p-0.5">
          {SORTS.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSort(s.id)}
              aria-pressed={sort === s.id}
              className={`px-2 py-[3px] text-[9px] uppercase tracking-[0.14em] transition-colors ${sort === s.id ? 'bg-ink text-paper' : 'text-ink-faint hover:text-ink'}`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      <div className="hidden border-y border-rule py-2 sm:grid sm:grid-cols-12 sm:gap-3">
        <span className="eyebrow col-span-1">#</span>
        <span className="eyebrow col-span-4">Area</span>
        <span className="eyebrow col-span-2">Trend</span>
        <span className="eyebrow col-span-1 text-right">Avg</span>
        <span className="eyebrow col-span-1 text-right">Latest</span>
        <span className="eyebrow col-span-1 text-right">Δ</span>
        <span className="eyebrow col-span-2 text-right">Days top 5</span>
      </div>
      {shown.map((r, i) => (
        <div key={r.name} className="grid grid-cols-12 items-center gap-x-3 gap-y-1 border-b border-rule/60 py-2">
          <span className="numeral col-span-1 text-[12px] text-ink-faint">{i + 1}</span>
          <span className="col-span-7 truncate text-[12.5px] text-ink sm:col-span-4">{titleCase(r.name)}</span>
          <span className="col-span-4 flex justify-end sm:col-span-2 sm:justify-start">
            <Sparkline values={r.series} width={72} height={16} />
          </span>
          <span className="numeral col-span-4 text-[13px] text-ink sm:col-span-1 sm:text-right">
            <span className="mr-1 text-[9px] uppercase tracking-[0.12em] text-ink-faint sm:hidden">Avg</span>{fmt(r.avg)}
          </span>
          <span className="col-span-3 text-right text-[11px] text-ink-soft sm:col-span-1">{fmt(r.latest)}</span>
          <span className={`col-span-2 text-right text-[11px] sm:col-span-1 ${r.change > 0 ? 'text-mobility' : r.change < 0 ? 'text-brand' : 'text-ink-faint'}`}>
            {signed(r.change)}
          </span>
          <span className="col-span-3 text-right text-[11px] text-ink-faint sm:col-span-2">{r.topDays}</span>
        </div>
      ))}
      {sorted.length > 10 && (
        <button
          type="button"
          onClick={() => setAll((a) => !a)}
          className="mt-3 text-[9.5px] uppercase tracking-[0.16em] text-ink-faint transition-colors hover:text-ink"
        >
          {all ? 'Show top 10' : `Show all ${sorted.length} areas`} →
        </button>
      )}
      <p className="mt-3 max-w-[80ch] text-[11.5px] leading-[1.7] text-ink-soft">
        Each area is scored at the same moment as that day&apos;s city reading, on the same curves, so days compare like for like.
        An area is scored when at least half of the index can be measured there; areas with few or no homes, such as industrial
        estates, catchments and islands, are shown without a score.
      </p>
    </div>
  );
}
