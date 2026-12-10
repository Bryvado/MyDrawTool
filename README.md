# USARedraw

A static web app for drawing Texas districts by hand on updated population, statewide.
Paint precincts or whole counties, split a precinct into its census blocks when you need to, watch population
deviation and partisan share update per district, and move plans to and from Dave's Redistricting (DRA).

## Run it

It is plain static files. Any web server that supports byte-range requests works.

```
npm install
npm run serve        # http://localhost:8080
```

Python's `http.server` does not support range requests, so the map will not load from it.

To publish, turn on GitHub Pages for the repository root. Nothing needs building at deploy time.

## Layout

The map sits between four docked edges, so nothing permanent covers it.

- **Top bar:** Plan, election, population basis, undo and redo, and the buttons for the Goals, County rule, Monitor and Help panels. Everything visual is under the Display button at the map's top-right corner: district fill, precinct shading, border colour and thickness (district, county and precinct lines separately), background and theme, and how much room the district list, tool rail, drawer and bottom strip take.
- **Left rail:** the four tools, paint level, brush size and paint options.
- **District drawer:** opens beside the rail from the District button or a double-click on a row. It shows the selected
  district's population and share bars, its Dem share on every election, its counties and its shape.
- **Right edge:** the district list at full height. The Districts button in the top bar hides and shows it.
- **Bottom strip:** plan totals. Click "Unassigned" or "Not contiguous" to jump to the next one.

Monitor, Display, Plan, Paint options and Help are floating panels. Drag one by its title, resize it from its corner,
and press Pin to keep it open; an unpinned panel closes when you click elsewhere. Their position, size and pin state
are remembered. Colours and type come from the USARedraw design system, in light and dark.

## Painting

- The base unit is the precinct: the 9,007 Texas precincts DRA uses. Paint level can also be set to County.
- **Double-click a precinct to edit its blocks.** Its census blocks appear at whatever zoom you are at, and the brush,
  box and lasso then work on those blocks. A Reconsolidate button floats beside them: press it (or double-click outside, or
  press Esc) to close the block view. A precinct you divided is then redrawn as pieces, with the district border
  following the new line at every zoom.
  Tick "Split with neighbours" to open the precincts next to it at the same time.
- Hold Ctrl and drag to select everything a box touches. Hold Alt and drag to draw a lasso, which takes the units
  whose centres fall inside it. Either one paints the selected district, or erases if the Erase tool is active.
- The Lock column freezes a district: it cannot gain or lose territory until unlocked. Click the column heading to
  lock or unlock all.

## Views

Three layers are drawn, each with its own opacity slider:

- **Precincts**: every precinct shaded either by Democratic share or by net votes per square kilometre.
  In the net-vote view the colour is the leading party and the strength is how many net votes sit in that area;
  the Strength menu multiplies it. On by default.
- **Districts**: the district fill, either each district in its own colour or each shaded by its own
  Democratic share (the Colours and Margin buttons). The margin shading updates as you paint.
- **Borders**: district outlines.

