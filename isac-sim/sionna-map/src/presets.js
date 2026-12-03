// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/* presets.js — city presets, data sources, and radio-material hints.
 * Loaded as a classic script; attaches to the global SM namespace.
 * (Classic scripts avoid ES-module MIME pitfalls when served via python http.server.)
 */
window.SM = window.SM || {};

/* Overture Maps hosted building tiles (free, no key). PMTiles = HTTP range requests,
 * so the 179 GB global file only streams the viewport's tiles. */
/* Overture rotates its S3 bucket, keeping only the last few monthly releases - an older one
   is deleted, every building tile 404s, and the map quietly draws no buildings at all. If the
   Builder shows a city with nothing on it, check this first:

     curl -sI -r 0-1 https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/       tiles/<release>/buildings.pmtiles          # 206 = alive, 404 = rotated out

   and list what exists with ?list-type=2&prefix=tiles/&delimiter=/ on the same bucket.
   Built scenes are not affected: their meshes were extruded at build time. */
SM.OVERTURE_RELEASE = '2026-09-23.0';
SM.OVERTURE_BUILDINGS =
  'pmtiles://https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/' +
  SM.OVERTURE_RELEASE + '/buildings.pmtiles';

SM.BASE_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
/* The ground, from the backend (backend/app/terrain_tiles.py): the AWS Terrarium tiles with every
 * site model's LiDAR bare earth written over them, so inside a site the terrain is the measured
 * ground at ~1 m and in the same datum (NAVD88) as the measured buildings standing on it. The
 * module is served by the backend, so the origin is the backend's. */
SM.TERRAIN_TILES = location.origin + (window.SK_BASE || '') + '/api/terrain/{z}/{x}/{y}.png';
SM.TERRAIN_MAXZOOM = 16;            // ~2 m a pixel: finer only multiplies the tiles a view loads
/* 3D terrain on the map, always. (Measured meshes switch to their full-depth versions on their
 * own: site.json "bin_terrain".) window.__skTerrain = false before load turns it off - a test
 * override for comparing the two, not a user control. */
SM.TERRAIN_ON = typeof window.__skTerrain === 'boolean' ? window.__skTerrain : false;   // OFF for testing - set true to turn terrain back on

/* The view matrix a custom 3D layer must draw with, so that its z can be metres above sea level.
 *
 * MapLibre 4 hands custom layers transform.customLayerMatrix(), which is built BEFORE the
 * transform shifts the world down by transform.elevation (the ground height under the camera
 * centre, "elevate camera over terrain"); the terrain itself is drawn with the shift. So without
 * this, anything a custom layer places at its true altitude floats transform.elevation metres too
 * high - which is how the measured buildings ended up ~600 m in the air, out of view - and
 * anything placed with queryTerrainElevation() (which is relative to that same moving reference)
 * drifts as the camera moves. Applying the shift here, every frame, keeps them on the ground.
 * view is column-major; returns view x translate(0, 0, -elevation). */
SM.liftView = function (map, view) {
  if (!map || !map.getTerrain || !map.getTerrain() || !map.transform || !map.transform.elevation) return view;
  const dz = -map.transform.elevation * maplibregl.MercatorCoordinate.fromLngLat(map.getCenter(), 1).z;
  const o = new Float64Array(view);
  for (let r = 0; r < 4; r++) o[12 + r] = view[12 + r] + view[8 + r] * dz;
  return o;
};

/* Aerial imagery for the satellite / hybrid views. Esri's World Imagery is the one
 * global, key-free source that answers everywhere we care about (verified serving real
 * tiles for New Delhi, Munich and New York; the USGS equivalent is US-only and 404s
 * abroad). Note the {z}/{y}/{x} order — ArcGIS puts row before column.
 *
 * LICENSING: free to use with the attribution below, which the map's attribution control
 * shows automatically. Esri's terms restrict some commercial redistribution — if Skyline
 * ships externally, swap in a licensed provider here (Mapbox/Maxar/Google all need a key
 * and a token in the URL). Nothing else in the codebase needs to change. */
SM.IMAGERY = {
  tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
  tileSize: 256,
  maxzoom: 19,
  attribution: 'Imagery © <a href="https://www.esri.com" target="_blank" rel="noopener">Esri</a>, Maxar, Earthstar Geographics'
};

/* The four map types, matching Google's own definitions:
 *   roadmap   — the vector street map
 *   satellite — aerial imagery alone, no roads or labels
 *   hybrid    — imagery with roads, boundaries and labels drawn over it
 *   terrain   — shaded relief with roads and labels (a *2D* physical map; distinct from
 *               the "Enable terrain" control, which extrudes the ground into real 3D)
 *
 * Each entry says which classes of basemap layer stay visible. Layers are classified at
 * runtime (see mapcore.classifyBase) rather than listed by name, so a basemap update that
 * renames or adds layers keeps working. */
SM.VIEWS = ['roadmap', 'satellite', 'hybrid', 'terrain'];

