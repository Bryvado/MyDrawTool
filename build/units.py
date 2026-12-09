"""units.py: build every data file the painter reads, with DRA's precincts as the base unit.

Precincts come from Dave's Redistricting (dra2020/vtd_data, Geojson_TX zip). Census blocks are simplified,
assigned to the precinct that contains them, and unioned to make the precinct shapes, so blocks and precincts
line up exactly. Run this, then `npm run tiles`.

Usage: python build/units.py PRECINCT_ZIP TABBLOCK_ZIP BLOCK_POP_CSV ACS_B01003_DAT POP2025_CSV NAME=election.csv [...]
"""
import sys, os, json, gzip, time, pickle, zipfile
import numpy as np, pandas as pd, shapely, pyogrio, geopandas as gpd
import mapbox_vector_tile as mvt

PREC_ZIP, TABBLOCK, BLOCK_POP, ACS_DAT, POP25 = sys.argv[1:6]
ELECTIONS = [a.split('=') for a in sys.argv[6:]]
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = os.path.join(ROOT, 'build', 'work'); DATA = os.path.join(ROOT, 'data')
os.makedirs(WORK, exist_ok=True); os.makedirs(DATA, exist_ok=True)
LODS = [(4, 6, 0.008), (7, 8, 0.0025), (9, 10, 0.0008), (11, 12, 0.0)]     # zoom band, simplification in degrees
Z, EXT, BUF, TOL = 12, 4096, 48, 0.00003
t0 = time.time(); log = lambda *a: print(f'[{time.time() - t0:6.0f}s]', *a, flush=True)

# ---- blocks, simplified county by county (cached) ----
cache = os.path.join(WORK, 'blocks_simplified.pkl')
if os.path.exists(cache): geoid, geoms = pickle.load(open(cache, 'rb')); log('block cache', len(geoid))
else:
    df = pyogrio.read_dataframe(TABBLOCK, columns=['GEOID20']).sort_values('GEOID20').reset_index(drop=True)
    geoid = df.GEOID20.values.astype(str); g = df.geometry.values; del df
    cty = np.array([s[:5] for s in geoid]); geoms = np.empty(len(g), dtype=object)
    for c in np.unique(cty):
        m = np.where(cty == c)[0]; geoms[m] = shapely.coverage_simplify(np.asarray(g[m]), TOL)
    del g; geoms = shapely.set_precision(geoms, 1e-6, mode='pointwise'); pickle.dump((geoid, geoms), open(cache, 'wb'), protocol=4); log('blocks simplified')
NBLK = len(geoid)

# ---- precincts and the blocks inside each ----
z = zipfile.ZipFile(PREC_ZIP); pj = json.load(z.open([i.filename for i in z.infolist() if i.filename.endswith('.geojson')][0]))
pid = np.array([f['properties']['id'] for f in pj['features']]); pname = np.array([str(f['properties'].get('name', '')) for f in pj['features']])
pgeo = shapely.from_geojson([json.dumps(f['geometry']) for f in pj['features']]); del pj
pgeo = shapely.make_valid(pgeo); order = np.argsort(pid); pid, pname, pgeo = pid[order], pname[order], pgeo[order]
tree = shapely.STRtree(pgeo); pts = shapely.point_on_surface(geoms)
bi, pi = tree.query(pts, predicate='within'); unit = np.full(NBLK, -1, dtype=np.int64); unit[bi] = pi
miss = np.where(unit < 0)[0]; unit[miss] = tree.nearest(pts[miss]) if len(miss) else []
log('precincts', len(pid), 'blocks placed by containment', NBLK - len(miss), 'by nearest', len(miss))
used = np.unique(unit); assert len(used) == len(pid), f'{len(pid) - len(used)} precincts hold no block'
perm = np.lexsort((geoid, unit)); geoid, geoms, unit = geoid[perm], geoms[perm], unit[perm]
starts = np.r_[0, np.where(unit[1:] != unit[:-1])[0] + 1, NBLK]; N = len(pid)

ug = np.empty(N, dtype=object)
for i in range(N):
    part = geoms[starts[i]:starts[i + 1]]
    try: ug[i] = shapely.coverage_union_all(part)
    except Exception: ug[i] = shapely.union_all(part)
