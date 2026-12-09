# build/composites.py
# Adds decayed composites to data/elections.bin and data/elections.json. Run after elections.py and elections2026.py.
# President, U.S. Senate and Governor only. A contest's weight is TIME ** (cycles before 2026) x BALLOT ** (places
# below the top of its ballot), and President gets PRES on top of that. Weights apply to precinct vote counts, as
# DRA's composites do.
import json, os, numpy as np
BALLOT, PRES = 0.70, 1.15
YEARS = {2026: ['E26_SEN', 'E26_GOV'], 2024: ['E24_PRES', 'E24_SEN'], 2022: ['E22_GOV'], 2020: ['E20_PRES', 'E20_SEN']}
# id, label, first year, TIME. The "even" pair use the rate that puts the statewide two-party share at 50%.
MAKE = [('E22-26_HALF', '2022–26 composite, halved each cycle', 2022, 0.5), ('E20-26_HALF', '2020–26 composite, halved each cycle', 2020, 0.5),
        ('E22-26_EVEN', '2022–26 composite, decayed to even (57% a cycle)', 2022, 0.570), ('E20-26_EVEN', '2020–26 composite, decayed to even (51% a cycle)', 2020, 0.512)]
OLD = {'E22-26_DEC', 'E20-26_DEC'}
DATA = os.path.join(os.path.dirname(__file__), '..', 'data')
j = json.load(open(os.path.join(DATA, 'elections.json'))); N = j['n']; ej = j['elections']
eb = np.fromfile(os.path.join(DATA, 'elections.bin'), dtype='<f4').reshape(len(ej) * 2, N).astype('f8')
new = {m[0] for m in MAKE} | OLD; keep = [k for k, m in enumerate(ej) if m['id'] not in new]
ej = [ej[k] for k in keep]; eb = np.vstack([eb[[2 * k, 2 * k + 1]] for k in keep]); ix = {m['id']: k for k, m in enumerate(ej)}
meta, rows = [], []
for id_, label, first, TIME in MAKE:
    w = {}
    for y, ids in YEARS.items():
        if y < first: continue
        b = [TIME ** ((2026 - y) / 2) * BALLOT ** p * (PRES if i.endswith('PRES') else 1) for p, i in enumerate(ids)]
        w.update(zip(ids, b))
    tot = sum(w.values()); D = sum(eb[2 * ix[i]] * v for i, v in w.items()) / tot; R = sum(eb[2 * ix[i] + 1] * v for i, v in w.items()) / tot
    meta.append({'id': id_, 'year': 2026, 'group': 'Composites', 'label': label, 'D': float(D.sum()), 'R': float(R.sum())}); rows += [D, R]
    print(label, f"{D.sum() / (D.sum() + R.sum()):.2%}"); [print('  ', i, f"{v / tot:.1%}") for i, v in w.items()]
ej = meta + ej; eb = np.vstack([np.vstack(rows), eb])
eb.astype('<f4').tofile(os.path.join(DATA, 'elections.bin'))
json.dump({'n': N, 'elections': ej}, open(os.path.join(DATA, 'elections.json'), 'w'), separators=(',', ':'), ensure_ascii=False)