/* `buildings` is the opacity of the Overture extrusions, `ramp` which colour ramp they use.
 *
 * Buildings stay solid over imagery. Making them translucent seems intuitive — let the
 * photo show through — but the imagery already contains those same buildings shot from
 * above, so a translucent extrusion double-exposes each one against its own photograph and
 * the result is unreadable mush. Solid geometry reading against real streets, parks and
 * vegetation is far clearer, and keeps the height cue that matters for siting a gNB. */
SM.VIEW_LAYERS = {
  roadmap:   { imagery: false, hillshade: false, ground: true,  road: true,  boundary: true,  label: true,  buildings: 0.94, ramp: 'default' },
  satellite: { imagery: true,  hillshade: false, ground: false, road: false, boundary: false, label: false, buildings: 0.96, ramp: 'imagery' },
  hybrid:    { imagery: true,  hillshade: false, ground: false, road: true,  boundary: true,  label: true,  buildings: 0.96, ramp: 'imagery' },
  terrain:   { imagery: false, hillshade: true,  ground: true,  road: true,  boundary: true,  label: true,  buildings: 0.94, ramp: 'default' }
};

/* Height color ramp (metres → colour): grey-blue near ground → warm gold on tops. */
SM.HEIGHT_RAMP = [0, '#8d94a6', 40, '#9aa0ae', 120, '#b3a58c', 300, '#e8b04b'];

/* The same ramp, lightened and cooled for the satellite/hybrid views. Aerial imagery is
 * dark and busy — mid-grey extrusions sink into it and the city reads as mush. These
 * values sit well clear of typical imagery tones so every building has a crisp edge,
 * while keeping the same meaning: low is cool, tall is warm. */
/* What was done to a building, readable from across the map. Four kinds, because they
 * mean different things to whoever reads the scene afterwards: a corrected height is not
 * the same claim as a footprint someone redrew, and neither is the same as a building
 * that was never there at all. */
SM.EDIT_COLORS = {
  height: '#f5c211',      // yellow — the map's building, height corrected by you
  replaced: '#2f6fed',    // blue   — the map's building, its outline redrawn by you
  drawn: '#22c55e',       // green  — a building you drew that was never in the data
  model: '#e5342a'        // red    — a building you uploaded as a model
};
SM.EDIT_KIND_TEXT = {
  height: 'Height changed by you',
  replaced: 'Outline redrawn by you, over the original building',
  drawn: 'A new building you drew',
  model: 'A new building from your model'
};
SM.EDITED_COLOR = SM.EDIT_COLORS.height;   // what the tile layer paints
SM.NEW_COLOR = SM.EDIT_COLORS.drawn;

/* The real footprint of an uploaded model, read server-side by the same mesh reader that
 * builds the scene. Memoised per file: the answer cannot change while the file does not.
 * Null means "not readable as a mesh" (an .ifc, say) — the caller falls back to a marker. */
SM.modelShapes = {};
SM.modelShape = async function (name, up) {
  const key = name + '|' + (up === 'y' ? 'y' : 'z');
  if (SM.modelShapes[key] !== undefined) return SM.modelShapes[key];
  SM.modelShapes[key] = null;                  // in flight: never ask twice at once
  try {
    const r = await fetch('/api/map/models/' + encodeURIComponent(name)
      + '/shape?up=' + (up === 'y' ? 'y' : 'z'));
    const j = await r.json();
    SM.modelShapes[key] = (j && j.points && j.points.length >= 3) ? j : null;
  } catch (e) { SM.modelShapes[key] = null; }
  return SM.modelShapes[key];
};

/* No mesh format except glTF says what its numbers mean, and nothing says which way is
 * up in a way every exporter agrees on. So: guess from the file and from the size, show
 * the guess, and let it be corrected — never silently place a 24 km building.
 *
 *   .glb/.gltf are Y-up by specification; everything else is Z-up by convention.
 *   A model whose largest side is over a kilometre was almost certainly exported in
 *   millimetres or centimetres — buildings that size do not exist. */
SM.UNIT_SCALES = { m: 1, cm: 0.01, mm: 0.001, ft: 0.3048, in: 0.0254 };
SM.guessModelUp = function (name) {
  return /\.(glb|gltf)$/i.test(name || '') ? 'y' : 'z';
};
SM.guessModelUnits = function (shape) {
  const big = shape ? Math.max(shape.size[0], shape.size[1], shape.size[2]) : 0;
  if (big > 1000) return big / 1000 < 1000 ? 'mm' : 'mm';
  if (big > 300) return 'cm';
  return 'm';
};

/** Why a model could not be read, in the reader's own words. */
SM.modelError = async function (name, up) {
  try {
    const r = await fetch('/api/map/models/' + encodeURIComponent(name)
      + '/shape?up=' + (up === 'y' ? 'y' : 'z'));
    const j = await r.json();
    return j && j.error ? j.error : '';
  } catch (e) { return ''; }
};

/** That footprint as a lon/lat ring, standing at an anchor and turned by deg.
 *  The turn matches the one the scene builder applies (counter-clockwise about Z), so the
 *  preview and the built scene face the same way. */
