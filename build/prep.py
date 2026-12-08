"""prep.py: turn Census block groups into the painter's inputs.

Writes, under build/work/:
  lod{0..3}_bg.geojson, lod{0..3}_edge.geojson   simplified shapes per zoom band
  counties.geojson, county_pts.geojson
and under data/:
  units.json     block-group ids, county index, county names, block suffix ranges
  columns.bin    Int32 columns, one value per block group (see units.json "columns")
  edges.bin      Uint32 pairs (a, b): the two block groups on each shared border

Usage: python build/prep.py BG_ZIP BLOCK_POP_CSV ACS_B01003_DAT POP2025_CSV ELECTION_CSV[,NAME] ...
"""
import sys, os, json
import numpy as np, pandas as pd, geopandas as gpd, shapely

BG_ZIP, BLOCK_POP, ACS_DAT, POP25 = sys.argv[1:5]
ELECTIONS = [a.split('=') for a in sys.argv[5:]]          # NAME=path.csv (GEOID20,D,R,Tot)
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = os.path.join(ROOT, 'build', 'work'); DATA = os.path.join(ROOT, 'data')
os.makedirs(WORK, exist_ok=True); os.makedirs(DATA, exist_ok=True)

# zoom bands and the simplification tolerance (degrees) used for each
LODS = [(4, 6, 0.008), (7, 8, 0.0025), (9, 10, 0.0008), (11, 12, 0.0002)]

bg = gpd.read_file(BG_ZIP)[['GEOID', 'geometry']].sort_values('GEOID').reset_index(drop=True)
ids = bg.GEOID.tolist(); n = len(ids)
geoms = bg.geometry.values

# rook adjacency on the original shapes
ii, jj = bg.sindex.query(geoms, predicate='intersects')
m = ii < jj; ii, jj = ii[m], jj[m]
shared = shapely.length(shapely.intersection(shapely.boundary(geoms[ii]), shapely.boundary(geoms[jj]))) > 0
ea, eb = ii[shared].astype(np.uint32), jj[shared].astype(np.uint32)
np.column_stack([ea, eb]).astype('<u4').tofile(os.path.join(DATA, 'edges.bin'))
print('block groups', n, 'shared borders', len(ea))

def write_fc(path, geoms_, props):
    feats = []
    for g, p in zip(geoms_, props):
        if g is None or g.is_empty: continue
        feats.append({'type': 'Feature', 'id': p.pop('id'), 'properties': p,
                      'geometry': json.loads(shapely.to_geojson(g))})
    with open(path, 'w') as f: json.dump({'type': 'FeatureCollection', 'features': feats}, f, separators=(',', ':'))
    return len(feats)

cty = np.array([i[:5] for i in ids])
for k, (z0, z1, tol) in enumerate(LODS):
    s = shapely.set_precision(shapely.coverage_simplify(geoms, tol), 1e-6, mode='pointwise')
    nb = write_fc(os.path.join(WORK, f'lod{k}_bg.geojson'), s, [{'id': i + 1} for i in range(n)])
    lines = shapely.line_merge(shapely.intersection(shapely.boundary(s[ea]), shapely.boundary(s[eb])))
    keep = [(e, g) for e, g in enumerate(lines) if g.geom_type in ('LineString', 'MultiLineString') and g.length > 0]
    ne = write_fc(os.path.join(WORK, f'lod{k}_edge.geojson'), [g for _, g in keep], [{'id': e + 1} for e, _ in keep])
    print('lod', k, z0, z1, tol, 'verts', int(shapely.get_num_coordinates(s).sum()), 'bg', nb, 'edges', ne)
    if k == 2:
        cg = gpd.GeoDataFrame({'cty': cty}, geometry=list(s), crs=4326).dissolve('cty')

names = {}
adj = os.path.join(ROOT, 'build', 'county_names.json')
names = json.load(open(adj))
cfips = sorted(set(cty)); cidx = {f: k for k, f in enumerate(cfips)}
write_fc(os.path.join(WORK, 'counties.geojson'), [cg.geometry[f] for f in cfips], [{'id': k + 1, 'n': names.get(f, f)} for k, f in enumerate(cfips)])
write_fc(os.path.join(WORK, 'county_pts.geojson'), [cg.geometry[f].representative_point() for f in cfips], [{'id': k + 1, 'n': names.get(f, f)} for k, f in enumerate(cfips)])

# columns
p = pd.read_csv(BLOCK_POP, dtype={'GEOID20': str}); p['bg'] = p.GEOID20.str[:12]
cols = {'pop2020': p.groupby('bg')['pop'].sum()}
a = pd.read_csv(ACS_DAT, sep='|', dtype=str); a = a[a.GEO_ID.str.startswith('1500000US48')]
cols['popACS2024'] = pd.Series(a.B01003_E001.astype(float).values, index=a.GEO_ID.str[9:].values)
q = pd.read_csv(POP25, dtype={'GEOID20': str}); cols['pop2025'] = q.groupby(q.GEOID20.str[:12]).Pop2025.sum()
elections = []
for name, path in ELECTIONS:
    e = pd.read_csv(path, dtype={'GEOID20': str}); g = e.groupby(e.GEOID20.str[:12])[['D', 'R']].sum()
    cols[name + '_D'] = g.D; cols[name + '_R'] = g.R; elections.append(name)
order = list(cols)
mat = np.column_stack([cols[c].reindex(ids).fillna(0).round().astype('<i4').values for c in order])
mat.T.copy().tofile(os.path.join(DATA, 'columns.bin'))

def ranges(v):
    v = sorted(v); out = []; st = pv = v[0]
    for x in v[1:]:
        if x == pv + 1: pv = x; continue
        out.append(f'{st}-{pv}' if pv > st else f'{st}'); st = pv = x
    out.append(f'{st}-{pv}' if pv > st else f'{st}'); return ','.join(out)
p['suf'] = p.GEOID20.str[12:].astype(int)
blk = p.groupby('bg').suf.apply(lambda v: ranges(v.tolist())).reindex(ids).tolist()
units = {'n': n, 'ids': ids, 'county': [cidx[c] for c in cty], 'counties': [names.get(f, f) for f in cfips],
         'blk': blk, 'columns': order, 'populations': ['pop2025', 'popACS2024', 'pop2020'], 'elections': elections,
         'edges': int(len(ea)), 'lods': [[z0, z1] for z0, z1, _ in LODS]}
json.dump(units, open(os.path.join(DATA, 'units.json'), 'w'), separators=(',', ':'))
print('columns', order, mat.sum(axis=0).tolist())
