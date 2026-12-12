import { PILLARS, formatAreaValue, formatValue } from '../../shared/model.js';

const SGT = 8 * 60 * 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "4:05 PM SGT" */
export function clockLabel(iso) {
  if (!iso) return 'Reading in progress';
  const t = new Date(new Date(iso).getTime() + SGT);
  const mm = String(t.getUTCMinutes()).padStart(2, '0');
  const h = t.getUTCHours();
  return `${h % 12 || 12}:${mm} ${h >= 12 ? 'PM' : 'AM'} SGT`;
}

/** "Afternoon", "Evening peak", … */
export function periodLabel(iso) {
  const t = iso ? new Date(iso) : new Date();
  const h = new Date(t.getTime() + SGT).getUTCHours();
  if (h < 5) return 'The small hours';
  if (h < 7) return 'Early morning';
  if (h < 10) return 'Morning peak';
  if (h < 12) return 'Late morning';
  if (h < 15) return 'Midday';
  if (h < 18) return 'Afternoon';
  if (h < 21) return 'Evening peak';
  return 'Late evening';
}

/** "28 Nov" */
export function shortDate(s) {
  if (!s) return '';
  const t = new Date(s.length === 10 ? `${s}T00:00:00+08:00` : s);
  const d = new Date(t.getTime() + SGT);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

export const truncate = (s, n) => (!s || s.length <= n ? s : `${s.slice(0, n).trimEnd()}…`);

export const titleCase = (s) => String(s).toLowerCase().replace(/(^|\s|\/|-)([a-z])/g, (m, a, b) => `${a}${b.toUpperCase()}`);

/** Merge a computed index onto the published model, so every metric carries its definition. */
export function hydrate(index, { area = false } = {}) {
  if (!index) return null;
  return {
    ...index,
    pillars: PILLARS.map((p) => {
      const got = index.pillars?.find((x) => x.id === p.id) || {};
      const metrics = p.metrics.map((m) => {
        const r = got.metrics?.find((x) => x.id === m.id) || {};
        return {
          ...m,
          unit: area && m.areaUnit ? m.areaUnit : m.unit,
          format: (v) => (area ? formatAreaValue(m, v) : formatValue(m, v)),
          raw: r.raw ?? null,
          score: r.score ?? null,
        };
      });
      return { ...p, score: got.score ?? null, liveWeight: got.liveWeight ?? 0, metrics };
    }),
  };
}

/** Points a metric contributes to the headline number. */
export function metricPoints(metric, pillarWeight, pillarLiveWeight) {
  if (metric.score == null) return null;
  return (pillarLiveWeight ? metric.weight / pillarLiveWeight : 0) * (pillarWeight / 100) * metric.score;
}

export const TINT_BG = { air: 'bg-air', mobility: 'bg-mobility', housing: 'bg-housing', cuisine: 'bg-cuisine', everyday: 'bg-everyday' };
export const TINT_HEX = { air: '#577d8f', mobility: '#5f7357', housing: '#9a7153', cuisine: '#8b5960', everyday: '#72628d' };
export const BRAND_HEX = '#b0472f';