SM.modelRing = function (shape, anchor, deg, scale) {
  const th = ((+deg || 0) * Math.PI) / 180, cos = Math.cos(th), sin = Math.sin(th);
  const k = +scale > 0 ? +scale : 1;
  const ring = shape.points.map((p) => SM.geo.fromENU(
    (p[0] * cos - p[1] * sin) * k, (p[0] * sin + p[1] * cos) * k, anchor[0], anchor[1]));
  ring.push(ring[0].slice());
  return ring;
};

SM.HEIGHT_RAMP_IMAGERY = [0, '#aeb9cc', 40, '#c2ccdb', 120, '#d8d2be', 300, '#f0c368'];

/* Slight conditioning of the aerial layer so buildings, roads and labels drawn over it
 * stay legible. Deliberately mild — enough to stop the imagery competing, not enough to
 * misrepresent what is on the ground. */
SM.IMAGERY_PAINT = {
  'raster-brightness-max': 0.86,
  'raster-saturation': -0.12,
  'raster-contrast': 0.05
};

/* Map Overture building attributes → Sionna ITU RadioMaterial names.
 * Used by the Python scene builder (see SIONNA_INTEGRATION_PLAN.md); surfaced here
 * so the front-end can show/override the material a building will get. */
SM.MATERIALS = {
  default: 'itu_concrete',
  byFacadeMaterial: {
    glass: 'itu_glass', brick: 'itu_brick', concrete: 'itu_concrete',
    stone: 'itu_marble', metal: 'itu_metal', wood: 'itu_wood', plaster: 'itu_plasterboard'
  },
  bySubtype: { residential: 'itu_brick', commercial: 'itu_concrete', industrial: 'itu_metal' },
  choices: ['itu_concrete', 'itu_glass', 'itu_brick', 'itu_marble', 'itu_metal', 'itu_wood', 'itu_plasterboard', 'itu_very_dry_ground']
};

/* UI language for building names. Overture ships translations per language code. */
SM.NAME_LANG = 'en';

/* The display name of an Overture building, in English where the data has one, or null
 * when the building genuinely has no name (most don't).
 *
 * The tileset carries names two ways:
 *   '@name' — a plain string; the primary name, flattened for convenience
 *   'names' — a JSON *string*: {"primary":"三菱ビル",
 *                               "common":{"en":"Mitsubishi Building","ko":"미츠비시 빌딩"},
 *                               "rules":[{"variant":"official","language":"en","value":"…"}]}
 * `primary` is the local-language name, so preferring it blindly shows Tokyo buildings in
 * Japanese. English is looked for first, then the building's own name is used rather than
 * discarding it — a building that has a name always shows that name, never "Building".
 * Where no English exists at all (e.g. 警察総合庁舎), the local name is the only truthful
 * answer and is shown as-is.
 *
 * Returns raw OSM-sourced text: render it with textContent, never innerHTML — the same
 * rule the place names in main.js follow. */
SM.buildingName = function buildingName(props) {
  if (!props) return null;
  const lang = SM.NAME_LANG;
  const wanted = (code) => typeof code === 'string' &&
    (code === lang || code.indexOf(lang + '-') === 0);   // 'en', 'en-US', 'en-GB'
  const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

  let names = props.names;
  if (typeof names === 'string') {
    const s = names.trim();
    names = null;
    if (s.charAt(0) === '{') { try { names = JSON.parse(s); } catch (e) { names = null; } }
  }

  if (names && typeof names === 'object') {
    // 1. an explicit English translation
    const common = names.common;
    if (common && typeof common === 'object') {
      const key = Object.keys(common).filter(wanted)[0];
      const hit = key ? clean(common[key]) : null;
      if (hit) return hit;
    }
    // 2. an English-tagged name rule; an official/common one beats a mere alternate
    const rules = Array.isArray(names.rules) ? names.rules : [];
    const en = rules.filter((r) => r && wanted(r.language) && clean(r.value));
    if (en.length) return clean((en.filter((r) => r.variant !== 'alternate')[0] || en[0]).value);
    // 3. the building's own name, whatever language it is in
    const primary = clean(names.primary);
    if (primary) return primary;
  }
  return clean(props['@name']);
};

/* Generic extrusion fallback (metres) for a searched city with no curated tuning —
 * roughly a 3-storey building, matching the middle of the curated cities' own values. */
SM.DEFAULT_HEIGHT_FALLBACK_M = 9;

/* Assumed storey height when a footprint gives floor count but no metres. */
SM.FLOOR_HEIGHT_M = 3;

/* The height a building is actually extruded and ray-traced at, and where that number
 * came from. The two are inseparable: Overture carries a measured height for ~97% of
 * Manhattan but ~0.4% of New Delhi, so "no height" is the normal case, not an edge case.
 * Reporting it as unknown while the scene quietly extrudes the fallback is how a built
 * scene ends up not matching what the user was looking at.
 *
 *   measured  — Overture's own height field
 *   floors    — num_floors x FLOOR_HEIGHT_M
 *   estimated — the city fallback; the data says nothing
 *
 * Returns {m, source, floors?}. This is the single definition used by the click popup,
 * the node-drop roof snap, and the Scene Package the Python builder extrudes, so all
 * three can never disagree. */
