// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/* mapcore.js — the reusable 3D-map engine, parameterised by a city preset.
 * Exposes SM.mapcore.create(city) -> { map, api }.
 * `api` holds the map-level actions the UI and the Sionna tools call.
 */
window.SM = window.SM || {};

SM.mapcore = (function () {
  function create(initialCity) {
    // `city` is deliberately `let`, not `const`: switching to any place in the world (a
    // curated preset or a live search result) reassigns this same binding rather than
    // rebuilding the map, so every closure below (search bias, height fallback, reset)
    // picks up the new place automatically instead of needing to be re-wired per switch.
    let city = initialCity;
    const home = initialCity.home;

    // --- PMTiles protocol so MapLibre can read Overture's hosted archive ---
    if (!SM._pmRegistered) {
      const p = new pmtiles.Protocol();
      maplibregl.addProtocol('pmtiles', p.tile);
      SM._pmRegistered = true;
    }

    const map = new maplibregl.Map({
      container: 'map',
      style: SM.BASE_STYLE,
      center: home.center, zoom: home.zoom, pitch: home.pitch, bearing: home.bearing,
      maxPitch: 80, antialias: true
    });
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
    const geolocate = new maplibregl.GeolocateControl({
      positionOptions: { enableHighAccuracy: true }, trackUserLocation: true
    });
    map.addControl(geolocate, 'bottom-right');
    /* The scale bar, without MapLibre's ScaleControl. That control measures itself by calling
     * map.unproject() twice on every 'move' event, and with 3D terrain on, unproject() reads the
     * terrain's coordinate framebuffer back from the GPU (gl.readPixels) - a full pipeline stall,
     * twice a frame. Profiled panning with terrain on, it was 73% of all the time spent. This one
     * takes metres per pixel from the zoom and latitude at the centre (512 px tiles), which is
     * what the bar shows anyway, at most once a frame. Same markup, so the same look. */
    function scaleBar(maxWidth) {
      let el = null, raf = 0, m = null;
      const round = (x) => {
        const p = Math.pow(10, Math.floor(Math.log10(x))); const d = x / p;
        return p * (d >= 10 ? 10 : d >= 5 ? 5 : d >= 3 ? 3 : d >= 2 ? 2 : d >= 1 ? 1 : d);
      };
      const update = () => {
        raf = 0;
        if (!m || !el) return;
        const mpp = 40075016.686 * Math.cos(m.getCenter().lat * Math.PI / 180) / (512 * Math.pow(2, m.getZoom()));
        const maxM = mpp * maxWidth;
        const km = maxM >= 1000, d = round(km ? maxM / 1000 : maxM);
        el.style.width = (maxWidth * (km ? d * 1000 : d) / maxM) + 'px';
        el.textContent = d + (km ? '\u00a0km' : '\u00a0m');
      };
      const onMove = () => { if (!raf) raf = requestAnimationFrame(update); };
      return {
        onAdd(mm) {
          m = mm; el = document.createElement('div');
          el.className = 'maplibregl-ctrl maplibregl-ctrl-scale';
          m.on('move', onMove); update();
          return el;
        },
        onRemove() { if (m) m.off('move', onMove); cancelAnimationFrame(raf); if (el) el.remove(); el = null; m = null; }
      };
    }
    map.addControl(scaleBar(90), 'bottom-left');

    // Height expression: real height -> num_floors*3 -> current city's fallback. A function,
    // not a one-time constant, because switching city must re-derive it from whichever
    // place is active now (a searched place's fallback differs from a curated one's).
    // Mirrors SM.buildingHeight() as a MapLibre expression (which cannot call JS), so what
    // is drawn matches what the popup reports and what the scene builder extrudes.
    // A user override, held in feature-state, wins over anything the data says — this is
    // what makes an edited height visible on the map instead of only in the export.
    function heightExpr() {
      return ['case',
        // Removed or replaced: collapse to nothing. The footprint stays queryable, so the
        // building can still be clicked and brought back.
        ['==', ['feature-state', 'removed'], true], 0,
        ['coalesce',
          ['feature-state', 'height'],
          ['case',
            ['has', 'height'], ['get', 'height'],
            ['has', 'num_floors'], ['*', ['get', 'num_floors'], SM.FLOOR_HEIGHT_M],
            city.heightFallbackM
          ]
        ]
      ];
    }

    /* Per-building height overrides, keyed by Overture id — the same key the manifest's
     * building_edits use, so what is drawn and what the ray tracer receives cannot drift.
     * Held in MapLibre feature-state rather than a patched copy of the geometry: the
     * override then survives tiles unloading and reloading as the user pans and zooms. */
    /* Two layers, deliberately separate:
     *   permanent — saved to the store; comes back every time this place is opened
     *   session   — this page load only; the original height returns after a reload
     * A session value shadows a permanent one, so "try something quickly" works even on a
     * building whose corrected height is already saved. */
    const permEdits = {};
    const tempEdits = {};
    let onHeightOverride = null;
    const FEAT = (id) => ({ source: 'overture', sourceLayer: 'building', id: id });
    const REMOVED_LAYER = 'sm-removed-outline';

    /** The edit in force for a building, or undefined. */
    function editOf(id) {
      return tempEdits[id] !== undefined ? tempEdits[id] : permEdits[id];
    }
    function editModeOf(id) {
      if (tempEdits[id] !== undefined) return 'session';
      if (permEdits[id] !== undefined) return 'permanent';
      return null;
    }
    /** Merged view — what the map draws and what the scene manifest must record. */
    function getBuildingEdits() {
      const out = {};
      Object.keys(permEdits).forEach((id) => { out[id] = permEdits[id]; });
      Object.keys(tempEdits).forEach((id) => { out[id] = tempEdits[id]; });
      return out;
    }
    /** Just the height overrides, for callers that only care about those. */
    function getBuildingHeights() {
      const all = getBuildingEdits(), out = {};
      Object.keys(all).forEach((id) => { if (all[id].op === 'set_height') out[id] = all[id].height_m; });
      return out;
    }

    /* A building whose edit removes it — deleted outright, or replaced by a user mesh,
     * which means the original geometry must stop being part of the scene. */
    function isGone(edit) {
      return !!edit && (edit.op === 'delete' || edit.op === 'replace_with_model'
        || edit.op === 'replace_with_building');
    }

    function paintEdit(id) {
      const e = editOf(id);
      try {
        if (e && e.op === 'set_height') {
          // 'edited' is what colours it: a building the user changed should be findable on
          // the map without clicking every one to see which ones were touched.
          map.setFeatureState(FEAT(id), { height: e.height_m, removed: false, edited: true });
        } else if (isGone(e)) map.setFeatureState(FEAT(id), { removed: true, edited: false });
        else {
          map.removeFeatureState(FEAT(id), 'height');
          map.removeFeatureState(FEAT(id), 'removed');
          map.removeFeatureState(FEAT(id), 'edited');
        }
      } catch (err) { /* tile not loaded yet — MapLibre applies the state when it arrives */ }
    }

    /* Removed buildings leave a dashed footprint behind. Without it a deletion is
     * invisible and irreversible-looking: nothing marks the gap, and there is nothing to
     * click to bring the building back. Filters cannot read feature-state, so the layer is
     * driven by an explicit id list. */
    function refreshRemovedOutline() {
      if (!map.getLayer(REMOVED_LAYER)) return;
      const all = getBuildingEdits();
      const ids = Object.keys(all).filter((id) => isGone(all[id]));
      map.setFilter(REMOVED_LAYER, ['in', ['get', 'id'], ['literal', ids]]);
    }

    /* Rough centroid of a footprint's first ring — where a replacement mesh is anchored,
     * which is what the Python builder translates the model to. */
    function centroidOf(f) {
      const g = f && f.geometry;
      const ring = !g ? null
        : g.type === 'Polygon' ? g.coordinates[0]
        : g.type === 'MultiPolygon' ? (g.coordinates[0] || [])[0] : null;
      if (!ring || !ring.length) { const c = map.getCenter(); return [c.lng, c.lat]; }
      let x = 0, y = 0;
      ring.forEach((p) => { x += p[0]; y += p[1]; });
      return [SM.geo.round(x / ring.length, 6), SM.geo.round(y / ring.length, 6)];
    }

    function clampHeight(metres) {
      if (metres == null || !isFinite(Number(metres))) return null;
      // At least a step, at most a little taller than the Burj Khalifa.
      return Math.max(0.5, Math.min(1000, Number(metres)));
    }

    /* Apply an edit to a building. edit is one of
     *     {op:'set_height', height_m}
     *     {op:'delete'}
     *     {op:'replace_with_model', model, anchor_lonlat, rotation_deg?, scale?}
     * or null to reset the building to its original state.
     * mode: 'permanent' keeps it across sessions, 'session' (default) until reload.
     * opts.silent skips the store write and the change callback, for replaying edits that
     * are already recorded elsewhere. */
    function setBuildingEdit(id, edit, opts) {
      if (id == null || id === '') return null;
      opts = opts || {};
      const mode = opts.mode || 'session';
      let e = null;
      if (edit && edit.op === 'set_height') {
        const h = clampHeight(edit.height_m);
        e = h == null ? null : { op: 'set_height', height_m: h };
      } else if (edit && (edit.op === 'delete' || edit.op === 'replace_with_model'
                          || edit.op === 'replace_with_building')) {
        e = Object.assign({}, edit);
      }

      if (e == null) {
        delete tempEdits[id];
        const wasSaved = permEdits[id] !== undefined;
        delete permEdits[id];
        if (wasSaved && !opts.silent) SM.editStore.remove(id);
      } else if (mode === 'permanent') {
        delete tempEdits[id];          // a kept edit supersedes the trial one
        permEdits[id] = e;
        if (!opts.silent) SM.editStore.save(id, e);
      } else {
        tempEdits[id] = e;
      }
      paintEdit(id);
      refreshRemovedOutline();
      if (!opts.silent && onHeightOverride) onHeightOverride(getBuildingEdits());
      return e;
    }

    /** Back-compat helper: metres, or null to reset. */
    function setBuildingHeight(id, metres, opts) {
      const h = clampHeight(metres);
      return setBuildingEdit(id, h == null ? null : { op: 'set_height', height_m: h }, opts);
    }

    /** Undo just this building's session edit, leaving any saved one untouched. Used when
     *  the replacement editor is cancelled after it auto-removed the building. */
    function clearSessionEdit(id) {
      if (tempEdits[id] === undefined) return;
      delete tempEdits[id];
      paintEdit(id);
      refreshRemovedOutline();
      if (onHeightOverride) onHeightOverride(getBuildingEdits());
    }

    /** Drop the session layer, keeping saved edits. Used when the design is cleared. */
    function clearBuildingHeights() {
      Object.keys(tempEdits).forEach((id) => { delete tempEdits[id]; paintEdit(id); });
      refreshRemovedOutline();
      if (onHeightOverride) onHeightOverride(getBuildingEdits());
    }

    /* Restore everything saved previously. Applied silently — these are already in the
     * store — then reported once so the scene manifest records them too, because the
     * built scene must match what is on screen. */
    async function loadSavedHeights() {
      let saved = {};
      try { saved = await SM.editStore.load(); } catch (e) { return 0; }
      let n = 0;
      Object.keys(saved || {}).forEach((id) => {
        const e = saved[id];
        if (!e || !e.op) return;
        if (e.op === 'set_height' && clampHeight(e.height_m) == null) return;
        permEdits[id] = e;
        paintEdit(id);
        n++;
      });
      refreshRemovedOutline();
      if (n && onHeightOverride) onHeightOverride(getBuildingEdits());
      return n;
    }

    /* Zoom -> extruded height ramp. Defined once because it is applied both when the
     * layer is created and again on every city switch; when the two drifted apart, a
     * switch silently restored an older, higher zoom range and flattened the buildings. */
    const BUILDINGS_MINZOOM = 12;
    const BUILDINGS_FULL_HEIGHT_ZOOM = 14.5;
    function heightRampExpr() {
      return ['interpolate', ['linear'], ['zoom'],
        BUILDINGS_MINZOOM, 0, BUILDINGS_FULL_HEIGHT_ZOOM, heightExpr()];
    }

    // a click that landed on the antenna-direction picker (sionna.js az-sectors)
    const azHit = (e) => !!(map.getLayer('az-sectors') && map.queryRenderedFeatures(e.point, { layers: ['az-sectors'] }).length);
    let skyOn = true, terrainOn = SM.TERRAIN_ON !== false, onBuildingClick = null;   // see enableTerrain

    // ---- map type (roadmap / satellite / hybrid / terrain) -------------------
    const IMAGERY_SRC = 'sm-imagery', IMAGERY_LAYER = 'sm-imagery-layer';
    const DEM_SRC = 'terrain-dem', HILLSHADE_LAYER = 'sm-hillshade';
    let view = 'roadmap';
    let baseKind = null;    // basemap layer id -> class; null until the style has loaded
    let baseOrder = [];     // basemap layer ids, in draw order

    /* What a basemap layer *is*, so views can be expressed as "show roads and labels"
     * instead of a hardcoded list of ids that a basemap update would silently break.
     * Only layers present when the style first loads are classified — everything the
     * module adds afterwards (Overture buildings, the selection box, routes, the coverage
     * overlay) is deliberately absent from this map and is never touched by a view
     * switch. */
    function classifyBase(l) {
      // Basemap buildings stay off in every view: they are the basemap's own, unclickable
      // and unknown to the scene builder (see addBuildings). A view must never revive them.
      if (l['source-layer'] === 'building') return 'suppressed';
      if (l.type === 'background') return 'background';
      if (l.type === 'symbol') return 'label';
      if (l['source-layer'] === 'boundary') return 'boundary';
      if (l['source-layer'] === 'transportation' || l['source-layer'] === 'aeroway') {
        return l.type === 'fill' ? 'ground' : 'road';   // road *areas* are paint, not roads
      }
      return 'ground';   // landcover, landuse, park, water, waterway, the low-zoom relief raster
    }

    function captureBase() {
      if (baseKind) return;
      baseKind = {}; baseOrder = [];
      for (const l of (map.getStyle().layers || [])) {
        baseKind[l.id] = classifyBase(l);
        baseOrder.push(l.id);
      }
    }

    function setVis(id, on) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    }

    /* First still-present basemap layer matching a predicate — used as the insertion point
     * so imagery lands at the bottom and relief lands under the roads. */
    function firstBase(pred) {
      for (const id of baseOrder) if (map.getLayer(id) && pred(baseKind[id])) return id;
      return undefined;
    }

    function ensureDemSource() {
      if (!map.getSource(DEM_SRC)) {
        map.addSource(DEM_SRC, { type: 'raster-dem', tiles: [SM.TERRAIN_TILES],
                                 encoding: 'terrarium', tileSize: 256, maxzoom: SM.TERRAIN_MAXZOOM || 15 });
      }
    }

    function ensureViewLayers() {
      captureBase();
      if (!map.getLayer(IMAGERY_LAYER)) {
        if (!map.getSource(IMAGERY_SRC)) {
          map.addSource(IMAGERY_SRC, {
            type: 'raster', tiles: SM.IMAGERY.tiles, tileSize: SM.IMAGERY.tileSize,
            maxzoom: SM.IMAGERY.maxzoom, attribution: SM.IMAGERY.attribution
          });
        }
        // Directly above the background so every other layer — basemap and ours — draws
        // on top of it. The background stays visible underneath as the backdrop while
        // imagery tiles stream in, instead of flashing empty canvas.
        map.addLayer({ id: IMAGERY_LAYER, type: 'raster', source: IMAGERY_SRC,
                       layout: { visibility: 'none' },
                       paint: Object.assign({ 'raster-fade-duration': 200 }, SM.IMAGERY_PAINT) },
                     firstBase((k) => k !== 'background'));
      }
      if (!map.getLayer(HILLSHADE_LAYER)) {
        ensureDemSource();
        // Under the roads and labels but over the land/water fills, so relief shades the
        // ground the way a physical map does without tinting the roads drawn on it.
        map.addLayer({ id: HILLSHADE_LAYER, type: 'hillshade', source: DEM_SRC,
                       layout: { visibility: 'none' },
                       paint: { 'hillshade-exaggeration': 0.45,
                                'hillshade-shadow-color': '#5b5a4e',
                                'hillshade-highlight-color': '#fffdf5',
                                'hillshade-accent-color': '#93917f' } },
                     firstBase((k) => k === 'road' || k === 'boundary' || k === 'label'));
      }
    }

    /* User override for building opacity in the imagery views, set by the slider. null =
     * use the view's default. Scoped to satellite/hybrid because that is where the
     * imagery underneath is what you may want to see more or less of; the roadmap and
     * terrain views have nothing behind the buildings worth revealing. */
    let imageryBuildingOpacity = null;

    function getBuildingOpacity() {
      const show = SM.VIEW_LAYERS[view] || SM.VIEW_LAYERS.roadmap;
      return show.ramp === 'imagery' && imageryBuildingOpacity != null
        ? imageryBuildingOpacity : show.buildings;
    }

    /* Set 0..1. Buildings stay clickable at any value, including 0: queryRenderedFeatures
     * ignores paint opacity and only skips layers with visibility:none — so the slider can
     * be taken all the way to pure imagery without losing roof snapping or the click popup. */
    function setBuildingOpacity(v) {
      const n = Number(v);
      if (!isFinite(n)) return getBuildingOpacity();
      imageryBuildingOpacity = Math.max(0, Math.min(1, n));
      applyBuildingPaint();
      return imageryBuildingOpacity;
    }

    /* Colour and opacity of the Overture extrusions for the CURRENT view. One definition,
     * called from every place that can invalidate it — the layer being created, the city
     * changing (which re-derives the height expression from the new fallback), and a view
     * switch. When setCity applied the ramp on its own it silently reverted the
     * satellite-tuned colours the moment the user changed city while in satellite view. */
    /* Buildings the user changed are green, whatever the view's height ramp is doing —
     * an edit you cannot see on the map is an edit you will forget you made. */
    /* A site model's buildings carry their own facade colour (from the facade material), and
     * that is what they are drawn in: a stone hall is stone-coloured, not "a 20 m building". */
    function buildingColorExpr(ramp) {
      return ['case', ['boolean', ['feature-state', 'edited'], false], SM.EDITED_COLOR,
              ['has', 'facade'], ['get', 'facade'],
              ['interpolate', ['linear'], heightExpr()].concat(ramp)];
    }

    function applyBuildingPaint() {
      if (!map.getLayer('3d-buildings')) return;
      const show = SM.VIEW_LAYERS[view] || SM.VIEW_LAYERS.roadmap;
      const ramp = show.ramp === 'imagery' ? SM.HEIGHT_RAMP_IMAGERY : SM.HEIGHT_RAMP;
      map.setPaintProperty('3d-buildings', 'fill-extrusion-color', buildingColorExpr(ramp));
      map.setPaintProperty('3d-buildings', 'fill-extrusion-opacity', getBuildingOpacity());
      if (map.getLayer(ROOF_LAYER)) {
        map.setPaintProperty(ROOF_LAYER, 'fill-extrusion-opacity', getBuildingOpacity());
      }
    }

    /* ---- site models ------------------------------------------------------------------
     * A site is a measured model of one real place (see scene_builder/realsite): buildings
     * from survey footprints with LiDAR heights and roof colours from aerial imagery, and its
     * trees. While a site is active its buildings REPLACE the Overture source under the same
     * source id and layer name, so everything that works on buildings - the click card,
     * height edits, removal, roof snapping for nodes, the export to the scene builder - works
     * on them unchanged. Outside the site's extent there are then no buildings at all, which
     * is the honest picture: nothing else on the map was measured. */
    const ROOF_LAYER = 'site-roofs', TREE_LAYER = 'site-trees';
    let site = null;
    let siteSeq = 0;                  // bumped to defeat the PMTiles cache after a failed load
    let treeLayer = null;
    let treesOn = true;

    function siteFile(s, file) {
      return (window.SK_BASE || '') + '/api/map/sites/' + encodeURIComponent(s.id) + '/' + file;
    }
    function buildingsUrl() {
      return site ? 'pmtiles://' + siteFile(site, 'buildings.pmtiles') + (siteSeq ? '?v=' + siteSeq : '')
                  : SM.OVERTURE_BUILDINGS;
    }

    /* The roof: a 6 cm cap on top of each part, coloured from the imagery. Its base sits
     * exactly on the roof, so its sides never share a plane with the walls (which would
     * flicker), and it follows a height edit because it reads the same feature-state. */
    function roofTop(dz) {
      const h = heightExpr();
      return ['interpolate', ['linear'], ['zoom'], BUILDINGS_MINZOOM, 0, BUILDINGS_FULL_HEIGHT_ZOOM,
              ['case', ['==', h, 0], 0, ['+', h, dz]]];
    }
    function addRoofLayer() {
      if (map.getLayer(ROOF_LAYER) || !map.getLayer('3d-buildings')) return;
      map.addLayer({
        id: ROOF_LAYER, source: 'overture', 'source-layer': 'building',
        type: 'fill-extrusion', minzoom: BUILDINGS_MINZOOM, filter: ['has', 'roof'],
        paint: {
          'fill-extrusion-color': ['get', 'roof'],
          'fill-extrusion-base': roofTop(0),
          'fill-extrusion-height': roofTop(0.06),
          'fill-extrusion-opacity': getBuildingOpacity(),
          'fill-extrusion-vertical-gradient': false
        }
      }, map.getLayer(REMOVED_LAYER) ? REMOVED_LAYER : undefined);
    }

    function ensureTreeLayer() {
      if (!SM.createTreeLayer) return null;
      if (!treeLayer) treeLayer = SM.createTreeLayer(TREE_LAYER);
      if (!map.getLayer(TREE_LAYER) && map.getLayer('3d-buildings')) map.addLayer(treeLayer);
      treeLayer.setVisible(treesOn);
      return treeLayer;
    }

    let treeReq = 0;
    async function loadSiteTrees(s) {
      const my = ++treeReq;
      const tl = ensureTreeLayer();
      if (!tl) return 0;
      if (!s) { tl.setTrees(null); return 0; }
      try {
        const r = await fetch(siteFile(s, 'trees.json'));
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const t = await r.json();
        if (my !== treeReq) return 0;              // a newer site was set meanwhile
        const sp = t.species || [];
        // q[7]: ground_m, the LiDAR ground under the tree (tree_ground.py), when the site has it
        const kinds = t.trees.map((q) => [q[0], q[1], q[2], q[3], q[4], sp[q[6]] || '', q[7] == null ? null : q[7]]);
        tl.setTrees(kinds);
        return kinds.length;
      } catch (err) {
        if (my === treeReq) tl.setTrees(null);
        console.warn('site trees:', err && err.message);
        return 0;
      }
    }

    /* Outside a site model the trees come from the canopy height map (backend /api/map/trees, canopy_trees.py):
     * the area in view once zoomed in, at most CANOPY_HALF_M around the centre (the server caches per tile).
     * A site model keeps its own surveyed trees. */
    const CANOPY_MINZOOM = 15;          // street / neighbourhood view; a whole city is millions of trees
    const CANOPY_HALF_M = 1500;
    let canopyReq = 0, canopyTimer = null, canopyKey = '', canopyMoveBound = false;
    function scheduleCanopyTrees() {
      if (!canopyMoveBound) { canopyMoveBound = true; map.on('moveend', scheduleCanopyTrees); }
      clearTimeout(canopyTimer);
      canopyTimer = setTimeout(loadCanopyTrees, 500);
    }
    // Read-only hooks for the browser tests: how many trees are drawn, and the map to move it.
    SM.treeCount = () => (treeLayer ? treeLayer.count() : 0);
    SM.mapForTests = map;
    async function loadCanopyTrees() {
      if (site) return 0;
      const tl = ensureTreeLayer();
      if (!tl) return 0;
      if (map.getZoom() < CANOPY_MINZOOM) {
        ++canopyReq;
        if (canopyKey) { canopyKey = ''; tl.setTrees(null); }
        return 0;
      }
      const b = map.getBounds(), c = map.getCenter();
      const dLat = CANOPY_HALF_M / 111320, dLon = CANOPY_HALF_M / (111320 * Math.cos(c.lat * Math.PI / 180));
      const box = [Math.max(b.getWest(), c.lng - dLon), Math.max(b.getSouth(), c.lat - dLat),
                   Math.min(b.getEast(), c.lng + dLon), Math.min(b.getNorth(), c.lat + dLat)];
      const key = box.map((v) => v.toFixed(5)).join(',');
      if (key === canopyKey) return tl.count();
      const my = ++canopyReq;
      try {
        const r = await fetch('/api/map/trees?bbox=' + key);
        const t = await r.json();
        if (my !== canopyReq || site) return 0;
        if (!r.ok || !t.ok) throw new Error(t.error || ('HTTP ' + r.status));
        canopyKey = key;
        tl.setTrees(t.trees.length ? t.trees.map((q) => [q[0], q[1], q[2], q[3], q[4], '', null]) : null);
        return t.trees.length;
      } catch (err) {
        console.warn('canopy trees:', err && err.message);
        return 0;
      }
    }

    /* Point the building source at another archive. setUrl() on a vector source does not
     * reliably make MapLibre fetch new tiles (measured: the Overture tiles stayed on screen), so
     * the source is rebuilt: every layer drawn from it is taken off, the source is replaced and
     * the layers go back exactly where they were in the draw order. Click handlers are bound
     * by layer id and survive; feature-state does not, so the edits are painted again. */
    function rebuildBuildingSource() {
      const style = map.getStyle();
      const order = style.layers.map((l) => l.id);
      const mine = style.layers.filter((l) => l.source === 'overture');
      if (!mine.length && !map.getSource('overture')) return;
      const isMine = {};
      mine.forEach((l) => { isMine[l.id] = true; });
      const before = {};
      mine.forEach((l) => {
        const i = order.indexOf(l.id);
        before[l.id] = order.slice(i + 1).find((id) => !isMine[id]);
      });
      mine.forEach((l) => map.removeLayer(l.id));
      map.removeSource('overture');
      map.addSource('overture', {
        type: 'vector', url: buildingsUrl(), promoteId: { building: 'id' },
        attribution: site ? '' : '© <a href="https://overturemaps.org" target="_blank" rel="noopener">Overture Maps</a>'
      });
      mine.forEach((l) => map.addLayer(l, before[l.id] && map.getLayer(before[l.id]) ? before[l.id] : undefined));
      /* A source added to a map that is standing still asks for no tiles until the camera next
       * moves (measured: 0 tiles for 40 s, then all of them on the first pan). So once its
       * TileJSON is in, the camera is moved by an invisible amount and straight back. */
      const kick = (e) => {
        if (e.sourceId !== 'overture' || !e.isSourceLoaded) return;
        map.off('sourcedata', kick);
        const z = map.getZoom();
        map.jumpTo({ zoom: z + 1e-3 });
        map.jumpTo({ zoom: z });
      };
      map.on('sourcedata', kick);
      // and once more later, in case the TileJSON arrived before the listener could hear it
      setTimeout(() => kick({ sourceId: 'overture', isSourceLoaded: true }), 4000);
      Object.keys(getBuildingEdits()).forEach(paintEdit);
      refreshRemovedOutline();
      applyBuildingPaint();
    }

    /* Detailed buildings: LoD2 meshes measured from LiDAR for a few buildings of the site
     * (site.json "detailed"). Their flat extrusions are filtered off the building and roof
     * layers and the meshes drawn instead. The filter is by the building id (bid) every part
     * of a building shares. */
    const MESH_LAYER = 'site-meshes';
    let meshLayer = null, detailReq = 0;
    /* The meshes are a custom layer, which answers no clicks. So the flat extrusions taken off
     * '3d-buildings' are kept in a layer of their own that draws nothing (opacity 0 is skipped
     * when drawing, but its features are still found by queryRenderedFeatures) and gives the same
     * card as any other building: a measured building still says what it is when clicked. */
    const DETAIL_HIT_LAYER = 'site-detail-hit';
    function setDetailFilter(bids) {
      const not = bids && bids.length ? ['!', ['in', ['get', 'bid'], ['literal', bids]]] : null;
      if (map.getLayer('3d-buildings')) map.setFilter('3d-buildings', not);
      if (map.getLayer(ROOF_LAYER)) map.setFilter(ROOF_LAYER, not ? ['all', ['has', 'roof'], not] : ['has', 'roof']);
      if (!map.getLayer(DETAIL_HIT_LAYER) && map.getLayer('3d-buildings') && map.getSource('overture')) {
        map.addLayer({
          id: DETAIL_HIT_LAYER, source: 'overture', 'source-layer': 'building',
          type: 'fill-extrusion', minzoom: BUILDINGS_MINZOOM, filter: ['in', ['get', 'id'], ['literal', []]],
          paint: {
            'fill-extrusion-height': heightRampExpr(),
            'fill-extrusion-base': ['coalesce', ['get', 'min_height'], 0],
            'fill-extrusion-opacity': 0
          }
        });
        attachDetailClick();
      }
      if (map.getLayer(DETAIL_HIT_LAYER)) {
        map.setFilter(DETAIL_HIT_LAYER, bids && bids.length ? ['in', ['get', 'bid'], ['literal', bids]]
                                                            : ['in', ['get', 'id'], ['literal', []]]);
      }
    }
    let detailClickBound = false;
    function attachDetailClick() {
      if (detailClickBound || !mayEdit) return;
      detailClickBound = true;
      map.on('mouseenter', DETAIL_HIT_LAYER, () => (map.getCanvas().style.cursor = 'pointer'));
      map.on('mouseleave', DETAIL_HIT_LAYER, () => (map.getCanvas().style.cursor = ''));
      map.on('click', DETAIL_HIT_LAYER, (e) => {
        if (azHit(e)) return;      // a click on the antenna-direction picker is a direction, not a building
        const f = e.features && e.features[0]; if (!f) return;
        if (userBuiltAt(e.point) || addArmed) return;
        // a flat building in front of it on screen already answered this click
        if (map.queryRenderedFeatures(e.point, { layers: ['3d-buildings'] }).length) return;
        if (onBuildingClick) { onBuildingClick(f, e); return; }
        const popup = new maplibregl.Popup({ closeButton: true, offset: 12, maxWidth: '320px' });
        popup.setLngLat(e.lngLat).setDOMContent(buildingPopup(f, popup)).addTo(map);
      });
    }
    async function loadSiteDetail(s) {
      const my = ++detailReq;
      if (!meshLayer && SM.createSiteMeshLayer) meshLayer = SM.createSiteMeshLayer(MESH_LAYER);
      if (meshLayer && !map.getLayer(MESH_LAYER) && map.getLayer('3d-buildings')) map.addLayer(meshLayer);
      if (!s) { setDetailFilter(null); if (meshLayer) meshLayer.load([]); return 0; }
      try {
        const r = await fetch(siteFile(s, 'site.json'));
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const sj = await r.json();
        if (my !== detailReq) return 0;
        const det = sj.detailed || [];
        setDetailFilter([].concat(...det.map((d) => d.bids || [d.bid])));
        if (meshLayer) await meshLayer.load(det, (d, f) => '/api/map/sites/' + encodeURIComponent(s.id) + '/' + f);
        return det.length;
      } catch (err) {
        console.warn('site detail:', err && err.message);
        setDetailFilter(null);
        return 0;
      }
    }

    /** Make `s` ({id, name, ...}) the active site, or null to go back to Overture.
     *  opts.force reloads even if it is already active (after the auth token arrives). */
    function setSite(s, opts) {
      opts = opts || {};
      const want = s && s.id ? s : null;
      const same = (site && site.id) === (want && want.id);
      if (same && !opts.force) return site;
      site = want;
      if (opts.force) siteSeq++;
      if (map.getSource('overture')) rebuildBuildingSource();
      if (map.getLayer('3d-buildings')) {
        addRoofLayer();
        loadSiteTrees(site);
        loadSiteDetail(site);
        if (!site) { canopyKey = ''; scheduleCanopyTrees(); }
      }
      return site;
    }
    function setTreesVisible(on) {
      treesOn = !!on;
      if (treeLayer) treeLayer.setVisible(treesOn);
      return treesOn;
    }

    /* Switch map type. Implemented by toggling layer visibility rather than map.setStyle(),
     * because setStyle() drops every source and layer the module owns — the selected area,
     * imported buildings, UE routes and the Sionna coverage overlay would all vanish on a
     * view change, and the RF design would have to be rebuilt from scratch. */
    function setView(mode) {
      const want = SM.VIEW_LAYERS[mode] ? mode : 'roadmap';
      ensureViewLayers();
      const show = SM.VIEW_LAYERS[want];
      setVis(IMAGERY_LAYER, show.imagery);
      setVis(HILLSHADE_LAYER, show.hillshade);
      view = want;              // set before painting: the paint depends on the new view
      applyBuildingPaint();
      for (const id of baseOrder) {
        const kind = baseKind[id];
        if (kind === 'suppressed') { setVis(id, false); continue; }
        if (kind === 'background') { setVis(id, true); continue; }
        setVis(id, !!show[kind]);
      }
      view = want;
      return view;
    }

    /** Every piece of one building id as the tiles hold it — see buildingOutline. Also how
     *  the card recovers what a building was before the user redrew it. */
    function buildingPieces(id) {
      try {
        return map.querySourceFeatures('overture', { sourceLayer: 'building' })
          .filter((f) => String(f.id) === String(id));
      } catch (e) { return []; }
    }

    /* The click card: what this building is, how tall it is, where that height came from,
     * and a field to set it yourself. Built as DOM rather than an HTML string because the
     * name is OSM-sourced text and must be textContent, never innerHTML. Re-renders in
     * place after an edit so the reading and the note stay truthful. */
    /* The building card, as a short sequence of questions rather than a wall of controls.
     *
     *   info    what this building is, how tall, and whether that height is known or assumed
     *   height  type a new height, then choose whether to keep it
     *   edit    remove it, put your own model here, or add a new building
     *
     * Every step that changes something ends by asking Final or Temporary, so the choice is
     * always explicit and always means the same thing. */
    function buildingPopup(f, popup) {
      /* A building the user drew is rendered from its own edit, not from the tiles, so it
       * carries the edit's key. Everything below keys off that, which is what makes it as
       * clickable and as editable as any building that came with the map. */
      const id = f.properties.edit_id || f.properties.id;
      // Drawn on an empty plot rather than over an existing building: there is nothing
      // underneath it to come back if it goes.
      const synthetic = String(id).indexOf('new-') === 0;
      const box = document.createElement('div');
      box.className = 'bpop';
      let step = 'info';
      let chosenModel = null;

      const el = (tag, cls, text) => {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;    // never innerHTML: names are OSM text
        return e;
      };
      const button = (label, cls, onClick, title) => {
        const b = el('button', cls, label);
        if (title) b.title = title;
        b.onclick = onClick;
        return b;
      };
      const close = () => { if (popup) popup.remove(); };

      /* The two-choice commit every change ends with. */
      function keepRow(build, hint) {
        const q = el('div', 'bpop-note', hint || 'Keep this change:');
        box.appendChild(q);
        const row = el('div', 'bpop-act2');
        row.appendChild(button('Final', null, () => {
          const e = build(); if (e !== false) { setBuildingEdit(id, e, { mode: 'permanent' }); close(); }
        }, 'Keep it — this comes back every time the place is opened, and every scene built here uses it'));
        row.appendChild(button('Temporary', 'ghost', () => {
          const e = build(); if (e !== false) { setBuildingEdit(id, e, { mode: 'session' }); close(); }
        }, 'Only for this design — the change is built into this scene, but other scenes here open with the original'));
        box.appendChild(row);
      }

      function backRow(to) {
        const row = el('div', 'bpop-act2');
        row.appendChild(button('← Back', 'ghost', () => { step = to; render(); }));
        box.appendChild(row);
      }

      function render() {
        box.textContent = '';
        box.onclick = (ev) => ev.stopPropagation();   // never fall through to the map
        const info = SM.buildingHeight(f.properties, city.heightFallbackM);
        const edit = editOf(id);
        const mode = editModeOf(id);
        const override = edit && edit.op === 'set_height' ? edit.height_m : null;
        const built = edit && edit.op === 'replace_with_building' ? edit : null;
        const modelEdit = edit && edit.op === 'replace_with_model' ? edit : null;
        const shown = built ? built.height_m : (override != null ? override : info.m);

        box.appendChild(el('b', 'bpop-name',
          f.properties.edit_id && synthetic ? 'New building'
            : SM.buildingName(f.properties) || 'Building'));

        if (step === 'info') {
          const round1 = (v) => Math.round(v * 10) / 10;
          const kept = mode === 'permanent' ? ' · saved, returns next time'
            : mode === 'session' ? ' · temporary, until reload' : '';

          /* What the map data said before anything was touched. For a building the user
           * drew there is no such thing; for one they redrew or re-measured it still
           * exists in the tiles underneath, so it can be shown alongside. */
          const original = synthetic ? null
            : f.properties.edit_id ? SM.buildingHeight(
                (buildingPieces(id)[0] || { properties: {} }).properties, city.heightFallbackM)
            : info;
          const originalText = !original ? ''
            : original.source === 'measured' ? 'measured — the map data states it'
            : original.source === 'floors' ? 'estimated from ' + original.floors + ' floors'
            : 'estimated — the data gives no height or floor count';

          // 1. the height it is built at now
          const hLine = el('div', 'bpop-h');
          hLine.appendChild(el('span', null, 'Height: '));
          hLine.appendChild(el('b', null, round1(shown) + ' m'));
          box.appendChild(hLine);

          // 2. where it came from, and what it was before if you changed it
          const changed = original && Math.abs(round1(shown) - round1(original.m)) > 0.05;
          if (original) {
            const o = el('div', 'bpop-note');
            o.textContent = changed
              ? 'Was ' + round1(original.m) + ' m — ' + originalText
              : 'Original height, ' + originalText;
            box.appendChild(o);
          } else if (modelEdit) {
            box.appendChild(el('div', 'bpop-note', 'Height comes from the model itself.'));
          } else {
            box.appendChild(el('div', 'bpop-note', 'Height set by you when you drew it.'));
          }

          /* 3. what kind of change this is — the same four the map is coloured by, so the
           * card explains the colour rather than repeating it in different words. */
          const kind = modelEdit ? 'model'
            : built ? (synthetic ? 'drawn' : 'replaced')
            : override != null ? 'height' : null;
          if (edit && edit.op === 'delete') {
            box.appendChild(el('div', 'bpop-note', 'Removed from the scene' + kept));
          } else if (kind) {
            const row = el('div', 'bpop-kind');
            const dot = el('span', 'bpop-dot');
            dot.style.background = SM.EDIT_COLORS[kind];
            row.appendChild(dot);
            let text = SM.EDIT_KIND_TEXT[kind];
            if (kind === 'model') text += ': ' + modelEdit.model;
            if (built && built.rings.length > 1) text += ' · ' + built.rings.length + ' parts';
            row.appendChild(el('span', null, text + kept));
            box.appendChild(row);
          } else {
            box.appendChild(el('div', 'bpop-note', 'Not changed — as the map data has it.'));
          }

          if (!id) return;   // nothing to key an edit by
          const acts = el('div', 'bpop-stack');
          acts.appendChild(button('Change the height', null, () => { step = 'height'; render(); }));
          acts.appendChild(button('Edit the building', 'ghost', () => { step = 'edit'; render(); }));

          /* Two separate undos, because they answer different questions: "this height is
           * wrong" and "I should not have removed/replaced this". A building carries one
           * edit at a time, so each button is enabled only when that kind of change is in
           * force — a live button that would do nothing is worse than a disabled one that
           * says why. Both also forget the change if it was saved permanently. */
          const forgets = mode === 'permanent' ? ' and forget the saved change' : '';
          const undo = () => { setBuildingEdit(id, null); step = 'info'; render(); };

          const rh = button('Reset the height', 'ghost', undo,
            override != null ? 'Back to the original height in the data' + forgets
              : built ? 'You drew this building — it has no original height to go back to'
              : 'The height of this building has not been changed');
          rh.disabled = override == null;
          acts.appendChild(rh);

          const rb = button('Reset the building', 'ghost', undo,
            modelEdit ? 'Take your model out' + forgets
              : built && synthetic ? 'Take out the building you drew here' + forgets
              : isGone(edit) ? 'Bring the original building back' + forgets
              : 'This building has not been removed or replaced');
          rb.disabled = !isGone(edit);
          acts.appendChild(rb);

          box.appendChild(acts);
          return;
        }

        if (step === 'height') {
          box.appendChild(el('div', 'bpop-note', 'New height for this building:'));
          const row = el('div', 'bpop-row');
          const inp = el('input');
          inp.type = 'number'; inp.min = '0.5'; inp.max = '1000'; inp.step = '1';
          inp.value = String(Math.round(shown * 10) / 10);
          inp.title = 'Metres — the scene is built and ray traced at this value';
          row.appendChild(inp);
          row.appendChild(el('span', 'bpop-unit', 'm'));
          box.appendChild(row);
          setTimeout(() => { inp.focus(); inp.select(); }, 0);
          keepRow(() => (built
            ? Object.assign({}, built, { height_m: parseFloat(inp.value) })
            : { op: 'set_height', height_m: parseFloat(inp.value) }),
                  'Save this height as:');
          backRow('info');
          return;
        }

        if (step === 'edit') {
          box.appendChild(el('div', 'bpop-note', 'What would you like to do?'));
          const acts = el('div', 'bpop-stack');
          acts.appendChild(button('Remove the building', null, () => { step = 'remove'; render(); }));
          if (built) {
            // Its own outline, reopened in the editor it was drawn in — every part of it.
            acts.appendChild(button('Reshape this building', 'ghost', () => {
              close();
              if (actions.editUserBuilding) actions.editUserBuilding(id, built);
            }, 'Open the outline you drew and change it'));
          } else acts.appendChild(button('Add a replaced building', 'ghost', () => {
            close();
            beginReplacement();
          }, 'Take this building out and draw its replacement in place'));
          acts.appendChild(button('Add a new building', 'ghost', () => {
            close();
            beginNewBuilding();
          }, 'Keep this building and draw another one on the empty plot beside it'));
          box.appendChild(acts);
          backRow('info');
          return;
        }

        if (step === 'remove' && built && synthetic) {
          box.appendChild(el('div', 'bpop-note',
            'This building you drew will be taken out. Nothing stood here before it, so '
            + 'there is nothing to bring back.'));
          const acts = el('div', 'bpop-stack');
          acts.appendChild(button('Remove it', null, () => { setBuildingEdit(id, null); close(); },
            'Takes it out of the scene, and forgets it if it was saved'));
          box.appendChild(acts);
          backRow('edit');
          return;
        }

        if (step === 'remove') {
          box.appendChild(el('div', 'bpop-note',
            'This building will be taken out of the scene. The ray tracer will not see it.'));
          const acts = el('div', 'bpop-stack');
          acts.appendChild(button('Just remove it', null, () => { step = 'removeKeep'; render(); },
            'Leave the plot empty'));
          acts.appendChild(button('Remove, then build here', 'ghost', () => {
            close();
            beginReplacement();
          }, 'Take it out and draw a new building in its place'));
          box.appendChild(acts);
          backRow('edit');
          return;
        }

        /* Clearing the plot first is the point: the replacement is drawn over an empty
         * site, not on top of the building it is replacing. The removal is a session edit
         * until the editor commits, so cancelling puts the building straight back. */
        /* A new building is not a replacement: this one stays. It opens the same editor on
         * the empty plot just east of the clicked building, so the starting outline never
         * appears buried inside the building the user was looking at. */
        function beginNewBuilding() {
          if (!actions.designNewBuilding) return;
          const r = largestRing(f.geometry);
          const c = map.getCenter();
          if (!r || !r.length) { actions.designNewBuilding([c.lng, c.lat]); return; }
          let east = -180, latSum = 0;
          r.forEach((p) => { if (p[0] > east) east = p[0]; latSum += p[1]; });
          const lat = latSum / r.length;
          actions.designNewBuilding([east + 14 / SM.geo.mPerDegLon(lat), lat]);
        }

        function beginReplacement() {
          const priorSession = tempEdits[id];
          setBuildingEdit(id, { op: 'delete' }, { mode: 'session' });
          if (actions.designReplacement) actions.designReplacement(f, id, priorSession || null);
        }

        if (step === 'removeKeep') {
          box.appendChild(el('div', 'bpop-note', 'The plot will be left empty.'));
          keepRow(() => ({ op: 'delete' }), 'Save the map with it removed:');
          backRow('remove');
          return;
        }

      }

      render();
      return box;
    }

    /* "Add a new building": the user picks the spot first, then says what it is. Arming a
     * one-shot map click keeps that order — asking for dimensions before knowing where it
     * goes would be asking in the dark. */
    /* ---- footprint editor ---------------------------------------------------------
     * Runs in its own map, inside its own window, so the outline can be worked on at a
     * comfortable size without the design behind it moving. A second MapLibre instance
     * rather than borrowing the main one: reparenting a live WebGL canvas is fragile, and
     * the main map keeps its view, its nodes and its edits untouched while this is open.
     *
     * Each edge carries its length in metres, corners can be added and removed, and the
     * basemap can be switched off to judge the shape on its own. */
    function distM(a, b) {
      const lat = (a[1] + b[1]) / 2;
      return Math.hypot((b[0] - a[0]) * SM.geo.mPerDegLon(lat),
                        (b[1] - a[1]) * SM.geo.M_PER_DEG_LAT);
    }

    function ringOpen(ring) {
      const r = ring.slice();
      if (r.length > 1) {
        const a = r[0], b = r[r.length - 1];
        if (Math.abs(a[0] - b[0]) < 1e-12 && Math.abs(a[1] - b[1]) < 1e-12) r.pop();
      }
      return r;
    }

    /* The outline to edit, cleaned up.
     *
     * Vector tiles hand back a building as it was cut for rendering: a MultiPolygon whose
     * parts are courtyards and annexes, and rings carrying dozens of sub-metre steps from
     * the original survey. Editing that directly is what produced a tangle of handles over
     * a 1 m edge. Take the largest part — the building proper — and drop detail finer than
     * a person would ever place a corner at. */
    function ringAreaDeg(r) {
      let a = 0;
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        a += (r[j][0] * r[i][1]) - (r[i][0] * r[j][1]);
      }
      return Math.abs(a / 2);
    }

    /* One building can come back as several features sharing an id — the same footprint
     * carried in more than one tile, at different levels of detail (35 points in one, 27
     * in another; measured 86% overlap and 22 shared vertices, so these are duplicates,
     * not halves that need joining). Take the most detailed copy: using whichever happened
     * to be first gave a coarser outline than the building really has. */
    function bestPiece(rings) {
      let best = null, bestScore = -1;
      rings.forEach((r) => {
        if (!r || r.length < 3) return;
        const score = r.length * 1e6 + ringAreaDeg(r);
        if (score > bestScore) { bestScore = score; best = r; }
      });
      return best;
    }

    function largestRing(geom) {
      if (!geom) return null;
      const polys = geom.type === 'Polygon' ? [geom.coordinates]
        : geom.type === 'MultiPolygon' ? geom.coordinates : [];
      let best = null, bestA = -1;
      polys.forEach((p) => {
        const r = p && p[0];
        if (!r || r.length < 4) return;
        const a = ringAreaDeg(r);
        if (a > bestA) { bestA = a; best = r; }
      });
      return best;
    }

    /* Douglas–Peucker, with the tolerance expressed in metres. */
    function simplifyRing(ring, tolM) {
      const pts = ringOpen(ring);
      if (pts.length <= 4) return pts;
      const lat0 = pts[0][1];
      const mx = SM.geo.mPerDegLon(lat0), my = SM.geo.M_PER_DEG_LAT;
      const xy = pts.map((p) => [p[0] * mx, p[1] * my]);

      function seg(i, j, keep) {
        let far = -1, idx = -1;
        const ax = xy[i][0], ay = xy[i][1], bx = xy[j][0], by = xy[j][1];
        const dx = bx - ax, dy = by - ay;
        const len2 = dx * dx + dy * dy;
        for (let k = i + 1; k < j; k++) {
          const px = xy[k][0] - ax, py = xy[k][1] - ay;
          const t = len2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
          const d = Math.hypot(px - t * dx, py - t * dy);
          if (d > far) { far = d; idx = k; }
        }
        if (far > tolM && idx > 0) { seg(i, idx, keep); keep[idx] = 1; seg(idx, j, keep); }
      }
      const keep = {};
      keep[0] = 1; keep[xy.length - 1] = 1;
      seg(0, xy.length - 1, keep);
      // The ring closes, so the first/last span needs the same treatment.
      const out = pts.filter((p, i) => keep[i]);
      return out.length >= 3 ? out : pts;
    }

    /* Clean, editable outline for a building feature.
     *
     * A fixed tolerance does not work: 1.5 m leaves a surveyed civic building with thirty
     * corners and a label on every 1 m jog, while the same figure over-simplifies a small
     * shed. Tighten progressively until the outline is something a person can actually
     * work with — one handle per real corner, one line per side. */
    function buildingOutline(feature, maxPoints, siblings) {
      let r = null;
      if (siblings && siblings.length) {
        r = bestPiece(siblings.map((f) => largestRing(f.geometry)).filter(Boolean));
      }
      if (!r) r = largestRing(feature && feature.geometry);
      if (!r || r.length < 3) return null;
      /* Bound the ERROR, not the corner count.
       *
       * Squeezing every building down to twelve corners meant escalating the tolerance to
       * tens of metres, which moved walls up to 7.9 m off where they really are — the
       * outline stopped being the building. Accuracy wins: this shape is extruded into a
       * scene a ray tracer runs on, so a metre of drift is a metre of wrong geometry.
       * A sub-metre tolerance still removes duplicate points and true collinear survey
       * noise; the point cap is only a safety valve for pathological rings, and even then
       * the tolerance never grows past 2 m. */
      const cap = maxPoints || 60;
      const tries = [0.3, 0.5, 0.8, 1.2, 2.0];
      let out = simplifyRing(r, tries[0]);
      for (let i = 0; i < tries.length; i++) {
        out = simplifyRing(r, tries[i]);
        if (out.length <= cap) break;
      }
      return out;
    }

    function createFootprintEditor(container, ring, onSize, opts) {
      opts = opts || {};
      // Buildings already taken out of the scene — above all the one being replaced. The
      // editor runs its own map with its own copy of the data, so the main map's
      // feature-state means nothing here; they have to be filtered out explicitly, or the
      // building you just removed is still standing under the outline you are drawing.
      const hidden = (opts.hideIds || []).map(String);
      /* An empty outline is a legal starting state: a new building is drawn from nothing,
       * so there is no footprint to open with. Everything below treats "no outline yet" as
       * a shape with no walls rather than as a broken polygon. */
      let pts = ringOpen(ring || []).map((p) => [p[0], p[1]]);
      const originalLens = [];   // edge lengths as opened, for "reset this side"
      const hasRing = () => pts.length >= 3;
      const centre = opts.center || [0, 0];
      const cx = pts.length ? pts.reduce((a, p) => a + p[0], 0) / pts.length : centre[0];
      const cy = pts.length ? pts.reduce((a, p) => a + p[1], 0) / pts.length : centre[1];

      const m2 = new maplibregl.Map({
        container: container, style: SM.BASE_STYLE,
        center: [cx, cy], zoom: 17.4, pitch: 0, attributionControl: false
      });
      m2.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
      m2.addControl(new maplibregl.ScaleControl({ maxWidth: 90, unit: 'metric' }), 'bottom-left');

      let vHandles = [], ready = false, snapshot = null;
      let height = 20, tilted = false;

      const EMPTY = { type: 'FeatureCollection', features: [] };
      const polyData = () => (hasRing()
        ? { type: 'Feature', properties: {},
            geometry: { type: 'Polygon', coordinates: [pts.concat([pts[0]])] } }
        : EMPTY);
      /* Edge lengths, placed BESIDE each wall rather than on it.
       *
       * Sitting the label on the midpoint put it underneath the line and the handle there,
       * which is what made the numbers unreadable. Each label is pushed out along the
       * edge's outward normal, so it lands clear of the outline on the empty side. */
      const LABEL_OFFSET_M = 4;
      const edgeData = () => {
        if (!hasRing()) return EMPTY;
        const latAvg = pts.reduce((a, p) => a + p[1], 0) / pts.length;
        const mx = SM.geo.mPerDegLon(latAvg), my = SM.geo.M_PER_DEG_LAT;
        const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
        const cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
        return { type: 'FeatureCollection', features: pts.map((p, i) => {
          const q = pts[(i + 1) % pts.length];
          const len = distM(p, q);
          const midLon = (p[0] + q[0]) / 2, midLat = (p[1] + q[1]) / 2;
          // Normal to the edge, in metres, flipped to point away from the outline's centre.
          let nx = -((q[1] - p[1]) * my), ny = ((q[0] - p[0]) * mx);
          const n = Math.hypot(nx, ny) || 1;
          nx /= n; ny /= n;
          if (nx * ((midLon - cx) * mx) + ny * ((midLat - cy) * my) < 0) { nx = -nx; ny = -ny; }
          return { type: 'Feature',
            /* Digits and 'm' only. The basemap's glyph set draws neither a space nor a
             * decimal point, so "12 m" and "7.4m" both came out with a tofu box. */
            properties: { label: String(Math.max(0, Math.round(len))) + 'm' },
            geometry: { type: 'Point',
              coordinates: [midLon + (nx * LABEL_OFFSET_M) / mx,
                            midLat + (ny * LABEL_OFFSET_M) / my] } };
        }) };
      };

      function sizeOf() {
        if (!pts.length) return { width: 0, depth: 0 };
        const lons = pts.map((p) => p[0]), lats = pts.map((p) => p[1]);
        const midLat = (Math.min.apply(null, lats) + Math.max.apply(null, lats)) / 2;
        return {
          width: (Math.max.apply(null, lons) - Math.min.apply(null, lons)) * SM.geo.mPerDegLon(midLat),
          depth: (Math.max.apply(null, lats) - Math.min.apply(null, lats)) * SM.geo.M_PER_DEG_LAT
        };
      }

      /* Everything the user drew, as the parts of one building.
       *
       * A chain that was never closed still describes a piece of the building — a wing
       * drawn as a few walls off the side. Only closed figures used to count, so those
       * walls were silently left out of the building they obviously belong to. A chain is
       * closed between its own two ends, which for a wing off a straight wall is exactly
       * the wall it was drawn from. A single point or a lone line encloses nothing at all,
       * and nothing can be built from that — those are reported, not guessed at. */
      function buildParts() {
        const rings = hasRing() ? [pts.concat([pts[0]])] : [];
        let unusable = 0;
        drawnLines.forEach((l) => {
          if (isClosed(l)) rings.push(l.slice());
          else if (l.length >= 3) rings.push(l.concat([[l[0][0], l[0][1]]]));
          else unusable++;
        });
        return { rings: rings, unusable: unusable };
      }

      /* Every part, as one geometry, so the height preview shows the whole building
       * rather than only the piece it started as. */
      function allData() {
        const rings = buildParts().rings;
        if (!rings.length) return EMPTY;
        return { type: 'Feature', properties: {},
                 geometry: { type: 'MultiPolygon', coordinates: rings.map((r) => [r]) } };
      }

      function paint() {
        if (!ready) return;
        m2.getSource('fp').setData(polyData());
        m2.getSource('fp-all').setData(allData());
        m2.getSource('fp-edge').setData(edgeData());
        if (onSize) onSize(sizeOf());
      }

      function clearHandles() {
        vHandles.forEach((h) => h.remove());
        vHandles = [];
      }

      /* Corners for the lines and figures the user drew. They were rendered but not
       * grabbable, so anything drawn was frozen the moment it was kept — the one thing you
       * always want next is to nudge a corner. A closed figure keeps its first and last
       * point identical, so moving either moves both and the figure stays shut. */
      function buildLineHandles() {
        drawnLines.forEach((line, li) => {
          const closed = isClosed(line);
          const last = line.length - 1;
          line.forEach((p, pi) => {
            if (closed && pi === last) return;      // same point as index 0
            const el = document.createElement('div');
            el.className = 'fp-lhandle';
            el.title = 'Drag to move this corner';
            const mk = new maplibregl.Marker({ element: el, draggable: true })
              .setLngLat(p).addTo(m2);
            let lastSnap = null;
            mk.on('drag', () => {
              const l = mk.getLngLat();
              const snap = snapAt(m2.project([l.lng, l.lat]), line[pi]);
              lastSnap = snap;
              const np = snap ? [snap.point[0], snap.point[1]] : [l.lng, l.lat];
              line[pi] = np;
              if (closed && pi === 0) line[last] = [np[0], np[1]];
              if (snap) mk.setLngLat(np);
              showSnap(snap ? snap.point : null, snap && snap.kind);
              paintDraft();
            });
            mk.on('dragstart', () => { el._moved = true; lastSnap = null; });
            mk.on('dragend', () => {
              showSnap(null);
              // Dropped on a wall: join it there, so the line and the wall are one thing.
              if (lastSnap && lastSnap.kind === 'edge'
                  && weldToSegment(lastSnap.seg, lastSnap.point) && opts.onStatus) {
                opts.onStatus('Joined to that wall — it now has a corner here.');
              } else if (lastSnap && lastSnap.kind === 'corner' && opts.onStatus) {
                opts.onStatus('Corners joined.');
              }
              lastSnap = null;
              buildHandles(); paint(); paintDraft();
              setTimeout(() => { el._moved = false; }, 0);
            });
            el.ondblclick = (ev) => {
              ev.preventDefault(); ev.stopPropagation();
              if (el._moved) return;
              askDeleteDrawnCorner(li, pi, line[pi]);
            };
            el.oncontextmenu = (ev) => {
              ev.preventDefault(); ev.stopPropagation();
              addDraftPointAt(line[pi], line[pi]);
            };
            vHandles.push(mk);
          });
        });
      }

      /* Corner handles are draggable; the small squares between them are the "add a corner
       * here" affordance. Right-clicking a corner takes it out — down to a triangle, below
       * which there is no polygon left. */
      function buildHandles() {
        clearHandles();
        buildLineHandles();
        pts.forEach((p, i) => {
          const el = document.createElement('div');
          el.className = 'fp-handle';
          el.title = 'Drag to move this corner · right-click to remove it';
          const mk = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(p).addTo(m2);
          /* Dragging a corner latches onto any other corner or line end it passes over,
           * so two can actually be brought together rather than merely placed near. */
          let lastSnap = null;
          mk.on('drag', () => {
            const l = mk.getLngLat();
            const snap = snapAt(m2.project([l.lng, l.lat]), pts[i]);
            lastSnap = snap;
            if (snap) { pts[i] = [snap.point[0], snap.point[1]]; mk.setLngLat(pts[i]); }
            else pts[i] = [l.lng, l.lat];
            showSnap(snap ? snap.point : null, snap && snap.kind);
            paint();
          });
          mk.on('dragstart', () => { el._moved = true; lastSnap = null; });
          mk.on('dragend', () => {
            showSnap(null);
            let msg = '';
            if (lastSnap && lastSnap.kind === 'edge' && weldToSegment(lastSnap.seg, lastSnap.point)) {
              msg = 'Joined to that wall — it now has a corner here.';
            } else if (lastSnap && lastSnap.kind === 'corner') msg = 'Corners joined.';
            if (mergeCoincident()) msg = 'Corners joined.';
            if (msg && opts.onStatus) opts.onStatus(msg);
            lastSnap = null;
            buildHandles();
            paint();
            setTimeout(() => { el._moved = false; }, 0);
          });
          /* Double-click removes. A single click is far too easy to trigger while working
           * the outline, and it still asks before anything goes. */
          el.ondblclick = (ev) => {
            ev.preventDefault(); ev.stopPropagation();
            if (el._moved) return;
            askDeleteCorner(i, pts[i]);
          };
          // Right-click on a corner starts (or continues) a drawn line exactly there.
          el.oncontextmenu = (ev) => {
            ev.preventDefault(); ev.stopPropagation();
            addDraftPointAt(pts[i], pts[i]);
          };
          vHandles.push(mk);
        });
      }

      /* Which wall a point is closest to, and where on it. */
      function nearestEdge(lonlat) {
        const latAvg = pts.reduce((a, p) => a + p[1], 0) / pts.length;
        const mx = SM.geo.mPerDegLon(latAvg), my = SM.geo.M_PER_DEG_LAT;
        const P = [lonlat[0] * mx, lonlat[1] * my];
        let best = Infinity, at = -1, hit = null;
        pts.forEach((p, i) => {
          const q = pts[(i + 1) % pts.length];
          const A = [p[0] * mx, p[1] * my], B = [q[0] * mx, q[1] * my];
          const dx = B[0] - A[0], dy = B[1] - A[1];
          const l2 = dx * dx + dy * dy;
          const t = l2 ? Math.max(0, Math.min(1, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / l2)) : 0;
          const cxp = A[0] + t * dx, cyp = A[1] + t * dy;
          const d = Math.hypot(P[0] - cxp, P[1] - cyp);
          if (d < best) { best = d; at = i; hit = [cxp / mx, cyp / my]; }
        });
        return { index: at, point: hit };
      }

      /* Delete a wall. The outline has to stay closed, so the wall's two ends are merged
       * into one corner and its neighbours join up across the gap. Three corners is the
       * floor — below that there is no polygon left. */
      function deleteEdge(i) {
        if (pts.length <= 3) return false;
        const j = (i + 1) % pts.length;
        const mid = [(pts[i][0] + pts[j][0]) / 2, (pts[i][1] + pts[j][1]) / 2];
        const keep = Math.min(i, j), drop = Math.max(i, j);
        pts[keep] = mid;
        pts.splice(drop, 1);
        buildHandles(); paint();
        return true;
      }

      /* Walls you draw yourself, kept separate from the outline.
       *
       * Splicing a new wall into the existing ring was the problem: two points inserted at
       * the nearest edge dragged the footprint into a spike nobody asked for. A drawn wall
       * now lives in its own draft — right-click to start, the line follows the cursor,
       * right-click again to end it and begin the next. Nothing touches the outline until
       * the chain is closed, and then it becomes the outline. */
      /* Reopening a building the user drew: its first part is the outline, the rest come
       * back as the parts they were, so nothing is lost by editing it a second time. */
      let drawnLines = (opts.extraRings || []).map((r) => r.map((p) => [p[0], p[1]]));
      let draft = [];        // corners of the chain being drawn
      let cursor = null;     // where the rubber band currently reaches
      const SNAP_PX = 14;

      /* Everything a drawn line is allowed to latch onto: the outline's corners, the ends
       * of lines already drawn, and the chain's own first corner. Without this the two
       * geometries could only ever be visually close, never actually joined — the point
       * had to land on the exact same coordinate, which no hand can do. */
      function snapCandidates() {
        const out = pts.slice();
        drawnLines.forEach((l) => l.forEach((p) => out.push(p)));
        if (draft.length) out.push(draft[0]);
        return out;
      }
      /* Where the next point will land: a corner if one is close, otherwise anywhere along
       * an existing wall. Starting a line partway down a wall is a normal thing to want —
       * corners-only snapping made you place it roughly and nudge it afterwards, which
       * never actually touched the wall. Corners win over walls, since hitting a corner is
       * the more specific intent. Returns {point, kind, ref} or null. */
      function snapAt(screenPt, exclude) {
        let best = null, bestD = SNAP_PX;
        snapCandidates().forEach((c) => {
          if (c === exclude) return;          // a corner never snaps to itself
          const s2 = m2.project(c);
          const d = Math.hypot(s2.x - screenPt.x, s2.y - screenPt.y);
          if (d <= bestD) { bestD = d; best = c; }
        });
        if (best) return { point: best, kind: 'corner', ref: best };

        const segs = [];
        for (let i = 0; i < pts.length; i++) {
          segs.push({ a: pts[i], b: pts[(i + 1) % pts.length], on: { kind: 'outline', i: i } });
        }
        drawnLines.forEach((l, li) => {
          for (let i = 0; i + 1 < l.length; i++) segs.push({ a: l[i], b: l[i + 1], on: { kind: 'drawn', li: li, si: i } });
        });
        let bd = SNAP_PX, bp = null, bseg = null;
        segs.forEach((sg) => {
          if (sg.a === exclude || sg.b === exclude) return;
          const A = m2.project(sg.a), B = m2.project(sg.b);
          const dx = B.x - A.x, dy = B.y - A.y, l2 = dx * dx + dy * dy;
          const t = l2 ? Math.max(0, Math.min(1,
            ((screenPt.x - A.x) * dx + (screenPt.y - A.y) * dy) / l2)) : 0;
          const px = A.x + t * dx, py = A.y + t * dy;
          const d = Math.hypot(screenPt.x - px, screenPt.y - py);
          if (d <= bd) { bd = d; const ll = m2.unproject([px, py]); bp = [ll.lng, ll.lat]; bseg = sg.on; }
        });
        // Which wall it is is what lets the two actually be joined, not merely touch.
        return bp ? { point: bp, kind: 'edge', ref: null, seg: bseg } : null;
      }

      /* Bringing a corner onto a wall joins them.
       *
       * Snapping alone only put the point at the same place — the wall knew nothing about
       * it, so the two shapes touched without being joined, and pulling the wall apart
       * later left the point behind. The wall gains a corner exactly where the point
       * landed, so from then on they move as one. Nothing is inserted if the wall already
       * has a corner there. */
      function weldToSegment(seg, p) {
        if (!seg || !p) return false;
        const same = (q) => q && Math.abs(q[0] - p[0]) < 1e-11 && Math.abs(q[1] - p[1]) < 1e-11;
        if (seg.kind === 'outline') {
          if (!hasRing() || seg.i >= pts.length) return false;
          const j = (seg.i + 1) % pts.length;
          if (same(pts[seg.i]) || same(pts[j])) return false;
          pts.splice(seg.i + 1, 0, [p[0], p[1]]);
          // That wall is two walls now, so neither half has an original length to reset to.
          // Every other wall keeps its own, so "Reset" still works where it means something.
          originalLens[seg.i] = null;
          originalLens.splice(seg.i + 1, 0, null);
          return true;
        }
        const line = drawnLines[seg.li];
        if (!line || seg.si + 1 >= line.length) return false;
        if (same(line[seg.si]) || same(line[seg.si + 1])) return false;
        line.splice(seg.si + 1, 0, [p[0], p[1]]);
        return true;
      }

      /* Two corners sitting on the same spot are one corner. Dropping one onto another is
       * how a shape gets tidied up, so fold them together instead of leaving a zero-length
       * wall behind — which would show as a 0 m measurement and be impossible to grab. */
      function mergeCoincident() {
        if (pts.length <= 3) return false;
        const key = (p) => p[0].toFixed(8) + ',' + p[1].toFixed(8);
        const seen = {}, out = [];
        let merged = false;
        pts.forEach((p) => {
          const k = key(p);
          if (seen[k]) { merged = true; return; }
          seen[k] = 1; out.push(p);
        });
        if (merged && out.length >= 3) { pts = out; return true; }
        return false;
      }
      function showSnap(c, kind) {
        if (!ready || !m2.getSource('fp-snap')) return;
        m2.getSource('fp-snap').setData(c
          ? { type: 'Feature', properties: { corner: kind === 'corner' ? 1 : 0 },
              geometry: { type: 'Point', coordinates: c } }
          : { type: 'FeatureCollection', features: [] });
      }

      function draftData() {
        const line = cursor && draft.length ? draft.concat([cursor]) : draft.slice();
        const feats = [];
        if (line.length > 1) {
          feats.push({ type: 'Feature', properties: {},
                       geometry: { type: 'LineString', coordinates: line } });
        }
        return { type: 'FeatureCollection', features: feats };
      }
      function draftPointData() {
        return { type: 'FeatureCollection', features: draft.map((p, i) => ({
          type: 'Feature', properties: { first: i === 0 ? 1 : 0 },
          geometry: { type: 'Point', coordinates: p } })) };
      }
      function draftLenData() {
        const line = cursor && draft.length ? draft.concat([cursor]) : draft.slice();
        const feats = [];
        for (let i = 0; i + 1 < line.length; i++) {
          const a = line[i], b = line[i + 1];
          feats.push({ type: 'Feature',
            properties: { label: String(Math.max(0, Math.round(distM(a, b)))) + 'm' },
            geometry: { type: 'Point', coordinates: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] } });
        }
        return { type: 'FeatureCollection', features: feats };
      }
      /* Lines the user has finished. They stay on the map as their own geometry — not
       * folded into the outline — so several can be drawn and joined up by hand. */
      function linesData() {
        // Only chains of two or more are lines; a single point is drawn by the dot layer.
        return { type: 'FeatureCollection', features: drawnLines
          .filter((l) => l.length >= 2)
          .map((l) => ({ type: 'Feature', properties: {},
                         geometry: { type: 'LineString', coordinates: l } })) };
      }
      function linesFillData() {
        return { type: 'FeatureCollection', features: drawnLines
          .filter(isClosed)
          .map((l) => ({ type: 'Feature', properties: {},
                         geometry: { type: 'Polygon', coordinates: [l] } })) };
      }
      function linesPtData() {
        const f = [];
        drawnLines.forEach((l) => l.forEach((p) => f.push({
          type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: p } })));
        return { type: 'FeatureCollection', features: f };
      }
      /* Same treatment as the outline's measurements: pushed to one side of the line in
       * real coordinates rather than nudged in screen space, so they sit clear of the line
       * AND are clickable exactly where they appear. */
      function linesLenData() {
        const f = [];
        drawnLines.forEach((l) => {
          const latAvg = l.reduce((a, p) => a + p[1], 0) / l.length;
          const mx = SM.geo.mPerDegLon(latAvg), my = SM.geo.M_PER_DEG_LAT;
          for (let i = 0; i + 1 < l.length; i++) {
            const a = l[i], b = l[i + 1];
            let nx = -((b[1] - a[1]) * my), ny = ((b[0] - a[0]) * mx);
            const n = Math.hypot(nx, ny) || 1;
            nx /= n; ny /= n;
            f.push({ type: 'Feature',
              properties: { label: String(Math.max(0, Math.round(distM(a, b)))) + 'm' },
              geometry: { type: 'Point', coordinates: [
                (a[0] + b[0]) / 2 + (nx * LABEL_OFFSET_M) / mx,
                (a[1] + b[1]) / 2 + (ny * LABEL_OFFSET_M) / my] } });
          }
        });
        return { type: 'FeatureCollection', features: f };
      }

      function paintDraft() {
        if (!ready) return;
        m2.getSource('fp-draft').setData(draftData());
        m2.getSource('fp-draft-pt').setData(draftPointData());
        m2.getSource('fp-draft-len').setData(draftLenData());
        m2.getSource('fp-lines').setData(linesData());
        m2.getSource('fp-lines-fill').setData(linesFillData());
        if (m2.getSource('fp-all')) m2.getSource('fp-all').setData(allData());
        m2.getSource('fp-lines-pt').setData(linesPtData());
        m2.getSource('fp-lines-len').setData(linesLenData());
        if (opts.onDraft) opts.onDraft(draft.length, drawnLines.length, drawnLines.filter(isClosed).length);
      }

      /* Turn the whole building — outline and every part drawn beside it — about its own
       * centre. Applied to the coordinates as a delta from the last angle rather than
       * layered on at draw time, so corners, measurements, the 3D block and what finally
       * gets saved are all the same rotated thing. The centre of a shape is unmoved by
       * rotating about it, so repeated small turns do not drift. */
      let rotDeg = 0;
      function rotateBy(deg) {
        const all = pts.slice();
        drawnLines.forEach((l) => l.forEach((p) => all.push(p)));
        if (!all.length || !deg) return;
        const lon0 = all.reduce((a, p) => a + p[0], 0) / all.length;
        const lat0 = all.reduce((a, p) => a + p[1], 0) / all.length;
        const th = (deg * Math.PI) / 180, cos = Math.cos(th), sin = Math.sin(th);
        const rot = (p) => {
          const e = SM.geo.toENU(p[0], p[1], lon0, lat0);
          return SM.geo.fromENU(e[0] * cos - e[1] * sin, e[0] * sin + e[1] * cos, lon0, lat0);
        };
        pts = pts.map(rot);
        drawnLines = drawnLines.map((l) => {
          const closed = isClosed(l);
          const out = (closed ? ringOpen(l) : l).map(rot);
          return closed ? out.concat([[out[0][0], out[0][1]]]) : out;
        });
        buildHandles(); paint(); paintDraft();
      }

      /* A building model dropped on the plot: shown where it will stand and draggable, so
       * it can be put exactly where it belongs before anything is saved. */
      let modelMarker = null, modelName = null, modelShape = null, modelRot = 0;
      let modelScale = 1, modelUp = 'z';
      let modelMeshLayer = null;      // the real triangles, when they can be had
      function clearModel() {
        if (modelMarker) modelMarker.remove();
        modelMarker = null; modelName = null; modelShape = null; modelRot = 0;
        modelScale = 1; modelUp = 'z';
        if (modelMeshLayer) modelMeshLayer.clear();
        paintModel();
      }

      /* The model's own footprint, standing at the marker. A pin told you nothing about
       * what you had placed — not its size, not its shape, not whether it fits the plot.
       * The outline comes from the mesh itself, so this is the building, not a symbol. */
      function modelData() {
        if (!modelMarker || !modelShape) return EMPTY;
        const l = modelMarker.getLngLat();
        return { type: 'Feature',
                 properties: { h: (modelShape.height_m || 3) * modelScale },
                 geometry: { type: 'Polygon', coordinates:
                   [SM.modelRing(modelShape, [l.lng, l.lat], modelRot, modelScale)] } };
      }
      /* The model as it really is. The extruded footprint stands in only while the mesh
       * is on its way, or if it could not be read — a box is a placeholder, not a preview. */
      function paintModelMesh() {
        if (!ready || !modelMeshLayer || !modelMarker) return;
        const l = modelMarker.getLngLat();
        modelMeshLayer.setPlacement([l.lng, l.lat], modelRot, modelScale);
        m2.triggerRepaint();
      }

      async function loadModelMesh(name, up) {
        if (!ready || !SM.modelMesh) return false;
        const mesh = await SM.modelMesh(name, up);
        if (!mesh || modelName !== name) return false;
        if (!modelMeshLayer) {
          modelMeshLayer = SM.createMeshLayer('fp-model-mesh');
          modelMeshLayer.setColor([0.13, 0.83, 0.93], 1.0);
          m2.addLayer(modelMeshLayer);
        }
        modelMeshLayer.setMesh(mesh.pos, mesh.norm);
        paintModelMesh();
        paintModel();                 // the placeholder box steps aside
        return true;
      }

      function paintModel() {
        if (!ready) return;
        if (!m2.getSource('fp-model')) {
          m2.addSource('fp-model', { type: 'geojson', data: EMPTY });
          m2.addLayer({ id: 'fp-model-3d', type: 'fill-extrusion', source: 'fp-model',
            paint: { 'fill-extrusion-color': SM.NEW_COLOR,
                     'fill-extrusion-height': ['get', 'h'], 'fill-extrusion-base': 0,
                     'fill-extrusion-opacity': 0.8, 'fill-extrusion-vertical-gradient': true } });
        }
        // With the real thing on screen, the box would only be a shell around it.
        const showBox = !(modelMeshLayer && modelMeshLayer.hasMesh());
        m2.getSource('fp-model').setData(showBox ? modelData() : EMPTY);
        paintModelMesh();
      }

      function placeModel(name, lonlat, shape, opt) {
        const keep = lonlat || (modelMarker ? modelMarker.getLngLat() : null);
        clearModel();
        modelName = name;
        modelShape = shape || null;
        modelScale = (opt && +opt.scale > 0) ? +opt.scale : 1;
        modelUp = (opt && opt.up === 'y') ? 'y' : 'z';
        modelRot = (opt && +opt.rotation_deg) || 0;
        lonlat = keep;
        const el = document.createElement('div');
        el.className = 'fp-model';
        el.title = name + ' — drag it where the building goes';
        modelMarker = new maplibregl.Marker({ element: el, draggable: true })
          .setLngLat(lonlat || m2.getCenter()).addTo(m2);
        // Its own triangles, if the server can tessellate them.
        loadModelMesh(name, modelUp);
        modelMarker.on('drag', paintModel);       // the building follows the hand
        modelMarker.on('dragend', () => {
          paintModel();
          if (opts.onStatus) opts.onStatus('Model moved. Save when it is where you want it.');
        });
        paintModel();
      }

      function clearDrawnLines() { drawnLines = []; buildHandles(); paintDraft(); }

      /* Adding a corner to the chain being drawn. Shared, because a right-click on a
       * corner handle never reaches the map canvas underneath — without this, the one
       * place you most want to start a line from would be the one place you could not. */
      function addDraftPointAt(p, ref) {
        if (draft.length >= 3 && ref && ref === draft[0]) {
          // closeDraft says what actually happened — whether the figure stands on its own
          // or, on an empty plot, just became the building. Don't talk over it.
          finishDraft();
          showSnap(null);
          return;
        }
        draft.push([p[0], p[1]]);
        cursor = null;
        showSnap(null);
        paintDraft();
        if (opts.onStatus) {
          opts.onStatus(draft.length === 1
            ? 'Wall started. Right-click for the next corner, or Esc to finish.'
            : 'Right-click for the next corner, Esc to finish, or the first corner to close the shape.');
        }
      }
      function clearDraft() {
        draft = []; cursor = null; showSnap(null); paintDraft();
        if (opts.onStatus) opts.onStatus('');
      }
      const isClosed = (l) => l.length >= 4
        && Math.abs(l[0][0] - l[l.length - 1][0]) < 1e-12
        && Math.abs(l[0][1] - l[l.length - 1][1]) < 1e-12;

      /* Close the chain into a figure of its own.
       *
       * It does NOT become the building's outline. Closing used to overwrite the outline,
       * so drawing a second figure made the first building disappear — a closed figure is
       * just a figure, and stands alongside everything else drawn. Making one the
       * building is a separate, deliberate step. */
      function closeDraft() {
        if (draft.length < 3) return false;
        drawnLines.push(draft.concat([draft[0]]));
        clearDraft();
        /* Nothing to stand alongside yet: on an empty plot the first figure closed IS the
         * building, so it becomes the outline instead of waiting to be promoted. */
        if (!hasRing()) {
          useAsOutline();
          if (opts.onStatus) opts.onStatus('That is the building outline. Draw more parts, or set the height.');
          return true;
        }
        buildHandles();
        if (opts.onStatus) {
          opts.onStatus('Closed figure kept. It stands on its own — press “Use as outline” '
            + 'to make it this building.');
        }
        return true;
      }

      /** Adopt the most recent closed figure as the building's outline, on request. */
      function useAsOutline() {
        for (let i = drawnLines.length - 1; i >= 0; i--) {
          if (!isClosed(drawnLines[i])) continue;
          pts = ringOpen(drawnLines[i]).map((p) => [p[0], p[1]]);
          drawnLines.splice(i, 1);
          originalLens.length = 0;
          pts.forEach((p, k) => originalLens.push(distM(p, pts[(k + 1) % pts.length])));
          buildHandles(); paint(); paintDraft();
          if (opts.onStatus) opts.onStatus('That figure is now the building outline.');
          return true;
        }
        return false;
      }
      const finishDraft = closeDraft;   // the panel button keeps its old name

      function insertNearest(lonlat) {
        const latAvg = pts.reduce((a, p) => a + p[1], 0) / pts.length;
        const mx = SM.geo.mPerDegLon(latAvg), my = SM.geo.M_PER_DEG_LAT;
        const P = [lonlat[0] * mx, lonlat[1] * my];
        let best = Infinity, at = -1, hit = null;
        pts.forEach((p, i) => {
          const q = pts[(i + 1) % pts.length];
          const A = [p[0] * mx, p[1] * my], B = [q[0] * mx, q[1] * my];
          const dx = B[0] - A[0], dy = B[1] - A[1];
          const l2 = dx * dx + dy * dy;
          const t = l2 ? Math.max(0, Math.min(1, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / l2)) : 0;
          const cxp = A[0] + t * dx, cyp = A[1] + t * dy;
          const d = Math.hypot(P[0] - cxp, P[1] - cyp);
          if (d < best) { best = d; at = i; hit = [cxp / mx, cyp / my]; }
        });
        if (at < 0) return;
        pts.splice(at + 1, 0, hit);
        buildHandles(); paint();
      }

      /* Deleting a wall is destructive and a double-click is easy to do by accident, so it
       * asks first — right where the wall is, not in a dialog somewhere else. */
      let askPopup = null;
      function highlightEdge(i) {
        if (!ready || !m2.getSource('fp-sel')) return;
        const data = i == null ? { type: 'FeatureCollection', features: [] }
          : { type: 'Feature', properties: {}, geometry: { type: 'LineString',
              coordinates: [pts[i], pts[(i + 1) % pts.length]] } };
        m2.getSource('fp-sel').setData(data);
      }

      function askDeleteEdge(i, lngLat) {
        if (askPopup) { askPopup.remove(); askPopup = null; }
        highlightEdge(i);        // show which wall is about to go
        const len = Math.max(0, Math.round(distM(pts[i], pts[(i + 1) % pts.length])));
        const box = document.createElement('div');
        box.className = 'fp-ask';
        const q = document.createElement('div');
        q.className = 'fp-ask-q';
        q.textContent = pts.length <= 3
          ? 'This outline is already a triangle — no wall can be removed.'
          : 'Delete this ' + len + ' m line?';
        box.appendChild(q);
        const row = document.createElement('div');
        row.className = 'fp-ask-row';
        if (pts.length > 3) {
          const del = document.createElement('button');
          del.className = 'danger';
          del.textContent = 'Delete';
          del.onclick = () => { deleteEdge(i); highlightEdge(null); if (askPopup) askPopup.remove(); askPopup = null; };
          row.appendChild(del);
        }
        const no = document.createElement('button');
        no.textContent = pts.length > 3 ? 'Cancel' : 'OK';
        no.onclick = () => { highlightEdge(null); if (askPopup) askPopup.remove(); askPopup = null; };
        row.appendChild(no);
        box.appendChild(row);
        askPopup = new maplibregl.Popup({ closeButton: false, offset: 10, maxWidth: '230px' })
          .setLngLat(lngLat).setDOMContent(box).addTo(m2);
        askPopup.on('close', () => highlightEdge(null));
      }

      function closeAsk() {
        if (askPopup) { askPopup.remove(); askPopup = null; }
        highlightEdge(null);
      }

      /* Which drawn segment a point is nearest, across every line and figure. */
      function nearestDrawnSegment(lonlat) {
        const latAvg = pts.length ? pts.reduce((a, p) => a + p[1], 0) / pts.length : lonlat[1];
        const mx = SM.geo.mPerDegLon(latAvg), my = SM.geo.M_PER_DEG_LAT;
        const P = [lonlat[0] * mx, lonlat[1] * my];
        let best = Infinity, hit = null;
        drawnLines.forEach((line, li) => {
          for (let si = 0; si + 1 < line.length; si++) {
            const A = [line[si][0] * mx, line[si][1] * my];
            const B = [line[si + 1][0] * mx, line[si + 1][1] * my];
            const dx = B[0] - A[0], dy = B[1] - A[1], l2 = dx * dx + dy * dy;
            const t = l2 ? Math.max(0, Math.min(1, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / l2)) : 0;
            const d = Math.hypot(P[0] - (A[0] + t * dx), P[1] - (A[1] + t * dy));
            if (d < best) { best = d; hit = { li: li, si: si }; }
          }
        });
        return hit;
      }

      function highlightDrawn(h) {
        if (!ready || !m2.getSource('fp-sel')) return;
        const line = h && drawnLines[h.li];
        m2.getSource('fp-sel').setData(line
          ? { type: 'Feature', properties: {},
              geometry: { type: 'LineString', coordinates: [line[h.si], line[h.si + 1]] } }
          : { type: 'FeatureCollection', features: [] });
      }

      /* Cut one segment out of something the user drew.
       *
       * A closed figure opens up into a chain; an open chain splits into the two pieces
       * either side. Both pieces are kept — a lone leftover point is legitimate here, since
       * anything at all may be drawn. */
      function deleteDrawnSegment(li, si) {
        const line = drawnLines[li];
        if (!line || si + 1 >= line.length) return false;
        let pieces;
        if (isClosed(line)) {
          const open = ringOpen(line), n = open.length, out = [];
          for (let k = 1; k <= n; k++) out.push(open[(si + k) % n]);
          pieces = [out];
        } else {
          pieces = [line.slice(0, si + 1), line.slice(si + 1)].filter((p) => p.length >= 1);
        }
        drawnLines.splice(li, 1, ...pieces);
        buildHandles(); paintDraft();
        return true;
      }

      function askDeleteDrawn(h, lngLat) {
        closeAsk();
        highlightDrawn(h);
        const line = drawnLines[h.li];
        const len = Math.max(0, Math.round(distM(line[h.si], line[h.si + 1])));
        const box = document.createElement('div');
        box.className = 'fp-ask';
        const q = document.createElement('div');
        q.className = 'fp-ask-q';
        q.textContent = 'Delete this ' + len + ' m line you drew?';
        box.appendChild(q);
        const row = document.createElement('div');
        row.className = 'fp-ask-row';
        const del = document.createElement('button');
        del.className = 'danger'; del.textContent = 'Delete';
        del.onclick = () => { deleteDrawnSegment(h.li, h.si); closeAsk(); };
        const no = document.createElement('button');
        no.textContent = 'Cancel';
        no.onclick = closeAsk;
        row.appendChild(del); row.appendChild(no);
        box.appendChild(row);
        askPopup = new maplibregl.Popup({ closeButton: false, offset: 10, maxWidth: '240px' })
          .setLngLat(lngLat).setDOMContent(box).addTo(m2);
        askPopup.on('close', () => highlightEdge(null));
      }

      /* Take a corner out of something the user drew. A closed figure stays closed while
       * it still has three corners; below that it becomes an open chain, which is allowed. */
      function deleteDrawnCorner(li, pi) {
        const line = drawnLines[li];
        if (!line) return false;
        const closed = isClosed(line);
        const open = closed ? ringOpen(line) : line.slice();
        if (pi < 0 || pi >= open.length) return false;
        open.splice(pi, 1);
        if (closed && open.length >= 3) drawnLines[li] = open.concat([open[0]]);
        else if (open.length >= 1) drawnLines[li] = open;
        else drawnLines.splice(li, 1);
        buildHandles(); paintDraft();
        return true;
      }

      function askDeleteDrawnCorner(li, pi, lngLat) {
        closeAsk();
        const box = document.createElement('div');
        box.className = 'fp-ask';
        const q = document.createElement('div');
        q.className = 'fp-ask-q';
        q.textContent = 'Remove this corner from the line you drew?';
        box.appendChild(q);
        const row = document.createElement('div');
        row.className = 'fp-ask-row';
        const del = document.createElement('button');
        del.className = 'danger'; del.textContent = 'Remove';
        del.onclick = () => { deleteDrawnCorner(li, pi); closeAsk(); };
        const no = document.createElement('button');
        no.textContent = 'Cancel'; no.onclick = closeAsk;
        row.appendChild(del); row.appendChild(no);
        box.appendChild(row);
        askPopup = new maplibregl.Popup({ closeButton: false, offset: 12, maxWidth: '240px' })
          .setLngLat(lngLat).setDOMContent(box).addTo(m2);
      }

      /* Set one drawn segment to an exact length, the same way the outline's walls work:
       * the far end slides along the segment's own direction, so its angle survives. */
      function setDrawnLength(li, si, metres) {
        const line = drawnLines[li];
        if (!line || si + 1 >= line.length) return;
        const a = line[si], b = line[si + 1];
        const cur = distM(a, b);
        if (!(cur > 0) || !(metres > 0)) return;
        const k = metres / cur;
        const np = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
        line[si + 1] = np;
        // A closed figure repeats its first point at the end — keep the pair in step.
        if (isClosed(line)) {
          if (si + 1 === line.length - 1) line[0] = [np[0], np[1]];
          else if (si + 1 === 0) line[line.length - 1] = [np[0], np[1]];
        }
        buildHandles(); paintDraft();
      }

      function askEditDrawnLength(h, lngLat) {
        closeAsk();
        highlightDrawn(h);
        const line = drawnLines[h.li];
        const before = distM(line[h.si], line[h.si + 1]);
        const box = document.createElement('div');
        box.className = 'fp-ask';
        const q = document.createElement('div');
        q.className = 'fp-ask-q';
        q.textContent = 'Length of this line, in metres:';
        box.appendChild(q);
        const r1 = document.createElement('div');
        r1.className = 'fp-ask-row';
        const inp = document.createElement('input');
        inp.type = 'number'; inp.min = '0.5'; inp.max = '2000'; inp.step = '1';
        inp.value = String(Math.round(before * 10) / 10);
        inp.className = 'fp-ask-in';
        r1.appendChild(inp); box.appendChild(r1);
        const r2 = document.createElement('div');
        r2.className = 'fp-ask-row';
        const apply = document.createElement('button');
        apply.className = 'go'; apply.textContent = 'Apply';
        apply.onclick = () => { setDrawnLength(h.li, h.si, parseFloat(inp.value)); closeAsk(); };
        inp.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); apply.onclick(); } };
        const rst = document.createElement('button');
        rst.textContent = 'Reset';
        rst.title = 'Back to the length it had before this change';
        rst.onclick = () => { setDrawnLength(h.li, h.si, before); closeAsk(); };
        const no = document.createElement('button');
        no.textContent = 'Cancel'; no.onclick = closeAsk;
        r2.appendChild(apply); r2.appendChild(rst); r2.appendChild(no);
        box.appendChild(r2);
        askPopup = new maplibregl.Popup({ closeButton: false, offset: 12, maxWidth: '250px' })
          .setLngLat(lngLat).setDOMContent(box).addTo(m2);
        setTimeout(() => { inp.focus(); inp.select(); }, 0);
      }

      function askDeleteCorner(i, lngLat) {
        closeAsk();
        const box = document.createElement('div');
        box.className = 'fp-ask';
        const q = document.createElement('div');
        q.className = 'fp-ask-q';
        q.textContent = pts.length <= 3
          ? 'This outline is already a triangle — no corner can be removed.'
          : 'Remove this corner? The two walls either side will join up.';
        box.appendChild(q);
        const row = document.createElement('div');
        row.className = 'fp-ask-row';
        if (pts.length > 3) {
          const del = document.createElement('button');
          del.className = 'danger'; del.textContent = 'Remove';
          del.onclick = () => { pts.splice(i, 1); buildHandles(); paint(); closeAsk(); };
          row.appendChild(del);
        }
        const no = document.createElement('button');
        no.textContent = pts.length > 3 ? 'Cancel' : 'OK';
        no.onclick = closeAsk;
        row.appendChild(no);
        box.appendChild(row);
        askPopup = new maplibregl.Popup({ closeButton: false, offset: 12, maxWidth: '240px' })
          .setLngLat(lngLat).setDOMContent(box).addTo(m2);
      }

      /* Set a wall to an exact length. The wall's far end slides along its own direction,
       * so the angle is kept and only the length changes. */
      function setEdgeLength(i, metres) {
        const j = (i + 1) % pts.length;
        const cur = distM(pts[i], pts[j]);
        if (!(cur > 0) || !(metres > 0)) return;
        const k = metres / cur;
        pts[j] = [pts[i][0] + (pts[j][0] - pts[i][0]) * k,
                  pts[i][1] + (pts[j][1] - pts[i][1]) * k];
        buildHandles(); paint();
      }

      function askEditLength(i, lngLat) {
        closeAsk();
        highlightEdge(i);
        const cur = distM(pts[i], pts[(i + 1) % pts.length]);
        const box = document.createElement('div');
        box.className = 'fp-ask';
        const q = document.createElement('div');
        q.className = 'fp-ask-q';
        q.textContent = 'Length of this wall, in metres:';
        box.appendChild(q);
        const row = document.createElement('div');
        row.className = 'fp-ask-row';
        const inp = document.createElement('input');
        inp.type = 'number'; inp.min = '0.5'; inp.max = '2000'; inp.step = '1';
        inp.value = String(Math.round(cur * 10) / 10);
        inp.className = 'fp-ask-in';
        row.appendChild(inp);
        box.appendChild(row);
        const row2 = document.createElement('div');
        row2.className = 'fp-ask-row';
        const apply = document.createElement('button');
        apply.className = 'go'; apply.textContent = 'Apply';
        apply.onclick = () => { setEdgeLength(i, parseFloat(inp.value)); closeAsk(); };
        inp.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); apply.onclick(); } };
        const rst = document.createElement('button');
        rst.textContent = 'Reset';
        rst.title = 'Back to this wall\u2019s original length';
        rst.disabled = originalLens[i] == null;
        rst.onclick = () => { setEdgeLength(i, originalLens[i]); closeAsk(); };
        const no = document.createElement('button');
        no.textContent = 'Cancel';
        no.onclick = closeAsk;
        row2.appendChild(apply); row2.appendChild(rst); row2.appendChild(no);
        box.appendChild(row2);
        const note = document.createElement('div');
        note.className = 'fp-ask-note';
        note.textContent = 'Kept when you save the building — Final or Temporary.';
        box.appendChild(note);
        askPopup = new maplibregl.Popup({ closeButton: false, offset: 12, maxWidth: '250px' })
          .setLngLat(lngLat).setDOMContent(box).addTo(m2);
        setTimeout(() => { inp.focus(); inp.select(); }, 0);
      }

      /* Esc finishes the wall you are drawing. Three corners is the least that can enclose
       * anything, so below that there is nothing to complete and the draft is dropped
       * rather than left half-made. Bound to the document because the map canvas does not
       * hold keyboard focus. */
      /* Esc finishes the line being drawn and KEEPS it. It stays on the map as its own
       * line — it is not folded into the outline and it does not disappear — so more can
       * be drawn and joined up by hand. Only "Close shape" turns a chain into the outline. */
      function onKey(ev) {
        if (ev.key !== 'Escape' || !draft.length) return;
        ev.preventDefault();
        /* Whatever has been drawn is kept — one point, one line, or an open chain of any
         * length. Shapes get closed only when the user asks for it; nothing here insists
         * on a finished figure. */
        const n = draft.length;
        drawnLines.push(draft.slice());
        clearDraft();
        buildHandles();
        if (opts.onStatus) {
          opts.onStatus(n === 1
            ? 'Point kept. Draw more, or press “Close shape” once a chain has three corners.'
            : 'Kept ' + (n - 1) + (n === 2 ? ' line.' : ' lines.') +
              ' Draw more, or press “Close shape” to turn a chain into the outline.');
        }
      }
      document.addEventListener('keydown', onKey);

      m2.on('load', () => {
        /* Real buildings around the plot, extruded. Without them the outline floats in an
         * abstract diagram; with them you can see whether the thing you are drawing fits
         * between its neighbours. */
        if (!m2.getSource('overture')) {
          m2.addSource('overture', { type: 'vector', url: SM.OVERTURE_BUILDINGS,
                                     promoteId: { building: 'id' } });
        }
        (m2.getStyle().layers || []).forEach((l) => {
          if (l['source-layer'] === 'building') m2.setLayoutProperty(l.id, 'visibility', 'none');
        });
        m2.addLayer({ id: 'ctx-3d', source: 'overture', 'source-layer': 'building',
          type: 'fill-extrusion', minzoom: 12,
          filter: ['!', ['in', ['get', 'id'], ['literal', hidden]]],
          paint: { 'fill-extrusion-color': '#c3ccd6',
                   'fill-extrusion-height': ['case', ['has', 'height'], ['get', 'height'],
                     ['has', 'num_floors'], ['*', ['get', 'num_floors'], SM.FLOOR_HEIGHT_M], 9],
                   'fill-extrusion-base': ['coalesce', ['get', 'min_height'], 0],
                   'fill-extrusion-opacity': 0.85, 'fill-extrusion-vertical-gradient': true } });
        m2.addSource('fp', { type: 'geojson', data: polyData() });
        m2.addSource('fp-all', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        m2.addSource('fp-sel', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        m2.addSource('fp-draft', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        m2.addSource('fp-draft-pt', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        m2.addSource('fp-draft-len', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        m2.addSource('fp-lines', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        m2.addSource('fp-lines-pt', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        m2.addSource('fp-lines-len', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        m2.addSource('fp-lines-fill', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        m2.addSource('fp-snap', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        m2.addSource('fp-edge', { type: 'geojson', data: edgeData() });
        m2.addLayer({ id: 'fp-fill', type: 'fill', source: 'fp',
          paint: { 'fill-color': '#22d3ee', 'fill-opacity': 0.3 } });
        m2.addLayer({ id: 'fp-line', type: 'line', source: 'fp',
          paint: { 'line-color': '#0d7a8c', 'line-width': 2.5 } });
        // The replacement itself, at the height being typed — the point of a 3D view.
        // Hidden until the height step: while the outline is being drawn there is no
        // height to show, and an extruded block would hide the very shape being edited.
        m2.addLayer({ id: 'fp-3d', type: 'fill-extrusion', source: 'fp-all',
          layout: { visibility: 'none' },
          paint: { 'fill-extrusion-color': '#22d3ee', 'fill-extrusion-height': height,
                   'fill-extrusion-base': 0, 'fill-extrusion-opacity': 0.55,
                   'fill-extrusion-vertical-gradient': true } });
        /* Use whatever font the basemap already ships glyphs for. Naming a font the style
         * has no glyphs for is what turned every space in "12 m" into a tofu box. */
        /* Read the raw style, not getLayoutProperty — the latter returns undefined for a
         * font the style declares, which sent this to MapLibre's default fontstack
         * ("Open Sans Regular"). OpenFreeMap serves no such glyphs, so every character
         * came out as a tofu box. Fall back to the stack the basemap actually ships. */
        let font = ['Noto Sans Regular'];
        (m2.getStyle().layers || []).some((l) => {
          const f = l.layout && l.layout['text-font'];
          if (f && f.length) { font = f; return true; }
          return false;
        });
        // The wall currently picked for deletion, drawn over the outline in red.
        m2.addLayer({ id: 'fp-sel', type: 'line', source: 'fp-sel',
          paint: { 'line-color': '#e5342a', 'line-width': 5, 'line-opacity': 0.95 } });
        // The chain being drawn: amber, dashed, clearly not part of the outline yet.
        // Finished lines: solid amber, so they read as kept rather than in progress.
        m2.addLayer({ id: 'fp-lines-fill', type: 'fill', source: 'fp-lines-fill',
          paint: { 'fill-color': '#e8901b', 'fill-opacity': 0.16 } });
        m2.addLayer({ id: 'fp-lines-line', type: 'line', source: 'fp-lines',
          paint: { 'line-color': '#e8901b', 'line-width': 3 } });
        m2.addLayer({ id: 'fp-lines-dot', type: 'circle', source: 'fp-lines-pt',
          paint: { 'circle-radius': 5, 'circle-color': '#ffffff',
                   'circle-stroke-color': '#e8901b', 'circle-stroke-width': 2.5 } });
        m2.addLayer({ id: 'fp-draft-line', type: 'line', source: 'fp-draft',
          paint: { 'line-color': '#e8901b', 'line-width': 2.5, 'line-dasharray': [2, 1.4] } });
        m2.addLayer({ id: 'fp-draft-dot', type: 'circle', source: 'fp-draft-pt',
          paint: { 'circle-radius': ['case', ['==', ['get', 'first'], 1], 7, 5],
                   'circle-color': '#ffffff', 'circle-stroke-color': '#e8901b',
                   'circle-stroke-width': 2.5 } });
        /* Measurements for the lines and figures the user drew — the same treatment the
         * outline's walls get, so both can be read and both can be clicked to set a length. */
        m2.addLayer({ id: 'fp-lines-len', type: 'symbol', source: 'fp-lines-len',
          layout: { 'text-field': ['get', 'label'], 'text-size': 12, 'text-font': font,
                    'text-allow-overlap': true, 'text-padding': 4 },
          paint: { 'text-color': '#8a4b00', 'text-halo-color': '#ffffff',
                   'text-halo-width': 2.2 } });
        m2.addLayer({ id: 'fp-draft-len', type: 'symbol', source: 'fp-draft-len',
          layout: { 'text-field': ['get', 'label'], 'text-size': 12, 'text-font': font,
                    'text-allow-overlap': true, 'text-offset': [0, -1.1] },
          paint: { 'text-color': '#8a4b00', 'text-halo-color': '#ffffff',
                   'text-halo-width': 2.2 } });
        m2.addLayer({ id: 'fp-len', type: 'symbol', source: 'fp-edge',
          layout: {
            'text-field': ['get', 'label'], 'text-size': 12.5, 'text-font': font,
            // Let MapLibre drop a label rather than pile them up: an unreadable stack of
            // overlapping numbers is worse than showing the ones that fit.
            'text-allow-overlap': true, 'text-ignore-placement': true,
            'text-padding': 3, 'text-anchor': 'center'
          },
          paint: { 'text-color': '#06333c', 'text-halo-color': '#ffffff',
                   'text-halo-width': 2.2, 'text-halo-blur': 0.3 } });
        m2.doubleClickZoom.disable();     // double-click is a command in here, not a zoom
        ['fp-fill', 'fp-line'].forEach((id) => {
          m2.on('dblclick', id, (ev) => {
            ev.preventDefault();
            const near = nearestEdge([ev.lngLat.lng, ev.lngLat.lat]);
            if (near.index < 0) return;
            askDeleteEdge(near.index, ev.lngLat);
          });
        });
        // The same gesture on your own lines and figures.
        ['fp-lines-line', 'fp-lines-fill'].forEach((id) => {
          m2.on('dblclick', id, (ev) => {
            ev.preventDefault();
            const h = nearestDrawnSegment([ev.lngLat.lng, ev.lngLat.lat]);
            if (h) askDeleteDrawn(h, ev.lngLat);
          });
        });
        m2.on('click', 'fp-len', (ev) => {
          ev.preventDefault();
          const near = nearestEdge([ev.lngLat.lng, ev.lngLat.lat]);
          if (near.index >= 0) askEditLength(near.index, ev.lngLat);
        });
        m2.on('click', 'fp-lines-len', (ev) => {
          ev.preventDefault();
          const h = nearestDrawnSegment([ev.lngLat.lng, ev.lngLat.lat]);
          if (h) askEditDrawnLength(h, ev.lngLat);
        });
        m2.on('mouseenter', 'fp-lines-len', () => (m2.getCanvas().style.cursor = 'text'));
        m2.on('mouseleave', 'fp-lines-len', () => (m2.getCanvas().style.cursor = ''));
        m2.on('mouseenter', 'fp-len', () => (m2.getCanvas().style.cursor = 'text'));
        m2.on('mouseleave', 'fp-len', () => (m2.getCanvas().style.cursor = ''));
        /* Right-click drops a corner of the drawn chain. Landing on the chain's own first
         * corner closes it, and only then does it become the outline. */
        m2.on('contextmenu', (ev) => {
          ev.preventDefault();
          const snap = snapAt(ev.point);
          addDraftPointAt(snap ? snap.point : [ev.lngLat.lng, ev.lngLat.lat],
                          snap ? snap.ref : null);
          // A corner placed on a wall is a corner OF that wall: several lines can leave the
          // same wall, and each one is joined to it rather than merely resting on it.
          if (snap && snap.kind === 'edge' && weldToSegment(snap.seg, snap.point)) {
            buildHandles(); paint(); paintDraft();
          }
          if (snap && opts.onStatus && draft.length) {
            opts.onStatus(snap.kind === 'corner'
              ? 'Joined to an existing corner. Right-click for the next one, or Esc to finish.'
              : 'Started on an existing wall. Right-click for the next corner, or Esc to finish.');
          }
          return;
          if (opts.onStatus) {
            opts.onStatus(draft.length === 1
              ? 'Wall started. Right-click where it ends.'
              : 'Right-click for the next corner, or click the first corner to close the shape.');
          }
        });
        m2.on('mousemove', (ev) => {
          const snap = snapAt(ev.point);
          showSnap(snap ? snap.point : null, snap && snap.kind);
          m2.getCanvas().style.cursor = (snap || draft.length) ? 'crosshair' : '';
          if (!draft.length) return;
          // The rubber band locks onto the target, so what you see is where it will join.
          cursor = snap ? [snap.point[0], snap.point[1]] : [ev.lngLat.lng, ev.lngLat.lat];
          paintDraft();
        });
        pts.forEach((p, i) => originalLens.push(distM(p, pts[(i + 1) % pts.length])));
        ready = true;
        buildHandles();
        paint();
      });

      return {
        map: m2,
        getRing: () => (hasRing() ? pts.concat([pts[0]]) : null),
        /* Everything that will be built: the outline plus every closed figure drawn beside
         * it. Only the outline used to be saved, so a drawn wing got a height of nothing
         * and simply was not there in the finished scene. */
        getRings: () => buildParts().rings,
        /* What is left over: points and lone lines, which enclose nothing. */
        openCount: () => buildParts().unusable,
        size: sizeOf,
        edges: () => pts.map((p, i) => distM(p, pts[(i + 1) % pts.length])),
        /* Scale about the centre so the outline keeps its shape while its overall
         * dimensions become what was typed. */
        setSize(w, d) {
          const cur = sizeOf();
          if (!(cur.width > 0) || !(cur.depth > 0)) return;
          const ax = pts.reduce((a, p) => a + p[0], 0) / pts.length;
          const ay = pts.reduce((a, p) => a + p[1], 0) / pts.length;
          const sx = w > 0 ? w / cur.width : 1, sy = d > 0 ? d / cur.depth : 1;
          pts = pts.map((p) => [ax + (p[0] - ax) * sx, ay + (p[1] - ay) * sy]);
          buildHandles(); paint();
        },
        /* Hide the basemap so only the outline remains. Visibility is snapshotted first so
         * turning it back on restores exactly what was there. */
        setBackdrop(on) {
          if (!ready) return;
          const keep = { 'fp-fill': 1, 'fp-line': 1, 'fp-len': 1, 'fp-3d': 1, 'fp-model-3d': 1 };
          if (!on) {
            if (snapshot) return;
            snapshot = {};
            (m2.getStyle().layers || []).forEach((l) => {
              if (keep[l.id]) return;
              snapshot[l.id] = m2.getLayoutProperty(l.id, 'visibility') || 'visible';
              m2.setLayoutProperty(l.id, 'visibility', 'none');
            });
          } else if (snapshot) {
            Object.keys(snapshot).forEach((id) => {
              if (m2.getLayer(id)) m2.setLayoutProperty(id, 'visibility', snapshot[id]);
            });
            snapshot = null;
          }
        },
        /* Keep the extrusion in step with the height box, so 3D shows the real thing. */
        setHeight(h) {
          height = Math.max(0.5, Math.min(1000, +h || 20));
          if (ready && m2.getLayer('fp-3d')) m2.setPaintProperty('fp-3d', 'fill-extrusion-height', height);
        },
        showHeight(on) {
          if (ready && m2.getLayer('fp-3d')) {
            m2.setLayoutProperty('fp-3d', 'visibility', on ? 'visible' : 'none');
          }
        },
        /** Absolute bearing in degrees, 0 = as drawn. */
        setRotation(deg) {
          const want = Math.max(0, Math.min(360, +deg || 0));
          rotateBy(want - rotDeg);
          rotDeg = want;
        },
        placeModel: placeModel,
        clearModel: clearModel,
        /** Turn the placed model, 0..360, the same way the scene builder will. */
        setModelRotation(deg) {
          modelRot = Math.max(0, Math.min(360, +deg || 0));
          paintModel();
        },
        /** Metres per file unit — mm, feet and so on, corrected here rather than guessed at. */
        setModelScale(k) {
          modelScale = +k > 0 ? +k : 1;
          paintModel();
        },
        /** The size the map is actually showing, in metres. */
        modelSize() {
          if (!modelShape) return null;
          return modelShape.size.map((v) => v * modelScale);
        },
        /** The size the file itself states, before any units or height correction. */
        modelRaw() {
          return modelShape ? modelShape.size.slice() : null;
        },
        /** The placed model as the edit that will be saved, or null. */
        getModel() {
          if (!modelMarker || !modelName) return null;
          const l = modelMarker.getLngLat();
          return { model: modelName, rotation_deg: modelRot, scale: modelScale,
                   up_axis: modelUp,
                   anchor_lonlat: [SM.geo.round(l.lng, 7), SM.geo.round(l.lat, 7)] };
        },
        setTilt(on) {
          tilted = !!on;
          m2.easeTo({ pitch: tilted ? 55 : 0, duration: 600 });
        },
        isTilted: () => tilted,
        finishDraft, closeDraft, useAsOutline, clearDraft, clearDrawnLines,
        draftLength: () => draft.length,
        drawnCount: () => drawnLines.length,
        resize: () => m2.resize(),
        destroy() {
          document.removeEventListener('keydown', onKey);
          draft = []; cursor = null; drawnLines = [];
          clearHandles();
          if (askPopup) { askPopup.remove(); askPopup = null; }
          try { m2.remove(); } catch (e) { /* already gone */ }
        }
      };
    }

    /* What the card can do beyond editing the clicked building — creating buildings,
     * placing and uploading meshes — lives outside the map engine, so it is injected
     * rather than reached for. Registered by main.js via api.setBuildingActions(). */
    let actions = {};

    let addArmed = false;
    function armAddBuilding() {
      addArmed = true;
      map.getCanvas().style.cursor = 'crosshair';
      if (actions.notify) actions.notify('Click the map where the new building should go.');
      map.once('click', (ev) => {
        addArmed = false;
        map.getCanvas().style.cursor = '';
        if (actions.notify) actions.notify('');
        const p = new maplibregl.Popup({ closeButton: true, offset: 12, maxWidth: '300px' });
        p.setLngLat(ev.lngLat).setDOMContent(newBuildingPopup([ev.lngLat.lng, ev.lngLat.lat], p)).addTo(map);
      });
    }

    /* What goes at the spot just clicked: a plain box of given size, or one of the user's
     * own models dropped straight in. */
    function newBuildingPopup(lonlat, popup) {
      const box = document.createElement('div');
      box.className = 'bpop';
      const el = (tag, cls, text) => {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
      };
      let chosenModel = null;

      function render() {
        box.textContent = '';
        box.onclick = (ev) => ev.stopPropagation();
        box.appendChild(el('b', 'bpop-name', 'New building'));
        box.appendChild(el('div', 'bpop-note',
          'At ' + lonlat[0].toFixed(5) + ', ' + lonlat[1].toFixed(5) + '. Give it a size, or drop one of your models here.'));

        const grid = el('div', 'bpop-dims');
        const mk = (label, val, title) => {
          const wrap = el('div', 'bpop-dim');
          wrap.appendChild(el('span', 'bpop-dimlab', label));
          const i = el('input');
          i.type = 'number'; i.min = '0.5'; i.max = '1000'; i.step = '1'; i.value = String(val);
          i.title = title;
          wrap.appendChild(i);
          grid.appendChild(wrap);
          return i;
        };
        const w = mk('Width m', 20, 'east–west size in metres');
        const d = mk('Depth m', 20, 'north–south size in metres');
        const h = mk('Height m', 15, 'height in metres');
        box.appendChild(grid);

        const row = el('div', 'bpop-act2');
        const add = el('button', null, 'Add building');
        add.title = 'Create a building of this size here — it is ray traced like any other';
        add.onclick = () => {
          if (actions.createBuilding) {
            actions.createBuilding(lonlat, { width: +w.value, depth: +d.value, height: +h.value });
          }
          if (popup) popup.remove();
        };
        row.appendChild(add);
        box.appendChild(row);

        const models = (actions.listModels && actions.listModels()) || [];
        box.appendChild(el('div', 'bpop-sep', 'or place one of your models'));
        if (models.length) {
          const sel = el('select');
          models.forEach((m) => { const o = el('option', null, m); o.value = m; sel.appendChild(o); });
          sel.value = chosenModel && models.indexOf(chosenModel) >= 0 ? chosenModel : models[0];
          chosenModel = sel.value;
          sel.onchange = () => { chosenModel = sel.value; };
          const r2 = el('div', 'bpop-row');
          r2.appendChild(sel);
          box.appendChild(r2);
          const r3 = el('div', 'bpop-act2');
          const place = el('button', 'ghost', 'Place model here');
          place.textContent = 'Place model here';
          place.onclick = () => {
            if (actions.placeModel && chosenModel) actions.placeModel(lonlat, chosenModel);
            if (popup) popup.remove();
          };
          r3.appendChild(place);
          box.appendChild(r3);
        }

        if (actions.uploadModel) {
          const lab = el('label', 'bpop-upload', '⭱ Upload a model (.ply .obj .glb .stl)');
          const file = el('input');
          file.type = 'file'; file.accept = '.ply,.obj,.glb,.gltf,.stl'; file.style.display = 'none';
          file.onchange = async (ev) => {
            const chosen = ev.target.files[0];
            ev.target.value = '';
            if (!chosen) return;
            lab.textContent = 'Uploading ' + chosen.name + '…';
            const res = await actions.uploadModel(chosen);
            if (res && res.name) { chosenModel = res.name; render(); }
            else lab.textContent = (res && res.error) || 'Upload failed.';
          };
          lab.appendChild(file);
          box.appendChild(lab);
        }
      }

      render();
      return box;
    }

    function addBuildings() {
      if (map.getLayer('3d-buildings')) return;
      // Classify the basemap before anything of ours joins the style, so a view switch can
      // never confuse our layers for the basemap's.
      captureBase();
      if (!map.getSource('overture')) {
        map.addSource('overture', {
          // a site model, when one is active, stands in for Overture under the same id
          type: 'vector', url: buildingsUrl(),
          // Key feature-state by the Overture id rather than the tile's own numbering, so
          // a height override matches the manifest's building_edits.overture_id exactly
          // and keeps pointing at the same building across tile reloads.
          promoteId: { building: 'id' },
          attribution: '© <a href="https://overturemaps.org" target="_blank" rel="noopener">Overture Maps</a>'
        });
      }
      /* Hide EVERY building layer the base style ships, not just the flat 'building' fill.
       * Liberty also has a 'building-3d' fill-extrusion, and leaving it visible drew a
       * second set of buildings underneath ours — indistinguishable to the eye, but they
       * belong to the basemap: no click handler, no Overture id, and invisible to
       * areaBuildings(), so they never reach the ray tracer either. Measured on the
       * curated cities, 21–33% of them had no Overture building beneath them, which is
       * exactly the "some buildings aren't clickable" symptom. Matched by source-layer so
       * a basemap update that renames or adds one stays covered. */
      for (const l of (map.getStyle().layers || [])) {
        if (l['source-layer'] === 'building' && l.source !== 'overture') {
          map.setLayoutProperty(l.id, 'visibility', 'none');
        }
      }

      let labelId;
      for (const l of (map.getStyle().layers || [])) {
        if (l.type === 'symbol' && l.layout && l.layout['text-field']) { labelId = l.id; break; }
      }
      /* Buildings start drawing at z12 and reach full height by z14.5. Both numbers used
       * to be higher (13 / 15.5), which meant a view even slightly wider than street
       * level showed flat footprints or nothing at all — the whole map looked "not 3D".
       * Starting earlier and reaching full height sooner gives real 3D across the range
       * a searched city actually lands in. */
      map.addLayer({
        id: '3d-buildings', source: 'overture', 'source-layer': 'building',
        type: 'fill-extrusion', minzoom: BUILDINGS_MINZOOM,
        paint: {
          'fill-extrusion-color': buildingColorExpr(SM.HEIGHT_RAMP),
          'fill-extrusion-height': heightRampExpr(),
          'fill-extrusion-base': ['coalesce', ['get', 'min_height'], 0],
          'fill-extrusion-opacity': 0.94,
          'fill-extrusion-vertical-gradient': true
        }
      }, labelId);

      // Dashed footprint marking a building the user removed or replaced, so the gap is
      // visible and can be clicked to restore it.
      if (!map.getLayer(REMOVED_LAYER)) {
        map.addLayer({
          id: REMOVED_LAYER, source: 'overture', 'source-layer': 'building',
          type: 'line', minzoom: BUILDINGS_MINZOOM,
          filter: ['in', ['get', 'id'], ['literal', []]],
          paint: { 'line-color': '#e0603f', 'line-width': 1.6, 'line-dasharray': [2, 1.5], 'line-opacity': 0.9 }
        });
        map.on('click', REMOVED_LAYER, (ev) => {
          if (azHit(ev)) return;      // a click on the antenna-direction picker is a direction, not a building
          const g = ev.features && ev.features[0];
          if (!g || onBuildingClick) return;
          const popup = new maplibregl.Popup({ closeButton: true, offset: 12, maxWidth: '300px' });
          popup.setLngLat(ev.lngLat).setDOMContent(buildingPopup(g, popup)).addTo(map);
        });
        map.on('mouseenter', REMOVED_LAYER, () => (map.getCanvas().style.cursor = 'pointer'));
        map.on('mouseleave', REMOVED_LAYER, () => (map.getCanvas().style.cursor = ''));
      }
      refreshRemovedOutline();

      // A site set before the style finished loading gets its roofs and trees now.
      if (site) { addRoofLayer(); loadSiteTrees(site); loadSiteDetail(site); }
      scheduleCanopyTrees();          // and outside a site, the canopy-map trees in view (when zoomed in)

      // The paint above is the roadmap default; re-assert it for whatever view is actually
      // active, so buildings arriving after a view switch are not left with stale colours.
      applyBuildingPaint();

      attachAddOnEmptyGround();
      // The cursor goes with the card: a pointer over something that does nothing is a promise
      // the page does not keep.
      if (mayEdit) {
        map.on('mouseenter', '3d-buildings', () => (map.getCanvas().style.cursor = 'pointer'));
        map.on('mouseleave', '3d-buildings', () => (map.getCanvas().style.cursor = ''));
        map.on('click', '3d-buildings', (e) => {
          if (azHit(e)) return;      // a click on the antenna-direction picker is a direction, not a building
          const f = e.features && e.features[0]; if (!f) return;
          // A building the user drew stands on top of whatever is under it, and both layers
          // hear the same click. The one you can see is the one you meant, so it wins.
          if (userBuiltAt(e.point)) return;
          if (onBuildingClick) { onBuildingClick(f, e); return; }   // edit mode intercepts
          // While waiting for a spot for a NEW building, a click means "here", not "tell me
          // about this building" — armAddBuilding's own handler takes it.
          if (addArmed) return;
          // The popup is created first so the card can dismiss itself once a height is
          // committed — see buildingPopup().
          const popup = new maplibregl.Popup({ closeButton: true, offset: 12, maxWidth: '320px' });
          popup.setLngLat(e.lngLat).setDOMContent(buildingPopup(f, popup)).addTo(map);
        });
      }
    }

    /* Double right-click on empty ground offers to build there.
     *
     * The same editor the card opens, reached without having to click a building first —
     * an empty plot is exactly where a new building usually goes. A double right-click
     * rather than a single one: a single right-click is how walls are drawn everywhere
     * else in this tool, and a menu appearing under it would fight that. */
    let lastRight = null, rightPopup = null;
    /* Whether this map may change the scene's geometry.
     *
     * Ray Trace and Handover mount this map with chrome=operate, which already hides the design
     * sidebar - operating a scene that is built is not designing one. These two entry points
     * were left wired underneath it, so those pages still offered to change a building's height,
     * remove it, or add a new one, on a scene whose trace only describes the geometry it was run
     * against. The Builder is the one place a scene is made. */
    const mayEdit = new URLSearchParams(location.search).get('chrome') !== 'operate';

    function attachAddOnEmptyGround() {
      if (!mayEdit) return;
      map.on('contextmenu', (e) => {
        const now = e.originalEvent && e.originalEvent.timeStamp || 0;
        const prev = lastRight;
        lastRight = { t: now, x: e.point.x, y: e.point.y };
        if (!prev || now - prev.t > 500
            || Math.hypot(e.point.x - prev.x, e.point.y - prev.y) > 14) return;
        lastRight = null;                       // a double is one gesture, not two
        if (addArmed || onBuildingClick) return;
        // Only where there is nothing: on a building, that building's card is the answer.
        const on = map.queryRenderedFeatures(e.point,
          { layers: ['3d-buildings', 'custom-buildings-3d'].filter((l) => map.getLayer(l)) });
        if (on.length) return;
        if (rightPopup) { rightPopup.remove(); rightPopup = null; }
        const box = document.createElement('div');
        box.className = 'bpop';
        box.onclick = (ev) => ev.stopPropagation();
        /* Titled and explained like the building card, so the two prompts that land on
         * the map read as the same tool rather than two different ones. */
        const t = document.createElement('b');
        t.className = 'bpop-name';
        t.textContent = 'Empty ground';
        box.appendChild(t);
        const sub = document.createElement('div');
        sub.className = 'bpop-note';
        sub.textContent = 'Nothing stands here. Draw a building, or place a model of one.';
        box.appendChild(sub);
        const acts = document.createElement('div');
        acts.className = 'bpop-act2';          // one action, one row — not a 2x2 grid
        const b = document.createElement('button');
        b.textContent = 'Add a new building';
        b.title = 'Opens the same outline editor the building card opens';
        b.onclick = () => {
          if (rightPopup) { rightPopup.remove(); rightPopup = null; }
          if (actions.designNewBuilding) actions.designNewBuilding([e.lngLat.lng, e.lngLat.lat]);
        };
        acts.appendChild(b);
        box.appendChild(acts);
        rightPopup = new maplibregl.Popup({ closeButton: true, offset: 10, maxWidth: '300px' })
          .setLngLat(e.lngLat).setDOMContent(box).addTo(map);
      });
    }

    /** Is one of the user's own buildings under this point? */
    function userBuiltAt(point) {
      if (!map.getLayer('custom-buildings-3d')) return false;
      try {
        return map.queryRenderedFeatures(point, { layers: ['custom-buildings-3d'] })
          .some((g) => g.properties && g.properties.edit_id);
      } catch (err) { return false; }
    }

    /* Give a layer of user-drawn buildings the same click card the map's own buildings
     * have. Only footprints that carry an edit key take it: anything else in that layer
     * has no edit behind it, and a card whose buttons wrote nowhere would be a lie. */
    function attachBuildingCard(layerId) {
      // Same gate as the Overture layer above: the buildings a user drew are no more editable
      // from an operate page than the ones that came from the map data.
      if (!mayEdit) return;
      map.on('mouseenter', layerId, () => (map.getCanvas().style.cursor = 'pointer'));
      map.on('mouseleave', layerId, () => (map.getCanvas().style.cursor = ''));
      map.on('click', layerId, (e) => {
        if (azHit(e)) return;      // a click on the antenna-direction picker is a direction, not a building
        const f = e.features && e.features[0];
        if (!f || !f.properties || !f.properties.edit_id) return;
        if (onBuildingClick) { onBuildingClick(f, e); return; }
        if (addArmed) return;
        const popup = new maplibregl.Popup({ closeButton: true, offset: 12, maxWidth: '320px' });
        popup.setLngLat(e.lngLat).setDOMContent(buildingPopup(f, popup)).addTo(map);
      });
    }

    // --- time-of-day sun ---
    function setTime(hour) {
      const ln = (hour - 6) / 12;
      const elev = 90 * Math.sin(Math.PI * ln);
      const day = elev > 0;
      const polar = 90 - Math.min(Math.max(elev, 12), 75);
      const azimuth = Math.min(Math.max(ln, 0), 1) * 180;
      try { map.setLight({ anchor: 'viewport', color: day ? '#ffffff' : '#aeb8cf', intensity: day ? 0.6 : 0.25, position: [1.15, azimuth, polar] }); } catch (e) {}
      const sky = !day ? '#0b1020' : elev < 15 ? '#f5c07a' : '#8ec5ff';
      if (skyOn && typeof map.setSky === 'function') {
        try { map.setSky({ 'sky-color': sky, 'horizon-color': day ? '#dfeaff' : '#26304a', 'fog-color': day ? '#eef4ff' : '#141a2b', 'sky-horizon-blend': 0.5, 'horizon-fog-blend': 0.6 }); } catch (e) {}
      }
      return String(Math.floor(hour) % 24).padStart(2, '0') + ':' + String(Math.round((hour % 1) * 60)).padStart(2, '0');
    }

    /* The ground in real 3D relief, always: there is no flat mode. At true scale (exaggeration
     * 1), because the measured buildings, the trees and the scene's own ground are all placed in
     * metres above sea level on it - an exaggerated ground would bury the downhill side of every
     * one of them. Distinct from the 'terrain' *view*, which is the shaded-relief basemap; both
     * read the same DEM tiles. */
    function enableTerrain() {
      if (!terrainOn) return;              // SM.TERRAIN_ON = false: a flat map
      ensureDemSource();
      map.setTerrain({ source: DEM_SRC, exaggeration: 1 });
    }
    map.on('load', enableTerrain);

    /* MapLibre 4.7.1, Camera.easeTo with terrain: _prepareElevation() sets map._elevationFreeze,
     * and the end of the ease releases it only when the caller passed freezeElevation - so after
     * any plain easeTo/flyTo (reset view, a city switch, opening a scene) the camera's ground
     * height stays fixed at whatever the DEM said when the move began, often before the detailed
     * tiles had loaded. Measured: the camera ~99 m below where it should be, sitting among the
     * trees. Only a mouse drag released it, and then the view jumped. Release it when a move ends;
     * MapLibre then takes the ground from the tiles on the next frame, and keeps following them as
     * finer ones arrive. */
    map.on('moveend', () => {
      if (map.terrain && map._elevationFreeze && !map.isMoving()) {
        map._elevationFreeze = false;
        map.triggerRepaint();
      }
    });

    /* Height of the ground above sea level (m, NAVD88 inside a site) under a lon/lat, as the map
     * draws it - for the custom 3D layers, which draw in metres above sea level (SM.liftView).
     * queryTerrainElevation() answers relative to transform.elevation, so that is added back.
     * null with no terrain, or before the DEM tile there has loaded. */
    SM.groundAt = function (lngLat) {
      if (!map.getTerrain()) return null;
      try {
        const z = map.queryTerrainElevation(lngLat);
        const abs = z == null ? null : z + (map.transform.elevation || 0);
        return abs ? abs : null;
      } catch (e) { return null; }
    };
    function toggleSky(hour) {
      skyOn = !skyOn;
      if (typeof map.setSky === 'function') { try { map.setSky(skyOn ? {} : undefined); } catch (e) {} }
      setTime(hour);
      return skyOn;
    }

    // Nominatim viewbox string "minLon,maxLat,maxLon,minLat" from whatever the map is
    // currently showing. Used to bias the in-city address search for a place that has no
    // curated searchBias (i.e. anywhere reached via the global city search below) — this
    // is what makes local address search work for any place, not just the four presets.
    function viewboxFromView() {
      const b = map.getBounds();
      return b.getWest() + ',' + b.getNorth() + ',' + b.getEast() + ',' + b.getSouth();
    }

    async function search(q) {
      const vb = city.searchBias || viewboxFromView();
      const suffix = city.country ? ', ' + city.country : '';
      const hit = async (url) => {
        const r = await fetch(url, { headers: { 'Accept-Language': 'en' } });
        if (!r.ok) return null;
        const d = await r.json();
        return d.length ? d[0] : null;
      };
      const base = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&';
      // Prefer a hit near the current view, but do not let the bias become a wall: with
      // bounded=1 alone, anything outside the viewport reported "No result found" even
      // when it exists. Fall back to an unbiased search before giving up.
      let found = await hit(base + 'bounded=1&viewbox=' + vb + '&q=' + encodeURIComponent(q + suffix));
      if (!found) found = await hit(base + 'q=' + encodeURIComponent(q + suffix));
      if (!found) found = await hit(base + 'q=' + encodeURIComponent(q));
      if (!found) return null;
      const { lon, lat, display_name } = found;
      goTo({ center: [+lon, +lat], zoom: 16, pitch: 62, duration: 2000 });
      new maplibregl.Marker({ color: '#e8b04b' }).setLngLat([+lon, +lat]).addTo(map);
      return display_name;
    }

    // Global, unbiased place search — "go to any city in the world". Returns candidates
    // rather than picking one, because a bare name ("Paris", "Springfield") is genuinely
    // ambiguous; the caller shows a short list and the human picks.
    /* What kind of thing a result is, for ranking. A village must outrank the highway
     * named after it — searching a small town commonly returns nothing but roads and
     * railway stations, and with a short result list the town itself never appears. */
    const SETTLEMENT = ['city', 'town', 'village', 'hamlet', 'municipality', 'borough',
                        'suburb', 'neighbourhood', 'quarter', 'locality',
                        'isolated_dwelling', 'city_district'];
    function resultKind(r) {
      const t = r.addresstype || r.type || '';
      const cls = r.class || '';
      if (SETTLEMENT.indexOf(t) >= 0) return 0;                       // places you can stand in
      if (SM.isRegionResult(r)) return 4;                             // whole states/countries last
      if (cls === 'highway' || cls === 'railway' || t === 'road' || t === 'railway') return 3;
      if (['building', 'amenity', 'tourism', 'office', 'shop', 'historic', 'leisure'].indexOf(cls) >= 0) return 1;
      return 2;
    }

    function normalise(r) {
      return {
        label: String(r.display_name || '').split(',').slice(0, 2).join(',').trim(),
        display_name: r.display_name, lon: +r.lon, lat: +r.lat, raw: r
      };
    }

    /* Nominatim: authoritative, rich addresses, but matches LITERALLY. */
    async function fromNominatim(q, bias) {
      // 20, not 6. Nominatim orders by its own importance score, and for a small place the
      // roads, bypasses and railway stations carrying the same name outrank the settlement
      // itself — "Nandgaon" returns zero settlements in the first 6 results and eight in
      // the first 20. A short list was silently hiding most villages in the world.
      let url = 'https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=20&q=' +
        encodeURIComponent(q);
      // viewbox without bounded=1 only *prefers* nearby results, never excludes distant
      // ones — so a name shared by fifty villages resolves to the one you are looking at.
      if (bias) url += '&viewbox=' + [bias.lng - 2, bias.lat + 2, bias.lng + 2, bias.lat - 2].join(',');
      const res = await fetch(url, { headers: { 'Accept-Language': 'en' } });
      if (!res.ok) {
        const err = new Error(res.status === 429
          ? 'Too many searches too quickly — pause a moment and try again.'
          : 'Search service returned ' + res.status);
        err.status = res.status;
        throw err;
      }
      return (await res.json()).map(normalise);
    }

    /* Photon: same OpenStreetMap data, but tolerant of spelling. Measured against real
     * villages sampled out of OSM, typing an approximate spelling finds the right place
     * 75% of the time through Photon and 10% through Nominatim — the difference between
     * "no results" and finding your village. */
    async function fromPhoton(q, bias) {
      let url = 'https://photon.komoot.io/api/?limit=15&lang=en&q=' + encodeURIComponent(q);
      if (bias) url += '&lat=' + bias.lat.toFixed(4) + '&lon=' + bias.lng.toFixed(4);
      const res = await fetch(url);
      if (!res.ok) throw new Error('Photon returned ' + res.status);
      return ((await res.json()).features || []).map(SM.fromPhoton).filter(Boolean).map(normalise);
    }

    /* Global place search — any city, town, village, hamlet, address or building.
     *
     * Both geocoders are asked at once and their answers merged. They fail in opposite
     * directions: Nominatim is literal but authoritative, Photon is fuzzy but thinner on
     * addresses. Querying only one — or using the second merely as a fallback — means the
     * better match is often never fetched at all. Returns candidates rather than picking:
     * a bare name ("Paris", "Nandgaon") is genuinely ambiguous, so a human chooses. */
    async function searchPlace(q) {
      let bias = null;
      try { bias = map.getCenter(); } catch (e) { /* map not ready yet */ }

      const settled = await Promise.allSettled([fromNominatim(q, bias), fromPhoton(q, bias)]);
      const lists = settled.map((s) => (s.status === 'fulfilled' ? s.value : []));
      // Only give up when BOTH are down; one provider rate-limiting us used to blank the
      // whole dropdown even though the other had the answer.
      if (!lists[0].length && !lists[1].length) {
        const failed = settled.filter((s) => s.status === 'rejected');
        if (failed.length === settled.length) throw failed[0].reason;
        return [];
      }

      /* Interleave the two sources rather than concatenating them: appending Photon after
       * twenty literal Nominatim matches buries the very result that made it worth asking.
       * Sorting by position-within-source alternates them, so each provider's best answer
       * is near the top, and settlements still outrank roads and regions overall. */
      const merged = [];
      const seen = {};
      lists.forEach((list, src) => list.forEach((m, i) => {
        // ~110 m + first name token: the same place from two geocoders, deduped.
        const key = m.lat.toFixed(3) + ',' + m.lon.toFixed(3) + '|' +
          String(m.display_name || '').split(',')[0].trim().toLowerCase();
        if (seen[key]) return;
        seen[key] = 1;
        merged.push({ m: m, kind: resultKind(m.raw), i: i, src: src });
      }));
      merged.sort((a, b) => (a.kind - b.kind) || (a.i - b.i) || (a.src - b.src));
      return merged.slice(0, 12).map((x) => x.m);
    }

    /* Every camera jump goes through here.
     *
     * flyTo animates along an arc and samples terrain elevation as it goes; with 3D
     * terrain enabled and the camera pitched, that sampling aborts the flight and leaves
     * the camera exactly where it was — "Reset view", the landmark buttons and a city
     * switch all silently did nothing, with no error. easeTo interpolates directly and is
     * unaffected, so it stands in whenever terrain is on; flyTo's nicer arc is kept for
     * the flat case. */
    function goTo(opts) {
      const o = Object.assign({ essential: true }, opts);
      if (terrainOn) map.easeTo(o); else map.flyTo(o);
    }

    function flyTo(l) { goTo({ center: l.center, zoom: l.zoom, pitch: l.pitch, bearing: l.bearing, duration: 2000 }); }
    // Reads the CURRENT city's home, not the one the map was created with — otherwise
    // "Reset view" after switching to a different place would fly back to the very first
    // city ever loaded instead of the one actually on screen.
    function reset() { goTo(Object.assign({}, city.home, { duration: 1400 })); }

    // Switch the active place in-page — no reload, no rebuilding the map. Re-applies the
    // building height fallback (a searched place has no curated tuning) and flies there.
    function setCity(newCity, opts) {
      opts = opts || {};
      city = newCity;
      if (map.getLayer('3d-buildings')) {
        applyBuildingPaint();   // re-derives colour from the new city's height fallback
        map.setPaintProperty('3d-buildings', 'fill-extrusion-height', heightRampExpr());
      }
      if (map.getLayer(ROOF_LAYER)) {
        map.setPaintProperty(ROOF_LAYER, 'fill-extrusion-base', roofTop(0));
        map.setPaintProperty(ROOF_LAYER, 'fill-extrusion-height', roofTop(0.06));
      }
      if (opts.flyTo !== false) {
        goTo(Object.assign({}, newCity.home, { duration: opts.duration || 2600 }));
      }
      return newCity;
    }

    // #10 — overlay a Sionna coverage map ({image data-URI, coordinates:[TL,TR,BR,BL]})
    /* The overlay carries every metric it solved, so switching is a source swap rather than
       another solve. Falls back to obj.image for an overlay written before that was true. */
    function coverageImage(obj, metric) {
      if (!obj) return null;
      const imgs = obj.images || {};
      return imgs[metric] || obj.image || null;
    }

    function setCoverageBands(show) {
      if (!map.getLayer('coverage-bands')) return false;
      map.setLayoutProperty('coverage-bands', 'visibility', show ? 'visible' : 'none');
      return true;
    }

    function loadCoverage(obj, metric) {
      for (const id of ['coverage-bands', 'coverage-layer']) {
        if (map.getLayer(id)) map.removeLayer(id);
      }
      for (const id of ['coverage', 'coverage-bands-src']) {
        if (map.getSource(id)) map.removeSource(id);
      }
      if (!obj) return null;
      const url = coverageImage(obj, metric || obj.metric);
      if (!url) return null;
      map.addSource('coverage', { type: 'image', url, coordinates: obj.coordinates });
      /* Lighter, and smoothed. At 0.8 the overlay was the loudest thing on the map —
         thousands of hard-edged cells fighting the buildings, the roads, the route and the
         link line for the same pixels. It is context, not the subject, so it sits back and
         linear resampling makes it read as a field rather than a mosaic. */
      map.addLayer({ id: 'coverage-layer', type: 'raster', source: 'coverage',
        paint: { 'raster-opacity': 0.45, 'raster-fade-duration': 0,
                 'raster-resampling': 'linear' } });
      /* The contested band goes over the metric, not instead of it: it answers a different
         question and reading it against the levels underneath is the point. Nearest
         resampling, because unlike a signal field these cells are a yes or a no and
         smoothing them invents a gradient that is not in the data. */
      if (obj.boundaries) {
        map.addSource('coverage-bands-src',
          { type: 'image', url: obj.boundaries, coordinates: obj.coordinates });
        map.addLayer({ id: 'coverage-bands', type: 'raster', source: 'coverage-bands-src',
          layout: { visibility: 'none' },
          paint: { 'raster-opacity': 0.9, 'raster-fade-duration': 0,
                   'raster-resampling': 'nearest' } });
      }
      if (obj.coordinates && obj.coordinates.length) {
        const lons = obj.coordinates.map((c) => c[0]), lats = obj.coordinates.map((c) => c[1]);
        map.fitBounds([[Math.min.apply(null, lons), Math.min.apply(null, lats)], [Math.max.apply(null, lons), Math.max.apply(null, lats)]], { padding: 60, pitch: 45, duration: 1500 });
      }
      return obj.stats || {};
    }

    const api = {
      home,
      // A getter, not a plain property: `city` is reassigned by setCity() below, and
      // api.city must always read the CURRENT place, not the one the map was built with.
      get city() { return city; },
      addBuildings, setTime, toggleSky, search, searchPlace, flyTo, reset,
      setCity, loadCoverage, setCoverageBands,
      /* site models: measured buildings + trees standing in for Overture (see setSite) */
      setSite, getSite: () => site, setTreesVisible, getTreesVisible: () => treesOn,
      treeCount: () => (treeLayer ? treeLayer.count() : 0),
      coverageMetrics: (obj) => Object.keys((obj && obj.images) || {}),
      /* map type: 'roadmap' | 'satellite' | 'hybrid' | 'terrain' */
      setView, getView: () => view,
      /* building opacity over imagery, 0..1 (satellite/hybrid only) */
      setBuildingOpacity, getBuildingOpacity,
      /* per-building height overrides (metres; null resets). opts.mode 'permanent' keeps
         the value across sessions, 'session' (default) lasts until reload. */
      setBuildingHeight, clearBuildingHeights, getBuildingHeights, loadSavedHeights,
      /* remove / replace / set height, with mode 'permanent' | 'session' */
      setBuildingEdit, getBuildingEdits, clearSessionEdit,
      attachBuildingCard: attachBuildingCard,
      /* {createBuilding, placeModel, listModels, uploadModel, notify} used by the card */
      setBuildingActions: (a) => { actions = a || {}; },
      createFootprintEditor, buildingOutline,
      /* every rendered piece of one building id — see buildingOutline */
      buildingPieces: buildingPieces,
      armAddBuilding,
      getBuildingHeightMode: editModeOf, getBuildingEditMode: editModeOf,
      /* the RF tools register here to mirror an override into the scene manifest */
      setHeightOverrideHandler: (fn) => { onHeightOverride = fn; },
      triggerGeolocate: () => geolocate.trigger(),
      /* How many buildings are actually drawn right now. Used to tell the user honestly
       * when a place has no geometry to build a scene from (open country, or a gap in
       * Overture's coverage) instead of leaving them staring at an empty map. */
      renderedBuildingCount: () => {
        if (!map.getLayer('3d-buildings')) return 0;
        try { return map.queryRenderedFeatures({ layers: ['3d-buildings'] }).length; }
        catch (e) { return 0; }
      },
      getZoom: () => map.getZoom(),
      setPitch: (p) => map.easeTo({ pitch: p, duration: 800 }),
      /* the Sionna tools register a handler to intercept building clicks in edit mode */
      setBuildingClickHandler: (fn) => { onBuildingClick = fn; },
      /* rooftop height (metres) of the building under a screen point, or null */
      buildingHeightAt: (point) => {
        const f = map.queryRenderedFeatures(point, { layers: ['3d-buildings'] })[0];
        return f ? SM.buildingHeight(f.properties, city.heightFallbackM).m : null;
      }
    };
    return { map, api };
  }

  return { create };
})();
