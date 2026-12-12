# The Singapore Livability [Index](https://xuanx1.github.io/sgLivability/)

<img width="1346" height="920" alt="Screenshot 2026-11-28 173022" src="https://github.com/user-attachments/assets/cae9d0d6-faae-4617-8e8a-6cacde1eef1b" />

A transparent, point-in-time measure of how liveable Singapore is right now. It is built on government
open data from data.gov.sg, OpenStreetMap and the colours of Google Maps' traffic layer, with **no API
keys anywhere**, and can be read city-wide or for each URA planning area.

## The model

The index is a weighted mean of four pillars. Each pillar is a weighted mean of its metrics, and each
metric is a raw reading placed on a published piecewise-linear curve. The whole model lives in
[`shared/model.js`](shared/model.js). Both the server and the Methodology page read from it.

| Pillar                    | Weight | Metrics                                                                 |
| ------------------------- | ------ | ----------------------------------------------------------------------- |
| Air & Weather             | 30%    | PSI, PM2.5, heat stress (WBGT), rainfall coverage, 2-hour forecast; flash floods (PUB) as a penalty while they happen |
| Mobility                  | 22%    | homes near a bus stop, homes near a train station, sheltered walk to transport, taxis per 100k people present, road traffic (Google Maps colours), HDB car park lots |
| Housing & Cost of Living  | 20%    | rent to income and home price momentum across HDB, condo and landed homes (weighted by where residents live), CPI inflation |
| Cuisine Access            | 14%    | hawker stalls per 100k people present, hawker centres open today (NEA closures), licensed food establishments per 100k people present, food places open now, walk from home to a hawker centre |
| Everyday Access           | 14%    | homes within a 10-minute walk of a park, walk to a GP clinic, GP clinics per 100k people present, walk to a supermarket or wet market, walk to a primary school |

- A metric with no reading drops out, and its weight is shared among the metrics that are reporting.
  **Coverage** reports how much of the 100 points was actually present. An area is scored when people
  are present there and at least 50% of the index can be measured.
- **Homes**: General Household Survey 2025 residents by subzone and dwelling type are placed on their
  homes (HDB blocks, private non-landed land and landed lots of the URA Master Plan 2025 land-use
  layer, shared by permitted floor area). Walks from home to bus stops, station exits and hawker
  centres are routed over the OpenStreetMap path network (`server/walknet.js`), at 80 metres a minute;
  without the network, straight-line distance × 1.3.
- **People present**: at night and at weekends, the residents; in weekday working hours, the residents
  less those who travel to work plus the residents who work in the area (GHS 2025 tables by area of
  residence and of workplace). Hotel guests are added: every licensed hotel's rooms (Hotels Licensing Board register) times the latest published monthly occupancy rate, one guest per occupied room. So are work-permit holders in dormitories: MOM's list of licensed
  dormitories (`scripts/dormitories.js`: placed by postcode with OpenStreetMap, Nominatim, ArcGIS and
  Google Maps; construction-site quarters and fish farms, listed by land lot, by the street, junction
  or place they name) with the
  beds by licence class and occupancy (MOM via Knight Frank, H1 2026: 467,328 beds, 95.8% occupied).
  MOM publishes no beds per dormitory, so they are estimated from the floor area of each dormitory's
  land parcel (`server/dormitories.js`), only where the dormitory is placed at its own address and
  the parcel is zoned for building; the rest (open space, port, sea, roads; entries placed only to a
  street or place) take the smallest class's share. Both count in their own area outside working hours and
  island-wide in them. Other non-residents (work-pass holders in private homes, visitors staying with
  friends) are not in any published count by area and are not counted.
- **Flash floods**: PUB's flood-alert log (`server/flood.js`). A penalty only: while no flood is
  reported it takes no weight; while one is, it joins Air & Weather and pulls it down.
- **Shelter**: how much of the walk from each home to its nearest bus stop or station exit is under a
  roof (OpenStreetMap covered ways, or an HDB void deck), from rain and from the sun. OpenStreetMap is
  incomplete, so this is a floor.
- **Traffic**: the island's Google Maps traffic layer is fetched as map tiles with every other feature
  hidden; each road pixel is matched to Google's four colours (no delays, slower, slow, very slow),
  scored 100 / 67 / 33 / 0 and averaged over road length. Reading Google's tiles automatically is
  against Google's terms, and it may stop working; the metric then drops out. Google keeps no past
  live traffic, so each recorded reading keeps its traffic counts and per-area values; a day re-scored
  afterwards takes Google's typical traffic for that hour of the week (`seconds_into_week`), put on the
  live scale by percentile matching against live/typical pairs that every recorded reading keeps
  (`scripts/calibrate.js`); until a week of pairs is held, re-scored days carry no traffic.
- **Housing**: rent per square metre where residents live — HDB median rents by town and flat type
  over resale floor areas, and URA's keyless rentals of non-landed projects (placed by matching their
  names to OpenStreetMap) — priced at the size of the most common home (an HDB 4-room flat) against
  median household income. Landed homes have no keyless rent and are left unpriced; price momentum
  covers them through URA's price index. Private sale prices are not published without a key, so
  there is no price-to-income measure.
- **Live versus structural**: air, heat, rain, the forecast, traffic, taxis, car parks and the share of
  food places open change with the minute. Networks, housing costs and walk times are structural, each
  the latest figure *published by the day of the reading*, so past days are scored on what was known.
- **Starter data**: `data/seed` holds a committed copy of every downloaded input, so a reading never
  depends on every source answering at once.
- **Scraped data is updated, never re-scraped**: what a scraper has gathered is kept (in `data/cache`
  and the committed seed) and each pipeline run adds only what is new or due. Google Maps opening
  hours: the 8 most overdue of 12,600 requests a run, each re-made every 90 days, a place dropped only
  after a full cycle without it. Dormitories: monthly, only new addresses are looked up, and an entry
  nothing could place is retried every 90 days. Both merge the cache with the seed, freshest first.

## Layout

```
shared/model.js        pillars, metrics, curves — the published model
server/feeds.js        live NEA / MSS / LTA feeds (v2 with v1 fallback), cached, 429-aware
server/static-data.js  structural datasets → per-area counts, walk times, SVG map paths
server/homes.js        residents placed on homes; walks and shelter from each home
server/inputs.js       population, people present, housing costs, CPI, food licences, opening hours (as of a date)
server/osmfile.js      OpenStreetMap from BBBike's weekly Singapore extract (.osm.pbf), read once per process
server/osm.js          OpenStreetMap layers (covered ways, residential names), cached; Overpass as the fallback
server/traffic.js      live traffic from Google Maps' traffic-layer colours
server/flood.js        PUB flash-flood alerts, active at a moment
server/walknet.js      OpenStreetMap path network: routed walks and covered metres along them
server/amenities.js    parks, clinics, groceries and primary schools for the everyday walks
scripts/gmaps-hours.js Google Maps weekly opening hours: a full sweep locally, a few requests per pipeline run
server/dormitories.js  dormitory beds estimated by land parcel, by planning area
scripts/dormitories.js MOM dormitory list, placed (refreshed monthly by the workflow, new entries only)
scripts/calibrate.js   traffic curve from the recorded spread (after a week of readings)
server/seed.js         starter data: cache first, then the committed seed
server/compute.js      readings → scores → pillars → index (city and areas)
server/store.js        one snapshot per Singapore day (data/snapshots.json)
server/index.js        Express: /api/live, /api/history, /api/areas
src/                   React + Tailwind UI (city view, area map, pillar / record / methodology sheets)
```