SM.buildingHeight = function buildingHeight(props, fallbackM) {
  const p = props || {};
  const pos = (v) => { const n = parseFloat(v); return isFinite(n) && n > 0 ? n : null; };
  const h = pos(p.height) || pos(p.render_height);
  if (h) return { m: h, source: 'measured' };
  const floors = pos(p.num_floors);
  if (floors) return { m: floors * SM.FLOOR_HEIGHT_M, source: 'floors', floors: floors };
  return { m: pos(fallbackM) || SM.DEFAULT_HEIGHT_FALLBACK_M, source: 'estimated' };
};

/* Build a city-like object (same shape as an SM.CITIES entry) from one Nominatim /search
 * result, so any place in the world can be flown to and built on exactly like a curated
 * preset. No landmarks (nothing curated exists for an arbitrary place) and no fixed
 * searchBias — local address search instead derives its viewbox from whatever the map is
 * currently showing (see mapcore.js), which works for anywhere, not just four cities. */
SM.cityFromPlace = function cityFromPlace(r) {
  const lon = +r.lon, lat = +r.lat;
  const bb = Array.isArray(r.boundingbox) ? r.boundingbox.map(Number) : null; // [south,north,west,east]
  let spanDeg = 0.08;
  if (bb && bb.length === 4) {
    const [south, north, west, east] = bb;
    spanDeg = Math.max(north - south, east - west, 0.01);
  }
  /* Always land at a zoom where buildings are actually extruded.
   *
   * This is a building-level RF design tool: framing a whole state or even a whole city
   * is useless here, because the Overture building layer only draws from zoom ~12 and
   * only reaches full height by ~14.5 (see mapcore.js). An earlier "fit the region"
   * heuristic scaled zoom to the result's bounding box, which put a state at z10 (no
   * buildings at all) and an ordinary city at z14.4 (flat footprints) — the reported
   * "no 3D map for Bangalore / Goa / California" bug. Street level is the only useful
   * landing zoom, so vary it only slightly: a touch wider for a big region so there is
   * some context, tighter for a precise address. */
  /* A region is shown whole rather than dropped into: framing a state at street level
   * puts you in an arbitrary field with no way to tell where you landed. Everything you
   * can actually stand in — city, town, village, an address, a building — still lands at
   * street level, which is the only useful zoom for a building-level RF tool. */
  let zoom;
  if (SM.isRegionResult(r) && spanDeg > 0.05) {
    // Degrees visible ≈ 360 · viewportPx / (256 · 2^z); solved for z at a ~1200 px map.
    zoom = Math.max(3, Math.min(12, Math.log2(1687.5 / spanDeg)));
  } else {
    zoom = spanDeg > 0.5 ? 15.8 : spanDeg > 0.05 ? 16.0 : 16.4;
  }
  const segs = String(r.display_name || r.name || 'Custom location').split(',').map((s) => s.trim());
  return {
    label: segs.slice(0, 2).join(', ') || segs[0] || 'Custom location',
    country: segs[segs.length - 1] || '',
    custom: true,
    home: { center: [lon, lat], zoom, pitch: 62, bearing: -20 },
    searchBias: null,               // derived live from the map view instead (see mapcore.js)
    heightFallbackM: SM.DEFAULT_HEIGHT_FALLBACK_M,
    landmarks: []
  };
};

/* Nominatim result types that describe an ADMINISTRATIVE REGION rather than a place you
 * can stand in. Their centroid is a geometric average, not a built-up area — the centre
 * of California is a Sierra Nevada hillside, the centre of Assam is farmland — so landing
 * there at street zoom shows an empty map even though the zoom is now correct. */
/* Only things genuinely bigger than a place you can stand in.
 *
 * This list used to include county, district, state_district and administrative — which
 * quietly broke search across much of the world. Towns and villages in India (and plenty
 * elsewhere) are mapped as boundary=administrative relations, so Nominatim reports them
 * with addresstype 'county' or 'state_district'. Searching Sultanpur or Bhagwanpur was
 * therefore classified as a region and silently redirected somewhere else entirely — the
 * "it goes to a nearby place instead" report. A district is a place you can visit; treat
 * it as one. */
SM.REGION_TYPES = new Set(['country', 'state', 'province', 'territory']);

/* Degrees of span past which something is too big to land inside at street level.
 * 1.5° ≈ 165 km: comfortably above any city or district (Delhi NCT spans ~0.5°, an Indian
 * district ~1°) and below a state. The old 0.6° threshold caught ordinary districts. */
SM.REGION_SPAN_DEG = 1.5;

SM.isRegionResult = function isRegionResult(r) {
  if (!r) return false;
  const t = r.addresstype || r.type || '';
  if (SM.REGION_TYPES.has(t)) return true;
  // Anything geographically huge is a region for our purposes, whatever it calls itself.
  const bb = Array.isArray(r.boundingbox) ? r.boundingbox.map(Number) : null;
  if (bb && bb.length === 4) {
    return Math.max(bb[1] - bb[0], bb[3] - bb[2]) > SM.REGION_SPAN_DEG;
  }
  return false;
};

