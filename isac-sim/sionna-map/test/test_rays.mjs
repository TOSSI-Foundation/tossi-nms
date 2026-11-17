/* What the ray layer actually hands to the map.
 *
 * Runs the real sionna.js against a stubbed map, so the coordinate conversion and the feature
 * construction are exercised without WebGL. That is the half most likely to be wrong: a
 * mistaken origin puts the lines hundreds of kilometres out to sea, and from the browser that
 * is indistinguishable from nothing rendering at all.
 *
 *   ../../.node/bin/node test_rays.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const SRC = path.resolve(HERE, '..', 'src');

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log('  ok    ' + name); }
  else { failures++; console.log('  FAIL  ' + name + (detail ? '  -> ' + detail : '')); }
}

/* A map that records what it is given rather than drawing it. */
function stubMap() {
  const sources = {}, layers = {}, layout = {};
  return {
    _sources: sources, _layers: layers, _layout: layout,
    getSource: (id) => sources[id],
    addSource: (id, def) => {
      sources[id] = { ...def, setData(d) { this.data = d; } };
    },
    addLayer: (def) => { layers[def.id] = def; },
    getLayer: (id) => layers[id],
    setLayoutProperty: (id, k, v) => { layout[id] = { ...(layout[id] || {}), [k]: v }; },
    setPaintProperty: () => {},
    on: () => {}, off: () => {}, once: () => {},
    getCenter: () => ({ lng: 77.224297, lat: 28.613109 }),
    getBounds: () => ({ getWest: () => 77.218, getSouth: () => 28.610,
                        getEast: () => 77.231, getNorth: () => 28.616 }),
    getZoom: () => 16, project: () => ({ x: 0, y: 0 }), unproject: () => ({ lng: 0, lat: 0 }),
    queryRenderedFeatures: () => [], getStyle: () => ({ layers: [] }),
    isStyleLoaded: () => true, addControl: () => {}, easeTo: () => {}, flyTo: () => {}
  };
}

/* Enough of a browser for the module to load. */
/* The sandbox IS the window. geo.js writes `window.SM = ...` and then refers to a bare
 * `SM`, which only works when window is the global object - as it is in a browser and is
 * not in a plain vm context. */
const sandbox = {
  document: {
    getElementById: () => null, createElement: () => ({ style: {}, classList: { add() {}, remove() {} },
      appendChild() {}, addEventListener() {}, setAttribute() {} }),
    addEventListener: () => {}, body: { appendChild() {} }
  },
  console, setTimeout, clearTimeout, Math, JSON, Date,
  navigator: { userAgent: 'node' }, fetch: async () => ({ ok: false })
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

for (const f of ['presets.js', 'geo.js', 'sionna.js']) {
  vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), sandbox, { filename: f });
}
const SM = sandbox.SM;
check('the module loaded', !!SM && typeof SM.sionna === 'function');
check('geo helpers loaded', !!SM.geo && typeof SM.geo.fromENU === 'function');

const map = stubMap();

/* init() touches a wide slice of the host API and none of it matters here, so anything not
 * named explicitly answers as a no-op rather than being enumerated and kept in step. */
const REAL_API = { home: { center: [77.224297, 28.613109] }, loadCoverage: () => null };
const api = new Proxy(REAL_API, {
  get: (t, k) => (k in t ? t[k] : () => undefined),
  has: () => true
});

const RF = SM.sionna(map, api, {});
RF.init();

check('exposes setRays / clearRays / showRays',
      ['setRays', 'clearRays', 'showRays'].every((k) => typeof RF[k] === 'function'));
check('a rays source was added', !!map.getSource('rays'));
check('a bounce source was added', !!map.getSource('ray-bounces'));
check('line layers were added', !!map.getLayer('rays-line') && !!map.getLayer('rays-casing'));
check('bounce layer was added', !!map.getLayer('ray-bounces-dot'));

/* The two paths from the recorded New Delhi solve, verbatim. */
const ORIGIN = [77.224297, 28.613109];
const PATHS = [
  { share: 0.7615, gain_db: -125.74, bounces: 2, los: false, delay_s: 0.0,
    kinds: ['refraction', 'refraction'],
    points: [[515.83, -20.0, 43.0], [502.18, -19.29, 40.0], [497.86, -19.06, 39.05],
             [326.92, -10.14, 1.5]] },
  { share: 0.2385, gain_db: -130.78, bounces: 3, los: false, delay_s: 2.218e-9,
    kinds: ['refraction', 'refraction', 'specular'],
    points: [[515.83, -20.0, 43.0], [503.1, -19.33, 40.0], [497.86, -19.06, 38.77],
             [333.29, -10.47, 0.0], [326.92, -10.14, 1.5]] }
];

