import {
  ALL_METRICS, BANDS, CONGESTION_PROFILE, MODEL_VERSION, PILLARS, SERVICE_CLOCKS, interpolate, isTimeSensitive, sgtMinute, sgtWeekday,
} from '../../shared/model.js';
import { TINT_BG } from '../lib/format.js';
import { Sheet, SheetDescription, SheetTitle } from './ui.jsx';

function HourBars({ curve, hour, scale = 1 }) {
  return (
    <>
      <div className="mt-3 flex h-9 items-end gap-[2px]" aria-hidden="true">
        {Array.from({ length: 24 }, (_, h) => {
          const v = (interpolate(curve, h * 60 + 30) ?? 0) / scale;
          return <span key={h} className={h === hour ? 'flex-1 bg-brand' : 'flex-1 bg-ink/20'} style={{ height: `${Math.max(4, v * 100)}%` }} />;
        })}
      </div>
      <div className="mt-1 flex justify-between font-mono text-[9px] tracking-[0.08em] text-ink-faint">
        <span>00</span><span>06</span><span>12</span><span>18</span><span>23</span>
      </div>
    </>
  );
}

function WorkedThrough({ index }) {
  if (!index?.pillars?.length) return null;
  return (
    <div className="mt-7">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <p className="text-[11px] uppercase tracking-[0.16em] text-ink">Worked through, this reading</p>
        <p className="text-[10px] text-ink-faint">score × weight = points</p>
      </div>
      <ul className="mt-3">
        {index.pillars.map((p) => (
          <li key={p.id} className="flex items-baseline justify-between gap-4 border-b border-rule/60 py-2">
            <span className="text-[12.5px] text-ink">{p.name}</span>
            <span className="numeral text-[12.5px] text-ink-soft">
              {p.score == null ? '—' : p.score.toFixed(1)}
              <span className="mx-1.5 text-ink-faint">×</span>
              {p.weight}%
              <span className="mx-1.5 text-ink-faint">=</span>
              <span className="text-ink">{p.score == null ? '—' : ((p.score * p.weight) / 100).toFixed(1)}</span>
            </span>
          </li>
        ))}
        <li className="flex items-baseline justify-between gap-4 pt-2.5">
          <span className="text-[11px] uppercase tracking-[0.14em] text-ink">
            Index <span className="normal-case tracking-normal text-ink-faint">(unrounded)</span>
          </span>
          <span className="numeral text-[15px] text-ink">{index.overall == null ? '—' : index.overall.toFixed(1)}</span>
        </li>
      </ul>
      <p className="mt-3 max-w-[80ch] text-[11.5px] leading-[1.7] text-ink-soft">
        Inside each pillar the same arithmetic runs again over its metrics, each read off its own curve. A series that is not reporting is
        left out and its weight is shared by the ones that are, so a partly reporting pillar still produces a score. Coverage states how
        much of the 100 points was actually present when the reading was taken.
      </p>
    </div>
  );
}