/* Where permanently-saved building heights live.
 *
 * Prefers the Skyline backend, so a saved height is platform data — it survives a cache
 * clear and shows up in any browser and for every scene built from that area. When the
 * module is served standalone with no backend behind it, it degrades to localStorage so
 * the feature still works, just scoped to that browser.
 *
 * Temporary edits never come here; they exist only in the page for the session. */
SM.editStore = (function () {
  const API = '/api/map/building-edits';
  const LS = 'sionna-map.buildingEdits';
  let useApi = true;   // flipped off permanently the first time the API is unreachable
  /* 401: not signed in yet (the map asks before the host's token arrives) - not 'no backend'.
     That one call falls back to this browser; the next one tries the backend again. */
  const latch = (r) => { if (r.status !== 401) useApi = false; };

  function local() {
    try { return JSON.parse(localStorage.getItem(LS) || '{}') || {}; } catch (e) { return {}; }
  }
  function writeLocal(d) {
    try { localStorage.setItem(LS, JSON.stringify(d)); } catch (e) { /* private mode / full */ }
  }

  return {
    /** {id: edit} of everything saved permanently. Never throws. */
    async load() {
      if (useApi) {
        try {
          const r = await fetch(API, { headers: { Accept: 'application/json' } });
          if (r.ok) return (await r.json()) || {};
          latch(r);
        } catch (e) { useApi = false; }
      }
      return local();
    },
    /** edit = {op:'set_height'|'delete'|'replace_with_model', …} */
    async save(id, edit) {
      if (useApi) {
        try {
          const r = await fetch(API, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.assign({ id: id }, edit))
          });
          if (r.ok) return true;
          latch(r);
        } catch (e) { useApi = false; }
      }
      const d = local(); d[id] = edit; writeLocal(d);
      return true;
    },
    async remove(id) {
      if (useApi) {
        try {
          const r = await fetch(API + '/' + encodeURIComponent(id), { method: 'DELETE' });
          if (r.ok) return true;
          latch(r);
        } catch (e) { useApi = false; }
      }
      const d = local(); delete d[id]; writeLocal(d);
      return true;
    }
  };
})();

/* Normalise one Photon (photon.komoot.io) feature into the Nominatim-ish shape the rest
 * of the module speaks, so both geocoders can flow through the same code path.
 * Photon is typo-tolerant where Nominatim is literal: "Chikkaballapur" finds nothing but
 * roads in Nominatim, while Photon returns the town, which is spelled "Chikkaballapura". */
SM.fromPhoton = function fromPhoton(f) {
  const p = (f && f.properties) || {};
  const c = (f && f.geometry && f.geometry.coordinates) || null;
  if (!c || c.length < 2) return null;
  const parts = [p.name, p.district, p.city, p.county, p.state, p.country].filter(Boolean);
  // Photon extent is [west, north, east, south]; Nominatim boundingbox is [S, N, W, E].
  const e = Array.isArray(p.extent) && p.extent.length === 4 ? p.extent : null;
  return {
    lon: c[0], lat: c[1],
    display_name: parts.join(', ') || String(p.name || 'Unknown place'),
    name: p.name,
    class: p.osm_key,
    type: p.osm_value,
    addresstype: p.osm_value,
    boundingbox: e ? [e[3], e[1], e[0], e[2]] : null,
    importance: 0
  };
};

/* Find the most populous settlement inside a region's bounding box, via Overpass.
 *
 * This is what makes "California" or "Assam" usable: instead of dropping the user on an
 * empty hillside at the region's centroid, we land them in its biggest city, where there
 * is actually 3D geometry to design against. Returns a Nominatim-ish object (lon/lat/
 * display_name/boundingbox) so it can flow straight into cityFromPlace(), or null if
 * Overpass is unreachable or the region genuinely has no mapped settlement. */
SM.largestSettlementIn = async function largestSettlementIn(bboxArr, signal) {
  if (!Array.isArray(bboxArr) || bboxArr.length !== 4) return null;
  const [south, north, west, east] = bboxArr.map(Number);
  // Ask for cities first, then towns — a region with no "city" still resolves sensibly.
  const q = `[out:json][timeout:25];(
      node["place"="city"](${south},${west},${north},${east});
      node["place"="town"](${south},${west},${north},${east});
    );out tags center 60;`;
  let data;
  try {
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST', body: 'data=' + encodeURIComponent(q),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal
    });
    if (!res.ok) return null;
    data = await res.json();
  } catch (e) {
    return null;   // offline / rate-limited / aborted — caller falls back to the centroid
  }
  const els = (data && data.elements) || [];
  if (!els.length) return null;

  const pop = (e) => {
    const p = parseInt(String((e.tags || {}).population || '').replace(/[^0-9]/g, ''), 10);
    return isFinite(p) ? p : 0;
  };
  // Most populous wins; a tagged city outranks a town when neither carries a population.
  els.sort((a, b) => {
    const d = pop(b) - pop(a);
    if (d) return d;
    const rank = (e) => ((e.tags || {}).place === 'city' ? 1 : 0);
    return rank(b) - rank(a);
  });
  const best = els[0];
  const lat = best.lat != null ? best.lat : (best.center && best.center.lat);
  const lon = best.lon != null ? best.lon : (best.center && best.center.lon);
  if (lat == null || lon == null) return null;
  const name = (best.tags || {}).name || 'City';
  return {
    lon, lat,
    display_name: name,
    boundingbox: [lat - 0.05, lat + 0.05, lon - 0.05, lon + 0.05],
    addresstype: (best.tags || {}).place || 'city',
    _population: pop(best)
  };
};

