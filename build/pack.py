"""pack.py: pack build/work/NAME.bin + NAME.idx into data/OUT.pmtiles.

Usage: python build/pack.py tiles texas      (block groups, borders, counties)
       python build/pack.py blk blocks       (census blocks)
"""
import os, sys
from pmtiles.writer import write
from pmtiles.tile import zxy_to_tileid, TileType, Compression

NAME, OUT = (sys.argv[1:3] + ['tiles', 'texas'])[:2] if len(sys.argv) > 2 else ('tiles', 'texas')
LAYERS = {'texas': [('bg', {}), ('edge', {}), ('cty', {'n': 'String'}), ('ctyp', {'n': 'String'})], 'blocks': [('blk', {})]}[OUT]
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = os.path.join(ROOT, 'build', 'work')
rows = []
for line in open(os.path.join(WORK, NAME + '.idx')):
    z, x, y, off, ln = map(int, line.split()); rows.append((zxy_to_tileid(z, x, y), z, off, ln))
rows.sort()
blob = open(os.path.join(WORK, NAME + '.bin'), 'rb')
zs = [r[1] for r in rows]
path = os.path.join(ROOT, 'data', OUT + '.pmtiles')
with write(path) as w:
    for tid, z, off, ln in rows:
        blob.seek(off); w.write_tile(tid, blob.read(ln))
    w.finalize(
        {'tile_type': TileType.MVT, 'tile_compression': Compression.GZIP, 'min_zoom': min(zs), 'max_zoom': max(zs),
         'min_lon_e7': int(-106.66e7), 'min_lat_e7': int(25.83e7), 'max_lon_e7': int(-93.5e7), 'max_lat_e7': int(36.51e7),
         'center_zoom': 6, 'center_lon_e7': int(-99.5e7), 'center_lat_e7': int(31.3e7)},
        {'vector_layers': [{'id': i, 'fields': f, 'minzoom': min(zs), 'maxzoom': max(zs)} for i, f in LAYERS],
         'attribution': 'U.S. Census Bureau TIGER/Line 2020'})
print(OUT, 'tiles', len(rows), 'size MB', round(os.path.getsize(path) / 1e6, 1))