def polys(g):
    if g.geom_type in ('Polygon', 'MultiPolygon'): return g
    parts = [q for q in shapely.get_parts(g) if q.geom_type in ('Polygon', 'MultiPolygon')]
    return shapely.union_all(parts) if parts else g
ug = np.array([polys(g) for g in ug], dtype=object); log('precinct shapes from blocks, verts', int(shapely.get_num_coordinates(ug).sum()))

# rook adjacency
ii, jj = shapely.STRtree(ug).query(ug, predicate='intersects'); m = ii < jj; ii, jj = ii[m], jj[m]
shared = shapely.length(shapely.intersection(shapely.boundary(ug[ii]), shapely.boundary(ug[jj]))) > 0
ea, eb = ii[shared], jj[shared]; np.column_stack([ea, eb]).astype('<u4').tofile(os.path.join(DATA, 'edges.bin')); log('shared borders', len(ea))

def write_fc(path, gs, fid, props=None):
    with open(path, 'w') as f:
        f.write('{"type":"FeatureCollection","features":['); first = True
        for k, (g, i) in enumerate(zip(gs, fid)):
            if g is None or g.is_empty: continue
            f.write(('' if first else ',') + '{"type":"Feature","id":%d,"properties":%s,"geometry":%s}' % (i, json.dumps(props[k]) if props else '{}', shapely.to_geojson(g))); first = False
        f.write(']}')
cty = np.array([s[:5] for s in pid])
for k, (z0, z1, tol) in enumerate(LODS):
    if tol:
        s = shapely.set_precision(shapely.coverage_simplify(ug, tol), 1e-6, mode='pointwise')
    else: s = ug
    write_fc(os.path.join(WORK, f'lod{k}_bg.geojson'), s, range(1, N + 1))
    lines = shapely.line_merge(shapely.intersection(shapely.boundary(s[ea]), shapely.boundary(s[eb])))
    ok = [e for e, g in enumerate(lines) if g.geom_type in ('LineString', 'MultiLineString') and g.length > 0]
    write_fc(os.path.join(WORK, f'lod{k}_edge.geojson'), lines[ok], [e + 1 for e in ok]); log('lod', k, 'verts', int(shapely.get_num_coordinates(s).sum()), 'edges', len(ok))
    if k == 2: cg = gpd.GeoDataFrame({'cty': cty}, geometry=[polys(q) for q in shapely.make_valid(s)], crs=4326).dissolve('cty')
names = json.load(open(os.path.join(ROOT, 'build', 'county_names.json')))
cf = sorted(set(cty)); cidx = {f: k for k, f in enumerate(cf)}
write_fc(os.path.join(WORK, 'counties.geojson'), [cg.geometry[f] for f in cf], range(1, len(cf) + 1), [{'n': names.get(f, f)} for f in cf])
write_fc(os.path.join(WORK, 'county_pts.geojson'), [cg.geometry[f].representative_point() for f in cf], range(1, len(cf) + 1), [{'n': names.get(f, f)} for f in cf])

# ---- data columns (Float32): per block, and summed per precinct ----
p = pd.read_csv(BLOCK_POP, dtype={'GEOID20': str}).set_index('GEOID20')['pop']
pop20 = pd.Series(geoid).map(p).fillna(0).values.astype(float)
bgk = pd.Series([g[:12] for g in geoid]); a = pd.read_csv(ACS_DAT, sep='|', dtype=str); a = a[a.GEO_ID.str.startswith('1500000US48')]
acs = pd.Series(a.B01003_E001.astype(float).values, index=a.GEO_ID.str[9:].values)
bgsum = pd.Series(pop20).groupby(bgk.values).transform('sum').values; bgn = pd.Series(pop20).groupby(bgk.values).transform('size').values
cols = {'pop2020': pop20, 'popACS2024': bgk.map(acs).fillna(0).values * np.where(bgsum > 0, pop20 / np.where(bgsum > 0, bgsum, 1), 1.0 / bgn)}
cols['pop2025'] = pd.Series(geoid).map(pd.read_csv(POP25, dtype={'GEOID20': str}).set_index('GEOID20').Pop2025).fillna(0).values.astype(float)
elections = []
for name, path in ELECTIONS:
    e = pd.read_csv(path, dtype={'GEOID20': str}).set_index('GEOID20')
    cols[name + '_D'] = pd.Series(geoid).map(e.D).fillna(0).values; cols[name + '_R'] = pd.Series(geoid).map(e.R).fillna(0).values; elections.append(name)