/* Reconstruct a searched (non-preset) city from URL params alone, without a fresh geocode
 * call — so reloading or sharing a link lands in the same place instantly. */
SM.cityFromParams = function cityFromParams(lon, lat, zoom, label) {
  return {
    label: label || 'Custom location', country: '', custom: true,
    home: { center: [lon, lat], zoom: zoom || 15.4, pitch: 62, bearing: -20 },
    searchBias: null,
    heightFallbackM: SM.DEFAULT_HEIGHT_FALLBACK_M,
    landmarks: []
  };
};

/* Curated quick-jump presets — kept for the cities we have tuned camera angles and
 * landmarks for (Munich is Sionna's own reference scene). Any OTHER place in the world is
 * reachable through the search box, built on the fly via SM.cityFromPlace above.
 * `home` = default camera. `searchBias` = Nominatim viewbox "minLon,maxLat,maxLon,minLat".
 * heightFallbackM = extrusion height for footprints lacking any height info. */
SM.CITIES = {
  /* The one place with a measured site model (backend/work/_sites/virginia-tech, built by
     scene_builder/realsite): survey footprints with LiDAR heights, roof colours from NAIP,
     and Virginia Tech's own inventory of campus trees. Landmark positions are the centroids
     of the buildings in Virginia Tech's building register. */
  virginia_tech: {
    label: 'Virginia Tech — Blacksburg',
    country: 'United States',
    home: { center: [-80.4222, 37.2275], zoom: 16.0, pitch: 62, bearing: -28 },
    searchBias: '-80.46,37.25,-80.39,37.20',
    heightFallbackM: 9,
    site: { id: 'virginia-tech', name: 'Virginia Tech' },
    landmarks: [
      { name: 'Burruss Hall',     desc: 'Administration building, 1936, at the head of the Drillfield.', center: [-80.4236, 37.2289], zoom: 17.2, pitch: 64, bearing: -20 },
      { name: 'The Drillfield',   desc: 'The central green, ringed by the Hokie Stone halls.',           center: [-80.4222, 37.2275], zoom: 16.4, pitch: 60, bearing: -30 },
      { name: 'Lane Stadium',     desc: 'Football stadium, 1965, beside Stadium Woods.',                center: [-80.4181, 37.2200], zoom: 16.6, pitch: 62, bearing: 20 },
      { name: 'Newman Library',   desc: 'University library, 1980.',                                    center: [-80.4192, 37.2288], zoom: 17.2, pitch: 62, bearing: 10 },
      { name: 'War Memorial Chapel', desc: 'Chapel and pylons on the Drillfield, 1960.',                center: [-80.4205, 37.2289], zoom: 17.2, pitch: 64, bearing: -40 },
      { name: 'Data and Decision Sciences', desc: 'Opened 2023 - newer than the LiDAR; its height is from OpenStreetMap.', center: [-80.4275, 37.2316], zoom: 17.0, pitch: 62, bearing: 0 }
    ]
  },
  munich: {
    label: 'Munich — Sionna reference',
    country: 'Germany',
    home: { center: [11.5754, 48.1374], zoom: 15.4, pitch: 62, bearing: -20 },
    searchBias: '11.40,48.20,11.70,48.06',
    heightFallbackM: 8,
    landmarks: [
      { name: 'Frauenkirche',   desc: 'The twin-domed cathedral — heart of the Sionna Munich scene.', center: [11.5735, 48.1385], zoom: 16.4, pitch: 64, bearing: -20 },
      { name: 'Marienplatz',    desc: 'Central square and New Town Hall.',                            center: [11.5758, 48.1374], zoom: 16.4, pitch: 62, bearing: 10 },
      { name: 'Hauptbahnhof',   desc: 'Munich central station.',                                     center: [11.5581, 48.1402], zoom: 15.8, pitch: 60, bearing: -30 },
      { name: 'Olympiapark',    desc: '1972 Olympic park and tower.',                                center: [11.5519, 48.1731], zoom: 15.2, pitch: 60, bearing: 25 },
      { name: 'BMW Welt',       desc: 'Iconic double-cone showroom.',                                center: [11.5566, 48.1772], zoom: 16.0, pitch: 62, bearing: 15 }
    ]
  },
  delhi: {
    label: 'New Delhi',
    country: 'India',
    home: { center: [77.2295, 28.6129], zoom: 15.2, pitch: 62, bearing: -20 },
    searchBias: '76.80,28.90,77.40,28.40',
    heightFallbackM: 9,
    landmarks: [
      { name: 'India Gate',      desc: '42 m war memorial arch on Kartavya Path.',       center: [77.2295, 28.6129], zoom: 16.0, pitch: 64, bearing: -20 },
      { name: 'Connaught Place', desc: 'Colonial-era circular business hub.',            center: [77.2167, 28.6315], zoom: 15.8, pitch: 62, bearing: 15 },
      { name: 'Red Fort',        desc: 'Mughal fortress of red sandstone, 1639.',        center: [77.2410, 28.6562], zoom: 15.8, pitch: 62, bearing: 25 },
      { name: 'Qutub Minar',     desc: '73 m victory tower — tallest brick minaret.',    center: [77.1855, 28.5245], zoom: 16.2, pitch: 65, bearing: -30 },
      { name: 'Lotus Temple',    desc: "Bahá'í house of worship shaped like a lotus.",   center: [77.2588, 28.5535], zoom: 16.4, pitch: 62, bearing: 10 }
    ]
  },
  mumbai: {
    label: 'Mumbai',
    country: 'India',
    home: { center: [72.8347, 18.9220], zoom: 15.2, pitch: 62, bearing: -20 },
    searchBias: '72.77,19.28,72.99,18.89',
    /* Taller than Delhi's average: the island city is mid-rise where it is not high-rise,
       and a 9 m fallback would flatten whole blocks in a coverage solve. */
    heightFallbackM: 15,
    landmarks: [
      { name: 'Gateway of India',  desc: '26 m basalt arch on the Apollo Bunder waterfront.', center: [72.8347, 18.9220], zoom: 16.4, pitch: 64, bearing: -20 },
      { name: 'Bandra-Worli Sea Link', desc: 'Cable-stayed span across Mahim Bay.',           center: [72.8181, 19.0367], zoom: 15.0, pitch: 60, bearing: 30 },
      { name: 'Nariman Point',     desc: 'Reclaimed CBD — the city\'s tower cluster.',        center: [72.8228, 18.9256], zoom: 15.8, pitch: 63, bearing: 15 },
      { name: 'Bandra Kurla Complex', desc: 'Planned business district, wide and glassy.',    center: [72.8686, 19.0662], zoom: 15.6, pitch: 62, bearing: -15 },
      { name: 'Chhatrapati Shivaji Terminus', desc: 'Victorian Gothic railway terminus, 1887.', center: [72.8355, 18.9398], zoom: 16.4, pitch: 64, bearing: 25 }
    ]
  },
  bengaluru: {
    label: 'Bengaluru',
    country: 'India',
    home: { center: [77.5946, 12.9716], zoom: 15.2, pitch: 62, bearing: -20 },
    searchBias: '77.45,13.14,77.78,12.83',
    heightFallbackM: 12,
    landmarks: [
      { name: 'Vidhana Soudha',    desc: 'Granite seat of the state legislature, 1956.',      center: [77.5913, 12.9794], zoom: 16.2, pitch: 64, bearing: -20 },
      { name: 'UB City',           desc: 'Tower cluster over the central business district.', center: [77.5957, 12.9719], zoom: 16.2, pitch: 64, bearing: 20 },
      { name: 'Cubbon Park',       desc: '120 ha of green between the CBD and the courts.',   center: [77.5946, 12.9763], zoom: 15.6, pitch: 60, bearing: 0 },
      { name: 'Manyata Tech Park', desc: 'Low-rise campus sprawl in the north.',              center: [77.6206, 13.0459], zoom: 15.4, pitch: 61, bearing: -25 },
      { name: 'Lalbagh',           desc: 'Botanical garden around a Peninsular Gneiss dome.', center: [77.5848, 12.9507], zoom: 15.8, pitch: 62, bearing: 15 }
    ]
  },
  hyderabad: {
    label: 'Hyderabad',
    country: 'India',
    home: { center: [78.4747, 17.3616], zoom: 15.2, pitch: 62, bearing: -20 },
    searchBias: '78.24,17.56,78.60,17.28',
    heightFallbackM: 12,
    landmarks: [
      { name: 'Charminar',         desc: '56 m mosque and monument, 1591, in the old city.',  center: [78.4747, 17.3616], zoom: 16.6, pitch: 65, bearing: -20 },
      { name: 'HITEC City',        desc: 'Glass-and-steel IT district at Madhapur.',          center: [78.3808, 17.4435], zoom: 15.6, pitch: 62, bearing: 20 },
      { name: 'Golconda Fort',     desc: 'Granite hill fortress with a famed acoustic gate.', center: [78.4011, 17.3833], zoom: 15.8, pitch: 64, bearing: -30 },
      { name: 'Hussain Sagar',     desc: 'Heart-shaped lake with the Buddha monolith.',       center: [78.4747, 17.4239], zoom: 15.2, pitch: 60, bearing: 10 },
      { name: 'Ramoji Film City',  desc: 'Studio complex on the eastern outskirts.',          center: [78.6810, 17.2543], zoom: 15.0, pitch: 60, bearing: 0 }
    ]
  },
  chennai: {
    label: 'Chennai',
    country: 'India',
    home: { center: [80.2707, 13.0827], zoom: 15.2, pitch: 62, bearing: -20 },
    searchBias: '80.12,13.24,80.34,12.90',
    heightFallbackM: 11,
    landmarks: [
      { name: 'Marina Beach',      desc: 'One of the longest urban beaches in the world.',    center: [80.2825, 13.0500], zoom: 15.0, pitch: 60, bearing: 15 },
      { name: 'Fort St. George',   desc: 'First English fortress in India, 1644.',            center: [80.2870, 13.0797], zoom: 16.2, pitch: 63, bearing: -20 },
      { name: 'Kapaleeshwarar Temple', desc: 'Dravidian gopuram over Mylapore.',              center: [80.2697, 13.0337], zoom: 16.4, pitch: 64, bearing: 25 },
      { name: 'Tidel Park',        desc: 'IT tower at the head of the OMR corridor.',         center: [80.2496, 12.9891], zoom: 16.0, pitch: 63, bearing: -15 },
      { name: 'Santhome Basilica', desc: 'Neo-Gothic basilica on the shore, 1523.',           center: [80.2779, 13.0330], zoom: 16.4, pitch: 63, bearing: 10 }
    ]
  },
  kolkata: {
    label: 'Kolkata',
    country: 'India',
    home: { center: [88.3476, 22.5726], zoom: 15.2, pitch: 62, bearing: -20 },
    searchBias: '88.26,22.67,88.45,22.45',
    heightFallbackM: 12,
    landmarks: [
      { name: 'Victoria Memorial', desc: 'White marble hall in 26 ha of gardens, 1921.',      center: [88.3426, 22.5448], zoom: 16.0, pitch: 64, bearing: -20 },
      { name: 'Howrah Bridge',     desc: 'Cantilever span over the Hooghly, no bolts.',       center: [88.3468, 22.5851], zoom: 15.8, pitch: 62, bearing: 30 },
      { name: 'Park Street',       desc: 'Dense colonial-era commercial spine.',              center: [88.3520, 22.5525], zoom: 16.0, pitch: 62, bearing: 15 },
      { name: 'Salt Lake Sector V', desc: 'The IT district east of the city.',                center: [88.4310, 22.5760], zoom: 15.6, pitch: 61, bearing: -25 },
      { name: 'Dakshineswar Temple', desc: 'Nine-spired Kali temple on the river.',           center: [88.3576, 22.6551], zoom: 16.2, pitch: 63, bearing: 20 }
    ]
  },
  dubai: {
    label: 'Dubai',
    country: 'UAE',
    home: { center: [55.2744, 25.1972], zoom: 15.4, pitch: 62, bearing: -20 },
    searchBias: '54.80,25.40,55.60,24.80',
    heightFallbackM: 3,
    landmarks: [
      { name: 'Burj Khalifa',   desc: "World's tallest building — 828 m.",              center: [55.2744, 25.1972], zoom: 16.2, pitch: 66, bearing: -20 },
      { name: 'Dubai Marina',   desc: 'A canyon of towers around a canal.',             center: [55.1400, 25.0805], zoom: 15.6, pitch: 64, bearing: -40 },
      { name: 'Palm Jumeirah',  desc: 'Palm-shaped artificial archipelago.',           center: [55.1385, 25.1124], zoom: 13.6, pitch: 58, bearing: 30 },
      { name: 'Burj Al Arab',   desc: 'Sail-shaped hotel on its own island.',          center: [55.1855, 25.1412], zoom: 16.0, pitch: 62, bearing: 10 },
      { name: 'Business Bay',   desc: 'Dense high-rise district along the canal.',      center: [55.2650, 25.1850], zoom: 15.4, pitch: 64, bearing: 15 }
    ]
  },
  nyc: {
    label: 'New York City',
    country: 'USA',
    home: { center: [-73.9855, 40.758], zoom: 15.5, pitch: 62, bearing: -17.6 },
    searchBias: '-74.03,40.82,-73.90,40.70',
    heightFallbackM: 6,
    landmarks: [
      { name: 'Times Square',        desc: 'Neon crossroads of Broadway & 7th Ave.',   center: [-73.9855, 40.758],  zoom: 16.0, pitch: 64, bearing: -18 },
      { name: 'Empire State Bldg',   desc: 'Art Deco icon, 102 floors.',               center: [-73.9857, 40.7484], zoom: 16.4, pitch: 66, bearing: -20 },
      { name: 'One World Trade',     desc: 'Tallest in the Western Hemisphere.',        center: [-74.0134, 40.7127], zoom: 16.2, pitch: 64, bearing: 10 },
      { name: 'Central Park',        desc: 'Bethesda Terrace and the Lake.',            center: [-73.9712, 40.7739], zoom: 15.4, pitch: 60, bearing: 25 }
    ]
  }
};
