"""blocks.py: build the block layer.

1. Simplifies census blocks county by county, keeping shared borders.
2. Rebuilds the finest block-group shapes (lod3) as unions of those blocks, so both layers line up exactly.
3. Cuts zoom-12 block tiles into build/work/blk.bin + blk.idx (pack with: python build/pack.py blk blocks).

Run after prep.py and before tiles.mjs.
Usage: python build/blocks.py TABBLOCK_ZIP
"""
import sys, os, json, gzip, time, pickle
import numpy as np, shapely, pyogrio
import mapbox_vector_tile as mvt

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = os.path.join(ROOT, 'build', 'work'); DATA = os.path.join(ROOT, 'data')
Z, EXT, BUF, TOL = 12, 4096, 48, 0.00003
t0 = time.time(); log = lambda *a: print(f'[{time.time() - t0:6.0f}s]', *a, flush=True)
units = json.load(open(os.path.join(DATA, 'units.json'))); ids = units['ids']

cache = os.path.join(WORK, 'blocks_simplified.pkl')
if os.path.exists(cache):
    geoid, geoms = pickle.load(open(cache, 'rb')); log('loaded cache', len(geoid))
else:
    df = pyogrio.read_dataframe(sys.argv[1], columns=['GEOID20'])
    df = df.sort_values('GEOID20').reset_index(drop=True); log('read', len(df))
    geoid = df.GEOID20.values.astype(str); g = df.geometry.values; del df
    cty = np.array([s[:5] for s in geoid]); geoms = np.empty(len(g), dtype=object)
    for c in np.unique(cty):
        m = np.where(cty == c)[0]
        try: geoms[m] = shapely.coverage_simplify(np.asarray(g[m]), TOL)
        except Exception as e: log('county', c, 'fallback', e); geoms[m] = shapely.simplify(np.asarray(g[m]), TOL, preserve_topology=True)
    del g; geoms = shapely.set_precision(geoms, 1e-6, mode='pointwise')
    pickle.dump((geoid, geoms), open(cache, 'wb'), protocol=4); log('simplified, verts', int(shapely.get_num_coordinates(geoms).sum()))

# ---- lod3 block groups as unions of blocks ----
bgkey = np.array([s[:12] for s in geoid]); starts = np.r_[0, np.where(bgkey[1:] != bgkey[:-1])[0] + 1, len(bgkey)]
assert [bgkey[s] for s in starts[:-1]] == ids, 'block groups in the block file do not match units.json'
bgg = np.empty(len(ids), dtype=object)
for i in range(len(ids)):
    part = geoms[starts[i]:starts[i + 1]]
    try: bgg[i] = shapely.coverage_union_all(part)
    except Exception: bgg[i] = shapely.union_all(part)
log('block-group unions, verts', int(shapely.get_num_coordinates(bgg).sum()))
def write_fc(path, gs, fid):
    with open(path, 'w') as f:
        f.write('{"type":"FeatureCollection","features":[')
        first = True
        for g, i in zip(gs, fid):
            if g is None or g.is_empty: continue
            f.write(('' if first else ',') + '{"type":"Feature","id":%d,"properties":{},"geometry":%s}' % (i, shapely.to_geojson(g))); first = False
        f.write(']}')
write_fc(os.path.join(WORK, 'lod3_bg.geojson'), bgg, range(1, len(ids) + 1))
e = np.fromfile(os.path.join(DATA, 'edges.bin'), '<u4').reshape(-1, 2)
lines = shapely.line_merge(shapely.intersection(shapely.boundary(bgg[e[:, 0]]), shapely.boundary(bgg[e[:, 1]])))
ok = [k for k, g in enumerate(lines) if g.geom_type in ('LineString', 'MultiLineString') and g.length > 0]
write_fc(os.path.join(WORK, 'lod3_edge.geojson'), lines[ok], [k + 1 for k in ok]); log('lod3 edges', len(ok), 'of', len(e))
del bgg, lines

# ---- zoom-12 block tiles ----
n = 2 ** Z
def to_tile_space(c):
    x = (c[:, 0] + 180.0) / 360.0 * n * EXT
    r = np.radians(c[:, 1]); y = (1 - np.log(np.tan(r) + 1 / np.cos(r)) / np.pi) / 2 * n * EXT
    return np.column_stack([x, y])
tg = shapely.transform(geoms, to_tile_space); del geoms
tree = shapely.STRtree(tg); b = shapely.bounds(tg)
tx0, tx1 = int(b[:, 0].min() // EXT), int(b[:, 2].max() // EXT); ty0, ty1 = int(b[:, 1].min() // EXT), int(b[:, 3].max() // EXT)
out = open(os.path.join(WORK, 'blk.bin'), 'wb'); idx = []; off = 0; nt = 0; big = 0
opts = {'y_coord_down': True, 'extents': EXT}
for tx in range(tx0, tx1 + 1):
    for ty in range(ty0, ty1 + 1):
        x0, y0 = tx * EXT, ty * EXT
        hit = tree.query(shapely.box(x0 - BUF, y0 - BUF, x0 + EXT + BUF, y0 + EXT + BUF), predicate='intersects')
        if len(hit) == 0: continue
        hit.sort()
        cl = shapely.clip_by_rect(tg[hit], x0 - BUF, y0 - BUF, x0 + EXT + BUF, y0 + EXT + BUF)
        cl = shapely.transform(cl, lambda c: np.rint(c - [x0, y0]))
        feats = [{'geometry': g, 'properties': {}, 'id': int(h) + 1} for g, h in zip(cl, hit)
                 if not g.is_empty and g.geom_type in ('Polygon', 'MultiPolygon') and g.area > 0]
        if not feats: continue
        buf = gzip.compress(mvt.encode([{'name': 'blk', 'features': feats}], default_options=opts), 6)
        out.write(buf); idx.append(f'{Z} {tx} {ty} {off} {len(buf)}'); off += len(buf); nt += 1; big = max(big, len(buf))
    if (tx - tx0) % 10 == 0: log('column', tx - tx0, 'of', tx1 - tx0, 'tiles', nt, 'MB', round(off / 1e6, 1), 'largest KB', big // 1000)
out.close(); open(os.path.join(WORK, 'blk.idx'), 'w').write('\n'.join(idx) + '\n'); log('done', nt, 'tiles', round(off / 1e6, 1), 'MB')
