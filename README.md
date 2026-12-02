# Utah Snow

A personal snow dashboard for Utah's 14 ski resorts: <https://gamer2live.github.io/utah-snow/>

- **Powder Blend forecast**: six weather models (HRRR, NWS National Blend, ECMWF, GFS, GEM, ICON) blended by lead time, with a Utah-tuned snow-to-liquid ratio. Forecast data from [Open-Meteo](https://open-meteo.com) (CC BY 4.0).
- **Mountain view**: 3D terrain with runs and lifts from [OpenStreetMap](https://www.openstreetmap.org/copyright) and forecast snow painted by elevation and wind exposure.
- **Resort status**: a GitHub Action runs once a day at 9:00 AM Mountain (16:00 UTC), with a backup at 9:40 that only runs if the first was skipped. `scrape.mjs` writes `docs/data/status.json`; `maps.mjs --weekly` rebuilds each resort's runs and lifts in `docs/data/osm/` once a week. Run it by hand from the Actions tab (tick "Rebuild every resort map now" to rebuild maps immediately).
- **Saved on your device**: forecasts, the US map, runs, lifts and terrain are kept in the browser. New weather downloads only when you press a Refresh button, which keeps use well under Open-Meteo's free limit of about 10,000 requests a day.

## Data collected

Every resort's lift-by-lift and run-by-run status comes from the resort's own mountain report page, read once a day at 9:00 AM Mountain.

| Resort | Source page | How it's read |
|---|---|---|
| Alta | alta.com/lift-terrain-status | data embedded in the page |
| Snowbird | snowbird.com (api.snowbird.com) | the site's lift and trail feed |
| Brighton | brightonresort.com | the site's lift and trail feed |
| Solitude | solitudemountain.com conditions and maps | headless Chrome (list is drawn in the browser) |
| Park City Mountain | parkcitymountain.com terrain and lift status | data embedded in the page |
| Deer Valley | deervalley.com mountain report | headless Chrome (list is drawn in the browser) |
| Snowbasin | snowbasin.com mountain report | server-rendered tables |
| Powder Mountain | powdermountain.com/conditions | the site's /api/conditions feed |
| Sundance | sundanceresort.com mountain report | the site's /api/mountain-information feed |
| Brian Head | brianhead.com weather, conditions and webcams | server-rendered lists |
| Nordic Valley | nordicvalley.ski weather, conditions and webcams | server-rendered lists |
| Beaver Mountain | skithebeav.com/mountain/conditions | server-rendered lists |
| Cherry Peak | skicpr.com/ski-report | page text |
| Eagle Point | eaglepointresort.com/mountain-conditions | server-rendered tables |

Ski Utah snow reports add overnight / 24h / 48h snow, last 7 days, base, season total and the planned lifts/runs open for all 14.

If no lift at a resort is turning, its runs are shown closed: some resorts leave last season's run status up until they open.

`docs/data/observed.json` keeps a running history of measured daily snowfall per resort, used to score the forecast.

The scraper requests each page once per run, identifies itself with a User-Agent, and keeps the last good data if a site is down or changes its layout.

## Matching the mountain view to the resort's trail map

Run and lift lines come from OpenStreetMap; names, difficulty colours and open/closed come from the resort's own list.

- `maps.mjs` writes `docs/data/osm/index.json`: when each map was built, plus for each resort how many of its listed runs have a line on the map, which runs and lifts are missing, and which map lines aren't on the resort's list.
- `docs/data/aliases.json` fixes names that are too different to match on their own (resort name → OpenStreetMap name).
- A run the resort lists but OpenStreetMap hasn't drawn shows in the app's run list as "not on map". The real fix is adding it to OpenStreetMap.
- The app's "Official trail map" button shows the resort's own trail map (via Ski Utah).

## Run it yourself

```
npm install --no-save playwright && npx playwright install chromium   # only needed for Solitude and Deer Valley
node scrape.mjs
node maps.mjs            # all resort maps; or: node maps.mjs alta snowbird
node maps.mjs --index    # just recompute the match report
```

Node 20 or newer.
