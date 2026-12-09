# build/elections.py
# Adds DRA's public precinct election results (dra2020/vtd_data, Election_Data_TX) to the painter.
# Usage: python build/elections.py election_data_TX.v08.csv
# Writes data/elections.bin (Float32: Dem then Rep per contest, one value per precinct), data/elections.json
# and data/blk_weight.bin (each block's share of its precinct, used to spread precinct votes over blocks).
import sys, json, os, numpy as np, pandas as pd
DATA = os.path.join(os.path.dirname(__file__), '..', 'data')
u = json.load(open(os.path.join(DATA, 'units.json'))); N, NBLK = u['n'], u['nblk']
d = pd.read_csv(sys.argv[1], dtype={'GEOID20': str}).set_index('GEOID20').reindex(u['ids'])
assert not d.iloc[:, 1].isna().any(), 'precinct ids do not match'
OFFICE = {'PRES': 'President', 'SEN': 'U.S. Senate', 'GOV': 'Governor', 'AG': 'Attorney General', 'LTG': 'Lt. Governor', 'CMPTR': 'Comptroller',
          'TREAS': 'Comptroller', 'SCC': 'Supreme Court, all seats', 'CONG': 'U.S. House', 'COMP': 'composite'}
RANK = ['PRES', 'SEN', 'GOV', 'LTG', 'AG', 'CMPTR', 'TREAS', 'SCC', 'CONG']
keys = sorted({c[2:].rsplit('_', 1)[0] for c in d.columns if c.startswith('E_')})
out, meta = [], []
for k in keys:
    yr, off = k.split('_'); comp = off == 'COMP'
    D = d[f'E_{k}_Dem'].fillna(0).values.astype('<f4'); R = d[f'E_{k}_Rep'].fillna(0).values.astype('<f4')
    y2 = int(yr.split('-')[-1]) + 2000
    label = (f"20{yr.split('-')[0]}–{yr.split('-')[1]} DRA composite" if comp else OFFICE[off])
    meta.append({'id': 'E' + k, 'year': y2, 'group': 'Composites' if comp else str(y2), 'label': label, 'rank': -1 if comp else RANK.index(off), 'D': float(D.sum()), 'R': float(R.sum())})
    out.append((D, R))
order = sorted(range(len(meta)), key=lambda i: (meta[i]['group'] != 'Composites', -meta[i]['year'], meta[i]['rank']))
np.vstack([a for i in order for a in out[i]]).tofile(os.path.join(DATA, 'elections.bin'))
for m in meta: m.pop('rank')
json.dump({'n': N, 'elections': [meta[i] for i in order]}, open(os.path.join(DATA, 'elections.json'), 'w'), separators=(',', ':'), ensure_ascii=False)
# block weights: share of the precinct's composite votes, else of its 2020 population, else equal
bs = np.fromfile(os.path.join(DATA, 'unit_start.bin'), dtype='<u4'); cols = u['columns']
bc = np.fromfile(os.path.join(DATA, 'blk_columns.bin'), dtype='<f4').reshape(len(cols), NBLK).astype('f8')
votes = bc[cols.index('COMP2426_D')] + bc[cols.index('COMP2426_R')]; pop = bc[cols.index('pop2020')]
unit = np.repeat(np.arange(N), np.diff(bs)); cnt = np.diff(bs).astype('f8')
def share(x): t = np.add.reduceat(x, bs[:-1]); return np.where(t[unit] > 0, x / np.where(t[unit] > 0, t[unit], 1), np.nan)
w = share(votes); w = np.where(np.isnan(w), share(pop), w); w = np.where(np.isnan(w), 1 / cnt[unit], w)
assert np.allclose(np.add.reduceat(w, bs[:-1]), 1, atol=1e-6)
w.astype('<f4').tofile(os.path.join(DATA, 'blk_weight.bin'))
print(len(meta), 'contests;', [(m['id'], m['label'], round(m['D'] / (m['D'] + m['R']) * 100, 1)) for m in (meta[i] for i in order)][:6])