The background can be a plain map or an OpenStreetMap street map (OpenFreeMap's Liberty style). The street map
keeps highways prominent, fades other main roads and drops local streets; it sits under the shading, so lower the
Precincts or Districts slider to see more of it. The Dark mode button switches the interface and the plain
background. Opacities, background and theme are remembered.

## Limit to a county or city

Plan > Limit to takes a county ("Tarrant County") or a city ("Fort Worth") and restricts the plan to it. Painting,
lasso and Strays cannot leave the area, everything outside is dimmed, and unassigned people outside are not counted,
so the ideal is the area's population divided by the number of districts. A precinct that straddles a city line gives
up only its blocks inside the city. City limits come from the TxDOT city boundary layer, which tracks current annexations; census-designated places, which are not cities, come from the Census 2020 block file (`build/places.py`).

## Strays

The Strays button in the tool rail looks for small unassigned pockets and small cut-off pieces of districts, up to a
population you set (500 by default). A stray is assigned to the district around it only when at least 60% of its edge
is that one district, its vote share is within 12 points of that district's precincts beside it, and its density is
within five times theirs. Those are outlined in ochre and listed until you press Keep or Put back. Anything else, such
as a strip between two districts or a pocket that votes very differently from its surroundings, is outlined in teal
and left alone, with the reason and an Assign button. One scan is one undo step.

## Goals

The Goals panel turns a few targets into three tiers for either party: how many packs to draw and how lopsided they
must be, how many mid seats to hold at the floor, and how many reach seats to try at a lower floor.

It sorts precincts from the other party's best to your party's best. The first P districts' worth of people, plus the
pack slack, is the pack target. The votes left over, shared among the other seats, are what those seats can average,
and that is compared with what the floors need. "Most that fit" picks the largest seat count that works. The result
is an upper bound: it ignores geography, contiguity and county rules. The panel also counts the districts you have
drawn in each tier, and the Monitor reads from the chosen party's side.

## Texas House mode

The County rule panel turns on a check of the Texas House county-line rule (Tex. Const. art. III, s. 26, as read in
Smith v. Craddick, 1971, and Clements v. Valles, 1981). It sets 150 districts and reads population only, never votes.

With I the ideal district, v the legal variation (5% by default) and r a county's population divided by I:

- **Exact fit:** some whole number N has N(1-v) <= r <= N(1+v). The county is N whole districts of its population
  divided by N each, and nothing crosses its line.
- **Small:** r below 1 otherwise. The county stays whole inside one district.
- **Surplus:** r above 1 otherwise. It gets floor(r) districts wholly inside it, and the surplus goes to one district
  shared with a neighbour.

A district mostly inside an exact-fit county is measured against that county's own figure, not the state ideal: the Dev
column and the drawer both use it, and a district more than 1% off it is flagged even when it is legal statewide.

**Forced cuts.** A small county is boxed in when no group of whole small counties around it, with or without a surplus
county's leftover, can make a legal district (Rockwall on the 2025 estimate: Collin, Dallas and Kaufman are exact fits
and Rockwall plus Hunt is too big). Its hover box says how many people it needs and which neighbours can spare them.
One district may then take that piece from an exact-fit neighbour without counting as a violation, as long as what is
left of the neighbour still fills its districts, and the neighbour's districts are measured against what is left. The
test looks only at the county's own surroundings, not at whether the rest of the state still works out.

As you draw, the hover box says which kind of county you are in, what it needs and where it stands. A stroke that
breaks the rule shows a message naming the county and the reason. The status strip counts violations and jumps to the
next one, the panel lists them, and the district drawer says whether a district is wholly inside a county, is a
permitted shared district, or crosses a line it may not. A county that is not fully drawn is not yet counted as
short of its whole districts. This is a drawing aid, not legal advice.

## Elections

The Election menu lists the 2024-26 composite plus 26 contests from Dave's Redistricting's public precinct data
(`dra2020/vtd_data`, `Election_Data_TX`): President 2008 to 2024, U.S. Senate, Governor and the other statewide
offices from 2014 to 2024, U.S. House 2022 and 2024, and DRA's three composites. Each entry shows the statewide
two-party Democratic share. Everything on screen is rescored when the election changes.

2026 U.S. Senate and Governor are built by `build/elections2026.py`: the composite minus the two 2024 races gives the
two 2026 races combined for every precinct, which is split with the precinct's own 2026 results from `Bryvado/Midterms`
where it has them and its county's elsewhere, then scaled to each county's reported totals.

These contests are stored per precinct (`data/elections.bin`). Inside a split precinct, a block gets the precinct's
votes times its weight in `data/blk_weight.bin`, so both parties split in the same proportion, which is how DRA
spreads precinct votes over blocks. Rebuild with `python build/elections.py election_data_TX.v08.csv`.

## Finding problems

- **Find non-contiguous** jumps to the next piece of a district cut off from its main body (the largest piece by
  population counts as the main body). Each click moves to the next one.
- **Find unassigned** jumps to the next unassigned pocket, smallest first.

Both work at precinct level: a split precinct counts as part of every district it holds.

## Plan monitor

The panel at the top left of the map updates as you paint.

- **Districts by Democratic share**: every district as a dot on one axis, with lines at 50% and at your floor.
  The shaded band from 35% to 50% is where votes are spent without winning. Hollow dots are under half full.
  Click a dot to select that district.
- **Seats held if the state swings Republican**: the count of districts still above 50% after a uniform shift of
  0 to 8 points.
