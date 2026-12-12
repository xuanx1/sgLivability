// The Singapore Livability Index — scoring model (shared by server and client).
// Four pillars, each a weighted mean of metrics; each metric a raw reading placed on a published curve.

export const MODEL_VERSION = '1.3';

// Singapore total mid-year population (SingStat, June 2025), for the per-100k metrics.
export const POPULATION = 6_110_000;

export const PILLARS = [
  {
    id: 'air',
    index: '01',
    name: 'Air & Weather',
    short: 'Air',
    weight: 34,
    tint: 'air',
    justification:
      'The weather is the one condition every resident meets at the same moment. Air quality and heat decide whether the walk to the MRT is pleasant or punishing, whether windows stay open at night, and whether children play outside. It carries the largest weight because it is universal, it changes hour to hour, and it is measured well enough to trust.',
    metrics: [
      {
        id: 'psi', name: 'Pollutant Standards Index', unit: 'PSI', weight: 28, live: true,
        agency: 'National Environment Agency',
        dataset: 'Real-time PSI, 24-hour reading by region',
        endpoint: 'v2/real-time/api/psi',
        method: 'Highest regional 24-hour PSI reading of the five NEA regions.',
        normalisation: 'Placed on a comfort curve that treats the healthy band (0–50) as near-full marks, then falls steeply through the moderate band, because the health effect of particulate matter is not linear.',
        curve: [[20, 100], [30, 96], [50, 84], [75, 62], [100, 42], [150, 18], [200, 4], [300, 0]],
        fmt: 'int',
      },
      {
        id: 'pm25', name: 'Fine particulate matter (PM2.5)', unit: 'µg/m³', weight: 18, live: true,
        agency: 'National Environment Agency',
        dataset: 'Real-time PM2.5, hourly reading by region',
        endpoint: 'v2/real-time/api/pm25',
        method: 'Highest regional PM2.5 concentration.',
        normalisation: 'Scored against the WHO 24-hour guideline of 15 µg/m³ as a mid-band reference, so the index keeps rewarding air that is genuinely clean rather than merely legal.',
        curve: [[6, 100], [10, 94], [15, 82], [25, 62], [40, 36], [60, 14], [100, 0]],
        fmt: 'int',
      },
      {
        id: 'wbgt', name: 'Heat stress (WBGT)', unit: '°C', weight: 20, live: true,
        agency: 'National Environment Agency',
        dataset: 'Real-time wet-bulb globe temperature, 15-minute station network',
        endpoint: 'v2/real-time/api/weather?api=wbgt',
        method: 'Mean wet-bulb globe temperature of all reporting stations, giving an island-wide figure. WBGT folds air temperature, humidity, sun and wind into one heat-stress reading.',
        normalisation: 'Anchored on NEA\'s heat-stress advisory: Low below 31°C, Moderate from 31°C, High from 33°C. Up to 28°C scores near-full marks; the score falls through the Low band, crosses 55 at the Moderate line and 15 at the High line, because humid heat, not air temperature alone, is what makes being outdoors here hard.',
        curve: [[26, 100], [28, 94], [29.5, 82], [31, 55], [32, 34], [33, 15], [35, 0]],
        fmt: 'dec1',
      },
      {
        id: 'rain', name: 'Rainfall coverage', unit: '% of stations', weight: 16, live: true,
        agency: 'National Environment Agency',
        dataset: 'Real-time rainfall, island station network',
        endpoint: 'v2/real-time/api/rainfall',
        method: 'Share of reporting stations recording rain in the latest reading.',
        normalisation: 'Scored as coverage, not volume: a shower over half the island disrupts twice as many journeys as a downpour over one town, so breadth matters more than depth.',
        curve: [[0, 100], [10, 92], [25, 74], [40, 52], [60, 26], [80, 8], [100, 0]],
        fmt: 'pct0',
      },
      {
        id: 'forecast', name: 'Two-hour forecast', unit: 'outlook', weight: 18, live: true,
        agency: 'Meteorological Service Singapore',
        dataset: 'Real-time 2-hour weather forecast by area',
        endpoint: 'v2/real-time/api/two-hr-forecast',
        method: 'Most common forecast condition across all 47 forecast areas.',
        normalisation: 'Conditions are mapped onto a fixed scale. It is the only forward-looking metric in the index, and it is weighted so that a thundery afternoon visibly moves the score before the rain arrives.',
        categories: {
          Fair: 100, 'Fair (Day)': 100, 'Fair (Night)': 100, 'Fair & Warm': 96, 'Partly Cloudy': 93,
          'Partly Cloudy (Day)': 93, 'Partly Cloudy (Night)': 93, Cloudy: 86, 'Light Rain': 70,
          'Light Showers': 66, Showers: 60, 'Passing Showers': 62, 'Moderate Rain': 52, Hazy: 48,
          'Slightly Hazy': 64, 'Heavy Rain': 34, 'Heavy Showers': 34, Thunderstorm: 30,
          'Thundery Showers': 32, 'Heavy Thundery Showers': 20,
          'Heavy Thundery Showers with Gusty Winds': 16, Windy: 78, Mist: 74, Fog: 70,
        },
        fmt: 'text',
      },
    ],
  },
  {
    id: 'mobility',
    index: '02',
    name: 'Mobility',
    short: 'Mobility',
    weight: 26,
    tint: 'mobility',
    justification:
      'A compact city is only liveable if movement is easy. Mobility sits just below the weather in weight: it shapes every commute and errand, but a bad hour on the road costs less of a day than a bad week of air. Most journeys here are made without a car, so the network itself carries the largest share of the pillar: bus stops and rail stations first, then how much of each network is running at this hour, how much on-demand supply and parking the road is offering, and how much of a journey the traffic is taking.',
    metrics: [
      {
        id: 'bus', name: 'Bus stops in service', unit: 'per 100k residents', weight: 30, live: false, clock: 'bus',
        agency: 'Land Transport Authority',
        dataset: 'Bus stop register (GeoJSON), refreshed quarterly',
        endpoint: 'datasets/lta-bus-stop',
        method: "Bus stops in LTA's national register per 100,000 residents, cut back to the share of the bus network running at the minute of the reading, then divided by the mid-year population.",
        normalisation: "Scored as density, so a larger population is not flattered by a fixed number of stops. The curve is calibrated to the register's current spread, about 85 stops per 100,000 island-wide, and continues below it so that a network that has stopped running reads as stopped rather than merely thin.",
        curve: [[0, 3], [20, 16], [40, 25], [55, 48], [70, 70], [85, 88], [100, 97], [120, 100]],
        areaUnit: 'stops in area',
        areaCurve: [[0, 0], [10, 28], [20, 40], [50, 62], [75, 72], [100, 78], [150, 86], [200, 93], [280, 98], [320, 100]],
        fmt: 'int',
      },
      {
        id: 'rail', name: 'Rail stations in service', unit: 'per 100k residents', weight: 25, live: false, clock: 'rail',
        agency: 'Land Transport Authority',
        dataset: 'MRT and LRT station register (GeoJSON), refreshed twice yearly',
        endpoint: 'datasets/lta-mrt-station-exit',
        method: "Distinct stations in LTA's register, MRT and LRT together, cut back to the share of the rail network running at the minute of the reading, per 100,000 residents.",
        normalisation: 'Scored on density rather than the raw count: a network that grows only as fast as the population does not shorten a journey. Calibrated to about three stations per 100,000 today, and it keeps falling through the small hours, when no train is running at all.',
        curve: [[0, 2], [0.5, 10], [1, 18], [1.5, 25], [2, 50], [2.5, 70], [3.1, 85], [3.7, 95], [4.5, 100]],
        areaUnit: 'stations in area', areaFmt: 'int',
        areaCurve: [[0, 4], [1, 48], [2, 72], [3, 84], [4, 89], [6, 97], [8, 100]],
        fmt: 'dec1',
      },
      {
        id: 'taxi', name: 'Taxis available', unit: 'vehicles', weight: 18, live: true,
        agency: 'Land Transport Authority',
        dataset: 'Real-time taxi availability',
        endpoint: 'v1/transport/taxi-availability', areaFmt: 'int',
        method: 'Count of taxis transmitting an available status at the latest reading.',
        normalisation: 'Scored against the observed daily range rather than an absolute target, because fleet size drifts with the licensed fleet. It is a proxy for on-demand supply at this hour.',
        curve: [[300, 0], [800, 20], [1400, 42], [2000, 62], [2600, 78], [3200, 90], [4000, 100]],
        areaUnit: 'vehicles in area',
        areaCurve: [[0, 0], [10, 24], [30, 44], [60, 60], [100, 69.5], [130, 73.7], [180, 79.5], [250, 87], [350, 100]],
        fmt: 'thousands',
      },
      {
        id: 'carpark', name: 'Car park lots available', unit: '% of lots', weight: 12, live: true,
        agency: 'Land Transport Authority',
        dataset: 'Real-time car park availability',
        endpoint: 'v1/transport/carpark-availability',
        method: 'Lots available as a share of total lots across all reporting car parks.',
        normalisation: 'A load measure: the share of parking still free. Read alongside taxi supply it describes how much friction the road network is putting on a journey right now.',
        curve: [[0, 0], [8, 18], [15, 34], [25, 54], [35, 70], [45, 84], [60, 96], [75, 100]],
        fmt: 'pct1',
      },
      {
        id: 'congestion', name: 'Road congestion pressure', unit: '% of free flow lost', weight: 15, live: false, clock: 'congestion',
        agency: 'Land Transport Authority',
        dataset: 'Published peak-hour congestion profile, weekday and weekend',
        endpoint: 'editorial profile, no feed',
        method: "The share of a free-flow journey that traffic takes at the minute of the reading, read from Singapore's published weekday and weekend congestion profile. There is no keyless real-time congestion feed for the island, so this is the published shape of the day rather than a sensor reading, and the app says so wherever it appears.",
        normalisation: 'Scored inversely: free-flowing roads score full marks, and the two commutes, around 08:00 and 18:00, score lowest. Weekends carry a flatter, later peak. The full hour-by-hour profile is published, so any reader can hold it against their own journey.',
        curve: [[0, 100], [8, 94], [16, 82], [24, 66], [32, 50], [40, 32], [48, 16], [60, 4], [80, 0]],
        fmt: 'pct0',
      },
    ],
  },
  {
    id: 'housing',
    index: '03',
    name: 'Housing & Cost of Living',
    short: 'Housing',
    weight: 22,
    tint: 'housing',
    justification:
      'Housing is the largest line in every household budget and the slowest thing to change, which is why it is weighted below the daily conditions but above cuisine. This pillar leans on how a home actually feels to live in day to day, then adds price pressure where the series is available.',
    metrics: [
      {
        id: 'heat', name: 'Home heat exposure', unit: '°C', weight: 35, live: true,
        agency: 'National Environment Agency',
        dataset: 'Real-time air temperature, island station network',
        endpoint: 'v2/real-time/api/air-temperature',
        method: 'Island mean air temperature, read as the heat load a home carries without cooling.',
        normalisation: 'The same station data as the weather pillar, scored in the opposite direction: here cooler is simply better, because this is a measure of what a household must spend to stay comfortable.',
        curve: [[21, 100], [24, 100], [26, 92], [28, 74], [30, 50], [32, 26], [34, 8], [36, 0]],
        fmt: 'dec1',
      },
      {
        id: 'rainhouse', name: 'Rain exposure at home', unit: '% of stations', weight: 25, live: true,
        agency: 'National Environment Agency',
        dataset: 'Real-time rainfall, island station network',
        endpoint: 'v2/real-time/api/rainfall',
        method: 'Share of stations recording rain, as a proxy for how many estates are dealing with wet balconies and drying laundry indoors.',
        normalisation: 'Scored on the same coverage curve as the weather pillar. It is deliberately a small weight: rain is an annoyance at home, not a cost.',
        curve: [[0, 100], [10, 92], [25, 74], [40, 52], [60, 26], [80, 8], [100, 0]],
        fmt: 'pct0',
      },
      {
        id: 'rpi', name: 'HDB resale price momentum', unit: 'year on year', weight: 40, live: false,
        agency: 'Housing & Development Board',
        dataset: 'Resale flat prices, monthly transaction register',
        endpoint: 'datastore/resale-flat-prices',
        method: 'Median resale price of the flats registered in the latest month, against the same month a year earlier, computed from the transactions themselves rather than a quarterly index. By area, the HDB town of the same name is used where one exists.',
        normalisation: 'Scored so that flat or gently rising prices sit near full marks and sharp appreciation is penalised, since it is the pace of change, not the level, that prices a generation out.',
        curve: [[-4, 78], [0, 100], [2, 96], [4, 84], [6, 64], [8, 42], [12, 16], [16, 0]],
        fmt: 'signedPct',
      },
    ],
  },
  {
    id: 'cuisine',
    index: '04',
    name: 'Cuisine Access',
    short: 'Cuisine',
    weight: 18,
    tint: 'cuisine',
    justification:
      'Hawker food is the quiet infrastructure of Singaporean life: cheap, fast, and within reach of nearly every block. It carries the smallest weight because it changes slowly and rarely fails outright, but when access does thin out, the cost lands hardest on the people with the least. It thins out most sharply after the dinner hour, when most stalls pull their shutters down and the 24-hour centres carry the island alone.',
    metrics: [
      {
        id: 'hawker', name: 'Hawker centres serving', unit: 'per 100k residents', weight: 45, live: false, clock: 'hawker',
        agency: 'National Environment Agency',
        dataset: 'Register of government markets and hawker centres',
        endpoint: 'datasets/hawker-centres',
        method: "Number of government hawker centres per 100,000 residents, from NEA's national register divided by the mid-year population, then cut back to the share of centres still serving at the minute of the reading.",
        normalisation: "Scored against a density target rather than a count, so the measure stays fair as the population grows and new towns are built. The curve is calibrated to the register's real spread, which runs around two centres per 100,000 residents nationally, so a city with its shutters down reads as the thin access it is.",
        curve: [[0, 0], [0.5, 40], [1, 70], [1.5, 86], [2, 94], [2.5, 100]],
        areaUnit: 'centres serving in area',
        areaCurve: [[0, 30], [0.5, 46], [1, 57], [1.75, 70], [2.5, 79], [4, 90], [6, 97], [8, 100]],
        fmt: 'dec1',
      },
      {
        id: 'variety', name: 'Licensed food establishments', unit: 'outlets', weight: 30, live: false,
        agency: 'Singapore Food Agency',
        dataset: 'Licensed food establishments',
        endpoint: 'datastore/licensed-food-establishments',
        method: 'Count of licensed food outlets nationally, as a measure of choice beyond the hawker tray.',
        normalisation: 'Scored on a log scale, because the difference between 30,000 and 35,000 outlets matters less than the difference between 5,000 and 10,000.',
        curve: [[5000, 20], [10000, 46], [20000, 72], [35000, 90], [50000, 100]],
        fmt: 'thousands',
      },
      {
        id: 'proximity', name: 'Walk to the nearest hawker centre', unit: 'minutes', weight: 25, live: false,
        agency: 'National Environment Agency',
        dataset: 'Hawker centres (GeoJSON), with location',
        endpoint: 'datasets/hawker-centres',
        method: 'Median walking time from each bus stop — a proxy for where people live and arrive — to the nearest hawker centre, computed from the published coordinates with a 1.3× street-network detour at 80 metres a minute.',
        normalisation: 'Scored so that ten minutes or less is full marks, matching the widely used planning norm for a neighbourhood amenity.',
        curve: [[4, 100], [8, 96], [12, 78], [16, 52], [20, 26], [25, 0]],
        fmt: 'minutes',
      },
    ],
  },
];

