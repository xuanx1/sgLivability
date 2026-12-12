// The Singapore Livability Index — scoring model (shared by server and client).
// Four pillars, each a weighted mean of metrics; each metric a raw reading placed on a published curve.

export const MODEL_VERSION = '1.4';

// A planning area is scored when at least this share of the index can be measured there: every
// area with people in it is read, but one where most metrics cannot be (no homes, no food places
// with hours) is shown without a score rather than ranked on what little is left.
export const MIN_COVERAGE = 50;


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
      'A compact city is only liveable if movement is easy. Mobility sits just below the weather in weight: it shapes every commute and errand, but a bad hour on the road costs less of a day than a bad week of air. Most journeys here are made without a car, so walking access from home to the network carries most of the pillar: how many residents live within a short walk of a bus stop and of a train station, and how much of that walk is sheltered from rain and sun. The rest is measured live: how freely the roads are moving, how many taxis are free for the people present at that hour, and how much parking is left.',
    metrics: [
      {
        id: 'bus', name: 'Homes near a bus stop', unit: '% of residents within 5 min', weight: 15, live: false,
        agency: 'Land Transport Authority · URA · Department of Statistics',
        dataset: 'LTA bus stop register; URA Master Plan 2025 land use; HDB building footprints; General Household Survey 2025 residents by subzone and dwelling',
        endpoint: 'datasets/lta-bus-stop · master-plan-2025-land-use-layer · hdb-existing-building',
        method: "The share of residents whose home is within a five-minute walk (400 metres by the street) of a bus stop. Residents are placed on their homes: General Household Survey 2025 residents by subzone and dwelling type, on the HDB blocks, private non-landed land and landed lots of the URA Master Plan 2025 land-use layer, shared by permitted floor area. Walks are straight-line distance × 1.3 for the street network, at 80 metres a minute.",
        normalisation: 'Scored against the spread across Singapore, weighted by residents: the 10th percentile (95.8%) scores 35, the 25th (96.7%) 55, the median (98.9%) 70, the 75th (99.8%) 85 and the 90th (99.96%) 95; 90% scores 25 and half of residents 5.',
        curve: [[0, 0], [50, 5], [70, 15], [90.5, 25], [95.8, 35], [96.7, 55], [98.9, 70], [99.8, 85], [99.96, 95], [100, 100]],
        fmt: 'pct1',
      },
      {
        id: 'rail', name: 'Homes near a train station', unit: '% of residents within 10 min', weight: 20, live: false,
        agency: 'Land Transport Authority · URA · Department of Statistics',
        dataset: 'LTA MRT and LRT station exits; URA Master Plan 2025 land use; HDB building footprints; General Household Survey 2025 residents by subzone and dwelling',
        endpoint: 'datasets/lta-mrt-station-exit · master-plan-2025-land-use-layer · hdb-existing-building',
        method: "The share of residents whose home is within a ten-minute walk (800 metres by the street) of an MRT or LRT station exit. Residents are placed on their homes: General Household Survey 2025 residents by subzone and dwelling type, on the HDB blocks, private non-landed land and landed lots of the URA Master Plan 2025 land-use layer, shared by permitted floor area. Walks are straight-line distance × 1.3 for the street network, at 80 metres a minute.",
        normalisation: "Anchored on the Land Transport Master Plan 2040 goal of eight in ten households within a ten-minute walk of a train station, which scores 85; six in ten scores 65, four in ten 45, none zero, and every home within the walk full marks.",
        curve: [[0, 0], [20, 22], [40, 45], [60, 65], [80, 85], [100, 100]],
        fmt: 'pct0',
      },
      {
        id: 'shelter', name: 'Sheltered walk to transport', unit: '% of the walk under cover', weight: 15, live: false,
        agency: 'OpenStreetMap · Land Transport Authority · URA · HDB · Department of Statistics',
        dataset: 'OpenStreetMap covered walkways, linkways, arcades, covered steps, underpasses and indoor corridors; LTA bus stops and MRT/LRT station exits; HDB building footprints; residents placed on their homes (General Household Survey 2025, URA Master Plan 2025 land use)',
        endpoint: 'overpass-api.de · datasets/lta-bus-stop · lta-mrt-station-exit · hdb-existing-building',
        method: "How much of the walk from home to the nearest bus stop or station exit is under a roof, which keeps off both rain and sun: universal design for older residents, people with prams or wheelchairs, and everyone in a downpour or the afternoon heat. The straight line from each home to its nearest stop is sampled every 10 metres; a sample is under cover if it lies within 15 metres of a covered way mapped in OpenStreetMap or inside an HDB block's footprint (its void deck). Averaged over residents. OpenStreetMap is mapped by volunteers and not every linkway is in it, so the measure is a floor: real cover is at least this. Lifts are not scored: HDB's Lift Upgrading Programme and LTA's barrier-free stations leave no open register of homes or stations without step-free access.",
        normalisation: 'Scored against the spread across Singapore, weighted by residents: the 10th percentile (25%) scores 35, the 25th (30%) 55, the median (37%) 70, the 75th (47%) 85 and the 90th (49%) 95; no cover scores zero and a walk under cover all the way full marks.',
        curve: [[0, 0], [25.2, 35], [30.3, 55], [37.1, 70], [47, 85], [49.2, 95], [100, 100]],
        fmt: 'pct0',
      },
      {
        id: 'taxi', name: 'Taxis available', unit: 'per 100k people present', weight: 20, live: true,
        agency: 'Land Transport Authority · Department of Statistics',
        dataset: 'Real-time taxi availability; General Household Survey 2025 residents, and employed residents by area of residence and of workplace',
        endpoint: 'v1/transport/taxi-availability',
        method: "Taxis transmitting an available status at the latest reading, per 100,000 people present at that hour. By planning area, the available taxis inside the boundary per 100,000 people present there. People present: at night and at weekends, the residents (General Household Survey 2025); in weekday working hours (9 am to 6 pm), the residents less those who travel to work plus the residents who work in the area (GHS 2025 tables of employed residents by area of residence and of workplace). Hotel guests are added: every licensed hotel's rooms (Hotels Licensing Board register) times the latest published monthly occupancy rate, one guest per occupied room, in the hotel's area outside working hours and island-wide in them. Other non-residents (work-pass holders and visitors staying elsewhere) are not in any published count by area and are not counted.",
        normalisation: 'Scored against the spread across Singapore on a weekday afternoon, weighted by people present: the 10th percentile (33 per 100,000) scores 35, the 25th (69) 55, the median (83) 70, the 75th (95) 85 and the 90th (123) 95.',
        curve: [[0, 0], [33, 35], [69, 55], [83, 70], [95, 85], [123, 95], [200, 100]],
        fmt: 'int',
      },
      {
        id: 'traffic', name: 'Road traffic', unit: 'flow score', weight: 20, live: true,
        agency: 'Google Maps traffic layer',
        dataset: 'Google Maps live traffic layer (map tiles, read without a key)',
        endpoint: 'mt.google.com/vt · lyrs=traffic',
        method: "Read from the colours Google Maps draws on the roads. The island's traffic layer is fetched as map tiles (zoom 13, expressways and main roads) with every other map feature switched off, and each road pixel is matched to Google's four traffic colours: green (no delays), orange, red and dark red (the slowest). The four are scored on equal steps (100, 67, 33 and 0) and averaged over the road Google draws, so the reading is a length-weighted score of how freely the roads are moving. By planning area, the road inside its boundary; an area with less than about a kilometre of drawn road is not read. Google keeps no past traffic: the record holds what was read at each recorded reading, and a day rebuilt afterwards has no traffic reading.",
        normalisation: "The flow score is used as it is: every road clear scores 100, every road at Google's slowest colour scores zero.",
        curve: [[0, 0], [100, 100]],
        fmt: 'int',
      },
      {
        id: 'carpark', name: 'Car park lots available', unit: '% of lots', weight: 10, live: true,
        agency: 'Housing & Development Board',
        dataset: 'Real-time availability of HDB car parks (about 2,000 public car parks in HDB estates); HDB car park information (positions)',
        endpoint: 'v1/transport/carpark-availability',
        method: "Lots available as a share of total lots across all reporting HDB car parks, read live. By planning area, the area's own HDB car parks, placed from HDB's car park register (positions in SVY21, converted to latitude and longitude); an area with no HDB car park has no reading. A full car park means the area is busy with drivers. Private, mall, condominium and URA car parks are not in this feed: the ones that publish availability need a key.",
        normalisation: 'A load measure: the share of parking still free.',
        curve: [[0, 0], [8, 18], [15, 34], [25, 54], [35, 70], [45, 84], [60, 96], [75, 100]],
        fmt: 'pct1',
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
      'Housing is the largest line in every household budget and the slowest thing to change, which is why it is weighted below the daily conditions but above cuisine. The pillar measures what a home costs to rent against what households earn, how fast home prices are moving, and how fast everyday prices are rising. Each housing measure covers HDB flats and condominiums, and price momentum landed homes too, weighted by how many residents live in each. Private sale prices are not published without a key, so the cost of a home is measured by its rent.',
    metrics: [
      {
        id: 'rti', name: 'Rent to income', unit: '% of household income', weight: 40, live: false,
        agency: 'HDB · URA · Department of Statistics',
        dataset: 'HDB median rent by town and flat type, quarterly; HDB resale floor areas; URA rentals of non-landed residential buildings by project, quarterly; OpenStreetMap residential names; residents by dwelling type (General Household Survey 2025); median monthly household market income',
        endpoint: 'datastore/median-rent-by-town-and-flat-type · datastore/resale-flat-prices · datastore/rentals-of-non-landed-residential-buildings',
        method: "The monthly rent of a home, at the rent per square metre of the homes residents live in, as a share of the median household income. Rent per square metre: for HDB flats, the median rent of each flat size in the town over the median floor area of that size resold there in the last three complete months; for condominiums and apartments, the median of URA's project medians, weighted by rental contracts, in the latest quarter published. Projects are placed in planning areas by matching their names to OpenStreetMap; an area with fewer than 20 placed contracts takes the island-wide figure. Each kind of home is weighted by the residents living in it, and every home is priced at the size of the most common home, the HDB 4-room flat (its median floor area in resales), so that rents compare. Landed homes have no published rents and are left unpriced; the measure is scored only where priced homes house at least half of residents (the same bar as an area's coverage), and the share priced is recorded with it.",
        normalisation: 'Anchored on the 30% rent-burden line, which scores 60: 20% of income or less scores 90 and above, 40% scores 34 and half of income or more scores near zero.',
        curve: [[15, 100], [20, 90], [25, 76], [30, 60], [35, 46], [40, 34], [50, 12], [55, 0]],
        fmt: 'pct0',
      },
      {
        id: 'rpi', name: 'Home price momentum', unit: 'year on year', weight: 30, live: false,
        agency: 'Housing & Development Board · URA',
        dataset: 'HDB resale flat prices, monthly; URA private residential property price index (landed, non-landed), quarterly; residents by dwelling type (General Household Survey 2025)',
        endpoint: 'datastore/resale-flat-prices · datastore/private-residential-property-price-index',
        method: 'How fast the price of the homes residents live in is moving. HDB flats: the median resale price by size over the last three complete months, against the same months a year earlier (by area, its HDB town where there are 30 sales either side). Private homes: the URA price index for landed and for non-landed homes against a year earlier, for the latest quarter published. Weighted by the residents living in each kind of home.',
        normalisation: 'Scored so that flat or gently rising prices sit near full marks and sharp appreciation is penalised, since it is the pace of change, not the level, that prices a generation out.',
        curve: [[-4, 78], [0, 100], [2, 96], [4, 84], [6, 64], [8, 42], [12, 16], [16, 0]],
        fmt: 'signedPct',
      },
      {
        id: 'cpi', name: 'Consumer price inflation', unit: 'year on year', weight: 30, live: false,
        agency: 'Department of Statistics',
        dataset: 'Consumer Price Index, all items, change on a year earlier, monthly',
        endpoint: 'datastore/consumer-price-index',
        method: 'All-items CPI against the same month a year earlier, for the latest month published (CPI for a month is released around the 23rd to 25th of the next, and is taken as known from the 26th). The same figure city-wide and in every area.',
        normalisation: 'Anchored on price stability: 1–2% a year scores full marks, 3% scores 80, 4% scores 60, 6% scores 28; falling prices score slightly below full marks.',
        curve: [[-1, 80], [0, 95], [1, 100], [2, 100], [3, 80], [4, 60], [5, 42], [6, 28], [8, 8], [10, 0]],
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
      'Hawker food is the quiet infrastructure of Singaporean life: cheap, fast, and within reach of nearly every block. It carries the smallest weight because it changes slowly and rarely fails outright, but when access does thin out, the cost lands hardest on the people with the least. The pillar counts the hawker centres and licensed food outlets, how far the walk is, and how much of the food on the map is actually open at this hour.',
    metrics: [
      {
        id: 'hawker', name: 'Hawker centres', unit: 'per 100k people present', weight: 30, live: false,
        agency: 'National Environment Agency · Department of Statistics',
        dataset: 'Register of government markets and hawker centres; General Household Survey 2025 residents, and employed residents by area of residence and of workplace',
        endpoint: 'datasets/hawker-centres',
        method: "Government hawker centres in NEA's register per 100,000 people present at that hour, so the business district at lunch is set against its daytime crowd. By planning area, the centres inside the boundary. People present: at night and at weekends, the residents (General Household Survey 2025); in weekday working hours (9 am to 6 pm), the residents less those who travel to work plus the residents who work in the area (GHS 2025 tables of employed residents by area of residence and of workplace). Hotel guests are added: every licensed hotel's rooms (Hotels Licensing Board register) times the latest published monthly occupancy rate, one guest per occupied room, in the hotel's area outside working hours and island-wide in them. Other non-residents (work-pass holders and visitors staying elsewhere) are not in any published count by area and are not counted.",
        normalisation: 'Scored against the daytime spread across Singapore, weighted by people present: none scores 20, the 10th percentile (0.9 per 100,000) 35, the 25th (0.93) 55, the median (2.2) 70, the 75th (5.1) 85 and the 90th (7.2) 95.',
        curve: [[0, 20], [0.89, 35], [0.93, 55], [2.16, 70], [5.05, 85], [7.2, 95], [15, 100]],
        fmt: 'dec1',
      },
      {
        id: 'licensed', name: 'Licensed food establishments', unit: 'per 100k residents', weight: 20, live: false, cityOnly: true,
        agency: 'Department of Statistics · NEA · SFA',
        dataset: 'Licensed food establishments (end of period), annual: food shops, food stalls, hawker stalls, supermarkets and non-retail',
        endpoint: 'datastore/licensed-food-establishments',
        method: 'All licensed food establishments at the end of the latest published year, per 100,000 residents. City-wide only: the series is not published by area.',
        normalisation: "Scored against Singapore's own decade: 2015's 1,184 per 100,000 scores 70, 1,300 scores 82 and 1,500 full marks; 1,000 scores 50.",
        curve: [[800, 20], [1000, 50], [1184, 70], [1300, 82], [1500, 100]],
        fmt: 'int',
      },
      {
        id: 'open', name: 'Food places open now', unit: '% open', weight: 30, live: true,
        agency: 'OpenStreetMap contributors',
        dataset: 'Restaurants, cafes, fast food and food courts with published opening hours',
        endpoint: 'overpass-api.de (amenity=restaurant|cafe|fast_food|food_court, opening_hours)',
        method: 'Of the food places on OpenStreetMap whose opening hours are published, the share open at this minute of this weekday. By planning area, the places inside the boundary, where at least 15 have hours. Public-holiday hours are not applied. A sample, not a census: about 1,950 places carry published hours, against some 53,000 licensed food establishments, so it reads the rhythm of the island\'s opening hours rather than counting every stall. Re-scored past days use the hours as published now.',
        normalisation: 'Most of the island open, as at lunch, scores near full marks; a quarter open scores 45; only the 24-hour places open scores low.',
        curve: [[0, 0], [10, 20], [25, 45], [40, 65], [55, 82], [70, 94], [80, 100]],
        fmt: 'pct0',
      },
      {
        id: 'proximity', name: 'Walk from home to a hawker centre', unit: 'minutes', weight: 20, live: false,
        agency: 'National Environment Agency · URA · Department of Statistics',
        dataset: 'Hawker centres (GeoJSON); URA Master Plan 2025 land use; HDB building footprints; General Household Survey 2025 residents by subzone and dwelling',
        endpoint: 'datasets/hawker-centres · master-plan-2025-land-use-layer · hdb-existing-building',
        method: "The median walk from residents' homes to the nearest government hawker centre. Residents are placed on their homes: General Household Survey 2025 residents by subzone and dwelling type, on the HDB blocks, private non-landed land and landed lots of the URA Master Plan 2025 land-use layer, shared by permitted floor area. Walks are straight-line distance × 1.3 for the street network, at 80 metres a minute.",
        normalisation: 'Scored so that ten minutes or less is near full marks, matching the widely used planning norm for a neighbourhood amenity.',
        curve: [[4, 100], [8, 96], [12, 78], [16, 52], [20, 26], [25, 0]],
        fmt: 'minutes',
      },
    ],
  },
];

export const ALL_METRICS = PILLARS.flatMap((p) =>
  p.metrics.map((m) => ({ ...m, pillarId: p.id, pillarName: p.name, pillarWeight: p.weight })),
);

// Structural metrics: describe the fabric of the city and do not change with the hour.
export const STRUCTURAL = ['bus', 'rail', 'shelter', 'rti', 'rpi', 'cpi', 'hawker', 'licensed', 'proximity'];
export const isTimeSensitive = (id) => !STRUCTURAL.includes(id);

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

// Planning areas whose namesake MRT station, and the housing estate around it, lie in another
// planning area (LTA station exits placed in URA Master Plan 2019 boundaries). Shown on areas that
// are not scored, so that "Boon Lay" with 30 residents is not mistaken for the Boon Lay estate.
export const NAMESAKE_ELSEWHERE = {
  'BOON LAY': 'JURONG WEST',
  PIONEER: 'JURONG WEST',
  'PAYA LEBAR': 'GEYLANG',
  'MARINA SOUTH': 'STRAITS VIEW',
};