order_ = list(cols); blk = np.vstack([cols[c].astype('<f4') for c in order_]); blk.tofile(os.path.join(DATA, 'blk_columns.bin'))
np.vstack([np.add.reduceat(blk[k].astype('f8'), starts[:-1]).astype('<f4') for k in range(len(order_))]).tofile(os.path.join(DATA, 'columns.bin'))
geoid.astype('f8').astype('<f8').tofile(os.path.join(DATA, 'blk_geoid.bin')); starts.astype('<u4').tofile(os.path.join(DATA, 'unit_start.bin'))
area = gpd.GeoSeries(list(ug), crs=4326).to_crs(3083).area.values / 1e6; area.astype('<f4').tofile(os.path.join(DATA, 'area.bin'))
shapely.bounds(ug).astype('<f4').tofile(os.path.join(DATA, 'bbox.bin'))
json.dump({'n': N, 'nblk': int(NBLK), 'unit': 'precinct', 'ids': pid.tolist(), 'names': pname.tolist(), 'county': [cidx[c] for c in cty], 'counties': [names.get(f, f) for f in cf],
           'columns': order_, 'populations': ['pop2025', 'popACS2024', 'pop2020'], 'elections': elections, 'edges': int(len(ea)), 'lods': [[z0, z1] for z0, z1, _ in LODS], 'blockZoom': Z},
          open(os.path.join(DATA, 'units.json'), 'w'), separators=(',', ':'))
for old in ('bg_start.bin', 'blk_suffix.bin'):
    if os.path.exists(os.path.join(DATA, old)): os.remove(os.path.join(DATA, old))
log('columns', {c: round(float(blk[k].astype('f8').sum())) for k, c in enumerate(order_)})
del ug

# ---- zoom-12 block tiles; feature id = block index + 1 ----
n = 2 ** Z
def to_tile_space(c):
    x = (c[:, 0] + 180.0) / 360.0 * n * EXT; r = np.radians(c[:, 1]); return np.column_stack([x, (1 - np.log(np.tan(r) + 1 / np.cos(r)) / np.pi) / 2 * n * EXT])
tg = shapely.transform(geoms, to_tile_space); del geoms
tr = shapely.STRtree(tg); b = shapely.bounds(tg)
tx0, tx1, ty0, ty1 = int(b[:, 0].min() // EXT), int(b[:, 2].max() // EXT), int(b[:, 1].min() // EXT), int(b[:, 3].max() // EXT)
out = open(os.path.join(WORK, 'blk.bin'), 'wb'); idx = []; off = 0
for tx in range(tx0, tx1 + 1):
    for ty in range(ty0, ty1 + 1):
        x0, y0 = tx * EXT, ty * EXT
        hit = tr.query(shapely.box(x0 - BUF, y0 - BUF, x0 + EXT + BUF, y0 + EXT + BUF), predicate='intersects')
        if len(hit) == 0: continue
        hit.sort(); cl = shapely.clip_by_rect(tg[hit], x0 - BUF, y0 - BUF, x0 + EXT + BUF, y0 + EXT + BUF)
        cl = shapely.transform(cl, lambda c: np.rint(c - [x0, y0]))
        feats = [{'geometry': g, 'properties': {}, 'id': int(h) + 1} for g, h in zip(cl, hit) if not g.is_empty and g.geom_type in ('Polygon', 'MultiPolygon') and g.area > 0]
        if not feats: continue
        buf = gzip.compress(mvt.encode([{'name': 'blk', 'features': feats}], default_options={'y_coord_down': True, 'extents': EXT}), 6)
        out.write(buf); idx.append(f'{Z} {tx} {ty} {off} {len(buf)}'); off += len(buf)
out.close(); open(os.path.join(WORK, 'blk.idx'), 'w').write('\n'.join(idx) + '\n'); log('block tiles', len(idx), round(off / 1e6, 1), 'MB')
