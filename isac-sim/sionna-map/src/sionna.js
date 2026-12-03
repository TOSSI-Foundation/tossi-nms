// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/* sionna.js — RF-design tools that turn the map into a Sionna scene spec.
 *
 * Produces a "Scene Manifest" (see SIONNA_INTEGRATION_PLAN.md): a selected area,
 * building edits/overrides, imported custom models, and node placements
 * (gNB / RAN tower / UE) with both lon/lat and local ENU-metre coordinates.
 * The Python scene builder consumes this manifest to emit a Mitsuba/Sionna scene.
 */
window.SM = window.SM || {};

/* Where a path stops mattering to a link budget. Forty paths at this share would still be twenty
   decibels down on a single dominant one, so below it a ray is drawn as present rather than as
   contributing - neon magenta, which is the one hue a street basemap never uses. */
const WEAK_SHARE = 0.01;

/* The caption under the coverage overlay.
 *
 * Kept out of main.js so it can be tested without a DOM. It was a closure in there, and a
 * caption nobody could test had been wrong in two ways at once: it labelled every metric "dB",
 * including RSS, which is a power and not a ratio; and it quoted cells reached by any ray at
 * all as though that were coverage.
 */
SM.coverageSummary = function (ov, s, metric) {
  if (!s) return 'Coverage overlay loaded.';
  ov = ov || {};
  const labels = { path_gain: 'Path gain', rss: 'RSS', sinr: 'SINR' };
  /* The unit the solve says it used. Guessing it from the metric name is how RSS came to be
     captioned in dB while every other RSS in the platform was dBm - thirty decibels apart. */
  const unit = ((ov.units || {})[metric]) || 'dB';
  let txt = (labels[metric] || metric) + ': '
    + (s.covered_cells || 0) + '/' + (s.total_cells || 0) + ' cells reached';

  /* Reached is not covered. A cell a ray arrived at with -130 dBm is not somewhere a UE
     works, and quoting the first as the second is how a map reads as finished. */
  const band = (s.coverage || {})[metric];
  if (band && band.fraction_of_area != null) {
    txt += ', ' + (100 * band.fraction_of_area).toFixed(1) + '% of area \u2265 '
         + band.threshold_db + ' ' + (band.unit || unit);
  }

  const scale = (ov.scales || {})[metric];
  if (scale) txt += ', scale ' + scale[0] + '..' + scale[1] + ' ' + unit;

  const c = ov.contested;
  if (c && c.served) {
    /* How much of the map has been sampled well enough to judge is part of the answer.
       Without it a contested figure reads as finished when it is not. */
    txt += ' \u2014 contested ' + (100 * c.cells / c.served).toFixed(1) + '% at '
         + c.margin_db + ' dB';
    if (c.judgeable_fraction != null && c.judgeable_fraction < 0.9) {
      txt += ', but only ' + Math.round(100 * c.judgeable_fraction)
           + '% of it has been reached by more than one transmitter';
    }
  }
  return txt;
};