export default function MethodologyDialog({ index, onClose }) {
  const total = ALL_METRICS.length;
  const timed = ALL_METRICS.filter((m) => isTimeSensitive(m.id)).length;
  const hour = Math.floor(sgtMinute() / 60);
  const wd = sgtWeekday();
  const weekend = wd === 0 || wd === 6;
  const livePts = PILLARS.reduce((s, p) => s + p.weight * (p.metrics.filter((m) => m.live).reduce((a, m) => a + m.weight, 0) / 100), 0);

  return (
    <Sheet onClose={onClose}>
      <div className="p-6 md:p-9">
        <div className="flex flex-wrap items-baseline justify-between gap-3 pr-8">
          <span className="eyebrow">Methodology · Model {MODEL_VERSION}</span>
          <span className="eyebrow">Fully published</span>
        </div>
        <SheetTitle className="display mt-3 text-[1.7rem] leading-[1.08] md:text-[2.1rem]">How the number is made</SheetTitle>
        <SheetDescription className="mt-4 max-w-[66ch] text-[13.5px] leading-[1.75] text-ink-soft">
          The index is a weighted mean of four pillars. Each pillar is a weighted mean of its metrics. Each metric is a raw government
          reading placed on a published curve. There is nothing else in the model. {Math.round(livePts)} of 100 points are backed by live
          feeds today.
        </SheetDescription>

        <div className="mt-7 grid gap-6 border-y border-rule py-6 sm:grid-cols-3">
          {[
            ['Reading to score', 'Each raw value is placed on a comfort curve and interpolated between published anchors. Curves follow health guidance and planning norms, not past outcomes.'],
            ['Score to pillar', 'Metric scores are averaged by weight. A metric that is not reporting drops out and its weight is spread across the ones that are.'],
            ['Pillar to index', 'Pillars are averaged by their published weights. Coverage states how much of the total weight was live at calculation.'],
          ].map(([t, d]) => (
            <div key={t}>
              <p className="text-[12px] uppercase tracking-[0.15em] text-ink">{t}</p>
              <p className="mt-2 text-[12px] leading-[1.7] text-ink-soft">{d}</p>
            </div>
          ))}
        </div>

        <p className="mt-6 max-w-[82ch] text-[12.5px] leading-[1.75] text-ink-soft">
          <span className="text-ink">The clock.</span> This is a point-in-time reading, not a daily average. {timed} of the {total} metrics
          are read at the moment of calculation, so a late-night reading differs from a morning one on taxi supply, car park lots,
          heat stress, rain, air quality and the forecast alone. Three things are counted on paper and then cut back to what is actually
          running at that minute: the bus stops, the rail stations and the hawker centres, because a stop with no bus, a station with no
          train and a shuttered stall are not amenities. The other {total - timed} are structural: resale price momentum, licensed outlets
          and walk times. They describe the fabric of the city and are not adjusted for the hour, which is why the walk to the nearest
          hawker centre reads the same at two in the morning as at noon, and why quiet is not yet scored as a good.
        </p>

        <div className="mt-6 grid gap-6 border-y border-rule py-6 sm:grid-cols-2">
          {Object.entries(SERVICE_CLOCKS).map(([id, clock]) => {
            const share = index?.readings?.[`${id}_share`];
            return (
              <div key={id}>
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-[12px] uppercase tracking-[0.15em] text-ink">{clock.label} service window</p>
                  <p className="numeral text-[14px] text-ink">{share == null ? '—' : `${Math.round(share * 100)}% running`}</p>
                </div>
                <HourBars curve={clock.curve} hour={hour} />
                <p className="mt-2 text-[11.5px] leading-[1.7] text-ink-soft">{clock.note}</p>
              </div>
            );
          })}
          <div>
            <div className="flex items-baseline justify-between gap-3">
              <p className="text-[12px] uppercase tracking-[0.15em] text-ink">Congestion profile · {weekend ? 'weekend' : 'weekday'}</p>
              <p className="numeral text-[14px] text-ink">
                {index?.readings?.congestion == null ? '—' : `${Math.round(index.readings.congestion)}% lost`}
              </p>
            </div>
            <HourBars curve={weekend ? CONGESTION_PROFILE.weekend : CONGESTION_PROFILE.weekday} hour={hour} scale={50} />
            <p className="mt-2 text-[11.5px] leading-[1.7] text-ink-soft">
              The share of a free-flow journey lost to traffic, hour by hour. Weekdays peak around 08:00 and 18:00; weekends carry a flatter,
              later curve. Modelled from the published profile, not measured live.
            </p>
          </div>
        </div>

        <WorkedThrough index={index} />

        <div className="mt-7">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <p className="text-[11px] uppercase tracking-[0.16em] text-ink">The weightage</p>
            <p className="text-[10px] text-ink-faint">Set by how universal a condition is, and how fast it changes a day</p>
          </div>
          <ul className="mt-3">
            {PILLARS.map((p) => (
              <li key={p.id} className="border-b border-rule/60 py-3">
                <div className="flex items-baseline justify-between gap-4">
                  <span className="flex items-baseline gap-2.5">
                    <span className="text-[9.5px] text-ink-faint">{p.index}</span>
                    <span className="text-[13px] text-ink">{p.name}</span>
                  </span>
                  <span className="numeral text-[16px] text-ink">{p.weight}%</span>
                </div>
                <div className="mt-2 h-[2px] w-full bg-rule">
                  <div className={`h-full ${TINT_BG[p.tint]}`} style={{ width: `${p.weight}%` }} />
                </div>
                <p className="mt-2 max-w-[80ch] text-[11.5px] leading-[1.65] text-ink-soft">{p.justification}</p>
              </li>
            ))}
          </ul>
        </div>

        <div className="mt-8 space-y-7">
          {PILLARS.map((p) => (
            <div key={p.id}>
              <p className="text-[11px] uppercase tracking-[0.16em] text-ink">{p.name} · {p.weight}%</p>
              <div className="mt-2">
                <div className="hidden border-b border-rule pb-1.5 sm:grid sm:grid-cols-12 sm:gap-3">
                  <span className="eyebrow col-span-5">Metric</span>
                  <span className="eyebrow col-span-2 text-right">Weight</span>
                  <span className="eyebrow col-span-5">Scoring</span>
                </div>
                {p.metrics.map((m) => (
                  <div key={m.id} className="grid gap-1.5 border-b border-rule/60 py-3 sm:grid-cols-12 sm:gap-3">
                    <div className="sm:col-span-5">
                      <p className="text-[12.5px] leading-snug text-ink">{m.name}</p>
                      <p className="mt-0.5 text-[9px] uppercase tracking-[0.11em] text-ink-faint">
                        {m.agency}{!isTimeSensitive(m.id) && ' · structural'}
                      </p>
                    </div>
                    <div className="sm:col-span-2 sm:text-right">
                      <p className="numeral text-[14px] text-ink">{m.weight}%</p>
                    </div>
                    <div className="sm:col-span-5">
                      <p className="text-[11.5px] leading-[1.65] text-ink-soft">{m.normalisation}</p>
                      <p className="mt-1 text-[9px] uppercase tracking-[0.1em] text-ink-faint">{m.dataset}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-8 grid gap-6 border-t border-rule pt-6 sm:grid-cols-2">
          <div>
            <p className="text-[11px] uppercase tracking-[0.16em] text-ink">Reading the bands</p>
            <div className="mt-3 flex h-1.5 w-full overflow-hidden">
              {BANDS.map((b, i) => (
                <span key={b.label} className="h-full" style={{ width: `${b.to - b.from}%`, backgroundColor: `hsl(var(--ink) / ${0.12 + i * 0.17})` }} />
              ))}
            </div>
            <div className="mt-2 grid grid-cols-5 gap-1.5">
              {BANDS.map((b) => (
                <div key={b.label}>
                  <p className="text-[9px] uppercase tracking-[0.1em] text-ink">{b.label}</p>
                  <p className="text-[9px] text-ink-faint">{b.from}–{b.to}</p>
                </div>
              ))}
            </div>
            <p className="mt-3 text-[11px] leading-[1.7] text-ink-soft">Bands are descriptive, not prescriptive. The trend is what gives a single number meaning.</p>
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-[0.16em] text-ink">Sources</p>
            <ul className="mt-3 space-y-2 text-[11.5px] leading-[1.7] text-ink-soft">
              <li>NEA &amp; Meteorological Service Singapore — air, rain, heat stress (WBGT), temperature, forecast.</li>
              <li>NEA — register of government markets and hawker centres, for cuisine access and walk times.</li>
              <li>Land Transport Authority — real-time taxi and car park availability.</li>
              <li>Road congestion — a published peak-hour profile of the day. No keyless live congestion feed exists for the island, so this term is modelled, not measured.</li>
              <li>Land Transport Authority — bus stop and rail station registers, cut back by the service clock, for network access.</li>
              <li>URA — Master Plan 2019 planning area boundaries, for the map.</li>
              <li>HDB — monthly resale transactions, for price momentum.</li>
              <li>Singapore Food Agency — licensed food establishments, not yet reporting.</li>
            </ul>
            <p className="mt-3 text-[10.5px] leading-[1.7] text-ink-faint">An independent editorial exercise, not an official government measure. All data via data.gov.sg.</p>
          </div>
        </div>
      </div>
    </Sheet>
  );
}
