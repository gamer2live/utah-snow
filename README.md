# Utah Snow

A personal snow dashboard for Utah's 14 ski resorts: <https://gamer2live.github.io/utah-snow/>

- **Powder Blend forecast**: six weather models (HRRR, NWS National Blend, ECMWF, GFS, GEM, ICON) blended by lead time, with a Utah-tuned snow-to-liquid ratio. Forecast data from [Open-Meteo](https://open-meteo.com) (CC BY 4.0).
- **Mountain view**: 3D terrain with runs and lifts from [OpenStreetMap](https://www.openstreetmap.org/copyright) and forecast snow painted by elevation and wind exposure.
- **Live resort status**: a GitHub Action (`scrape.mjs`) runs every 15 minutes and writes `docs/data/status.json`.

## Data collected

| Source | What | Resorts |
|---|---|---|
| Ski Utah snow reports | overnight / 24h / 48h snow, last 7 days, base, season total, planned lifts/runs/parks open | all 14 |
| brightonresort.com | lift-by-lift and run-by-run status, grooming | Brighton |
| api.snowbird.com | lift-by-lift and run-by-run status, grooming | Snowbird |
| alta.com | lift, run, gate and terrain-area status | Alta |

`docs/data/observed.json` keeps a running history of measured daily snowfall per resort, used to score the forecast.

The scraper requests each page once per run, identifies itself with a User-Agent, and keeps the last good data if a site is down or changes its layout.

## Run it yourself

```
node scrape.mjs
```

Node 20 or newer, no dependencies.