SM.sionna = function (map, api, hooks) {
  hooks = hooks || {};
  const NODE_STYLE = {
    gnb:   { color: '#ff4d4f', label: 'gNB',   defAGL: 25 },
    tower: { color: '#e8b04b', label: 'Tower', defAGL: 30 },
    ue:    { color: '#22d3ee', label: 'UE',    defAGL: 1.5 },
    /* Something to sense (ISAC): a drone, a person, a vehicle. Not a radio - it carries no RF
     * block and is never exported into a scene package; the Sensing tab keeps targets in the
     * scene's own targets.json, so moving one never needs a rebuild. */
    target: { color: '#d946ef', label: 'Target', defAGL: 60 }
  };
  const TARGET_DEFAULTS = { cls: 'uav-small', speed_mps: 10, heading_deg: 0, climb_mps: 0, turn_dps: 0, rcs_dbsm: 0,
                            route: null, route_loop: false, bank: false };
  const TARGET_COLOR = '#d946ef';
  // The target whose waypoint route is being drawn ('target-route' mode), if any.
  let targetRouteFor = null;
  // What the next click in 'target' mode places: the host's chosen kind, at that kind's height.
  const nextTarget = { cls: 'uav-small', height: NODE_STYLE.target.defAGL };
  /* A path a UE walks, in its own colour: drawn in the UE's cyan it was impossible to tell
   * the route from the UEs standing on it. */
  const ROUTE_COLOR = '#a78bfa';

  // #2 default RF config for gNB/tower nodes (editable per node in the UI)
  const state = {
    /* Routes stand on their own. Drawing one used to conjure a UE at its start, which put
     * a UE where the user had not asked for one; now a path is just a path and the user
     * places UEs on it — or not. */
    bbox: null, nodes: [], routes: [], edits: [], models: [], customBuildings: [], mode: null,
    pendingModel: null,      // mesh chosen for the next "place model" click
    /* The measured site model the buildings come from ({id, name}), or null for Overture.
       Part of the design: a scene built on a site reopens on that site. */
    site: null,
    rf: { band: 78, freq_hz: 3.48942e9, array: { rows: 1, cols: 4, pattern: 'tr38901', pol: 'V' }, tx_power_dbm: 43 },
    /* What the ray layers are filtered to. Two independent axes - which band of path
       strength, and which transmitter - composed by applyRayFilter(). */
    rayBand: 'all', rayTx: ''
  };
  const markers = {};        // node.id -> maplibregl.Marker
  const modelMarkers = {};   // model.id -> maplibregl.Marker
  let nid = 1, rid = 1, dragging = false, dragStart = null;
  /* The path being drawn, as a list of points. A route used to be two clicks and a
   * straight line; a walk down a street is not straight, so every click adds a corner and
   * Esc (or a click back on the last one) ends it. */
  let routeDraft = [], routeCursor = null, snapPoint = null;

  // ---- selection-box + custom-building source/layers (called once after map load) ----
  function init() {
    if (!map.getSource('sel')) {
      map.addSource('sel', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'sel-fill', type: 'fill', source: 'sel',
        paint: { 'fill-color': '#0EA5C6', 'fill-opacity': 0.16 } });
      /* Solid and a little heavier, with a soft casing under it. A thin dash on a city
         basemap is the least visible line on screen, and it is marking the edge of
         everything the scene is. */
      map.addLayer({ id: 'sel-halo', type: 'line', source: 'sel',
        paint: { 'line-color': '#0B141A', 'line-width': 5, 'line-opacity': 0.18, 'line-blur': 2 } });
      map.addLayer({ id: 'sel-line', type: 'line', source: 'sel',
        paint: { 'line-color': '#0B8FA8', 'line-width': 3, 'line-opacity': 1 } });
    }

    if (!map.getSource('ho-arc')) {
      /* The handover arc: source cell -> target cell, with a handset moving along it.
       *
       * Dashed and curved so it does not read as a physical link between the two towers.
       * A handover is a device changing cell, not a cable, and a straight solid line is
       * exactly how a backhaul is drawn everywhere else. */
      map.addSource('ho-arc', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'ho-arc-casing', source: 'ho-arc', type: 'line',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#0B141A', 'line-width': 7, 'line-opacity': 0.35, 'line-blur': 2 }
      });
      map.addLayer({
        id: 'ho-arc-line', source: 'ho-arc', type: 'line',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#d4836d',
          'line-width': 3,
          'line-opacity': 0.95,
          /* Dash length in line-widths, so the pattern holds its shape as the line
             thickens; the offset is animated to make the dashes crawl toward the target. */
          'line-dasharray': [2, 2]
        }
      });
    }

    if (!map.getSource('rays')) {
      /* Ray paths from a solve: one line per path, transmitter to receiver through every
       * bounce the tracer recorded.
       *
       * These are the ground track. Each point carries a height in the data - a wall
       * crossing at 40 m, a ground reflection at 0 - and a MapLibre line has nowhere to put
       * it, so two paths that differ only in height draw on top of each other. What the
       * track does show is which buildings the energy went through, which is the question
       * a gain figure cannot answer.
       *
       * Casing under colour, because a thin bright line over a city basemap is close to
       * invisible. Width and colour both follow the share of power the path carries, so the
       * one doing the work reads first. */
      map.addSource('rays', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'rays-casing', source: 'rays', type: 'line',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#0B141A',
          /* No casing on the backdrop: the dark halo is what lifts a line off the basemap,
             and giving it to 15 background rays buried the 2 live ones. */
          'line-opacity': ['case', ['==', ['get', 'bg'], true], 0.10, 0.45],
          'line-blur': 1.5,
          /* From 4.5 rather than 3.5: this is the dark casing that lifts the line off the
             basemap, and a weak path needs it more than a strong one does. */
          'line-width': ['case',
            ['<', ['get', 'share'], WEAK_SHARE], 3,
            ['interpolate', ['linear'], ['get', 'share'], 0, 4.5, 1, 9]]
        }
      });
      map.addLayer({
        id: 'rays-line', source: 'rays', type: 'line',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          /* An unobstructed path is the one worth spotting at a glance, so it gets its own
           * colour rather than a place on the strength ramp. */
          /* Three bands, not one ramp. Below a percent a path carries nothing a link budget
             would notice, and at those shares the width ramp cannot separate them anyway - one
             at 0.0002 and one at 0.008 are forty times apart in energy and identical in pixels.
             Slate blue says "real, traced, carrying nothing"; the amber ramp above it is
             unchanged, so the picture a reader already knows does not shift. */
          'line-color': ['case',
            ['==', ['get', 'bg'], true], '#7C8FA0',
            ['==', ['get', 'los'], true], '#22d3ee',
            ['<', ['get', 'share'], WEAK_SHARE], '#ff2bd6',
            ['interpolate', ['linear'], ['get', 'share'],
              0, '#e08b3a', 0.5, '#f59e0b', 1, '#fbbf24']],
          'line-opacity': ['case',
            /* Neon at half opacity is a muddy pink. These stay subordinate by being thin, not
               by being faded - the colour is the whole point of them. */
            ['<', ['get', 'share'], WEAK_SHARE], 0.85,
            ['interpolate', ['linear'], ['get', 'share'], 0, 0.8, 1, 1]],
          'line-width': ['case',
            ['<', ['get', 'share'], WEAK_SHARE], 1.6,
            ['interpolate', ['linear'], ['get', 'share'], 0, 2.4, 1, 5.5]]
        }
      });
      map.addSource('ray-bounces', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'ray-bounces-dot', source: 'ray-bounces', type: 'circle',
        paint: {
          'circle-radius': 3.4,
          'circle-color': ['match', ['get', 'kind'],
                            'specular', '#f59e0b', 'refraction', '#a855f7',
                            'diffraction', '#22c55e', 'diffuse', '#ec4899', '#94a3b8'],
          'circle-stroke-color': '#0B141A', 'circle-stroke-width': 1, 'circle-opacity': 0.9
        }
      });
    }
    if (!map.getSource('sense-marks')) {
      /* What a sensing run placed on the map: where the radar put each detection (only a 2-D
       * panel measures enough for a position) and the tracks it kept. White ring: a target's
       * detection; grey: a background mover's; amber: a false alarm. Tracks are cyan lines. */
      map.addSource('sense-marks', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'sense-tracks', source: 'sense-marks', type: 'line',
        filter: ['all', ['==', ['geometry-type'], 'LineString'], ['!=', ['get', 'ring'], true],
                 ['!=', ['get', 'trail'], true]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': ['case', ['==', ['get', 'falseTrack'], true], '#f59e0b', '#22d3ee'],
                 'line-width': ['case', ['==', ['get', 'falseTrack'], true], 2, 3], 'line-opacity': 0.9 }
      });
      map.addLayer({
        id: 'sense-rings', source: 'sense-marks', type: 'line',
        filter: ['all', ['==', ['geometry-type'], 'LineString'], ['==', ['get', 'ring'], true]],
        paint: { 'line-color': ['coalesce', ['get', 'color'], '#f5f5f5'], 'line-width': 1.4,
                 'line-opacity': 0.8, 'line-dasharray': [2, 2] }
      });
      map.addLayer({
        id: 'sense-ring-dots', source: 'sense-marks', type: 'circle',
        filter: ['all', ['==', ['geometry-type'], 'Point'], ['==', ['get', 'ringDot'], true]],
        paint: { 'circle-radius': 2.6, 'circle-color': ['coalesce', ['get', 'color'], '#f5f5f5'],
                 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 0.8 }
      });
      /* The truth, for comparison: where each target (red) and background mover (grey) really
         is in the frame shown, and the path it took over the run. */
      map.addLayer({
        id: 'sense-trails', source: 'sense-marks', type: 'line',
        filter: ['all', ['==', ['geometry-type'], 'LineString'], ['==', ['get', 'trail'], true]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': ['coalesce', ['get', 'color'], ['case', ['==', ['get', 'mover'], true], '#9ca3af', '#ff4d4f']],
                 'line-width': 1.8, 'line-opacity': 0.85 }
      });
      map.addLayer({
        id: 'sense-truth', source: 'sense-marks', type: 'circle',
        filter: ['all', ['==', ['geometry-type'], 'Point'], ['==', ['get', 'truth'], true]],
        paint: { 'circle-radius': ['case', ['==', ['get', 'selected'], true], 9, ['==', ['get', 'mover'], true], 3.5, 5.5],
                 'circle-color': ['coalesce', ['get', 'color'], ['case', ['==', ['get', 'mover'], true], '#9ca3af', '#ff4d4f']],
                 'circle-stroke-color': ['case', ['==', ['get', 'selected'], true], '#eda100', '#ffffff'],
                 'circle-stroke-width': ['case', ['==', ['get', 'selected'], true], 3, 1.2] }
      });
      /* A target clicked on the map is the one the Sensing tab inspects. */
      map.on('click', 'sense-truth', function (e) {
        const f = e.features && e.features[0];
        if (f && !f.properties.mover) window.dispatchEvent(new CustomEvent('sk-sense-pick', { detail: f.properties.label }));
      });
      map.on('mouseenter', 'sense-truth', function () { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', 'sense-truth', function () { map.getCanvas().style.cursor = ''; });
      map.addLayer({
        id: 'sense-dets', source: 'sense-marks', type: 'circle',
        filter: ['all', ['==', ['geometry-type'], 'Point'], ['!=', ['get', 'truth'], true], ['!=', ['get', 'ringDot'], true]],
        paint: {
          'circle-radius': 6, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-width': 2.5,
          'circle-stroke-color': ['match', ['get', 'kind'], 'target', '#ffffff', 'mover', '#9ca3af', '#f59e0b']
        }
      });
    }
    if (!map.getSource('custom-buildings')) {
      // User-imported / user-added buildings, extruded and shown in teal so they stand out.
      map.addSource('custom-buildings', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'custom-buildings-3d', source: 'custom-buildings', type: 'fill-extrusion',
        paint: {
          // Blue redrawn, green drawn from nothing, red uploaded as a model.
          'fill-extrusion-color': ['match', ['get', 'kind'],
                                   'replaced', SM.EDIT_COLORS.replaced,
                                   'model', SM.EDIT_COLORS.model,
                                   SM.EDIT_COLORS.drawn],
          'fill-extrusion-height': ['coalesce', ['get', 'height'], 9],
          'fill-extrusion-base': ['coalesce', ['get', 'min_height'], 0],
          'fill-extrusion-opacity': 0.85, 'fill-extrusion-vertical-gradient': true
        },
        // Footprints whose model is drawn by its own mesh layer are handled below.
        filter: ['!=', ['get', 'mesh'], 1]
      });
      /* A model drawn as real geometry still needs a footprint in the map: that is what a
       * click lands on, since a custom WebGL layer cannot be hit-tested. It is kept at the
       * faintest opacity the engine will draw — invisible in practice, still clickable.
       * Its own layer because fill-extrusion-opacity cannot vary per feature. */
      map.addLayer({
        id: 'custom-buildings-mesh', source: 'custom-buildings', type: 'fill-extrusion',
        filter: ['==', ['get', 'mesh'], 1],
        paint: {
          'fill-extrusion-color': SM.EDIT_COLORS.model,
          'fill-extrusion-height': ['coalesce', ['get', 'height'], 9],
          'fill-extrusion-base': ['coalesce', ['get', 'min_height'], 0],
          'fill-extrusion-opacity': 0.02
        }
      });
      // A building the user drew is a building: same click card as any other, bound here
      // rather than in mapcore because this is where the layers come into existence.
      if (api.attachBuildingCard) {
        api.attachBuildingCard('custom-buildings-3d');
        api.attachBuildingCard('custom-buildings-mesh');
      }
    }
    if (!map.getSource('heights-3d')) {
      /* Things that fly, at their height: each target a small box at its height above the ground on
         a thin stem, and in a sensing result the true position (and its trail, one box per frame)
         at the height it really had. MapLibre extrudes from the ground under the feature. */
      map.addSource('heights-3d', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'heights-3d', type: 'fill-extrusion', source: 'heights-3d',
        paint: { 'fill-extrusion-color': ['get', 'color'], 'fill-extrusion-height': ['get', 'top'],
                 'fill-extrusion-base': ['get', 'base'], 'fill-extrusion-opacity': 0.9 } });
    }
    if (!map.getSource('routes')) {
      // #8 UE mobility routes (start -> end lines)
      map.addSource('routes', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      /* Two line layers, not one with a data-driven dash: line-dasharray takes a constant
       * only, and an expression there makes the whole layer invalid — silently taking the
       * dot layer with it. */
      map.addLayer({ id: 'routes-line', type: 'line', source: 'routes',
        filter: ['all', ['!=', ['geometry-type'], 'Point'], ['!=', ['get', 'draft'], 1], ['!=', ['get', 'troute'], 1]],
        paint: { 'line-color': ROUTE_COLOR, 'line-width': 3 } });
      /* A target's waypoint route: its own colour, dashed so it reads as a flight path, and a dot
         at each waypoint labelled with its height above the ground. */
      map.addLayer({ id: 'target-routes-line', type: 'line', source: 'routes',
        filter: ['all', ['!=', ['geometry-type'], 'Point'], ['==', ['get', 'troute'], 1]],
        paint: { 'line-color': TARGET_COLOR, 'line-width': 2.5, 'line-dasharray': [3, 1.5] } });
      map.addLayer({ id: 'target-routes-dot', type: 'circle', source: 'routes',
        filter: ['==', ['get', 'twp'], 1],
        paint: { 'circle-radius': 4.5, 'circle-color': '#ffffff', 'circle-stroke-color': TARGET_COLOR,
                 'circle-stroke-width': 2.2 } });
      map.addLayer({ id: 'target-routes-label', type: 'symbol', source: 'routes',
        filter: ['==', ['get', 'twp'], 1],
        layout: { 'text-field': ['get', 'label'], 'text-size': 11, 'text-offset': [0, -1.1], 'text-allow-overlap': true,
                  'text-font': basemapFont() },
        paint: { 'text-color': '#4a044e', 'text-halo-color': '#ffffff', 'text-halo-width': 1.4 } });
      map.addLayer({ id: 'routes-draft', type: 'line', source: 'routes',
        filter: ['all', ['!=', ['geometry-type'], 'Point'], ['==', ['get', 'draft'], 1]],
        paint: { 'line-color': ROUTE_COLOR, 'line-width': 2.5, 'line-dasharray': [2, 1.4] } });
      /* Both ends marked, not just the start: a path needs to say where it finishes. */
      // The end a dragged UE is about to land on.
      map.addLayer({ id: 'routes-snap', type: 'circle', source: 'routes',
        filter: ['==', ['get', 'snap'], 1],
        paint: { 'circle-radius': 11, 'circle-color': ROUTE_COLOR, 'circle-opacity': 0.28,
                 'circle-stroke-color': ROUTE_COLOR, 'circle-stroke-width': 2 } });
      map.addLayer({ id: 'routes-dot', type: 'circle', source: 'routes',
        filter: ['all', ['==', ['geometry-type'], 'Point'], ['!=', ['get', 'snap'], 1], ['!=', ['get', 'twp'], 1]],
        paint: { 'circle-radius': ['case', ['==', ['get', 'end'], 1], 6.5, 5.5],
                 'circle-color': ['case', ['==', ['get', 'end'], 1], ROUTE_COLOR, '#ffffff'],
                 'circle-stroke-color': ROUTE_COLOR, 'circle-stroke-width': 2.5 } });
    }
    /* A height set on the map is a scene edit: mirror it into building_edits so the
     * Python builder extrudes the same value the user is looking at. One handler covers
     * both entry points — the click card and the Buildings tool. */
    api.setHeightOverrideHandler((all) => {
      /* Rebuilt wholesale from the map's current edits rather than patched entry by entry:
       * permanent and session edits both belong here, and replacing the whole set cannot
       * drift out of step with what is on screen. Covers every op — a removed or replaced
       * building has to reach the scene builder too, not just a changed height. */
      const MINE = { set_height: 1, delete: 1, replace_with_model: 1, replace_with_building: 1 };
      state.edits = state.edits.filter((e) => !MINE[e.op]).concat(
        Object.keys(all).map((id) => Object.assign({ overture_id: id }, all[id])));
      renderReplacementMarkers();
      updateCustomSource();
      emit();
    });

    /* The leg to the cursor, so the next corner is visible before it is placed. */
  map.on('mousemove', (e) => {
    if ((state.mode !== 'route' && state.mode !== 'target-route') || !routeDraft.length) return;
    routeCursor = [e.lngLat.lng, e.lngLat.lat];
    renderRoutes();
  });
  document.addEventListener('keydown', (e) => {
    if ((state.mode !== 'route' && state.mode !== 'target-route') || !routeDraft.length) return;
    if (e.key === 'Escape') { e.preventDefault(); finishRoute(); }
  });

  map.on('mousedown', onDown);
    map.on('mousemove', onMove);
    map.on('mouseup', onUp);
    map.on('click', onClick);
  }

  /* A building replaced by a mesh shows a marker where that mesh will stand. The mesh
   * itself only becomes geometry when the Python builder loads it, so this is the honest
   * placeholder — it says "something of yours goes here" without pretending to render it. */
  const replaceMarkers = {};
  function renderReplacementMarkers() {
    const want = {};
    state.edits.forEach((e) => {
      if (e.op === 'replace_with_model' && e.anchor_lonlat) want[e.overture_id] = e;
    });
    Object.keys(replaceMarkers).forEach((id) => {
      if (!want[id]) { replaceMarkers[id].remove(); delete replaceMarkers[id]; }
    });
    Object.keys(want).forEach((id) => {
      if (replaceMarkers[id]) { replaceMarkers[id].setLngLat(want[id].anchor_lonlat); return; }
      const el = document.createElement('div');
      el.style.cssText = 'width:15px;height:15px;border:2px solid #fff;background:#a78bfa;' +
        'transform:rotate(45deg);box-shadow:0 0 0 2px rgba(0,0,0,.4)';
      el.title = 'replaced by ' + want[id].model;
      replaceMarkers[id] = new maplibregl.Marker({ element: el })
        .setLngLat(want[id].anchor_lonlat).addTo(map);
    });
  }

  /* Buildings the user drew over one they replaced. Derived from the edit list rather
   * than stored twice, so a replacement saved in an earlier session reappears the moment
   * its edit is loaded — and disappears the moment it is reset. */
  function replacementFeatures() {
    const out = [];
    state.edits.forEach((e) => {
      /* A placed model is a building too: draw its own footprint at its own height, from
       * the mesh. It used to be a marker only, which said nothing about what was placed or
       * whether it fitted. Shapes arrive asynchronously the first time; the source is
       * refreshed when they do. Unreadable files keep the marker and nothing more. */
      if (e.op === 'replace_with_model' && e.anchor_lonlat) {
        const up = e.up_axis === 'y' ? 'y' : 'z';
        const key = e.model + '|' + up;
        if (SM.modelShapes[key] === undefined) {
          SM.modelShape(e.model, up).then(() => updateCustomSource());
          return;
        }
        const sh = SM.modelShapes[key];
        if (!sh) return;
        out.push({
          type: 'Feature',
          properties: { id: 'model-' + e.overture_id, edit_id: e.overture_id, kind: 'model',
                        mesh: modelLayers[e.overture_id] ? 1 : 0,
                        height: (sh.height_m || 3) * (+e.scale > 0 ? +e.scale : 1),
                        min_height: 0, source: 'custom',
                        material: SM.MATERIALS.default },
          geometry: { type: 'Polygon',
                      coordinates: [SM.modelRing(sh, e.anchor_lonlat, e.rotation_deg, e.scale)] }
        });
        return;
      }
      if (e.op !== 'replace_with_building') return;
      // One replacement can be several closed parts — the reshaped outline plus any
      // figures drawn beside it. They share a height and are extruded as one building.
      const rings = Array.isArray(e.rings) && e.rings.length ? e.rings
        : (Array.isArray(e.ring) ? [e.ring] : []);
      rings.forEach((ring, k) => {
        if (!Array.isArray(ring) || ring.length < 3) return;
        out.push({
          type: 'Feature',
          /* edit_id is what makes this clickable: it points back at the edit the user
           * saved, so the click card can read and change the real thing rather than a
           * copy of it that nothing would ever load. */
          properties: { id: 'repl-' + e.overture_id + (k ? '-' + k : ''),
                        edit_id: e.overture_id, part: k,
                        kind: String(e.overture_id).indexOf('new-') === 0 ? 'drawn' : 'replaced',
                        height: SM.geo.round(+e.height_m || 15, 1),
                        min_height: 0, source: 'custom', material: SM.MATERIALS.default },
          geometry: { type: 'Polygon', coordinates: [ring] }
        });
      });
    });
    return out;
  }

  /* Models drawn as themselves.
   *
   * The footprint box was never the building — a real export has a notched plan, setbacks
   * and plant on the roof, and a box says none of it. Each placed model gets its own mesh
   * layer, positioned by the same anchor, rotation and scale the scene builder uses. A
   * model whose triangles cannot be had keeps the box, which is at least honest about
   * being an approximation. */
  const modelLayers = {};
  function syncModelMeshes() {
    const want = {};
    state.edits.forEach((e) => {
      if (e.op === 'replace_with_model' && e.anchor_lonlat) want[e.overture_id] = e;
    });
    Object.keys(modelLayers).forEach((id) => {
      if (want[id]) return;
      try { map.removeLayer(modelLayers[id].id); } catch (err) {}
      delete modelLayers[id];
    });
    Object.keys(want).forEach((id) => {
      const e = want[id];
      const up = e.up_axis === 'y' ? 'y' : 'z';
      const key = e.model + '|' + up;
      if (SM.modelMeshes[key] === undefined) {
        SM.modelMesh(e.model, up).then(() => { syncModelMeshes(); updateCustomSource(); });
        return;
      }
      const mesh = SM.modelMeshes[key];
      if (!mesh) return;                       // unreadable — the box stands in
      let layer = modelLayers[id];
      if (!layer) {
        layer = SM.createMeshLayer('model-mesh-' + id);
        layer.setColor([0.90, 0.21, 0.16], 1.0);      // red: a building from your model
        map.addLayer(layer);
        layer.setMesh(mesh.pos, mesh.norm);
        modelLayers[id] = layer;
      }
      layer.setPlacement(e.anchor_lonlat, e.rotation_deg || 0, e.scale || 1);
    });
    map.triggerRepaint();
  }

  function updateCustomSource() {
    syncModelMeshes();
    const s = map.getSource('custom-buildings');
    if (s) s.setData({ type: 'FeatureCollection',
                       features: state.customBuildings.concat(replacementFeatures()) });
  }

  function setSel(feature) {
    map.getSource('sel').setData(feature ? { type: 'FeatureCollection', features: [feature] } : { type: 'FeatureCollection', features: [] });
  }

  // ---- area selection (drag a rectangle) ----
  function onDown(e) {
    if (state.mode !== 'area') return;
    dragging = true; dragStart = [e.lngLat.lng, e.lngLat.lat];
    map.dragPan.disable();
    e.preventDefault();
  }
  function onMove(e) {
    if (!dragging) return;
    const b = SM.geo.bboxFromCorners(dragStart, [e.lngLat.lng, e.lngLat.lat]);
    setSel(SM.geo.bboxPolygon(b));
  }
  function onUp(e) {
    if (!dragging) return;
    dragging = false; map.dragPan.enable();
    state.bbox = SM.geo.bboxFromCorners(dragStart, [e.lngLat.lng, e.lngLat.lat]);
    setMode(null);
    emit();
  }

  // ---- node placement + building-edit click ----
  function onClick(e) {
    const m = state.mode;
    if (m === 'route' || m === 'target-route') { onRouteClick(e); return; }         // #8
    if (m === 'model') {                                     // place a user mesh here
      if (state.pendingModel) {
        addModel(state.pendingModel, [e.lngLat.lng, e.lngLat.lat], {});
        setMode(null);
      }
      return;
    }
    if (m === 'building') {                                  // drop a new building here
      addBuildingAt([e.lngLat.lng, e.lngLat.lat], hooks.newBuilding ? hooks.newBuilding() : {});
      return;                                                // stay in the tool: place several
    }
    if (m !== 'gnb' && m !== 'tower' && m !== 'ue' && m !== 'target') return;
    if (m === 'ue') {
      // Clicking on a path puts the UE on it, the same as dragging one there.
      const hit = routeNear(e.point);
      if (hit) {
        addNode({ type: 'ue', lonlat: [hit.p[0], hit.p[1]], heightAGL: 1.5,
                  on: 'ground', routeId: hit.route.id });
        return;
      }
    }
    if (m === 'gnb' && gnbFull()) { refuseGnb(); return; }
    const roof = api.buildingHeightAt(e.point);          // metres, or null
    const st = NODE_STYLE[m];
    const onWhat = roof != null ? 'building' : 'ground';
    if (m === 'target') {
      addNode({ type: 'target', lonlat: [e.lngLat.lng, e.lngLat.lat], heightAGL: nextTarget.height,
                on: 'ground', target: { cls: nextTarget.cls } });
      return;
    }
    // gNB/UE mounted on a roof sit at roof height + a small offset; towers are freestanding.
    let agl = st.defAGL;
    // A target flies (or drives) at its own height; it does not mount on the roof below it.
    if (roof != null && m !== 'tower' && m !== 'target') agl = SM.geo.round(roof + (m === 'gnb' ? 3 : 1.5), 1);
    addNode({ type: m, lonlat: [e.lngLat.lng, e.lngLat.lat], heightAGL: agl, on: onWhat });
    // The other tools stay armed to place several. This one has nothing left to place, and
    // a tool that is lit but refuses every click reads as a fault rather than a limit.
    if (m === 'gnb' && gnbFull()) setMode(null);
  }

  /* #8 — a UE route, drawn corner by corner.
   *
   * Click for each point along the path; clicking the last one again, or pressing Esc,
   * finishes it. Two points give the straight line this used to be; more give the shape
   * of the street. */
  function onRouteClick(e) {
    const p = [e.lngLat.lng, e.lngLat.lat];
    const last = routeDraft[routeDraft.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 1e-9 && Math.abs(last[1] - p[1]) < 1e-9) {
      finishRoute();
      return;
    }
    // Clicking the point just placed (within a few pixels) ends the path.
    if (last) {
      const a = map.project(last), b = map.project(p);
      if (Math.hypot(a.x - b.x, a.y - b.y) < 10) { finishRoute(); return; }
    }
    routeDraft.push(p);
    renderRoutes();
  }

  function finishRoute() {
    const pts = routeDraft.slice();
    routeDraft = []; routeCursor = null;
    if (pts.length < 2) { renderRoutes(); return; }
    if (state.mode === 'target-route' && targetRouteFor) {
      // A target's route: its waypoints at the target's height, which the panel can change per point.
      const n = state.nodes.find((x) => x.id === targetRouteFor);
      targetRouteFor = null;
      if (n && n.type === 'target') {
        n.target.route = pts.map((p) => [p[0], p[1], +n.heightAGL || 0]);
        n.target.turn_dps = 0;                       // the route sets the path
        moveTargetToRouteStart(n);
      }
      renderRoutes();
      setMode(null);
      emit();
      return;
    }
    state.routes.push({ id: 'r' + rid++, points: pts });
    renderRoutes();
    setMode(null);
    emit();
  }

  function removeRoute(id) {
    state.routes = state.routes.filter((r) => r.id !== id);
    // A UE that was following it is not on a path any more; it stays where it stands.
    state.nodes.forEach((n) => { if (n.routeId === id) n.routeId = null; });
    renderRoutes(); emit();
  }

  function cancelRoute() { routeDraft = []; routeCursor = null; renderRoutes(); }


  const SNAP_PX = 16;
  /** The point on a path nearest this screen point, if any path is close enough.
   *
   * The whole line counts, not only its ends: a UE brought onto the path anywhere lands on
   * it and follows it from there. Nothing moves on its own — a UE goes where it is put,
   * and only lands on a path when it is brought within reach of one. */
  function routeNear(screenPt) {
    let best = null, bestD = SNAP_PX;
    state.routes.forEach((r) => {
      const pts = r.points || [];
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = map.project(pts[i]), b = map.project(pts[i + 1]);
        const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((screenPt.x - a.x) * dx + (screenPt.y - a.y) * dy) / l2)) : 0;
        const px = a.x + t * dx, py = a.y + t * dy;
        const d = Math.hypot(screenPt.x - px, screenPt.y - py);
        if (d <= bestD) {
          bestD = d;
          const ll = map.unproject([px, py]);
          best = { route: r, p: [ll.lng, ll.lat] };
        }
      }
    });
    return best;
  }

  function showRouteSnap(p) { snapPoint = p || null; renderRoutes(); }

  function renderRoutes() {
    const feats = [];
    state.routes.forEach((r) => {
      const pts = r.points || [];
      if (pts.length < 2) return;
      feats.push({ type: 'Feature', properties: { id: r.id },
                   geometry: { type: 'LineString', coordinates: pts } });
      feats.push({ type: 'Feature', properties: { end: 0 },
                   geometry: { type: 'Point', coordinates: pts[0] } });
      feats.push({ type: 'Feature', properties: { end: 1 },
                   geometry: { type: 'Point', coordinates: pts[pts.length - 1] } });
    });
    // The path being drawn: dashed, with the leg to the cursor shown as it will land.
    if (routeDraft.length) {
      const live = routeCursor ? routeDraft.concat([routeCursor]) : routeDraft;
      if (live.length >= 2) {
        feats.push({ type: 'Feature', properties: { draft: 1 },
                     geometry: { type: 'LineString', coordinates: live } });
      }
      routeDraft.forEach((p, i) => feats.push({
        type: 'Feature', properties: { end: i === routeDraft.length - 1 && routeDraft.length > 1 ? 1 : 0 },
        geometry: { type: 'Point', coordinates: p } }));
    }
    if (snapPoint) {
      feats.push({ type: 'Feature', properties: { snap: 1 },
                   geometry: { type: 'Point', coordinates: snapPoint } });
    }
    state.nodes.forEach((n) => {
      const r = n.type === 'target' && n.target && n.target.route;
      if (!Array.isArray(r) || r.length < 2) return;
      const line = r.map((p) => [p[0], p[1]]);
      if (n.target.route_loop) line.push(line[0]);
      feats.push({ type: 'Feature', properties: { troute: 1, id: n.id },
                   geometry: { type: 'LineString', coordinates: line } });
      r.forEach((p, i) => feats.push({ type: 'Feature', properties: { twp: 1, label: (i + 1) + ': ' + (+p[2]).toFixed(0) + ' m' },
                                       geometry: { type: 'Point', coordinates: [p[0], p[1]] } }));
    });
    if (map.getSource('routes')) map.getSource('routes').setData({ type: 'FeatureCollection', features: feats });
  }

  /* One gNB, for now.
   *
   * The stack this drives runs a single DU, so a second gNB is a transmitter the ray tracer
   * would model and the RAN could never bring up. Placement is what is capped — a scene
   * built when more were allowed still opens with all of them, because dropping two of its
   * three transmitters on load would quietly change what the scene is.
   */
  /* Two cells, so a receiver can be handed from one to the other - the trace picks a serving
     transmitter and counts handovers, which needs somewhere to hand over to. Not unlimited:
     every transmitter is another ray trace per update, and the simulation is already the
     slow part. */
  const MAX_GNB = 2;
  function gnbCount() { return state.nodes.filter((n) => n.type === 'gnb').length; }
  function gnbFull() { return gnbCount() >= MAX_GNB; }
  function refuseGnb() {
    if (hooks.notify) {
      hooks.notify(MAX_GNB + ' gNBs at most — remove one to place it somewhere else.');
    }
    return null;
  }

  function addNode(n) {
    /* A reopened scene keeps the ids and names it was saved with (importManifest passes them):
     * per-gNB configs, handover cells and tx/rx roles are keyed by name, and renumbering on
     * every reopen turned gNB-n2 into gNB-n1 or gNB-n7 depending on what was opened before.
     * A new node, or an id already in use, still gets the next fresh one. */
    if (!n.id || state.nodes.some((o) => o.id === n.id)) {
      do { n.id = 'n' + nid++; } while (state.nodes.some((o) => o.id === n.id));
      n.name = null;
    }
    /* A kept id (a reopened scene, the saved targets put back) moves the counter past it, or the next
       node placed would be given the same id - and two targets with one id are refused on save. */
    const kept = /^n(\d+)$/.exec(n.id);
    if (kept) nid = Math.max(nid, +kept[1] + 1);
    n.name = n.name || (NODE_STYLE[n.type].label + '-' + n.id);
    if (n.type === 'target') {
      n.target = Object.assign({}, TARGET_DEFAULTS, n.target || {});
    } else if (n.type !== 'ue') {
      // #2 give each gNB/tower its own RF block (carrier/array/power from the global config)
      n.rf = { band: state.rf.band, freq_hz: state.rf.freq_hz,
        array: Object.assign({}, state.rf.array), pol: state.rf.array.pol,
        tx_power_dbm: state.rf.tx_power_dbm, azimuth_deg: 0, downtilt_deg: 6 };
    }
    state.nodes.push(n);
    const el = document.createElement('div');
    el.style.cssText = 'width:18px;height:18px;border-radius:50%;border:3px solid #fff;'
      + 'box-shadow:0 2px 6px rgba(9,26,34,.45);background:' + NODE_STYLE[n.type].color;
    // Targets are diamonds, so a radio and the thing it senses never look alike.
    if (n.type === 'target') el.style.cssText += ';width:16px;height:16px;border-radius:3px;transform:rotate(45deg)';
    const mk = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(n.lonlat).addTo(map);
    mk.getElement().title = n.name;
    if (n.type === 'ue') {
      /* Bring a UE near either end of a path and it lands exactly on it, so the walk
       * starts on the line rather than a few metres off it. */
      mk.on('drag', () => {
        const l = mk.getLngLat();
        const hit = routeNear(map.project([l.lng, l.lat]));
        if (hit) mk.setLngLat(hit.p);
        showRouteSnap(hit ? hit.p : null);
      });
      mk.on('dragend', () => {
        const l = mk.getLngLat();
        const hit = routeNear(map.project([l.lng, l.lat]));
        const p = hit ? hit.p : [l.lng, l.lat];
        if (hit) { mk.setLngLat(p); n.on = 'ground'; }
        n.lonlat = [p[0], p[1]];
        // On the path it follows it; dragged off, it is a UE standing where it was left.
        n.routeId = hit ? hit.route.id : null;
        showRouteSnap(null);
        renderRoutes(); emit();
      });
    } else {
      mk.on('dragend', () => { const p = mk.getLngLat(); n.lonlat = [p.lng, p.lat]; renderRoutes(); emit(); });
    }
    markers[n.id] = mk;
    renderRoutes();
    emit();
  }
  /* Where the channel is being computed, right now.
   *
   * Deliberately not the UE marker. The UE stays where it was placed — that is the modem,
   * and the modem does not move. What moves is the receiver the ray tracer is solving for,
   * and conflating the two would claim a phone is walking when it is sitting on a desk. */
  let liveMk = null;
  const liveTrail = [];
  function setLiveUE(enu, opts) {
    const o = opts || {};
    /* The host posts the receiver's position as soon as the publisher has one, which on a cold
       load beats the style. addSource below throws "Style is not done loading" then, and because
       this runs inside the iframe's single message listener that throw took the rest of the
       event with it - including the ray messages. A dot is per-update: skipping one costs
       nothing, the next update draws it. */
    if (map.style && typeof map.isStyleLoaded === 'function' && !map.isStyleLoaded()) return null;
    if (!enu) {
      if (liveMk) { liveMk.remove(); liveMk = null; }
      clearLiveLink();
      liveTrail.length = 0;
      if (map.getSource('livetrail')) {
        map.getSource('livetrail').setData({ type: 'FeatureCollection', features: [] });
      }
      return null;
    }
    const org = state.origin || (state.bbox ? SM.geo.bboxCenter(state.bbox) : api.home.center);
    const ll = SM.geo.fromENU(enu[0], enu[1], org[0], org[1]);
    if (!liveMk) {
      const el = document.createElement('div');
      el.className = 'live-rx';
      el.title = 'Where the channel is being traced';
      // The reading rides with the dot. Looking away from the map to find out how the link
      // is doing is the thing the map should be saving you.
      const tag = document.createElement('span');
      tag.className = 'live-rx-tag';
      el.appendChild(tag);
      liveMk = new maplibregl.Marker({ element: el }).setLngLat(ll).addTo(map);
    } else {
      liveMk.setLngLat(ll);
    }
    // A short tail, so the direction of travel is visible between one update and the next.
    liveTrail.push(ll);
    while (liveTrail.length > (o.trail || 40)) liveTrail.shift();
    if (!map.getSource('livetrail')) {
      map.addSource('livetrail', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'livetrail-line', type: 'line', source: 'livetrail',
        paint: { 'line-color': '#5FD3A6', 'line-width': 3, 'line-opacity': 0.75 } });
    }
    map.getSource('livetrail').setData({
      type: 'FeatureCollection',
      features: liveTrail.length > 1
        ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: liveTrail.slice() } }]
        : []
    });
    drawLiveLink(ll, o);
    return ll;
  }

  /* The link itself, drawn between the cell and the receiver.
   *
   * The map showed geography — a box, two dots, a path — while every word about the radio
   * sat in a column beside it. You read the map to find where, then looked away to find how
   * it was doing. The line is the how: green while the link is strong, red as the loss
   * grows, and broken into dashes when the tracer is down to a handful of paths, which is
   * what a building in the way looks like from here.
   */
  const LINK_SRC = 'livelink';
  /* One colour for the link whatever the signal is doing. It answers "which cell",
     and the quality is already on the panel and in the rays. */
  const LINK_COLOUR = '#b58392';

  /* Whether to draw the link at all. Off unless a page asks: it answers "which cell is
     serving", which is a question worth drawing when there are two and noise when there
     is one. Set by sk-serving; a page that never sends it never sees the line. */
  let linkEnabled = false;

  /* The link as a 3D arc. A line layer is flat by construction, so a curve in it bows
     sideways along the ground and lies down when the map is tilted; this lifts instead. */
  let arcLayer = null;
  function ensureArcLayer() {
    if (arcLayer || !window.SM || !SM.makeArc3D) return arcLayer;
    arcLayer = SM.makeArc3D('livelink-arc');
    arcLayer.setColor([0.710, 0.514, 0.573], 0.95);   // #b58392
    try { map.addLayer(arcLayer); } catch (e) { arcLayer = null; }
    return arcLayer;
  }
  function drawLiveLink(rxLL, o) {
    /* The readout beside the dot belongs to the link, so it goes when the link goes.
     *
     * It used to be written before the guard below, so a page that never asks for a serving
     * cell - Ray Trace does not, the question only means something with two - still got a
     * dark pill floating beside the receiver, describing a link it was not drawing. */
    const tag = liveMk && liveMk.getElement().querySelector('.live-rx-tag');
    // Only where a page asked for it - see linkEnabled.
    if (!linkEnabled) {
      if (tag) { tag.textContent = ''; tag.style.display = 'none'; }
      clearLiveLink();
      return;
    }
    // The cell actually serving, so a handover moves this line instead of leaving it
    // pinned to whichever transmitter happens to be first in the scene.
    const tx = servingTxNode();
    const el = tag;
    if (el) {
      el.textContent = o.gain_db != null
        ? Math.round(o.gain_db) + ' dB' + (o.paths != null ? ' · ' + o.paths + ' paths' : '')
        : '';
      el.style.display = o.gain_db != null ? 'block' : 'none';
    }
    if (!tx) return;
    // Applied loss, not raw gain: it is what the RAN is actually being made to suffer, and
    // it is already relative to the best point on this route, so the colours mean the same
    // thing in a scene whose gNB is on a roof as in one where it is on a mast.
    const drop = o.applied_db != null ? o.applied_db : 0;
    // Sparser dots where the link is genuinely obstructed rather than merely quiet. Dashing on
    // path count alone marked a strong link found by few rays as weak, which says the opposite
    // of what it means.
    const weak = drop >= 25 || (o.paths != null && o.paths <= 4);
    /* An arc, not a straight line. Two points between a mast and a phone read as a cable run;
       a bowed line reads as an association, which is what this is. The bow is a fraction of the
       span so it holds its shape whether the cell is 50 m away or 2 km. */
    /* The 3D arc is the link. The flat source below is kept fed but hidden - the
       obstructed/clear distinction rides on its visibility switching, and an empty geojson
       source costs nothing. */
    const arc = ensureArcLayer();
    if (arc) arc.setArc(rxLL, tx.lonlat, { width_px: weak ? 4 : 5.5 });
    const data = { type: 'Feature', properties: {},
                   geometry: { type: 'LineString', coordinates: [rxLL, tx.lonlat] } };
    if (!map.getSource(LINK_SRC)) {
      map.addSource(LINK_SRC, { type: 'geojson', data: data });
      // Two layers rather than one: this is the fallback for when the WebGL arc cannot
      // start, and a weak link is drawn thinner and fainter than a strong one. Both solid,
      // matching the arc - the link should not change appearance with the renderer.
      map.addLayer({ id: 'livelink-solid', type: 'line', source: LINK_SRC,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': LINK_COLOUR, 'line-width': 2.5, 'line-opacity': 0.95 } });
      map.addLayer({ id: 'livelink-weak', type: 'line', source: LINK_SRC,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': LINK_COLOUR, 'line-width': 1.6, 'line-opacity': 0.6 } });
    } else {
      map.getSource(LINK_SRC).setData(data);
    }
    /* The flat line is the fallback, not dead weight. The arc is a custom WebGL layer and
       ensureArcLayer swallows any failure to build it - without this there would then be
       nothing drawn at all, and no error to say why. Shown only when the arc is absent, so
       the two never draw over each other. */
    const haveArc = !!arc;
    ['livelink-solid', 'livelink-weak'].forEach((id) => {
      if (!map.getLayer(id)) return;
      const wanted = !haveArc && ((id === 'livelink-weak') === weak);
      map.setLayoutProperty(id, 'visibility', wanted ? 'visible' : 'none');
    });
  }

  function clearLiveLink() {
    if (arcLayer) arcLayer.clear();
    ['livelink-solid', 'livelink-weak'].forEach((id) => { if (map.getLayer(id)) map.removeLayer(id); });
    if (map.getSource(LINK_SRC)) map.removeSource(LINK_SRC);
  }

  function removeNode(id) {
    state.nodes = state.nodes.filter((n) => n.id !== id);
    if (markers[id]) { markers[id].remove(); delete markers[id]; }
    renderRoutes();
    emit();
  }
  function setNodeHeight(id, h) { const n = state.nodes.find((x) => x.id === id); if (n) { n.heightAGL = +h; emit(); } }
  /* A target's own properties: class (a TR 38.901 model), speed, heading (compass), climb. */
  function setNodeTarget(id, key, val) {
    const n = state.nodes.find((x) => x.id === id);
    if (n && n.type === 'target' && key === 'name') {          // a target's own name, not a model field
      const nm = String(val || '').trim().slice(0, 60);
      if (nm) { n.name = nm; emit(); }
      return;
    }
    if (!n || n.type !== 'target' || !(key in TARGET_DEFAULTS)) return;
    if (key === 'route') {
      // [[lon, lat, height above ground], ...] or null to clear it
      n.target.route = Array.isArray(val) && val.length >= 2 ? val.map((p) => [+p[0], +p[1], +p[2]]) : null;
      if (n.target.route) { n.target.turn_dps = 0; moveTargetToRouteStart(n); }
      renderRoutes();
    } else if (key === 'route_loop' || key === 'bank') {
      n.target[key] = !!val;
      renderRoutes();
    } else {
      n.target[key] = key === 'cls' ? String(val) : +val;
    }
    emit();
  }
  /* A target on a route starts at its first waypoint, at that waypoint's height. */
  function moveTargetToRouteStart(n) {
    const p = n.target.route[0];
    n.lonlat = [p[0], p[1]];
    n.heightAGL = +p[2];
    if (markers[n.id]) markers[n.id].setLngLat(n.lonlat);
  }
  /* Draw a target's route on the map: click each waypoint, click the last again (or Esc) to end. */
  function startTargetRoute(id) {
    const n = state.nodes.find((x) => x.id === id);
    if (!n || n.type !== 'target') return;
    targetRouteFor = id;
    routeDraft = []; routeCursor = null;
    if (state.mode !== 'target-route') setMode('target-route');
    emit();
  }
  function setTargetDefaults(o) {
    if (o && o.cls) nextTarget.cls = String(o.cls);
    if (o && o.height != null && isFinite(+o.height)) nextTarget.height = +o.height;
  }
  /* Put a scene's saved targets on the map, replacing any already there. */
  function importTargets(list) {
    state.nodes.filter((n) => n.type === 'target').forEach((n) => removeNode(n.id));
    (list || []).forEach((t) => {
      if (!Array.isArray(t.lonlat)) return;
      addNode({ type: 'target', id: t.id, name: t.name, lonlat: [+t.lonlat[0], +t.lonlat[1]],
                heightAGL: +t.height_m || 0, on: 'ground',
                target: { cls: t.cls, speed_mps: +t.speed_mps || 0, heading_deg: +t.heading_deg || 0,
                          climb_mps: +t.climb_mps || 0, turn_dps: +t.turn_dps || 0,
                          rcs_dbsm: t.rcs_dbsm != null ? +t.rcs_dbsm : 0,
                          route: Array.isArray(t.route) && t.route.length >= 2 ? t.route.map((p) => [+p[0], +p[1], +p[2]]) : null,
                          route_loop: !!t.route_loop, bank: !!t.bank } });
    });
    renderRoutes();
  }
  function setNodeRF(id, key, val) {   // #2 edit azimuth/downtilt/power per gNB
    const n = state.nodes.find((x) => x.id === id);
    if (n && n.rf) { n.rf[key] = +val; emit(); }
  }
  function setRF(key, val) {           // #2 global carrier/array/power defaults
    if (key === 'freq_ghz') state.rf.freq_hz = +val * 1e9;
    else if (key === 'cols') state.rf.array.cols = Math.max(1, Math.round(+val));
    else if (key === 'power') state.rf.tx_power_dbm = +val;
    emit();
  }

  // ---- building edits ----
  function onBuildingEdit(f) {
    const id = f.properties.id;
    const cur = f.properties.height != null ? Math.round(f.properties.height) : '(none)';
    // Edit mode swallows the map popup, so the editor is the only place a name can show
    // on this click path — carry it through rather than leaving just the opaque id.
    const name = SM.buildingName(f.properties);
    if (hooks.onBuildingEdit) hooks.onBuildingEdit({ id, name, currentHeight: cur }, {
      // Routed through the map so the Buildings tool and the click card behave identically:
      // both record the edit AND redraw the building. These are session edits — the card
      // is where the keep-or-not choice lives.
      setHeight: (h) => api.setBuildingEdit(id, { op: 'set_height', height_m: parseFloat(h) }),
      remove: () => api.setBuildingEdit(id, { op: 'delete' }),
      replaceModel: (model, rot, scale) => api.setBuildingEdit(id, {
        op: 'replace_with_model', model: model,
        anchor_lonlat: centroid(f), rotation_deg: +rot || 0, scale: +scale || 1
      })
    });
  }
  function pushEdit(ed) { state.edits = state.edits.filter((e) => !(e.overture_id === ed.overture_id && e.op === ed.op)); state.edits.push(ed); emit(); }
  function centroid(f) {
    // rough centroid of the first ring
    const r = f.geometry.coordinates[0] || [[0, 0]];
    let x = 0, y = 0; r.forEach((p) => { x += p[0]; y += p[1]; });
    return [SM.geo.round(x / r.length, 6), SM.geo.round(y / r.length, 6)];
  }

  // ---- imported custom models (user-supplied, not tied to an OSM building) ----
  function addModel(model, lonlat, opts) {
    opts = opts || {};
    const entry = {
      id: 'm' + (state.models.length + 1), model: model, anchor_lonlat: lonlat,
      height_offset_m: +opts.z || 0, rotation_deg: +opts.rot || 0, scale: +opts.scale || 1,
      material: opts.material || SM.MATERIALS.default
    };
    state.models.push(entry);
    // Show it, so a placed mesh is visible before the scene is built.
    const el = document.createElement('div');
    el.style.cssText = 'width:14px;height:14px;border:2px solid #fff;background:#a78bfa;' +
      'transform:rotate(45deg);box-shadow:0 0 0 2px rgba(0,0,0,.4)';
    const mk = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(lonlat).addTo(map);
    mk.getElement().title = entry.id + ' · ' + model;
    mk.on('dragend', () => { const p = mk.getLngLat(); entry.anchor_lonlat = [p.lng, p.lat]; emit(); });
    modelMarkers[entry.id] = mk;
    emit();
    return entry;
  }
  function removeModel(id) {
    state.models = state.models.filter((m) => m.id !== id);
    if (modelMarkers[id]) { modelMarkers[id].remove(); delete modelMarkers[id]; }
    emit();
  }
  function setPendingModel(path) { state.pendingModel = path || null; emit(); }

  // ---- manifest ----
  // Effective area = the drawn selection, or the current map viewport as a fallback, so
  // "Build scene" works even when the user only placed nodes and didn't draw a box.
  function effectiveBbox() {
    if (state.bbox) return state.bbox;
    try {
      const b = map.getBounds();
      return { minLon: b.getWest(), minLat: b.getSouth(), maxLon: b.getEast(), maxLat: b.getNorth() };
    } catch (e) { return null; }
  }
  function origin() { const b = effectiveBbox(); return b ? SM.geo.bboxCenter(b) : api.home.center; }
  function manifest() {
    const eb = effectiveBbox();
    const [lon0, lat0] = eb ? SM.geo.bboxCenter(eb) : api.home.center;
    const size = eb ? SM.geo.bboxSizeM(eb).map((v) => SM.geo.round(v, 1)) : null;
    return {
      version: 1,
      generator: 'sionna-map',
      city: api.city.label,
      crs: { type: 'ENU', origin_lonlat: [SM.geo.round(lon0, 6), SM.geo.round(lat0, 6)], axes: 'x=East(m), y=North(m), z=Up(m)' },
      bbox: eb ? {
        min_lon: SM.geo.round(eb.minLon, 6), min_lat: SM.geo.round(eb.minLat, 6),
        max_lon: SM.geo.round(eb.maxLon, 6), max_lat: SM.geo.round(eb.maxLat, 6), size_m: size
      } : null,
      buildings: state.site ? {
        source: 'site', site: state.site.id, layer: 'building',
        height_field: 'height', base_field: 'min_height', height_fallback_m: api.city.heightFallbackM,
        default_material: SM.MATERIALS.default
      } : {
        source: 'overture', release: SM.OVERTURE_RELEASE, layer: 'building',
        height_field: 'height', base_field: 'min_height', height_fallback_m: api.city.heightFallbackM,
        default_material: SM.MATERIALS.default
      },
      site: state.site ? Object.assign({}, state.site) : null,
      building_edits: state.edits,
      /* Buildings the user added. They also ride along inside the package's footprint
       * collection (which is what the builder extrudes), but recording them here as well
       * is what lets a saved scene be reopened with them still on the map. */
      custom_buildings: state.customBuildings,
      custom_models: state.models,
      /* Every path drawn, whether or not a UE stands on it. A path is standalone — drawing
       * one creates no UE — so exporting them only through the UE that walks one meant a
       * path with nobody on it existed nowhere but the screen, and reopening the scene lost
       * it. Kept as drawn, in lon/lat, so nothing depends on which origin was current. */
      routes: state.routes.map((r) => ({
        id: r.id,
        points: (r.points || []).map((q) => [SM.geo.round(q[0], 6), SM.geo.round(q[1], 6)])
      })),
      // Targets stay out of the package: they live in the scene's targets.json (Sensing tab).
      nodes: state.nodes.filter((n) => n.type !== 'target').map((n) => {
        const enu = SM.geo.toENU(n.lonlat[0], n.lonlat[1], lon0, lat0);
        const out = {
          // The id names this node's own config file server-side; without it only the
          // name identifies a node, and a name is a label.
          id: n.id, type: n.type, name: n.name,
          lonlat: [SM.geo.round(n.lonlat[0], 6), SM.geo.round(n.lonlat[1], 6)],
          height_agl_m: n.heightAGL, on: n.on,
          enu_m: [SM.geo.round(enu[0], 2), SM.geo.round(enu[1], 2), n.heightAGL],
          route_id: n.routeId || null,   // which drawn path this node stands on
          rf: n.rf ? {   // #2 per-node RF from the editable config
            band: n.rf.band, freq_hz: n.rf.freq_hz,
            array: { rows: n.rf.array.rows, cols: n.rf.array.cols, pattern: n.rf.array.pattern, pol: n.rf.array.pol },
            tx_power_dbm: n.rf.tx_power_dbm, azimuth_deg: n.rf.azimuth_deg, downtilt_deg: n.rf.downtilt_deg
          } : null
        };
        const onRoute = n.routeId ? state.routes.find((r) => r.id === n.routeId) : null;
        if (onRoute) {   // #8 UE mobility route (endpoints in ENU metres too)
          const pts = onRoute.points;
          const s = SM.geo.toENU(pts[0][0], pts[0][1], lon0, lat0);
          const e = SM.geo.toENU(pts[pts.length - 1][0], pts[pts.length - 1][1], lon0, lat0);
          /* start/end stay for everything that walks a segment; points_enu is the path as
           * drawn, so a consumer that can follow a polyline has it. */
          out.route_points_enu = pts.map((p) => {
            const q = SM.geo.toENU(p[0], p[1], lon0, lat0);
            return [SM.geo.round(q[0], 2), SM.geo.round(q[1], 2), n.heightAGL];
          });
          out.route_enu = { start: [SM.geo.round(s[0], 2), SM.geo.round(s[1], 2), n.heightAGL],
                            end: [SM.geo.round(e[0], 2), SM.geo.round(e[1], 2), n.heightAGL] };
        }
        return out;
      })
    };
  }
  function exportManifest() {
    const blob = new Blob([JSON.stringify(manifest(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'scene_manifest_' + (api.city.label.toLowerCase().replace(/[^a-z]+/g, '_')) + '.json';
    a.click(); URL.revokeObjectURL(a.href);
  }
  function importManifest(obj) {
    clearAll();
    // The scene's buildings come from where it says: its site model, or Overture.
    setSite(obj.site || null);
    // Where this scene's metres are measured from. Telemetry comes back in those metres, so
    // undoing them needs the origin they were written with, not one re-derived from the box.
    state.origin = (obj.crs && obj.crs.origin_lonlat) || null;
    if (obj.bbox) { state.bbox = { minLon: obj.bbox.min_lon, minLat: obj.bbox.min_lat, maxLon: obj.bbox.max_lon, maxLat: obj.bbox.max_lat }; setSel(SM.geo.bboxPolygon(state.bbox)); }
    state.edits = obj.building_edits || [];
    /* Redraw the scene's own edits. Without this, reopening a scene showed the original
     * Overture buildings while the export still carried the changes. Applied as session
     * edits: they belong to the design being loaded, not to the permanent store. */
    state.edits.forEach((e) => {
      if (e.op === 'set_height' || e.op === 'delete' || e.op === 'replace_with_model'
          || e.op === 'replace_with_building') {
        api.setBuildingEdit(e.overture_id, e, { silent: true });
      }
    });
    renderReplacementMarkers();
    state.customBuildings = obj.custom_buildings || [];
    updateCustomSource();
    state.models = obj.custom_models || [];
    /* Paths first, so a node can be put back on the one it was on. Scenes written before
     * paths were exported in their own right have none here, and fall back below to
     * rebuilding a path from the UE that walks it. */
    const byOldId = {};
    (obj.routes || []).forEach((r) => {
      if (!Array.isArray(r.points) || r.points.length < 2) return;
      const route = { id: 'r' + rid++, points: r.points.map((q) => [q[0], q[1]]) };
      state.routes.push(route);
      if (r.id) byOldId[r.id] = route.id;
    });
    /* Fresh ids must start past every saved one, or a node added after reopening would take
     * an id - and so a name - the scene already uses. */
    (obj.nodes || []).forEach((n) => {
      const m = /^n(\d+)$/.exec(n.id || '');
      if (m) nid = Math.max(nid, +m[1] + 1);
    });
    (obj.nodes || []).forEach((n) => {
      const node = { type: n.type, lonlat: n.lonlat, heightAGL: n.height_agl_m, on: n.on || 'ground',
                     id: n.id, name: n.name };
      if (n.route_id && byOldId[n.route_id]) {
        node.routeId = byOldId[n.route_id];
      } else if (n.route_enu) {
        /* Reopening a scene rebuilds the path as a path, and stands the UE on it — the
         * full polyline when the manifest has one, its two ends when it does not. */
        const enu = (Array.isArray(n.route_points_enu) && n.route_points_enu.length >= 2)
          ? n.route_points_enu : [n.route_enu.start, n.route_enu.end];
        const pts = enu.map((q) => SM.geo.fromENU(q[0], q[1], obj.crs.origin_lonlat[0], obj.crs.origin_lonlat[1]));
        const r = { id: 'r' + rid++, points: pts };
        state.routes.push(r);
        node.routeId = r.id;
      }
      addNode(node);
      if (n.rf) { const added = state.nodes[state.nodes.length - 1]; added.rf = Object.assign(added.rf || {}, { freq_hz: n.rf.freq_hz, tx_power_dbm: n.rf.tx_power_dbm, azimuth_deg: n.rf.azimuth_deg, downtilt_deg: n.rf.downtilt_deg }); if (n.rf.array) added.rf.array = Object.assign(added.rf.array || {}, n.rf.array); }
    });
    renderRoutes();   // the paths are in state; put them back on the map too
    emit();
  }

  // ---- building geometry: extract (from the selected area), import, export ----
  /* Same resolution the popup reports and the map extrudes — one definition, so the
     scene handed to the ray tracer matches what the user was shown. */
  function resolveHeight(p) { return SM.buildingHeight(p, api.city.heightFallbackM).m; }
  function inBbox(pt, b) { return pt[0] >= b.minLon && pt[0] <= b.maxLon && pt[1] >= b.minLat && pt[1] <= b.maxLat; }

  /* Collect the Overture buildings currently rendered inside the selected area, apply the
   * user's height/delete edits, and append user-added buildings → one clean FeatureCollection
   * (heights resolved to numbers) that the Python scene builder can extrude directly.
   * NOTE: reads from loaded vector tiles, so buildings may be tile-clipped and only those in
   * view load — zoom to the area first. For pixel-exact/complete footprints the builder can
   * still re-fetch from Overture GeoParquet; this export carries your edits + added buildings. */
  /* ---- site model -------------------------------------------------------------------
   * The site's full footprints, fetched once per site. The export reads these rather than the
   * map's vector tiles: tiles cut a building at every tile edge, and the first piece found
   * would stand for the whole building in the scene. */
  let siteFeatures = null, siteFeaturesFor = null;
  async function loadSiteFeatures(s) {
    siteFeatures = null; siteFeaturesFor = s ? s.id : null;
    if (!s) return;
    try {
      const r = await fetch('/api/map/sites/' + encodeURIComponent(s.id) + '/buildings.geojson');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const fc = await r.json();
      if (siteFeaturesFor === s.id) siteFeatures = fc.features || [];
    } catch (err) {
      console.warn('site buildings:', err && err.message);
    }
  }
  function setSite(s, opts) {
    const want = s && s.id ? { id: String(s.id), name: s.name || String(s.id) } : null;
    const changed = (state.site && state.site.id) !== (want && want.id);
    state.site = want;
    api.setSite(want, opts);
    if (changed || (opts && opts.force) || (want && !siteFeatures)) loadSiteFeatures(want);
    if (changed) emit();
    return want;
  }

  function areaBuildings() {
    const bbox = effectiveBbox();
    if (!bbox) return null;
    const editById = {}; state.edits.forEach((e) => (editById[e.overture_id] = e));
    const seen = {}, out = [];
    let raw = [];
    const fromSite = !!(state.site && siteFeatures && siteFeaturesFor === state.site.id);
    if (fromSite) raw = siteFeatures;
    else {
      if (state.site) console.warn('site footprints not loaded yet; exporting the map tiles instead');
      try { raw = map.querySourceFeatures('overture', { sourceLayer: 'building' }); } catch (e) { raw = []; }
    }
    raw.forEach((f) => {
      const id = f.properties && f.properties.id; if (id == null || seen[id]) return;
      if (!inBbox(centroid(f), bbox)) return;
      const ed = editById[id];
      seen[id] = 1;
      if (ed && ed.op === 'delete') return;
      let h = resolveHeight(f.properties);
      if (ed && ed.op === 'set_height') h = +ed.height_m;
      const p = f.properties || {};
      out.push({
        type: 'Feature',
        properties: {
          id: id, height: SM.geo.round(h, 1),
          min_height: p.min_height != null ? +p.min_height : 0,
          source: ed ? 'edited' : (state.site ? 'site' : 'overture'),
          // a site knows each building's facade; Overture does not, so it gets the default
          material: (state.site && p.material) || SM.MATERIALS.default
        },
        geometry: f.geometry
      });
    });
    state.customBuildings.forEach((cf) => out.push(cf));
    replacementFeatures().forEach((cf) => out.push(cf));
    return { type: 'FeatureCollection', features: out };
  }

  /* A rectangle of w x d metres centred on a point, as a GeoJSON ring. */
  function rectAround(lonlat, w, d) {
    const lon = lonlat[0], lat = lonlat[1];
    const dLon = (w / 2) / SM.geo.mPerDegLon(lat);
    const dLat = (d / 2) / SM.geo.M_PER_DEG_LAT;
    return [[[lon - dLon, lat - dLat], [lon + dLon, lat - dLat], [lon + dLon, lat + dLat],
             [lon - dLon, lat + dLat], [lon - dLon, lat - dLat]]];
  }

  /* Put a new building anywhere — including where one was deleted, or on empty ground the
   * data has nothing for. It joins state.customBuildings, which is already the collection
   * that is drawn in teal and appended to the exported footprints, so an added building is
   * ray traced exactly like a real one. */
  let addedSeq = 0;
  function addBuildingAt(lonlat, opts) {
    opts = opts || {};
    const w = Math.max(1, Math.min(1000, +opts.width || 20));
    const d = Math.max(1, Math.min(1000, +opts.depth || 20));
    const h = Math.max(0.5, Math.min(1000, +opts.height || 15));
    const feat = {
      type: 'Feature',
      properties: {
        id: 'added-' + (++addedSeq) + '-' + Math.round(lonlat[0] * 1e4) + '_' + Math.round(lonlat[1] * 1e4),
        height: SM.geo.round(h, 1), min_height: 0, source: 'custom',
        material: (opts.material || SM.MATERIALS.default),
        width_m: w, depth_m: d
      },
      geometry: { type: 'Polygon', coordinates: rectAround(lonlat, w, d) }
    };
    state.customBuildings.push(feat);
    updateCustomSource();
    emit();
    return feat;
  }

  function removeCustomBuilding(id) {
    state.customBuildings = state.customBuildings.filter((f) => (f.properties || {}).id !== id);
    updateCustomSource();
    emit();
  }

  /* Load a GeoJSON of footprints (Polygon/MultiPolygon, optional `height`) the user brings.
   * Missing heights fall back to num_floors×3 or the city default. Shown extruded in teal. */
  function importBuildings(gj) {
    const feats = gj.type === 'FeatureCollection' ? gj.features : gj.type === 'Feature' ? [gj] : [];
    let n = state.customBuildings.length, added = 0;
    feats.forEach((f) => {
      if (!f.geometry || (f.geometry.type !== 'Polygon' && f.geometry.type !== 'MultiPolygon')) return;
      const p = f.properties || {};
      state.customBuildings.push({
        type: 'Feature',
        properties: { id: 'custom-' + (++n), height: SM.geo.round(resolveHeight(p), 1), min_height: p.min_height || 0, source: 'custom', material: p.material || SM.MATERIALS.default },
        geometry: f.geometry
      });
      added++;
    });
    updateCustomSource(); emit();
    return added;
  }

  function download(text, name, mime) {
    const b = new Blob([text], { type: mime }); const a = document.createElement('a');
    a.href = URL.createObjectURL(b); a.download = name; a.click(); URL.revokeObjectURL(a.href);
  }
  function slug() { return api.city.label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''); }

  function exportManifest() { download(JSON.stringify(manifest(), null, 2), 'scene_manifest_' + slug() + '.json', 'application/json'); }
  function exportBuildings() {
    const fc = areaBuildings();
    if (!fc) { alert('Select an area first (RF Design → Select area).'); return; }
    download(JSON.stringify(fc), 'buildings_' + slug() + '.geojson', 'application/geo+json');
    return fc.features.length;
  }
  /* One-click bundle: manifest + the area's buildings (with edits + added buildings) inline. */
  function exportPackage() {
    const fc = areaBuildings();
    download(JSON.stringify({ manifest: manifest(), buildings: fc || { type: 'FeatureCollection', features: [] } }, null, 2),
      'scene_package_' + slug() + '.json', 'application/json');
  }

  function clearAll() {
    Object.values(markers).forEach((m) => m.remove());
    for (const k in markers) delete markers[k];
    Object.values(modelMarkers).forEach((m) => m.remove());
    for (const k in modelMarkers) delete modelMarkers[k];
    state.nodes = []; state.edits = []; state.models = []; state.customBuildings = [];
    state.bbox = null; state.routes = []; routeDraft = []; routeCursor = null; state.pendingModel = null;
    api.clearBuildingHeights();   // session edits are gone; the map must stop showing them
    Object.keys(replaceMarkers).forEach((k) => { replaceMarkers[k].remove(); delete replaceMarkers[k]; });
    /* The rays are their own source, so clearing the scene never reached them and the
       previous solve stayed drawn over the empty map - belonging to a scene that is no
       longer open. Hidden as well as emptied, so the next scene starts with the toggle
       off instead of announcing an empty layer as shown. */
    clearRays(); showRays(false); clearHandover(); clearServingLink();
    setSel(null); updateCustomSource(); renderRoutes(); emit();
  }

  function setMode(m) {
    // Refuse the tool, not just the click: arming a tool that cannot place anything reads
    // as the map being broken rather than the limit being deliberate.
    if (m === 'gnb' && m !== state.mode && gnbFull()) { refuseGnb(); return; }
    state.mode = m === state.mode ? null : m;
    /* 'route' belongs here too: without it, clicking a building while drawing a UE path
     * opened the building card, and the card swallowed the second click — so on a city
     * map, where almost every click lands on a building, the route could never be
     * finished. */
    const placing = state.mode === 'gnb' || state.mode === 'tower' || state.mode === 'ue' || state.mode === 'target' ||
                    state.mode === 'model' || state.mode === 'building' || state.mode === 'route' ||
                    state.mode === 'target-route';
    // edit mode → open editor; placement mode → swallow the click so no height popup; else default popup
    /* Edit mode only intercepts a building click when something is listening for it.
     * Without a listener the click belongs to the building card, which does everything
     * the old inline editor did — height, removal, replacement — and more. */
    api.setBuildingClickHandler(state.mode === 'edit' && hooks.onBuildingEdit
      ? onBuildingEdit : (placing ? function () {} : null));
    map.getCanvas().style.cursor = state.mode ? 'crosshair' : '';
    if (hooks.onMode) hooks.onMode(state.mode);
  }
  /* The font stack the basemap's own labels use, which its glyph server has (as mapcore.js picks it). */
  function basemapFont() {
    let font = ['Noto Sans Regular'];
    ((map.getStyle() || {}).layers || []).some((l) => {
      const f = l.layout && l.layout['text-font'];
      if (Array.isArray(f) && f.length) { font = f; return true; }
      return false;
    });
    return font;
  }
  /* A square of half-side `half` metres around [lon, lat], as a GeoJSON ring. */
  function squareAt(lonlat, half) {
    const dlat = half / 111320, dlon = half / (111320 * Math.cos(lonlat[1] * Math.PI / 180));
    const [x, y] = lonlat;
    return [[[x - dlon, y - dlat], [x + dlon, y - dlat], [x + dlon, y + dlat], [x - dlon, y + dlat], [x - dlon, y - dlat]]];
  }
  let senseBoxes = [];                                        // the sensing result's truth, at height
  function renderHeights() {
    const src = map.getSource('heights-3d');
    if (!src) return;
    const feats = [];
    state.nodes.forEach((n) => {
      if (n.type !== 'target') return;
      const h = Math.max(0, +n.heightAGL || 0);
      feats.push({ type: 'Feature', properties: { color: TARGET_COLOR, base: Math.max(0, h - 1.2), top: h + 1.2 },
                   geometry: { type: 'Polygon', coordinates: squareAt(n.lonlat, 1.6) } });
      if (h > 1.2) feats.push({ type: 'Feature', properties: { color: '#a21caf', base: 0, top: h - 1.2 },
                                geometry: { type: 'Polygon', coordinates: squareAt(n.lonlat, 0.25) } });
    });
    src.setData({ type: 'FeatureCollection', features: feats.concat(senseBoxes) });
  }
  function emit() { renderHeights(); if (hooks.onState) hooks.onState(state); }

  /* Place a node without a map click — used by the host app's panel, which has no
     canvas of its own. Defaults to the centre of the selected area (or the view). */
  function addNodeAt(type, lonlat, opts) {
    opts = opts || {};
    const st = NODE_STYLE[type];
    if (!st) return null;
    if (type === 'gnb' && gnbFull()) return refuseGnb();
    let ll = lonlat;
    if (!ll) {
      const b = effectiveBbox();
      const c = b ? SM.geo.bboxCenter(b) : map.getCenter();
      ll = Array.isArray(c) ? c : [c.lng, c.lat];
    }
    addNode({ type: type, lonlat: ll, heightAGL: opts.heightAGL != null ? +opts.heightAGL : st.defAGL,
              on: opts.on || 'ground' });
    return state.nodes[state.nodes.length - 1];
  }


  /* ---- ray paths from a solve -------------------------------------------- */

  /* Draw the paths a trace reported. `paths` is the path_detail list the backend sends:
     each entry carries points in ENU metres, its share of the power, and what each bounce
     was. `originLonLat` anchors the ENU frame - passed in rather than re-derived, because a
     solve belongs to the origin it was traced at and the current selection box may have
     moved since. */
  function setRays(paths, originLonLat) {
    if (!map.getSource('rays')) return 0;
    const org = originLonLat || origin();
    const lines = [], dots = [];
    (paths || []).forEach(function (p, i) {
      const pts = p.points || [];
      if (pts.length < 2) return;
      const coords = pts.map(function (q) {
        return SM.geo.fromENU(+q[0], +q[1], org[0], org[1]);
      });
      lines.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: coords },
        properties: {
          rank: i, share: p.share != null ? +p.share : 0,
          gain_db: p.gain_db, bounces: p.bounces || 0,
          // Which transmitter this path left. Stamped on by the caller when it flattens the
          // trace matrix, so a two-cell scene can be filtered down to one cell's rays.
          tx: p.tx || '',
          /* A path from the scene's saved solve rather than the live tracer. Drawn faintly
             behind the live ones: it is the shape of the place, and without it the picture
             empties to whatever the tracer found at this instant - often two lines. */
          bg: !!p.bg,
          los: !!p.los, kinds: (p.kinds || []).join(' -> ') || 'direct',
          delay_ns: p.delay_s != null ? Math.round(p.delay_s * 1e9 * 100) / 100 : null
        }
      });
      /* A dot per bounce, so where the energy actually turned is visible rather than
         inferred from a kink in the line. The endpoints are devices and already drawn. */
      (p.kinds || []).forEach(function (kind, b) {
        const q = pts[b + 1];
        if (!q) return;
        const ll = SM.geo.fromENU(+q[0], +q[1], org[0], org[1]);
        dots.push({ type: 'Feature', geometry: { type: 'Point', coordinates: ll },
                    properties: { kind: kind, height_m: +q[2], rank: i, tx: p.tx || '' } });
      });
    });
    map.getSource('rays').setData({ type: 'FeatureCollection', features: lines });
    /* Above the extruded buildings. These layers are created before the buildings are, and
       MapLibre draws in creation order, so without this every ray sits underneath the 3D
       blocks - and the interesting ones thread between buildings, which is precisely where
       the extrusions cover them. Done here rather than at creation because the buildings do
       not exist yet then. */
    ['rays-casing', 'rays-line', 'ray-bounces-dot'].forEach(function (id) {
      if (map.getLayer(id)) { try { map.moveLayer(id); } catch (err) { /* order is cosmetic */ } }
    });
    map.getSource('ray-bounces').setData({ type: 'FeatureCollection', features: dots });
    state.rays = lines.length;
    emit();
    return lines.length;
  }

  /* ---------------------------------------------------------------- handover overlay */

  let hoState = null;        // { from, to, pts, marker, raf, t0, dash, period, loop }

  /* Which cell is serving, as the host last reported it. Null until something says otherwise,
   * which is the single-cell case and the case before a UE attaches. */
  let servingPci = null;

  /** The transmitter serving the UE, or the first one when nothing has said which.
   *
   * A scene sets pci per transmitter in rf.pci where it cares; where it does not, the two-cell
   * configs number them in order, so the first is pci 1 and the second pci 2. */
  function servingTxNode() {
    const txs = state.nodes.filter((n) => n.type === 'gnb' || n.type === 'tower');
    if (!txs.length) return null;
    if (servingPci == null) return txs[0];
    const want = String(servingPci);
    const byRf = txs.find((n) => n.rf && String(n.rf.pci) === want);
    if (byRf) return byRf;
    const idx = parseInt(want, 10) - 1;
    return txs[idx >= 0 && idx < txs.length ? idx : 0];
  }

  /** A quadratic Bezier from a to b, bowed perpendicular to the straight line.
   *
   * The control point is offset from the midpoint by a fraction of the span rather than a
   * fixed distance, so two cells 200 m apart and two 2 km apart get the same shaped curve
   * instead of the same absolute bulge - which at city scale would be invisible on one and
   * absurd on the other.
   *
   * Longitude is scaled by cos(lat) while the control point is computed, because a degree of
   * longitude is shorter than a degree of latitude everywhere but the equator; without it the
   * bow leans and the arc is not perpendicular to the line it should bisect. */
  function arcPoints(a, b, bow, steps) {
    const k = Math.cos((a[1] + b[1]) * 0.5 * Math.PI / 180) || 1;
    const ax = a[0] * k, bx = b[0] * k;
    const mx = (ax + bx) / 2, my = (a[1] + b[1]) / 2;
    const dx = bx - ax, dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1e-9;
    // Perpendicular to the straight line, offset by the bow fraction of the span.
    const cx = mx + (-dy / len) * len * bow;
    const cy = my + (dx / len) * len * bow;
    const out = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, u = 1 - t;
      out.push([(u * u * ax + 2 * u * t * cx + t * t * bx) / k,
                u * u * a[1] + 2 * u * t * cy + t * t * b[1]]);
    }
    return out;
  }

  /* A handset, drawn rather than an emoji: an emoji renders differently on every platform and
   * cannot take the accent colour the arc uses. */
  function hoMarkerEl() {
    const el = document.createElement('div');
    el.className = 'sk-ho-ue';
    el.innerHTML = [
      '<svg width="26" height="26" viewBox="0 0 24 24" fill="none">',
      '<rect x="7" y="2" width="10" height="20" rx="2.5" fill="#0B141A" stroke="#d4836d" stroke-width="1.6"/>',
      '<rect x="8.6" y="4.4" width="6.8" height="13" rx="1" fill="#d4836d" opacity="0.28"/>',
      '<circle cx="12" cy="19.6" r="1" fill="#d4836d"/>',
      '</svg>'
    ].join('');
    el.style.cssText = 'width:26px;height:26px;pointer-events:none;'
                     + 'filter:drop-shadow(0 0 6px rgba(212,131,109,.9))';
    return el;
  }

  /** Show a handover from one transmitter to another.
   *
   * from/to are node ids, or omitted to use the scene's first two gNBs - which is the common
   * case and saves the host having to know the ids. Returns false when there are not two
   * transmitters to draw between, so the caller can say so rather than silently showing
   * nothing. */
  function setHandover(opts) {
    const o = opts || {};
    const txs = state.nodes.filter((n) => n.type === 'gnb' || n.type === 'tower');
    const a = o.from ? state.nodes.find((n) => n.id === o.from) : txs[0];
    const b = o.to ? state.nodes.find((n) => n.id === o.to) : txs[1];
    if (!a || !b || !a.lonlat || !b.lonlat) return false;

    clearHandover();
    const pts = arcPoints(a.lonlat, b.lonlat, o.bow == null ? 0.2 : o.bow, 96);
    map.getSource('ho-arc').setData({
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        properties: { from: a.id, to: b.id },
        geometry: { type: 'LineString', coordinates: pts }
      }]
    });

    const marker = new maplibregl.Marker({ element: hoMarkerEl() })
      .setLngLat(pts[0]).addTo(map);
    hoState = {
      from: a.id, to: b.id, pts, marker, raf: 0, t0: 0, dash: 0,
      period: Math.max(1000, o.period_ms || 6000),
      loop: o.loop !== false
    };
    animateHandover();
    return true;
  }

  /** Walk the handset along the arc and crawl the dashes with it.
   *
   * requestAnimationFrame rather than a timer: it stops on its own when the tab is hidden,
   * which a setInterval would not, and the map is a background iframe often enough for that
   * to matter. */
  function animateHandover() {
    if (!hoState) return;
    const step = (ts) => {
      if (!hoState) return;
      if (!hoState.t0) hoState.t0 = ts;
      const elapsed = ts - hoState.t0;
      if (!hoState.loop && elapsed >= hoState.period) {
        hoState.marker.setLngLat(hoState.pts[hoState.pts.length - 1]);
        return;
      }
      const frac = (elapsed % hoState.period) / hoState.period;
      const i = Math.min(hoState.pts.length - 1, Math.floor(frac * (hoState.pts.length - 1)));
      hoState.marker.setLngLat(hoState.pts[i]);
      // Dashes crawl toward the target, so the arc reads as directional rather than static.
      hoState.dash = (hoState.dash + 0.06) % 2;
      if (map.getLayer('ho-arc-line')) {
        const d = hoState.dash;
        map.setPaintProperty('ho-arc-line', 'line-dasharray',
          [Math.max(0.1, 2 - d), 2, d, 0]);
      }
      hoState.raf = requestAnimationFrame(step);
    };
    hoState.raf = requestAnimationFrame(step);
  }

  /** Tell the map which cell is serving; the live link follows it.
   *
   * Null clears it back to the first transmitter, which is what a detached UE should show
   * rather than a stale claim about a cell it is no longer on. */
  function setServingLink(opts) {
    const o = opts || {};
    servingPci = o.pci == null ? null : o.pci;
    // Asking for a serving cell is what turns the link on; asking for none turns it off.
    linkEnabled = servingPci != null;
    if (!linkEnabled) { clearLiveLink(); return true; }

    /* Draw it from the scene's UE.
     *
     * The link used to be drawn only by setLiveUE - the receiver a walking run publishes - so
     * a page with a placed UE and no walk got no line at all. Here the UE is a node in the
     * scene, so its own position is the one to draw from.
     *
     * A walking run still wins: its next update calls drawLiveLink with the live position and
     * replaces this. Whichever actually knows where the receiver is draws it there. */
    const ue = state.nodes.find((n) => n.type === 'ue');
    if (!ue || !ue.lonlat) { clearLiveLink(); return false; }
    drawLiveLink(ue.lonlat, {});
    return true;
  }

  function clearServingLink() { servingPci = null; linkEnabled = false; clearLiveLink(); }

  function clearHandover() {
    if (hoState) {
      if (hoState.raf) cancelAnimationFrame(hoState.raf);
      if (hoState.marker) hoState.marker.remove();
      hoState = null;
    }
    if (map.getSource('ho-arc')) {
      map.getSource('ho-arc').setData({ type: 'FeatureCollection', features: [] });
    }
  }

  function clearRays() { return setRays([], null); }

  /* Detections with a position (lon/lat) and confirmed tracks (lists of lon/lat), from a sensing
     run; a detection with only a range brings its ring (ring_lonlat), drawn dashed. Passing
     nothing clears them. */
  /* The antenna-direction picker: round each gNB, eight 45-degree sectors (N, NE, ... NW) to click, the
   * direction it faces now (a line) and the +-50 degrees it sees best (a shaded wedge). Clicking a sector
   * tells the host (sk-az-pick). An empty list clears it. */
  const AZ_NAMES = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  function azPoint(c, r, deg) {
    const k = 111320 * Math.cos(c[1] * Math.PI / 180), a = deg * Math.PI / 180;
    return [c[0] + r * Math.sin(a) / k, c[1] + r * Math.cos(a) / 111320];
  }
  function azFan(c, r, from, to) {
    const pts = [c];
    for (let d = from; d <= to + 1e-9; d += 3) pts.push(azPoint(c, r, d));
    pts.push(azPoint(c, r, to), c);
    return [pts];
  }
  function ensureAzLayers() {
    if (map.getSource('az-picker')) return;
    map.addSource('az-picker', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'az-sectors', source: 'az-picker', type: 'fill',
      filter: ['==', ['get', 'kind'], 'sector'],
      paint: { 'fill-color': ['case', ['get', 'selected'], '#0E7C86', '#ffffff'],
               'fill-opacity': ['case', ['get', 'selected'], 0.30, 0.14] } });
    map.addLayer({ id: 'az-wedge', source: 'az-picker', type: 'fill',
      filter: ['==', ['get', 'kind'], 'wedge'],
      paint: { 'fill-color': '#22d3ee', 'fill-opacity': 0.16 } });
    map.addLayer({ id: 'az-lines', source: 'az-picker', type: 'line',
      filter: ['==', ['get', 'kind'], 'sector'],
      paint: { 'line-color': '#0B4F55', 'line-width': 1, 'line-opacity': 0.55 } });
    map.addLayer({ id: 'az-bore', source: 'az-picker', type: 'line',
      filter: ['==', ['get', 'kind'], 'bore'],
      layout: { 'line-cap': 'round' },
      paint: { 'line-color': '#0E7C86', 'line-width': 4 } });
    map.addLayer({ id: 'az-labels', source: 'az-picker', type: 'symbol',
      filter: ['==', ['get', 'kind'], 'label'],
      layout: { 'text-field': ['get', 'label'], 'text-size': ['case', ['get', 'selected'], 16, 13], 'text-allow-overlap': true,
                'text-font': basemapFont() },
      paint: { 'text-color': ['case', ['get', 'selected'], '#ffffff', '#0B4F55'],
               'text-halo-color': ['case', ['get', 'selected'], '#0E7C86', '#ffffff'], 'text-halo-width': 2.2 } });
    map.on('click', 'az-sectors', function (e) {
      const f = e.features && e.features[0];
      if (!f) return;
      window.__skAzClickAt = Date.now();
      if (e.originalEvent) e.originalEvent.__skAzPicked = true;
      window.dispatchEvent(new CustomEvent('sk-az-pick', { detail: { gnb: f.properties.gnb, deg: +f.properties.deg } }));
    });
    map.on('mouseenter', 'az-sectors', function () { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'az-sectors', function () { map.getCanvas().style.cursor = ''; });
  }
  let azList = [];
  let azZoomHooked = false;
  function setAzPicker(list) {
    ensureAzLayers();
    azList = list || [];
    if (!azZoomHooked) {
      azZoomHooked = true;
      map.on('zoomend', function () { if (azList.length) setAzPicker(azList); });
    }
    const feats = [];
    (list || []).forEach(function (g) {
      if (!g || !Array.isArray(g.lonlat)) return;
      const mpp = 156543.03392 * Math.cos(g.lonlat[1] * Math.PI / 180) / Math.pow(2, map.getZoom());
      const c = g.lonlat, r = g.radius_px ? +g.radius_px * mpp : (+g.radius_m || 180), az = ((+g.az || 0) % 360 + 360) % 360;
      const sel = Math.round(az / 45) % 8 * 45;
      feats.push({ type: 'Feature', properties: { kind: 'wedge' }, geometry: { type: 'Polygon', coordinates: azFan(c, r * 1.02, az - 50, az + 50) } });
      AZ_NAMES.forEach(function (name, i) {
        const deg = i * 45;
        feats.push({ type: 'Feature', properties: { kind: 'sector', gnb: g.name, deg: deg, selected: deg === sel },
                     geometry: { type: 'Polygon', coordinates: azFan(c, r, deg - 22.5, deg + 22.5) } });
        feats.push({ type: 'Feature', properties: { kind: 'label', label: name, selected: deg === sel },
                     geometry: { type: 'Point', coordinates: azPoint(c, r * 0.78, deg) } });
      });
      feats.push({ type: 'Feature', properties: { kind: 'bore' }, geometry: { type: 'LineString', coordinates: [c, azPoint(c, r * 1.08, az)] } });
    });
    map.getSource('az-picker').setData({ type: 'FeatureCollection', features: feats });
    ['az-sectors', 'az-wedge', 'az-lines', 'az-bore', 'az-labels'].forEach(function (id) {
      if (map.getLayer(id)) { try { map.moveLayer(id); } catch (err) { /* cosmetic */ } }
    });
    return feats.length;
  }

  function setSenseMarks(dets, tracks, truths, trails) {
    const src = map.getSource('sense-marks');
    if (!src) return 0;
    const feats = [];
    (dets || []).forEach(function (d) {
      if (d && Array.isArray(d.ring) && d.ring.length > 2) {
        feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: d.ring },
                     properties: { ring: true, label: d.label || '', color: d.color || '#f5f5f5' } });
        if (d.color) d.ring.forEach(function (p) {
          feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: p }, properties: { ringDot: true, color: d.color } });
        });
      }
      if (!d || !d.lonlat) return;
      feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: d.lonlat },
                   properties: { kind: d.kind || 'false', label: d.label || '' } });
    });
    (tracks || []).forEach(function (t) {
      if (!t || !t.lonlat || t.lonlat.length < 2) return;
      feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: t.lonlat },
                   properties: { label: t.label || '', falseTrack: !!t.falseTrack } });
    });
    (trails || []).forEach(function (t) {
      if (!t || !t.lonlat || t.lonlat.length < 2) return;
      feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: t.lonlat },
                   properties: { trail: true, mover: !!t.mover, label: t.label || '', color: t.color || null } });
    });
    (truths || []).forEach(function (t) {
      if (!t || !t.lonlat) return;
      feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: t.lonlat },
                   properties: { truth: true, mover: !!t.mover, label: t.label || '', selected: !!t.selected, color: t.color || null } });
    });
    src.setData({ type: 'FeatureCollection', features: feats });
    /* The truth at the height it had: this frame's position a box (red; grey for a mover), each
       frame of its trail a smaller one, on stems from the ground. */
    senseBoxes = [];
    (trails || []).forEach(function (t) {
      if (!t || !Array.isArray(t.agl)) return;
      t.lonlat.forEach(function (p, i) {
        const h = +t.agl[i];
        if (!isFinite(h)) return;
        senseBoxes.push({ type: 'Feature', properties: { color: t.mover ? '#9ca3af' : '#fca5a5', base: Math.max(0, h - 0.5), top: h + 0.5 },
                          geometry: { type: 'Polygon', coordinates: squareAt(p, 0.6) } });
      });
    });
    (truths || []).forEach(function (t) {
      if (!t || !t.lonlat || !isFinite(+t.agl)) return;
      const h = +t.agl;
      senseBoxes.push({ type: 'Feature', properties: { color: t.mover ? '#6b7280' : '#ef4444', base: Math.max(0, h - 1.4), top: h + 1.4 },
                        geometry: { type: 'Polygon', coordinates: squareAt(t.lonlat, 1.8) } });
      if (h > 1.4) senseBoxes.push({ type: 'Feature', properties: { color: '#b91c1c', base: 0, top: h - 1.4 },
                                     geometry: { type: 'Polygon', coordinates: squareAt(t.lonlat, 0.2) } });
    });
    renderHeights();
    ['sense-trails', 'sense-rings', 'sense-ring-dots', 'sense-tracks', 'sense-truth', 'sense-dets'].forEach(function (id) {
      if (map.getLayer(id)) { try { map.moveLayer(id); } catch (err) { /* order is cosmetic */ } }
    });
    return feats.length;
  }


  /** Show only one strength band of rays: 'all', 'strong' or 'weak'.
   *
   * A filter rather than a re-send. The features are already in the source and each carries the
   * share that decides its band, so choosing what to look at costs nothing and needs no solve.
   *
   * On a dense scene the negligible paths are most of the ink: somebody chasing the dominant
   * route wants them gone, and somebody asking why a spot is weak wants only those. Neither
   * question is served by always drawing both.
   *
   * The bounce dots follow the lines - otherwise hiding a path leaves its dots behind and the
   * map fills with markers belonging to nothing.
   */
  /* Band and transmitter are two independent questions - "gNB-n2, direct path only" is a
     reasonable one - and MapLibre takes a single filter per layer. Applying them separately
     would mean whichever was set last silently dropped the other, so they are always
     composed from the two pieces of state together. */
  function applyRayFilter() {
    const band = state.rayBand || 'all';
    const tx = state.rayTx || '';
    const parts = [];
    if (band === 'strong') parts.push(['>=', ['get', 'share'], WEAK_SHARE]);
    else if (band === 'weak') parts.push(['<', ['get', 'share'], WEAK_SHARE]);
    else if (band === 'direct') parts.push(['==', ['get', 'los'], true]);
    if (tx) parts.push(['==', ['get', 'tx'], tx]);
    const f = parts.length === 0 ? null : parts.length === 1 ? parts[0] : ['all'].concat(parts);
    ['rays-casing', 'rays-line'].forEach(function (id) {
      if (map.getLayer(id)) map.setFilter(id, f);
    });
    if (map.getLayer('ray-bounces-dot')) map.setFilter('ray-bounces-dot', f);
  }

  function setRayBand(band) {
    state.rayBand = band || 'all';
    applyRayFilter();
    emit();
  }

  function setRayTx(tx) {
    state.rayTx = tx || '';
    applyRayFilter();
    emit();
  }

  function showRays(on) {
    ['rays-casing', 'rays-line', 'ray-bounces-dot'].forEach(function (id) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    });
    state.raysVisible = !!on;
    emit();
  }

  return {
    init, setMode, addNode, addNodeAt, removeNode, removeRoute, setNodeHeight, setNodeRF, setRF,
    setLiveUE, gnbFull, MAX_GNB,
    setRays, clearRays, showRays, setRayBand, setRayTx, setSenseMarks, setAzPicker,
    setHandover, clearHandover,
    setServingLink, clearServingLink,
    addModel, removeModel, setPendingModel,
    addBuildingAt, removeCustomBuilding,
    exportManifest, importManifest, manifest, clearAll,
    setSite, getSite: () => state.site,
    setNodeTarget, importTargets, setTargetDefaults, startTargetRoute,
    importBuildings, exportBuildings, exportPackage, areaBuildings,
    /* The extent the scene actually covers: the drawn selection, or the viewport when nothing
       was drawn. Exported so a snapshot can frame itself on the scene rather than on whatever
       camera the user happened to leave the map at. */
    effectiveBbox,
    getState: () => state, NODE_STYLE
  };
};
