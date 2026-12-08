"""columns.py: write block-level and block-group-level data columns (Float32).

Writes data/blk_columns.bin, data/blk_suffix.bin, data/bg_start.bin, data/columns.bin and updates data/units.json.
Block-group values are exact sums of the block values, so splitting a block group never shifts a total.

Usage: python build/columns.py BLOCK_POP_CSV ACS_B01003_DAT POP2025_CSV NAME=election.csv [NAME=election.csv ...]
"""
import sys, os, json
import numpy as np, pandas as pd

BLOCK_POP, ACS_DAT, POP25 = sys.argv[1:4]
ELECTIONS = [a.split('=') for a in sys.argv[4:]]
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); DATA = os.path.join(ROOT, 'data')
units = json.load(open(os.path.join(DATA, 'units.json'))); ids = units['ids']

p = pd.read_csv(BLOCK_POP, dtype={'GEOID20': str}).sort_values('GEOID20').reset_index(drop=True)
p['bg'] = p.GEOID20.str[:12]
starts = np.r_[0, np.where(p.bg.values[1:] != p.bg.values[:-1])[0] + 1, len(p)]
assert p.bg.values[starts[:-1]].tolist() == ids, 'blocks do not line up with units.json'
cols = {'pop2020': p['pop'].astype(float).values}
a = pd.read_csv(ACS_DAT, sep='|', dtype=str); a = a[a.GEO_ID.str.startswith('1500000US48')]
acs = pd.Series(a.B01003_E001.astype(float).values, index=a.GEO_ID.str[9:].values)
bg20 = p.groupby('bg')['pop'].transform('sum').values; nb = p.groupby('bg')['pop'].transform('size').values
share = np.where(bg20 > 0, p['pop'].values / np.where(bg20 > 0, bg20, 1), 1.0 / nb)
cols['popACS2024'] = p.bg.map(acs).fillna(0).values * share
q = pd.read_csv(POP25, dtype={'GEOID20': str}).set_index('GEOID20').Pop2025
cols['pop2025'] = p.GEOID20.map(q).fillna(0).astype(float).values
elections = []
for name, path in ELECTIONS:
    e = pd.read_csv(path, dtype={'GEOID20': str}).set_index('GEOID20')
    cols[name + '_D'] = p.GEOID20.map(e.D).fillna(0).values; cols[name + '_R'] = p.GEOID20.map(e.R).fillna(0).values; elections.append(name)
order = list(cols)
blk = np.vstack([cols[c].astype('<f4') for c in order])
blk.tofile(os.path.join(DATA, 'blk_columns.bin'))
bgm = np.vstack([np.add.reduceat(blk[k].astype('f8'), starts[:-1]).astype('<f4') for k in range(len(order))])
bgm.tofile(os.path.join(DATA, 'columns.bin'))
p.GEOID20.str[12:].astype('<u2').values.tofile(os.path.join(DATA, 'blk_suffix.bin'))
starts.astype('<u4').tofile(os.path.join(DATA, 'bg_start.bin'))
units.pop('blk', None)
units.update({'columns': order, 'populations': ['pop2025', 'popACS2024', 'pop2020'], 'elections': elections, 'nblk': int(len(p)), 'dtype': 'f4'})
json.dump(units, open(os.path.join(DATA, 'units.json'), 'w'), separators=(',', ':'))
print('blocks', len(p), {c: round(float(blk[k].astype('f8').sum())) for k, c in enumerate(order)})
