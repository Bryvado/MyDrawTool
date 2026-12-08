# Texas district painter

A static web app for drawing Texas districts by hand on updated population, statewide.
Paint block groups or whole counties, watch population deviation and partisan share update per district,
and move plans to and from Dave's Redistricting (DRA) as block assignment files.

## Run it

It is plain static files. Any web server that supports byte-range requests works.

```
npm install
npm run serve        # http://localhost:8080
```

Python's `http.server` does not support range requests, so the map will not load from it.

To publish, turn on GitHub Pages for the repository root. Nothing needs building at deploy time.

## Where the data comes from

`config.js` sets `dataBase`, the folder or URL holding the four data files:

| File | Contents |
|---|---|
| `texas.pmtiles` | Vector tiles, zoom 4 to 12: block groups, their shared borders, counties, county label points |
| `columns.bin` | One Int32 column per block group for each population and election field |
| `edges.bin` | Pairs of block-group indexes, one pair per shared border |
| `units.json` | Block-group ids, county lookup, column names, and each block group's census blocks |

`dataBase` can point at another host. That host must allow range requests and, if it is a different
origin, send CORS headers.

## How it stays fast

- Tiles are cut ahead of time, so the browser never tiles geometry.
- District colour and district borders are MapLibre feature-state. Painting changes state and never re-uploads shapes.
- Borders are drawn from the shared-border layer, only where the two sides are in different districts.
- District totals are running sums. A paint event adjusts the two districts involved.
- Import and export of block files run in a worker.
- Plans are stored in IndexedDB.

## Rebuilding the data

```
python build/prep.py BG_ZIP BLOCK_POP_CSV ACS_B01003_DAT POP2025_CSV NAME=election.csv [NAME=election.csv ...]
npm run tiles
```

- `BG_ZIP`: Census TIGER/Line 2020 block groups for Texas (`tl_2020_48_bg.zip`).
- `BLOCK_POP_CSV`: `GEOID20,pop` for every 2020 block (P.L. 94-171).
- `ACS_B01003_DAT`: the ACS 5-year table B01003 summary file (`acsdt5y2024-b01003.dat`).
- `POP2025_CSV`: `GEOID20,Pop2025` for every block.
- Each election file is block level with columns `GEOID20,D,R,Tot`, the same layout DRA takes as a custom dataset.
  Every election you pass becomes a choice in the Election menu. Label it in `config.js`.

`prep.py` needs geopandas and shapely 2.1 or later. `pack.py` needs the `pmtiles` Python package.

## Limits

- The smallest unit is the block group (18,638 statewide). A DRA plan imported here is snapped so each block
  group goes to the district holding most of its blocks. Corridors narrower than a block group disappear,
  and the Pcs column will show the districts that fall into separate pieces.
- Contiguity is judged on shared land borders. Block groups that touch only across water count as apart.
- The 2025 population is an estimate: ACS 2020-24 block-group totals scaled to the Census Bureau's
  July 2025 county estimates, spread to blocks by their 2020 shares.

## Sources

U.S. Census Bureau: TIGER/Line 2020, P.L. 94-171, ACS 2020-24 5-year, Vintage 2025 county estimates.
Basemap: OpenFreeMap. Libraries: MapLibre GL JS, PMTiles, geojson-vt, vt-pbf.