export const ALL_METRICS = PILLARS.flatMap((p) =>
  p.metrics.map((m) => ({ ...m, pillarId: p.id, pillarName: p.name, pillarWeight: p.weight })),
);

// Structural metrics: describe the fabric of the city and are not adjusted for the hour.
export const STRUCTURAL = ['rpi', 'variety', 'proximity'];
export const isTimeSensitive = (id) => !STRUCTURAL.includes(id);

// Service clocks: share of each network running at a given minute of the Singapore day.
export const SERVICE_CLOCKS = {
  bus: {
    label: 'Bus',
    note: 'Regular services run from about half past five in the morning until just past midnight. Between one and half past five only the night services are on the road, roughly one route in seven.',
    curve: [[0, 0.55], [60, 0.3], [90, 0.14], [330, 0.14], [390, 0.7], [430, 1], [1370, 1], [1410, 0.8], [1440, 0.55]],
  },
  rail: {
    label: 'Rail',
    note: 'Trains run from about half past five until the last service around half past midnight. Nothing runs on the tracks between one and five, and the first and last hours of the day carry only part of the network.',
    curve: [[0, 0.4], [30, 0.15], [60, 0.04], [330, 0.04], [360, 0.55], [400, 1], [1350, 1], [1380, 0.7], [1410, 0.4], [1440, 0.4]],
  },
  hawker: {
    label: 'Hawker',
    note: 'Stalls open early and serve through lunch, thin out after the dinner hour, and by eleven at night only the 24-hour centres and late coffeeshops are still serving.',
    curve: [[0, 0.12], [300, 0.12], [330, 0.35], [390, 0.7], [480, 1], [840, 1], [960, 0.9], [1140, 0.8], [1260, 0.5], [1350, 0.25], [1440, 0.12]],
  },
};