- **Selected district**: population against the ideal and the allowed band, and share against 50% and the floor.
- **Left to assign**: unassigned population in districts' worth, and its Democratic share.

## Import and export

Import takes a DRA block assignment file or a DRA precinct assignment file. Export writes a block assignment file.
A plan drawn in DRA comes in exactly: a precinct DRA split is stored block by block.

## Where the data comes from

`config.js` sets `dataBase`, the folder or URL holding the data files:

| File | Contents |
|---|---|
| `texas.pmtiles` | Vector tiles, zoom 4 to 12: precincts, their shared borders, counties, county label points |
| `blocks.pmtiles` | Vector tiles at zoom 12: all 668,757 census blocks. Never added to the map; read tile by tile for precincts being edited or already split |
| `columns.bin` | One Float32 column per precinct for each population and election field |
| `blk_columns.bin` | The same columns per block |
| `unit_start.bin`, `blk_geoid.bin` | Which blocks belong to each precinct, and their GEOIDs |
| `area.bin`, `bbox.bin` | Precinct area in square km and bounding box |
| `edges.bin` | Pairs of precinct indexes, one pair per shared border |
| `units.json` | Precinct ids and names, county lookup, column names |

`dataBase` can point at another host, and `blockTiles` can point at `blocks.pmtiles` somewhere else.
The host must allow range requests and, if it is a different origin, send CORS headers.

## How it stays fast

- Tiles are cut ahead of time, so the browser never tiles geometry.
- District colour and district borders are MapLibre feature-state. Painting changes state and never re-uploads shapes.
- Blocks are fetched and decoded only for the one or few precincts being edited, so no zoom level carries block shapes
  for the whole view.
- District totals are running sums. A paint event adjusts the two districts involved.
- Import and export run in a worker. Plans are stored in IndexedDB.

## Rebuilding the data

```
python build/units.py PRECINCT_ZIP TABBLOCK_ZIP BLOCK_POP_CSV ACS_B01003_DAT POP2025_CSV NAME=election.csv [NAME=election.csv ...]
npm run tiles
```

- `PRECINCT_ZIP`: DRA's Texas precinct shapes, `2020_VTD/TX/Geojson_TX.v07.zip` from github.com/dra2020/vtd_data.
- `TABBLOCK_ZIP`: Census TIGER/Line 2020 blocks for Texas (`tl_2020_48_tabblock20.zip`).
- `BLOCK_POP_CSV`: `GEOID20,pop` for every 2020 block (P.L. 94-171).
- `ACS_B01003_DAT`: the ACS 5-year table B01003 summary file (`acsdt5y2024-b01003.dat`).
- `POP2025_CSV`: `GEOID20,Pop2025` for every block.
- Each election file is block level with columns `GEOID20,D,R,Tot`, the same layout DRA takes as a custom dataset.
  Every election you pass becomes a choice in the Election menu. Label it in `config.js`.

`units.py` needs geopandas, shapely 2.1 or later, pyogrio and mapbox-vector-tile, and about 4 GB of memory.
`pack.py` needs the `pmtiles` Python package.

Each block is assigned to the precinct that contains it, and precinct shapes are the unions of their blocks, so the
two layers line up exactly.

## Limits

- The outer edge of a split precinct is dashed where it shares a district with its neighbour, because the painter
  does not know which of its blocks touch that neighbour.
- The piece count treats a split precinct as part of every district it holds, so a district joined only through a
  thin run of blocks is counted as joined. DRA remains the check for strict contiguity.
- Contiguity is judged on shared land borders. Precincts that touch only across water count as apart.
- Precinct populations for 2024 and 2025 are sums of block estimates: ACS 2020-24 block-group totals spread to
  blocks by their 2020 shares, and for 2025 scaled to the Census Bureau's July 2025 county estimates.
- Precinct vote totals are rebuilt from votes that were spread to blocks, so they can differ slightly from the
  official precinct returns.

## Sources

Dave's Redistricting precinct shapes (dra2020/vtd_data). U.S. Census Bureau: TIGER/Line 2020, P.L. 94-171,
ACS 2020-24 5-year, Vintage 2025 county estimates. Basemap: OpenFreeMap.
Libraries: MapLibre GL JS, PMTiles, geojson-vt, vt-pbf.
