import {
  ALL_METRICS, BANDS, MODEL_VERSION, MIN_COVERAGE, PILLARS, isTimeSensitive,
} from '../../shared/model.js';
import { TINT_BG, clockLabel } from '../lib/format.js';
import { Sheet, SheetDescription, SheetTitle } from './ui.jsx';

const UP = '#1f9d55';
const DOWN = '#d0342c';

/** Service status of every source at this reading, in the manner of a transit status board. */
function SourceStatus({ index }) {
  const readings = index?.readings ?? {};
  const rows = PILLARS.flatMap((p) => p.metrics.map((m) => ({ ...m, pillar: p.name, up: readings[m.id] != null })));
  const down = rows.filter((r) => !r.up).length;
  return (
    <div className="mt-7">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <p className="text-[11px] uppercase tracking-[0.16em] text-ink">Sources at this reading · {clockLabel(index?.computedAt)}</p>
        <p className="flex items-center gap-3 text-[10px] text-ink-faint">
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ backgroundColor: UP }} />Reporting</span>
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ backgroundColor: DOWN }} />Not reporting</span>
        </p>
      </div>
      <ul className="mt-3 grid gap-x-6 sm:grid-cols-2">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center gap-3 border-b border-rule/60 py-2">
            <span
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[8.5px] font-semibold uppercase text-white"
              style={{ backgroundColor: r.up ? UP : DOWN }}
              aria-label={r.up ? 'Reporting' : 'Not reporting'}
            >
              {r.up ? '✓' : '✕'}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12px] leading-snug text-ink">{r.name}</span>
              <span className="block truncate text-[9px] uppercase tracking-[0.11em] text-ink-faint">{r.agency}</span>
            </span>
            <span className={`shrink-0 text-[10px] uppercase tracking-[0.1em] ${r.up ? 'text-ink-soft' : ''}`} style={r.up ? undefined : { color: DOWN }}>
              {r.up ? 'Good service' : 'No data'}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3 max-w-[80ch] text-[11.5px] leading-[1.7] text-ink-soft">
        {down === 0
          ? 'Every source reported at this reading.'
          : `${down} of ${rows.length} sources did not report at this reading. Their weight is shared by the sources that did, and coverage falls by their share; nothing is filled in for them.`}
      </p>
    </div>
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
  const open = index?.readings?.open ?? null;
  const livePts = PILLARS.reduce((s, p) => s + p.weight * (p.metrics.filter((m) => m.live && !m.penalty).reduce((a, m) => a + m.weight, 0) / 100), 0);

  return (
    <Sheet onClose={onClose}>
      <div className="p-6 md:p-9">
        <div className="flex flex-wrap items-baseline justify-between gap-3 pr-8">
          <span className="eyebrow">Methodology · Model {MODEL_VERSION}</span>
          <span className="eyebrow">Fully published</span>
        </div>
        <SheetTitle className="display mt-3 text-[1.7rem] leading-[1.08] md:text-[2.1rem]">How the number is made</SheetTitle>
        <SheetDescription className="mt-4 max-w-[66ch] text-[13.5px] leading-[1.75] text-ink-soft">
          The index is a weighted mean of four pillars. Each pillar is a weighted mean of its metrics. Each metric is a raw
          reading placed on a published curve. {Math.round(livePts)} of 100 points are backed by live
          feeds today.
        </SheetDescription>

        <div className="mt-7 grid gap-6 border-y border-rule py-6 sm:grid-cols-3">
          {[
            ['Reading to score', 'Each raw value is placed on a comfort curve and interpolated between published anchors. Curves follow health guidance and affordability norms; network measures are set against the spread across residential areas.'],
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
          are read at the moment of calculation: air quality, heat stress, rain and the forecast; taxis and car park lots; and the
          share of food places open at that quarter-hour. The other {total - timed} are structural: walks from home to bus stops,
          stations and hawker centres, hawker centres per person present (which follows the working day: workers are counted where
          they work from 9 am to 6 pm on weekdays), housing costs against income, consumer prices and licensed food outlets. Each structural figure is the
          latest one published by the day of the reading, so a past day is scored on what was known then, not on later releases.
        </p>

        <div className="mt-6 border-y border-rule py-6">
          <div>
            <div className="flex items-baseline justify-between gap-3">
              <p className="text-[12px] uppercase tracking-[0.15em] text-ink">Food places open now</p>
              <p className="numeral text-[14px] text-ink">{open == null ? 'not reporting' : `${Math.round(open)}% open`}</p>
            </div>
            <p className="mt-3 text-[11.5px] leading-[1.7] text-ink-soft">
              Restaurants, cafes, fast food outlets and food courts with published opening hours on OpenStreetMap, read for the current
              quarter-hour of the week. Public holiday rules are set aside, so a holiday reads as an ordinary day. Hawker centres are
              counted separately, by walk time and per resident.
            </p>
          </div>
        </div>

        <SourceStatus index={index} />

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
                      <p className="numeral text-[14px] text-ink">{m.penalty ? 'Penalty' : `${m.weight}%`}</p>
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
              <li>Land Transport Authority — real-time taxi availability; bus stop and rail station registers. HDB — real-time availability of HDB car parks.</li>
              <li>Department of Statistics — General Household Survey 2025 residents by planning area, the denominator for every per-resident measure; median household market income; consumer price index; licensed food establishments.</li>
              <li>HDB — resale flat prices and floor areas, and median rents by town and flat type.</li>
              <li>URA — rentals of non-landed residential buildings by project (median rent per square foot, quarterly), and the private residential price index. Private sale prices are not published without a key, so a home's cost is measured by its rent.</li>
              <li>OpenStreetMap contributors (ODbL) — named residential buildings, to place URA's rental projects in planning areas; covered walkways, linkways, arcades, underpasses and indoor corridors, for the sheltered walk to transport.</li>
              <li>Google Maps — the live traffic layer, read from the colours drawn on the roads (map tiles, no key). This reads Google's tiles automatically, which Google's terms do not permit, and Google may stop it at any time; the metric then drops out.</li>
              <li>Department of Statistics — General Household Survey 2025 residents by dwelling type, to weight housing by where people live.</li>
              <li>NEA — register of government markets and hawker centres, for cuisine access and walk times.</li>
              <li>OpenStreetMap contributors — published opening hours of food places (ODbL).</li>
              <li>No API keys are used anywhere: every source is open to anyone.</li>
              <li>URA — Master Plan 2019 planning area and subzone boundaries, and the Master Plan 2025 land-use layer; HDB — building footprints. Together with the General Household Survey 2025 they place residents on their homes, from which walks are measured. An area is scored when at least {MIN_COVERAGE}% of the index can be measured there.</li>
              <li>Department of Statistics — General Household Survey 2025 employed residents by planning area of residence and of workplace, for the people present in working hours.</li>
              <li>Department of Statistics — hotel occupancy rate, monthly; Hotels Licensing Board — register of licensed hotels with their rooms, for hotel guests among the people present. HDB — car park information, to place each car park of the live feed in its planning area.</li>
              <li>Ministry of Manpower — list of licensed migrant-worker dormitories, placed by postcode or address with OpenStreetMap (ODbL), Esri's ArcGIS geocoder and Google Maps; those listed only by land lot (construction-site quarters, fish farms) by the street, junction or place they name, so to within their street rather than their parcel; their beds by licence class and occupancy (MOM, as reported by Knight Frank Research, H1 2026), shared among them by the floor area of their land parcels (only for a dormitory placed at its own address on a parcel zoned for building; the rest take the smallest class's share): an estimate, for the work-permit holders among the people present.</li>
              <li>National Parks Board — parks, nature reserves and park connectors; Ministry of Health — CHAS clinics and Public Health Preparedness Clinics; NEA — licensed supermarkets; Ministry of Education — primary and mixed-level schools; OpenStreetMap — parks, clinics, supermarkets and marketplaces it adds; for the everyday walks and clinics per person.</li>
              <li>OpenStreetMap — the path network (footways, linkways, steps, corridors and roads), over which every walk from home is routed, and the covered ways along it.</li>
              <li>PUB — flash-flood alerts, for the flood penalty. Google Maps — weekly opening hours of food places, read from its search results, and its typical traffic by hour of the week.</li>
              <li>National Environment Agency — every hawker centre's cooked-food stalls and its published cleaning and works closures, for hawker stalls against people present and the share open today.</li>
            </ul>
            <p className="mt-3 text-[10.5px] leading-[1.7] text-ink-faint">An independent editorial exercise, not an official government measure. Government data via data.gov.sg.</p>
          </div>
        </div>
      </div>
    </Sheet>
  );
}
