# build/places.py
# Writes data/blk_place.bin (Uint16 per block, 0 = not in any city) and data/places.json (names, index 1..).
# Cities come from the TxDOT city boundary layer (current annexations; it follows the Comptroller's layer); a block
# belongs to the city that contains its interior point. Census-designated places, which are not cities, come from
# the Census 2020 block assignment file for blocks outside every city.
# Usage: python build/places.py BAF_INCPLACE_CDP.txt st48_tx_place2020.txt cities1.geojson [cities2.geojson ...]
# The geojson files are pages of .../TxDOT_City_Boundaries/FeatureServer/0/query?where=1=1&outFields=CITY_NM,CITY_FIPS&outSR=4326&f=geojson
import sys, os, json, re, pickle, numpy as np, shapely
from shapely.geometry import shape
from collections import Counter
ROOT = os.path.join(os.path.dirname(__file__), '..'); DATA = os.path.join(ROOT, 'data')
g = np.fromfile(os.path.join(DATA, 'blk_geoid.bin'), dtype='<f8').astype('i8')
ids, geoms = pickle.load(open(os.path.join(ROOT, 'build', 'work', 'blocks_simplified.pkl'), 'rb'))
pt = dict(zip([int(x) for x in ids], shapely.point_on_surface(np.asarray(geoms))))
city = {}
for f in sys.argv[3:]:
    for ft in json.load(open(f))['features']:
        if ft['geometry']: city.setdefault(ft['properties']['CITY_NM'].strip(), []).append(shapely.make_valid(shape(ft['geometry'])))
cnames = sorted(city); polys = [shapely.union_all(city[n]) for n in cnames]
tree = shapely.STRtree(polys); P = np.array([pt[b] for b in g.tolist()], dtype=object)
qi, ti = tree.query(P, predicate='within'); cidx = np.zeros(len(g), dtype='i4'); cidx[qi] = ti + 1
cdp = {}
for ln in open(sys.argv[2], encoding='latin-1').read().splitlines()[1:]:
    f = ln.split('|')
    if f[4].endswith(' CDP'): cdp[f[2]] = (re.sub(r' CDP$', ' (CDP)', f[4]), f[8].split('~~~')[0])
dup = {n for n, c in Counter(v[0] for v in cdp.values()).items() if c > 1}
cdp = {c: (f'{n}, {k}' if n in dup else n) for c, (n, k) in cdp.items()}
pos = {int(b): k for k, b in enumerate(g.tolist())}; bc = {}
for ln in open(sys.argv[1]).read().splitlines()[1:]:
    b, p = ln.split('|')
    if p in cdp and int(b) in pos and not cidx[pos[int(b)]]: bc[pos[int(b)]] = cdp[p]
dnames = sorted(set(bc.values())); names = cnames + dnames; di = {n: len(cnames) + k + 1 for k, n in enumerate(dnames)}
out = cidx.astype('<u2')
for k, n in bc.items(): out[k] = di[n]
out.tofile(os.path.join(DATA, 'blk_place.bin')); json.dump(names, open(os.path.join(DATA, 'places.json'), 'w'), ensure_ascii=False, separators=(',', ':'))
bp = np.fromfile(os.path.join(DATA, 'blk_columns.bin'), dtype='<f4').reshape(-1, len(g))
cols = json.load(open(os.path.join(DATA, 'units.json')))['columns']
print(len(cnames), 'cities,', len(dnames), 'CDPs;', int((out > 0).sum()), 'of', len(out), 'blocks placed')
for n in ('Fort Worth', 'Keller', 'Houston', 'Celina', 'Princeton'):
    if n in names: m = out == names.index(n) + 1; print(' ', n, {c: round(float(bp[cols.index(c)][m].sum())) for c in ('pop2020', 'pop2025')})
