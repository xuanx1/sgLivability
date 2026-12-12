import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { hydrate } from './lib/format.js';
import Header from './components/Header.jsx';
import CityPanel from './components/CityPanel.jsx';
import PillarCard from './components/PillarCard.jsx';
import AreaMap from './components/AreaMap.jsx';
import AreaPanel from './components/AreaPanel.jsx';
import PillarDialog from './components/PillarDialog.jsx';
import MethodologyDialog from './components/MethodologyDialog.jsx';
import { Sparkline } from './components/ui.jsx';

// The chart library is only needed once the record is opened.
const RecordDialog = lazy(() => import('./components/RecordDialog.jsx'));

// Static mode (GitHub Pages): the city and area readings are computed in the browser from the live
// feeds; the scheduled recorder publishes the record and the fallback readings next to the page.
const STATIC = import.meta.env.VITE_STATIC === '1';
const URLS = STATIC
  ? {
    live: 'data/live.json', history: 'data/history.json', areas: 'data/areas.json',
    base: 'data/base.json', baseAreas: 'data/base-areas.json',
  }
  : { live: '/api/live', history: '/api/history', areas: '/api/areas' };
const REFRESH_MS = (STATIC ? 5 : 2) * 60 * 1000;
const BROWSER_TIMEOUT_MS = 20000; // above the worst case of the feed reads (3 groups × 6 s)
const withTimeout = (p) => Promise.race([
  p, new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), BROWSER_TIMEOUT_MS)),
]);
let baseAreasP = null; // the area boundaries change only when the recorder rebuilds them: read once

// After falling back to the recorder's reading, try the browser again in a minute, not five.
const RETRY_MS = 60 * 1000;
const retryTimers = {};
function retrySoon(key, ref) {
  if (retryTimers[key]) return;
  retryTimers[key] = setTimeout(() => {
    retryTimers[key] = null;
    ref.current?.(true);
  }, RETRY_MS);
}

async function getJSON(url) {
  const res = await fetch(url, STATIC ? { cache: 'no-cache' } : undefined);
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `HTTP ${res.status}`);
  return res.json();
}

