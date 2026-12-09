# build/elections2026.py
# Adds 2026 U.S. Senate and Governor to data/elections.bin and data/elections.json.
# Usage: python build/elections2026.py precinct_extra_races.csv county_extra_races.csv
#   (both from Bryvado/Midterms, data/published/)
# Method: the 2024-26 composite is the average of 2024 President, 2024 Senate, 2026 Governor and 2026 Senate, so
# 4 x composite - 2024 President - 2024 Senate is the two 2026 races combined, for every precinct. That is split
# between Senate and Governor with the precinct's own 2026 results where the Midterms repo has them (same precinct
# id), else with its county's, and then scaled so each county matches its reported 2026 totals.
import sys, json, os, numpy as np, pandas as pd
DATA = os.path.join(os.path.dirname(__file__), '..', 'data')
u = json.load(open(os.path.join(DATA, 'units.json'))); N = u['n']; ids = u['ids']; cols = u['columns']
c = np.fromfile(os.path.join(DATA, 'columns.bin'), dtype='<f4').reshape(len(cols), N).astype('f8')
ej = json.load(open(os.path.join(DATA, 'elections.json')))['elections']
eb = np.fromfile(os.path.join(DATA, 'elections.bin'), dtype='<f4').reshape(len(ej) * 2, N).astype('f8')
keep = [k for k, m in enumerate(ej) if m['id'] not in ('E26_SEN', 'E26_GOV')]
ej = [ej[k] for k in keep]; eb = np.vstack([eb[[2 * k, 2 * k + 1]] for k in keep])
ix = {m['id']: k for k, m in enumerate(ej)}
comb = {p: np.clip(4 * c[cols.index('COMP2426_' + p)] - eb[2 * ix['E24_PRES'] + j] - eb[2 * ix['E24_SEN'] + j], 0, None) for j, p in enumerate('DR')}
pr = pd.read_csv(sys.argv[1], dtype={'region_id': str}, usecols=['region_id', 'dem_sen26', 'rep_sen26', 'dem_gov26', 'rep_gov26'])
pr['id'] = '48' + pr.region_id.str[:3] + pr.region_id.str[3:].str.zfill(6); pr = pr.dropna().drop_duplicates('id').set_index('id').reindex(ids)
co = pd.read_csv(sys.argv[2], dtype={'region_id': str}).set_index('region_id'); cty = pd.Series([i[2:5] for i in ids])
out = {}; used = 0
for p, a, b in (('D', 'dem_sen26', 'dem_gov26'), ('R', 'rep_sen26', 'rep_gov26')):
    tot = (pr[a] + pr[b]).values; own = np.isfinite(tot) & (tot >= 20); used = max(used, int(own.sum()))
    r_cty = (co[a] / (co[a] + co[b])).reindex(cty).values
    r = np.where(own, pr[a].values / np.where(own, tot, 1), r_cty)
    sen, gov = comb[p] * r, comb[p] * (1 - r)
    for name, v, col in (('SEN', sen, a), ('GOV', gov, b)):
        est = pd.Series(v).groupby(cty.values).sum(); f = (co[col].reindex(est.index) / est.where(est > 0)).fillna(1).clip(0.5, 2)
        out[(name, p)] = v * f.reindex(cty).values
meta = [{'id': 'E26_SEN', 'year': 2026, 'group': '2026', 'label': 'U.S. Senate'}, {'id': 'E26_GOV', 'year': 2026, 'group': '2026', 'label': 'Governor'}]
rows = []
for m, name in zip(meta, ('SEN', 'GOV')):
    m['D'] = float(out[(name, 'D')].sum()); m['R'] = float(out[(name, 'R')].sum()); rows += [out[(name, 'D')], out[(name, 'R')]]
n_comp = sum(1 for m in ej if m['group'] == 'Composites')
ej = ej[:n_comp] + meta + ej[n_comp:]; eb = np.vstack([eb[:2 * n_comp], np.vstack(rows), eb[2 * n_comp:]])
eb.astype('<f4').tofile(os.path.join(DATA, 'elections.bin'))
json.dump({'n': N, 'elections': ej}, open(os.path.join(DATA, 'elections.json'), 'w'), separators=(',', ':'), ensure_ascii=False)
print('precincts split with their own 2026 results:', used, 'of', N)
for m in meta: print(m['id'], f"{m['D'] / (m['D'] + m['R']):.2%}", round(m['D'] + m['R']))
print('reported:', f"Senate {co.dem_sen26.sum() / (co.dem_sen26.sum() + co.rep_sen26.sum()):.2%}", f"Governor {co.dem_gov26.sum() / (co.dem_gov26.sum() + co.rep_gov26.sum()):.2%}")
