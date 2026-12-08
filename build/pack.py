"""pack.py: pack build/work/tiles.bin + tiles.idx into data/texas.pmtiles."""
import os, json
from pmtiles.writer import write
from pmtiles.tile import zxy_to_tileid, TileType, Compression

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = os.path.join(ROOT, 'build', 'work')
rows = []
for line in open(os.path.join(WORK, 'tiles.idx')):
    z, x, y, off, ln = map(int, line.split()); rows.append((zxy_to_tileid(z, x, y), z, off, ln))
rows.sort()
blob = open(os.path.join(WORK, 'tiles.bin'), 'rb')
zs = [r[1] for r in rows]
with write(os.path.join(ROOT, 'data', 'texas.pmtiles')) as w:
    for tid, z, off, ln in rows:
        blob.seek(off); w.write_tile(tid, blob.read(ln))
    w.finalize(
        {'tile_type': TileType.MVT, 'tile_compression': Compression.GZIP, 'min_zoom': min(zs), 'max_zoom': max(zs),
         'min_lon_e7': int(-106.66e7), 'min_lat_e7': int(25.83e7), 'max_lon_e7': int(-93.5e7), 'max_lat_e7': int(36.51e7),
         'center_zoom': 6, 'center_lon_e7': int(-99.5e7), 'center_lat_e7': int(31.3e7)},
        {'vector_layers': [{'id': i, 'fields': f, 'minzoom': min(zs), 'maxzoom': max(zs)}
                           for i, f in [('bg', {}), ('edge', {}), ('cty', {'n': 'String'}), ('ctyp', {'n': 'String'})]],
         'attribution': 'U.S. Census Bureau TIGER/Line 2020'})
print('tiles', len(rows), 'size MB', round(os.path.getsize(os.path.join(ROOT, 'data', 'texas.pmtiles')) / 1e6, 1))
