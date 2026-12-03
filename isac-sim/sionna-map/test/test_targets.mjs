// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/* Sensing targets on the map: placed, edited, reloaded - and never exported into a scene.
 *
 * Runs the real sionna.js against a stubbed map (the same harness as test_rays.mjs), so the
 * node bookkeeping is exercised without WebGL.
 *
 *   node test_targets.mjs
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

function stubMap() {
  const sources = {}, layers = {};
  // Anything not named here (repaints, cursors, terrain...) answers as a no-op.
  return new Proxy({
    getSource: (id) => sources[id],
    addSource: (id, def) => { sources[id] = { ...def, setData(d) { this.data = d; } }; },
    addLayer: (def) => { layers[def.id] = def; }, getLayer: (id) => layers[id],
    removeLayer: () => {}, removeSource: () => {},
    setLayoutProperty: () => {}, setPaintProperty: () => {}, setFilter: () => {},
    on: () => {}, off: () => {}, once: () => {},
    getCenter: () => ({ lng: 77.224297, lat: 28.613109 }),
    getBounds: () => ({ getWest: () => 77.218, getSouth: () => 28.610, getEast: () => 77.231, getNorth: () => 28.616 }),
    getZoom: () => 16, project: () => ({ x: 0, y: 0 }), unproject: () => ({ lng: 0, lat: 0 }),
    queryRenderedFeatures: () => [], getStyle: () => ({ layers: [] }), getCanvas: () => ({ style: {} }),
    isStyleLoaded: () => true, addControl: () => {}, easeTo: () => {}, flyTo: () => {}, fitBounds: () => {}
  }, { get: (t, k) => (k in t ? t[k] : () => undefined) });
}

/* Markers record where they are; that is all the node code asks of them. */
class Marker {
  constructor(opts) { this.el = (opts && opts.element) || { style: {} }; this.ll = null; }
  setLngLat(ll) { this.ll = ll; return this; }
  getLngLat() { return { lng: this.ll[0], lat: this.ll[1] }; }
  addTo() { return this; }
  remove() { this.removed = true; }
  getElement() { return this.el; }
  on() { return this; }
}

const el = () => ({ style: { cssText: '' }, classList: { add() {}, remove() {}, toggle() {} },
                    appendChild() {}, addEventListener() {}, setAttribute() {} });
const sandbox = {
  document: { getElementById: () => null, createElement: el, addEventListener: () => {}, body: { appendChild() {} } },
  console, setTimeout, clearTimeout, Math, JSON, Date, maplibregl: { Marker },
  navigator: { userAgent: 'node' }, fetch: async () => ({ ok: false })
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
for (const f of ['presets.js', 'geo.js', 'sionna.js']) {
  vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), sandbox, { filename: f });
}
const SM = sandbox.SM;

const REAL_API = { home: { center: [77.224297, 28.613109] }, city: { label: 'New Delhi', heightFallbackM: 9 },
                   loadCoverage: () => null };
const api = new Proxy(REAL_API, { get: (t, k) => (k in t ? t[k] : () => undefined), has: () => true });
let lastState = null;
const RF = SM.sionna(stubMap(), api, { onState: (s) => { lastState = s; } });
RF.init();

check('a target node style exists', !!RF.NODE_STYLE.target);
check('the API exposes the target calls',
      ['setNodeTarget', 'importTargets', 'setTargetDefaults'].every((k) => typeof RF[k] === 'function'));

const ORIGIN = [77.224297, 28.613109];
RF.importManifest({ version: 1, crs: { type: 'ENU', origin_lonlat: ORIGIN },
  bbox: { min_lon: 77.218, min_lat: 28.610, max_lon: 77.231, max_lat: 28.616 },
  nodes: [{ id: 'n3', type: 'gnb', name: 'gNB-n3', lonlat: [77.2230, 28.6131], height_agl_m: 25, on: 'ground',
            rf: { freq_hz: 3.48942e9, tx_power_dbm: 43, azimuth_deg: 90, downtilt_deg: 6,
                  array: { rows: 1, cols: 4, pattern: 'tr38901', pol: 'V' } } }] });

const saved = [
  { id: 't1', name: 'Drone A', cls: 'uav-large', lonlat: [77.2245, 28.6140], height_m: 80, speed_mps: 12.8, heading_deg: 231, climb_mps: 2 },
  { id: 't2', name: 'Car', cls: 'vehicle', lonlat: [77.2238, 28.6128], height_m: 0.8, speed_mps: 10, heading_deg: 0, climb_mps: 0 },
];
RF.importTargets(saved);
let targets = lastState.nodes.filter((n) => n.type === 'target');
check('both saved targets are on the map', targets.length === 2, 'got ' + targets.length);
check('ids and names survive the round trip',
      targets.map((t) => t.id + '/' + t.name).join(',') === 't1/Drone A,t2/Car', targets.map((t) => t.id + '/' + t.name).join(','));
check('class, height and motion come through',
      targets[0].target.cls === 'uav-large' && targets[0].heightAGL === 80 && targets[0].target.heading_deg === 231
      && targets[0].target.climb_mps === 2);
check('a target carries no RF block (it is not a radio)', targets.every((t) => !t.rf));
check('the gNB still has its RF block', !!lastState.nodes.find((n) => n.type === 'gnb').rf);

RF.setNodeTarget('t2', 'cls', 'human');
RF.setNodeTarget('t2', 'speed_mps', '1.4');
RF.setNodeTarget('t2', 'azimuth_deg', 50);            // not a target field: ignored
RF.setNodeTarget('n3', 'cls', 'human');               // not a target: ignored
targets = lastState.nodes.filter((n) => n.type === 'target');
check('class and speed are edited', targets[1].target.cls === 'human' && targets[1].target.speed_mps === 1.4);
check('unknown fields are refused', !('azimuth_deg' in targets[1].target));
check('a gNB cannot be turned into a target', !lastState.nodes.find((n) => n.id === 'n3').target);

const m = RF.manifest();
check('the scene package carries no targets', m.nodes.every((n) => n.type !== 'target'),
      m.nodes.map((n) => n.type).join(','));
check('the gNB is still exported', m.nodes.some((n) => n.type === 'gnb'));

RF.importTargets(saved.slice(0, 1));
targets = lastState.nodes.filter((n) => n.type === 'target');
check('reloading replaces the targets rather than adding to them', targets.length === 1, 'got ' + targets.length);

RF.setTargetDefaults({ cls: 'agv', height: 0.5 });
const placed = RF.addNodeAt('target', [77.2240, 28.6135]);
check('a target placed from the panel gets target fields', !!placed && !!placed.target && !placed.rf);
check('a fresh target does not reuse a saved id', placed && placed.id !== 't1');

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
