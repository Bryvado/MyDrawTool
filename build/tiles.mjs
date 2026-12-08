// tiles.mjs: cut build/work/*.geojson into gzipped vector tiles.
// Writes build/work/tiles.bin (concatenated tiles) and build/work/tiles.idx (z x y offset length per line).
// Shapes were simplified per zoom band in prep.py with shared borders kept, so no simplification happens here.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import geojsonvt from 'geojson-vt';
import vtpbf from 'vt-pbf';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const WORK = path.join(ROOT, 'build', 'work');
const units = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'units.json')));
const load = f => JSON.parse(fs.readFileSync(path.join(WORK, f)));
const BBOX = [-106.66, 25.83, -93.5, 36.51];
const lon2x = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
const lat2y = (lat, z) => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z); };

const maxZ = units.lods[units.lods.length - 1][1];
const opt = (z1, tol) => ({ maxZoom: z1, indexMaxZoom: 5, indexMaxPoints: 0, tolerance: tol, extent: 4096, buffer: 64 });
const cty = geojsonvt(load('counties.geojson'), opt(maxZ, 1));
const ctyp = geojsonvt(load('county_pts.geojson'), opt(maxZ, 0));

const out = fs.openSync(path.join(WORK, 'tiles.bin'), 'w');
const idx = []; let off = 0, count = 0;
for (let k = 0; k < units.lods.length; k++) {
  const [z0, z1] = units.lods[k];
  const bg = geojsonvt(load(`lod${k}_bg.geojson`), opt(z1, 0));
  const edge = geojsonvt(load(`lod${k}_edge.geojson`), opt(z1, 0));
  for (let z = z0; z <= z1; z++) {
    const x0 = lon2x(BBOX[0], z), x1 = lon2x(BBOX[2], z), y0 = lat2y(BBOX[3], z), y1 = lat2y(BBOX[1], z);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const layers = {};
      for (const [name, index] of [['bg', bg], ['edge', edge], ['cty', cty], ['ctyp', ctyp]]) {
        const t = index.getTile(z, x, y);
        if (t && t.features.length) layers[name] = t;
      }
      if (!layers.bg && !layers.cty) continue;
      const buf = zlib.gzipSync(Buffer.from(vtpbf.fromGeojsonVt(layers, { version: 2 })), { level: 9 });
      fs.writeSync(out, buf); idx.push(`${z} ${x} ${y} ${off} ${buf.length}`); off += buf.length; count++;
    }
    console.log('zoom', z, 'tiles so far', count, 'MB', (off / 1e6).toFixed(1));
  }
}
fs.closeSync(out);
fs.writeFileSync(path.join(WORK, 'tiles.idx'), idx.join('\n') + '\n');
