# The Singapore Livability [Index](https://xuanx1.github.io/sgLivability/)

<img width="1346" height="920" alt="Screenshot 2026-11-28 173022" src="https://github.com/user-attachments/assets/cae9d0d6-faae-4617-8e8a-6cacde1eef1b" />

A transparent, point-in-time measure of how liveable Singapore is right now. It is built entirely on
government open data from data.gov.sg and can be read city-wide or for each of the 55 URA planning areas.

## The model

The index is a weighted mean of four pillars. Each pillar is a weighted mean of its metrics, and each
metric is a raw reading placed on a published piecewise-linear curve. The whole model lives in
[`shared/model.js`](shared/model.js). Both the server and the Methodology page read from it.

| Pillar                    | Weight | Metrics                                                                 |
| ------------------------- | ------ | ----------------------------------------------------------------------- |
| Air & Weather             | 34%    | PSI, PM2.5, temperature, rainfall coverage, 2-hour forecast              |
| Mobility                  | 26%    | bus stops & rail stations in service (per 100k), taxis, car park lots, congestion profile |
| Housing & Cost of Living  | 22%    | home heat exposure, rain at home, HDB resale price momentum (YoY median) |
| Cuisine Access            | 18%    | hawker centres serving (per 100k), licensed outlets, walk to nearest centre |

- A metric with no reading drops out, and its weight is shared among the metrics that are reporting.
  **Coverage** reports how much of the 100 points was actually present.
- Bus, rail and hawker counts are cut back by **service clocks** to the share of each network that is
  running at the minute of the reading.
- **By area**: weather comes from the stations nearest each area. Bus stops, rail stations, hawker
  centres and taxis are counted inside the URA boundary and scored on area-scale curves. Walk times
  are the median from each bus stop in the area to the nearest hawker centre.

## Layout

```
shared/model.js        pillars, metrics, curves, clocks — the published model
server/feeds.js        live NEA / MSS / LTA feeds (v2 with v1 fallback), cached, 429-aware
server/static-data.js  structural datasets → per-area counts, walk times, SVG map paths
server/compute.js      readings → scores → pillars → index (city and areas)
server/store.js        one snapshot per Singapore day (data/snapshots.json)
server/index.js        Express: /api/live, /api/history, /api/areas
src/                   React + Tailwind UI (city view, area map, pillar / record / methodology sheets)
```