// Published congestion profile: % of free-flow journey time lost, by minute of day.
export const CONGESTION_PROFILE = {
  weekday: [[0, 3], [300, 3], [360, 12], [420, 30], [480, 44], [540, 36], [600, 24], [720, 21], [840, 20], [960, 28], [1050, 40], [1080, 46], [1140, 38], [1230, 22], [1320, 10], [1440, 3]],
  weekend: [[0, 5], [360, 4], [480, 9], [600, 17], [720, 22], [840, 21], [960, 20.5], [1080, 25], [1200, 19], [1320, 10], [1440, 5]],
};

export const BANDS = [
  { label: 'Poor', from: 0, to: 50 },
  { label: 'Strained', from: 50, to: 60 },
  { label: 'Fair', from: 60, to: 70 },
  { label: 'Good', from: 70, to: 80 },
  { label: 'Excellent', from: 80, to: 100 },
];

export function interpolate(curve, x) {
  if (x == null || Number.isNaN(x)) return null;
  const c = [...curve].sort((a, b) => a[0] - b[0]);
  if (x <= c[0][0]) return c[0][1];
  if (x >= c[c.length - 1][0]) return c[c.length - 1][1];
  for (let i = 0; i < c.length - 1; i += 1) {
    const [x0, y0] = c[i];
    const [x1, y1] = c[i + 1];
    if (x >= x0 && x <= x1) return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
  }
  return null;
}