const n = RF.setRays(PATHS, ORIGIN);
check('setRays reports both paths', n === 2, 'got ' + n);

const rays = map.getSource('rays').data;
check('two line features', rays.features.length === 2, 'got ' + rays.features.length);
check('first line has four points', rays.features[0].geometry.coordinates.length === 4);
check('second line has five points', rays.features[1].geometry.coordinates.length === 5);

/* The conversion. Every vertex has to land on the scene, not in the sea. */
const BBOX = { minLon: 77.218016, maxLon: 77.230579, minLat: 28.610310, maxLat: 28.615908 };
const padLon = (BBOX.maxLon - BBOX.minLon) * 0.25;
const padLat = (BBOX.maxLat - BBOX.minLat) * 0.25;
let inside = true, sample = null;
for (const f of rays.features) {
  for (const [lon, lat] of f.geometry.coordinates) {
    if (!(lon >= BBOX.minLon - padLon && lon <= BBOX.maxLon + padLon &&
          lat >= BBOX.minLat - padLat && lat <= BBOX.maxLat + padLat)) {
      inside = false; sample = [lon, lat];
    }
  }
}
check('every vertex lands on the scene', inside, sample ? JSON.stringify(sample) : '');

/* Against the same formula the Python check used. */
const [lon0, lat0] = ORIGIN;
const mPerDegLon = 111320 * Math.cos((lat0 * Math.PI) / 180);
const expLon = lon0 + 515.83 / mPerDegLon;
const expLat = lat0 + -20.0 / 111320;
const got = rays.features[0].geometry.coordinates[0];
check('the transmitter converts to the expected lon/lat',
      Math.abs(got[0] - expLon) < 1e-9 && Math.abs(got[1] - expLat) < 1e-9,
      JSON.stringify(got));

const p0 = rays.features[0].properties;
check('properties carry share, gain and bounces',
      p0.share === 0.7615 && p0.gain_db === -125.74 && p0.bounces === 2);
check('line-of-sight is carried', p0.los === false);
check('the bounce kinds are carried', p0.kinds === 'refraction -> refraction', p0.kinds);
check('the delay is carried in nanoseconds',
      rays.features[1].properties.delay_ns === 2.22,
      String(rays.features[1].properties.delay_ns));

/* A dot per bounce, and only per bounce - the endpoints are devices. */
const dots = map.getSource('ray-bounces').data;
check('one dot per bounce, endpoints excluded', dots.features.length === 5,
      'got ' + dots.features.length);
check('a dot carries what happened there',
      dots.features.map((d) => d.properties.kind).join(',') ===
      'refraction,refraction,refraction,refraction,specular',
      dots.features.map((d) => d.properties.kind).join(','));
check('the ground reflection kept its zero height',
      dots.features.some((d) => d.properties.height_m === 0));

/* Visibility, and clearing. */
RF.showRays(false);
check('hiding sets every layer to none',
      ['rays-casing', 'rays-line', 'ray-bounces-dot']
        .every((id) => map._layout[id] && map._layout[id].visibility === 'none'));
RF.showRays(true);
check('showing sets them back',
      map._layout['rays-line'].visibility === 'visible');

RF.clearRays();
check('clearing empties both sources',
      map.getSource('rays').data.features.length === 0 &&
      map.getSource('ray-bounces').data.features.length === 0);

/* A path with nothing in it must not produce a one-point line. */
RF.setRays([{ share: 1, points: [[0, 0, 0]], kinds: [] }], ORIGIN);
check('a single-point path is skipped', map.getSource('rays').data.features.length === 0);

/* A direct path: two points, no bounce dots. */
RF.setRays([{ share: 1, los: true, bounces: 0, kinds: [],
              points: [[515.83, -20, 43], [326.92, -10.14, 1.5]] }], ORIGIN);
check('a direct path draws one line and no dots',
      map.getSource('rays').data.features.length === 1 &&
      map.getSource('ray-bounces').data.features.length === 0);
check('a direct path is marked line-of-sight',
      map.getSource('rays').data.features[0].properties.los === true);

console.log('');
console.log(failures ? '  ' + failures + ' FAILED' : '  all checks passed');
process.exit(failures ? 1 : 0);
