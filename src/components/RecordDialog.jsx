import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { PILLARS, bandLabel } from '../../shared/model.js';
import { BRAND_HEX, TINT_HEX, shortDate } from '../lib/format.js';
import { Sheet, SheetDescription, SheetTitle } from './ui.jsx';
import AreaRecord from './AreaRecord.jsx';

const GRID = 'hsl(34 14% 84%)';
const TICK = 'hsl(34 7% 52%)';
const SERIES = [{ key: 'overall', name: 'Index', color: BRAND_HEX }, ...PILLARS.map((p) => ({ key: p.id, name: p.short, color: TINT_HEX[p.tint] }))];

function ChartTip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="border border-rule bg-paper px-3 py-2 shadow-sm">
      <p className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-ink-faint">{label}</p>
      {payload.map((p) => (
        <p key={p.dataKey} className="mt-1 flex items-baseline justify-between gap-4 text-[12px]">
          <span style={{ color: p.color }}>{p.name}</span>
          <span className="numeral text-[14px] text-ink">{p.value == null ? '—' : Number(p.value).toFixed(1)}</span>
        </p>
      ))}
    </div>
  );
}

function TrendChart({ data }) {
  return (
    <div className="h-[320px] w-full md:h-[420px]">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="label" tick={{ fill: TICK, fontSize: 10, fontFamily: 'Inter, sans-serif' }} tickLine={false} axisLine={{ stroke: GRID }} interval="preserveStartEnd" minTickGap={28} />
          <YAxis domain={[40, 100]} ticks={[40, 50, 60, 70, 80, 90, 100]} tick={{ fill: TICK, fontSize: 10, fontFamily: 'Inter, sans-serif' }} tickLine={false} axisLine={false} width={44} />
          <Tooltip content={<ChartTip />} cursor={{ stroke: GRID }} />
          {SERIES.map((s) => (
            <Line
              key={s.key}
              type="monotone"
              dataKey={s.key}
              name={s.name}
              stroke={s.color}
              strokeWidth={s.key === 'overall' ? 2 : 1}
              strokeOpacity={s.key === 'overall' ? 1 : 0.55}
              dot={false}
              activeDot={{ r: 3, fill: s.color, stroke: 'none' }}
              isAnimationActive={false}
              connectNulls
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
      <p className="sr-only">Daily index values. The brand-coloured line marks the headline score.</p>
    </div>
  );
}

export default function RecordDialog({ snapshots, onClose }) {
  const list = snapshots ?? [];
  const last = list[list.length - 1];
  const first = list[0];
  const many = list.length > 1;
  const rebuilt = list.filter((s) => s.source === 'reconstructed').length;
  const data = list.map((s) => ({
    label: shortDate(s.date),
    overall: s.overall,
    ...Object.fromEntries(PILLARS.map((p) => [p.id, s.pillars?.find((x) => x.id === p.id)?.score ?? null])),
  }));
  const since = many && last?.overall != null && first?.overall != null ? last.overall - first.overall : null;
  const rows = PILLARS.map((p) => {
    const now = last?.pillars?.find((x) => x.id === p.id)?.score ?? null;
    const then = first?.pillars?.find((x) => x.id === p.id)?.score ?? null;
    return { ...p, now, points: now == null ? null : (now * p.weight) / 100, delta: many && now != null && then != null ? now - then : null };
  }).sort((a, b) => (b.points ?? -1) - (a.points ?? -1));

  return (
    <Sheet onClose={onClose}>
      <div className="p-6 md:p-9">
        <div className="flex flex-wrap items-baseline justify-between gap-3 pr-8">
          <span className="eyebrow">The record · daily snapshots</span>
          <span className="eyebrow">{list.length} {list.length === 1 ? 'day' : 'days'} held</span>
        </div>
        <SheetTitle className="display mt-3 text-[1.7rem] leading-[1.08] md:text-[2.1rem]">The track record</SheetTitle>
        <div className="mt-5 flex flex-wrap items-end justify-between gap-6 border-b border-rule pb-5">
          <div>
            <p className="eyebrow">Latest snapshot</p>
            <div className="mt-2 flex items-end gap-2.5">
              <span className="numeral text-[2.6rem] leading-none">{last?.overall == null ? '—' : last.overall.toFixed(1)}</span>
              <span className="pb-1 text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">{bandLabel(last?.overall)}</span>
            </div>
          </div>
          <div className="text-right">
            <p className="eyebrow">Since the record began</p>
            <p className="numeral mt-2 text-[1.4rem] leading-none">{since == null ? '—' : `${since > 0 ? '+' : ''}${since.toFixed(1)}`}</p>
            <p className="mt-1 text-[9.5px] uppercase tracking-[0.14em] text-ink-faint">{last ? shortDate(last.date) : ''}</p>
          </div>
        </div>
        <SheetDescription className="mt-5 max-w-[64ch] text-[13px] leading-[1.75] text-ink-soft">
          One snapshot is written each Singapore day with the same weights and curves, so the line can only move for real reasons.
          {rebuilt > 0
            ? ` Each day is read at 13:00 Singapore time, or the first reading after it. The earliest ${rebuilt} ${rebuilt === 1 ? 'day was' : 'days were'} rebuilt afterwards from the published historical feeds at that same hour.`
            : ' Each day is read at 13:00 Singapore time, or the first reading after it. Nothing is back-filled.'}
        </SheetDescription>
        <div className="mt-6">
          {data.length > 1 ? (
            <>
              <div className="flex flex-wrap items-center gap-4 pb-3">
                {SERIES.map((s) => (
                  <span key={s.key} className="flex items-center gap-2">
                    <span className="h-[2px] w-3.5" style={{ backgroundColor: s.color, opacity: s.key === 'overall' ? 1 : 0.6 }} />
                    <span className="text-[9px] uppercase tracking-[0.14em] text-ink-faint">{s.name}</span>
                  </span>
                ))}
              </div>
              <TrendChart data={data} />
            </>
          ) : (
            <div className="border border-rule bg-paper-deep/40 p-6 md:p-8">
              <p className="eyebrow">The record begins today</p>
              <p className="display mt-3 max-w-[24ch] text-[1.4rem] leading-[1.15]">The line will draw itself from tomorrow.</p>
              <p className="mt-3 max-w-[52ch] text-[12.5px] leading-[1.75] text-ink-soft">
                Today&apos;s reading is stored. Each following day adds one point, so within a week this becomes a real trend rather than a reconstruction.
              </p>
            </div>
          )}
        </div>
        <div className="mt-8">
          <div className="flex flex-wrap items-baseline justify-between gap-3 pb-2">
            <p className="text-[11px] uppercase tracking-[0.16em] text-ink">What makes up the number</p>
            <p className="text-[10px] text-ink-faint">Points contributed out of 100</p>
          </div>
          <div className="hidden border-y border-rule py-2 sm:grid sm:grid-cols-12 sm:gap-3">
            <span className="eyebrow col-span-5">Pillar</span>
            <span className="eyebrow col-span-2 text-right">Score</span>
            <span className="eyebrow col-span-2 text-right">Weight</span>
            <span className="eyebrow col-span-2 text-right">Points</span>
            <span className="eyebrow col-span-1 text-right">Δ</span>
          </div>
          {rows.map((r) => (
            <div key={r.id} className="grid grid-cols-2 gap-y-1 border-b border-rule/60 py-2.5 sm:grid-cols-12 sm:gap-3">
              <span className="col-span-2 flex items-baseline gap-2 sm:col-span-5">
                <span className="mt-1 h-1.5 w-1.5 shrink-0" style={{ backgroundColor: TINT_HEX[r.tint] }} />
                <span className="text-[12.5px] text-ink">{r.name}</span>
              </span>
              <span className="numeral text-right text-[14px] text-ink sm:col-span-2">{r.now == null ? '—' : r.now.toFixed(1)}</span>
              <span className="text-right text-[11px] text-ink-faint sm:col-span-2">{r.weight}%</span>
              <span className="text-right text-[11px] text-ink-soft sm:col-span-2">{r.points == null ? '—' : r.points.toFixed(1)}</span>
              <span className="text-right text-[11px] text-ink-faint sm:col-span-1">{r.delta == null ? '—' : `${r.delta > 0 ? '+' : ''}${r.delta.toFixed(1)}`}</span>
            </div>
          ))}
        </div>
        <AreaRecord snapshots={list} />
      </div>
    </Sheet>
  );
}