export function bandLabel(score) {
  if (score == null) return 'Awaiting data';
  if (score >= 80) return 'Excellent';
  if (score >= 70) return 'Good';
  if (score >= 60) return 'Fair';
  if (score >= 50) return 'Strained';
  return 'Poor';
}

const SGT_OFFSET = 8 * 60 * 60 * 1000;

/** Minute of the Singapore day (0–1439). */
export function sgtMinute(d = new Date()) {
  return (d.getUTCHours() * 60 + d.getUTCMinutes() + 480) % 1440;
}

/** Singapore calendar date, YYYY-MM-DD. */
export function sgtDate(d = new Date()) {
  return new Date(d.getTime() + SGT_OFFSET).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday, in Singapore. */
export function sgtWeekday(d = new Date()) {
  return new Date(d.getTime() + SGT_OFFSET).getUTCDay();
}

export function formatValue(metric, v) {
  if (v == null) return '—';
  switch (metric.fmt) {
    case 'int': return String(Math.round(v));
    case 'dec1': return v.toFixed(1);
    case 'pct0': return `${Math.round(v)}%`;
    case 'pct1': return `${v.toFixed(1)}%`;
    case 'signedPct': return `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;
    case 'thousands': return Math.round(v).toLocaleString('en-US');
    case 'minutes': return `${Math.round(v)} min`;
    default: return String(v);
  }
}

/** Format a reading for an area, where some metrics are plain counts rather than densities. */
export function formatAreaValue(metric, v) {
  if (v == null) return '—';
  if (metric.areaFmt === 'int') return String(Math.round(v));
  return formatValue(metric, v);
}