export default function App() {
  const [live, setLive] = useState(null);
  const [history, setHistory] = useState([]);
  const [liveError, setLiveError] = useState(null);
  // Linkable state: ?view=areas, #record, #methodology
  const [mode, setMode] = useState(() => (new URLSearchParams(window.location.search).get('view') === 'areas' ? 'areas' : 'city'));
  const [sheet, setSheet] = useState(() => (['record', 'methodology'].includes(window.location.hash.slice(1)) ? window.location.hash.slice(1) : null)); // 'record' | 'methodology' | { pillar, area? }
  const [areaData, setAreaData] = useState(null);
  const [areasLoading, setAreasLoading] = useState(false);
  const [areasError, setAreasError] = useState(null);
  const [pinned, setPinned] = useState(null);
  const [hovered, setHovered] = useState(null);
  const areasAt = useRef(0);
  const loadLiveRef = useRef(null);
  const loadAreasRef = useRef(null);

  const loadLive = useCallback(async () => {
    try {
      if (!STATIC) {
        const [l, h] = await Promise.all([getJSON(URLS.live), getJSON(URLS.history)]);
        setLive(l);
        setHistory(h.snapshots ?? []);
        setLiveError(null);
        return;
      }
      // Static site: compute the reading now, in the browser. The recorder's last reading
      // (live.json) is only the fallback, for when the feeds cannot be reached from here.
      const [snapshots, recorded] = await Promise.all([
        getJSON(URLS.history).then((h) => h.snapshots ?? []),
        getJSON(URLS.live).catch(() => null),
      ]);
      // Show the last recorded reading at once; the fresh one replaces it when it is ready.
      if (recorded) {
        setLive((cur) => cur ?? recorded);
        setHistory(snapshots);
      }
      let l = null;
      try {
        const [{ computeLiveInBrowser, lacksRecordedFeeds }, base] = await Promise.all([import('./lib/browserLive.js'), getJSON(URLS.base)]);
        l = await withTimeout(computeLiveInBrowser(base, snapshots));
        if (recorded && lacksRecordedFeeds(l.missing, recorded)) {
          console.warn('[live] some feeds could not be read from this browser (', l.missing.join(', '), '); showing the last complete reading');
          l = null;
        }
      } catch (err) {
        console.warn('[live] reading in the browser failed, showing the last recorded reading:', err.message);
      }
      if (!l && !recorded) throw new Error('no reading');
      setLive(l ?? recorded);
      setHistory(snapshots);
      setLiveError(null);
      if (!l) retrySoon('live', loadLiveRef);
    } catch {
      setLiveError('The live feeds could not be read just now. Trying again shortly.');
    }
  }, []);

  const loadAreas = useCallback(async (force = false) => {
    if (!force && (areasLoading || (areaData && Date.now() - areasAt.current < REFRESH_MS))) return;
    if (!areaData) setAreasLoading(true);
    setAreasError(null);
    try {
      let next = null;
      if (STATIC) {
        // Compute all 55 areas now, in the browser; the recorder's areas.json is only the fallback.
        try {
          baseAreasP ??= getJSON(URLS.baseAreas).catch((err) => { baseAreasP = null; throw err; });
          const [{ computeAreasInBrowser }, base, baseAreas] = await Promise.all([
            import('./lib/browserLive.js'), getJSON(URLS.base), baseAreasP,
          ]);
          next = await withTimeout(computeAreasInBrowser(base, baseAreas));
          const { lacksRecordedFeeds } = await import('./lib/browserLive.js');
          const recorded = await getJSON(URLS.live).catch(() => null);
          if (recorded && lacksRecordedFeeds(next.missing, recorded)) {
            console.warn('[areas] some feeds could not be read from this browser (', next.missing.join(', '), '); showing the last complete map');
            next = null;
          }
        } catch (err) {
          console.warn('[areas] reading in the browser failed, showing the last recorded map:', err.message);
        }
      }
      setAreaData(next ?? (await getJSON(URLS.areas)));
      areasAt.current = Date.now();
      if (STATIC && !next) retrySoon('areas', loadAreasRef);
    } catch {
      if (!areaData) setAreasError('The planning-area map could not be built just now. Try again in a moment.');
    } finally {
      setAreasLoading(false);
    }
  }, [areaData, areasLoading]);
  loadLiveRef.current = loadLive;
  loadAreasRef.current = loadAreas;

  useEffect(() => {
    loadLive();
    const t = setInterval(() => {
      loadLive();
      if (mode === 'areas') loadAreas(true);
    }, REFRESH_MS);
    return () => clearInterval(t);
  }, [loadLive, loadAreas, mode]);

  useEffect(() => {
    if (mode === 'areas') loadAreas();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (mode === 'areas') url.searchParams.set('view', 'areas');
    else url.searchParams.delete('view');
    url.hash = typeof sheet === 'string' ? sheet : '';
    window.history.replaceState(null, '', url);
  }, [mode, sheet]);

  const changeMode = (m) => {
    setSheet(null);
    setMode(m);
    if (m === 'areas') loadAreas();
  };

  const city = useMemo(() => hydrate(live), [live]);
  const focusName = hovered ?? pinned;
  const focusArea = focusName ? areaData?.areas.find((a) => a.name === focusName) ?? null : null;

  // Which pillar set the pillar dialog should show: the clicked area's, or the city's.
  const sheetArea = mode === 'areas' && sheet?.area ? areaData?.areas.find((a) => a.name === sheet.area) ?? null : null;
  const sheetPillars = sheetArea ? hydrate(sheetArea.index, { area: true }).pillars : city?.pillars;
  const sheetPillar = sheet?.pillar ? sheetPillars?.find((p) => p.id === sheet.pillar) : null;
  const close = () => setSheet(null);

  if (!city) {
    return (
      <div className="flex min-h-screen flex-col bg-paper">
        <Header mode={mode} onModeChange={changeMode} onOpenRecord={() => {}} onOpenMethodology={() => {}} />
        <main className="mx-auto flex w-full max-w-[1400px] flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-brand" />
          <p className="eyebrow">{liveError ? 'Feeds unavailable' : 'Taking a reading'}</p>
          <p className="max-w-[44ch] text-[12px] leading-relaxed text-ink-soft">
            {liveError ?? 'Reading air, transport, housing and hawker data from the government feeds…'}
          </p>
        </main>
      </div>
    );
  }

  return (
    <div data-mode={mode} className="flex min-h-screen flex-col bg-paper lg:h-[100dvh] lg:overflow-hidden">
      <Header mode={mode} onModeChange={changeMode} onOpenRecord={() => setSheet('record')} onOpenMethodology={() => setSheet('methodology')} />
      <main className="mx-auto flex w-full max-w-[1400px] flex-1 flex-col gap-4 px-4 py-4 lg:min-h-0 lg:gap-4 lg:px-10 lg:py-5">
        <div className="grid min-w-0 grid-cols-1 gap-3 lg:min-h-0 lg:flex-1 lg:grid-cols-12 lg:gap-4">
          <section className="min-w-0 overflow-hidden border border-rule p-4 lg:col-span-4 lg:min-h-0 lg:p-6">
            {mode === 'areas' ? (
              <AreaPanel
                areaData={areaData}
                loading={areasLoading}
                error={areasError}
                focus={focusArea}
                onSelect={setPinned}
                onOpenPillar={(id) => setSheet({ pillar: id, area: focusName })}
              />
            ) : (
              <CityPanel index={city} onOpenPillar={(id) => setSheet({ pillar: id })} />
            )}
          </section>
          {mode === 'areas' ? (
            <div className="min-w-0 lg:col-span-8 lg:min-h-0">
              <AreaMap
                areaData={areaData}
                loading={areasLoading}
                error={areasError}
                selected={pinned}
                hovered={hovered}
                onHover={setHovered}
                onSelect={(n) => setPinned((p) => (p === n ? null : n))}
              />
            </div>
          ) : (
            <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:col-span-8 lg:min-h-0 lg:grid-cols-6 lg:grid-rows-[repeat(2,minmax(0,1fr))]">
              {city.pillars.map((p, i, all) => (
                // Two rows: the first half of the pillars wide above, the rest below.
                <PillarCard key={p.id} pillar={p} onOpen={(id) => setSheet({ pillar: id })}
                  className={[
                    all.length % 2 && i === all.length - 1 ? 'sm:col-span-2' : '',
                    all.length <= 4 || i < Math.floor(all.length / 2) ? 'lg:col-span-3' : 'lg:col-span-2',
                  ].join(' ')} />
              ))}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-3 border-t border-rule pt-3 lg:gap-5">
          <span className="eyebrow shrink-0">Daily record</span>
          <span className="hidden sm:block">
            <Sparkline values={history.map((s) => s.overall)} width={160} height={24} />
          </span>
          <span className="hidden text-[9.5px] uppercase tracking-[0.14em] text-ink-faint md:inline">
            {history.length} {history.length === 1 ? 'day' : 'days'} held
          </span>
          <button
            type="button"
            onClick={() => setSheet('record')}
            className="ml-auto flex items-center gap-2 text-[9.5px] uppercase tracking-[0.16em] text-ink-faint transition-colors hover:text-ink"
          >
            Open the record <span aria-hidden="true">→</span>
          </button>
        </div>
      </main>
      {sheetPillar && <PillarDialog pillar={sheetPillar} area={sheetArea?.name} onClose={close} />}
      {sheet === 'record' && (
        <Suspense fallback={null}>
          <RecordDialog snapshots={history} onClose={close} />
        </Suspense>
      )}
      {sheet === 'methodology' && <MethodologyDialog index={city} onClose={close} />}
    </div>
  );
}
