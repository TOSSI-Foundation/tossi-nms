// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

let SK_TOKEN = '';
/* The map is served from the same origin as Skyline, so the token Skyline stored at sign-in is readable here
 * from the start; without it the first /api/map calls (models, building edits, sites) went out unsigned and
 * 401ed before sk-auth arrived. sk-auth still replaces it (a new sign-in). */
try { SK_TOKEN = window.localStorage.getItem('skyline.token') || ''; } catch (e) { SK_TOKEN = ''; }

/* The Authorization wrapper, installed HERE rather than when the token arrives.
 *
 * sk-auth cannot land until the host has seen sk-ready, and sk-ready is posted at the end of
 * map.on('load') - by which time refreshModels() and restoreDraft() have already called
 * /api/map/models and /api/map/building-edits. Installed in the handler, the wrapper missed
 * exactly those calls: they 401ed, and editStore latches useApi=false on the first failure, so
 * one startup 401 silently took the map off the backend for the rest of the session.
 *
 * SK_TOKEN is read at call time, so this is safe before the token exists: with none, the request
 * goes out exactly as it does today. */
if (!window.__skFetchWrapped) {
  window.__skFetchWrapped = true;
  const _skFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    let url = typeof input === 'string' ? input : (input && input.url) || '';
    // under the backend's prefix (window.SK_BASE, index.html): the module's /api/... calls are written root-relative
    const base = window.SK_BASE || '';
    if (base && url.startsWith('/api/') && !url.startsWith(base + '/')) {
      url = base + url;
      input = typeof input === 'string' ? url : new Request(url, input);
    }
    if (!SK_TOKEN || !url.startsWith(base + '/api/')) return _skFetch(input, init);
    const h = new Headers((init && init.headers) || (input && input.headers) || undefined);
    if (!h.has('Authorization')) h.set('Authorization', 'Bearer ' + SK_TOKEN);
    return _skFetch(input, { ...(init || {}), headers: h });
  };
}
/* main.js — wires the module together: city select, map core, UI, and Sionna tools. */
(function () {
  const params = new URLSearchParams(location.search);

  // Resolve the starting place, in priority order: a searched place carried in the URL
  // (?place=lon,lat,zoom&label=...), a curated preset (?city=key), or Munich by default.
  // `city` is `let`: picking a new place later (preset or search result) reassigns it
  // in place, so every reference below reads whatever place is active right now.
  let city;
  let cityKey = null; // the SM.CITIES key, when the active place is a curated preset
  const placeParam = params.get('place');
  if (placeParam) {
    const [lon, lat, zoom] = placeParam.split(',').map(Number);
    if (isFinite(lon) && isFinite(lat)) {
      city = SM.cityFromParams(lon, lat, zoom, params.get('label'));
    }
  }
  if (!city) {
    cityKey = SM.CITIES[params.get('city')] ? params.get('city') : 'munich';
    city = SM.CITIES[cityKey];
  }

  // ---- city combobox: quick-jump presets + search any place in the world ----
  const cityInput = document.getElementById('cityInput');
  const cityResults = document.getElementById('cityResults');
  cityInput.value = city.label;
  let cityHi = -1;      // keyboard-highlighted row index
  let cityRows = [];    // current dropdown rows: {kind:'preset'|'place', key|item, el}
  let citySearchToken = 0;
  let cityDebounce = null;
  let citySearchError = '';   // precise reason shown in the dropdown when a search fails

  function closeCityResults() { cityResults.classList.remove('open'); cityHi = -1; }

  /* A row of the place list: a mark, the name and where it is, and a "go" that appears
   * under the cursor. The same shape the Places list uses, so both read as one product. */
  const PIN_SVG = '<svg class="pin" viewBox="0 0 16 16">'
    + '<path d="M8 14s4.5-4.2 4.5-7.5A4.5 4.5 0 0 0 3.5 6.5C3.5 9.8 8 14 8 14Z"/>'
    + '<circle cx="8" cy="6.4" r="1.6"/></svg>';
  const GLOBE_SVG = '<svg class="pin" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5"/>'
    + '<path d="M2.5 8h11M8 2.5c1.6 1.6 2.4 3.5 2.4 5.5S9.6 12 8 13.5C6.4 12 5.6 10 5.6 8S6.4 4.1 8 2.5Z"/></svg>';
  function placeRow(mark) {
    const row = document.createElement('div');
    row.className = 'item';
    row.insertAdjacentHTML('beforeend', mark);      // locally authored markup, no user text
    const t = document.createElement('span');
    t.className = 't';
    row.appendChild(t);
    const go = document.createElement('span');
    go.className = 'go';
    row.appendChild(go);
    return { row: row, body: t };
  }

  function renderCityRows(query, searchState, matches) {
    cityResults.innerHTML = '';
    cityRows = [];
    const q = (query || '').trim().toLowerCase();

    const presetGrp = document.createElement('div');
    presetGrp.className = 'grp'; presetGrp.textContent = 'Quick jump';
    const presetKeys = Object.keys(SM.CITIES).filter((k) => !q || SM.CITIES[k].label.toLowerCase().includes(q));
    if (presetKeys.length) {
      cityResults.appendChild(presetGrp);
      presetKeys.forEach((k) => {
        const c = SM.CITIES[k];
        const built = placeRow(GLOBE_SVG);
        const row = built.row;
        const n = document.createElement('div'); n.className = 'n';
        const nm = document.createElement('span'); nm.textContent = c.label; n.appendChild(nm);
        const d = document.createElement('div'); d.className = 'd'; d.textContent = c.country;
        built.body.appendChild(n); built.body.appendChild(d);
        row.onclick = () => pickPreset(k);
        cityResults.appendChild(row);
        cityRows.push({ kind: 'preset', key: k, el: row });
      });
    }

    // Only render the "Search results" group once an actual search has been kicked off
    // (searchState set) — otherwise focusing the input with the current city's own label
    // still in the box would show a spurious "No matching place found" before any typing.
    if (q.length >= 3 && searchState) {
      const searchGrp = document.createElement('div');
      searchGrp.className = 'grp'; searchGrp.textContent = 'Search results';
      cityResults.appendChild(searchGrp);
      if (searchState === 'loading') {
        const e = document.createElement('div'); e.className = 'empty'; e.textContent = 'Searching…';
        cityResults.appendChild(e);
      } else if (searchState === 'error') {
        const e = document.createElement('div'); e.className = 'empty';
        e.textContent = citySearchError || 'Search failed (network / rate limit).';
        cityResults.appendChild(e);
      } else if (!matches || !matches.length) {
        const e = document.createElement('div'); e.className = 'empty';
        // Thousands of villages share a name. Saying what to add next is more useful than
        // a dead end — adding the district or state is what usually resolves it.
        e.textContent = 'No match. Try adding the district, state or country ' +
                        '— e.g. "Rampur, Uttar Pradesh".';
        cityResults.appendChild(e);
      } else {
        matches.forEach((m) => {
          const built = placeRow(PIN_SVG);
          const row = built.row;
          const n = document.createElement('div'); n.className = 'n';
          // Remote place names are untrusted -> textContent, never innerHTML.
          const nameEl = document.createElement('span');
          nameEl.textContent = m.label || m.display_name;
          n.appendChild(nameEl);
          const ty = (m.raw && (m.raw.addresstype || m.raw.type)) || '';
          if (ty) {
            const chip = document.createElement('span');
            chip.className = 'ty';
            chip.textContent = ty.replace(/_/g, ' ');
            if (SM.isRegionResult(m.raw)) chip.title = 'A large area — the map will frame all of it';
            n.appendChild(chip);
          }
          const d = document.createElement('div'); d.className = 'd'; d.textContent = m.display_name;
          built.body.appendChild(n); built.body.appendChild(d);
          row.onclick = () => pickSearchResult(m);
          cityResults.appendChild(row);
          cityRows.push({ kind: 'place', item: m, el: row });
        });
      }
    }
    cityHi = -1;
    cityResults.classList.toggle('open', cityRows.length > 0 || (!!searchState && q.length >= 3));
  }

  function highlightRow(i) {
    cityRows.forEach((r, idx) => r.el.classList.toggle('hi', idx === i));
    cityHi = i;
  }

  function pickPreset(key) {
    switchToCity(SM.CITIES[key], key);
    // a curated place with a measured site model opens on it; any other place on Overture
    rf.setSite(SM.CITIES[key].site || siteAt(SM.CITIES[key].home.center));
    cityInput.value = SM.CITIES[key].label;
    closeCityResults();
    cityInput.blur();
  }

  // Bumped on every pick. Resolving a region needs a network round trip, so a user who
  // picks a slow region and then picks somewhere else must not be yanked to the first
  // one when it finally answers.
  let pickGeneration = 0;

  /* Go to exactly what was picked — always.
   *
   * This used to detect an administrative area and silently redirect to the largest city
   * inside it. The intent was kind (a state's centroid is a field), but the detection
   * caught ordinary towns and districts, so searching a real place could land you in a
   * different one with no way to refuse. Whatever the user picked is where we go; when
   * the pick is genuinely a whole region the map frames it rather than dropping into the
   * middle of it, and the largest city inside is offered as a button instead of imposed. */
  async function pickSearchResult(m) {
    const raw = m.raw;
    const myPick = ++pickGeneration;
    closeCityResults();
    cityInput.blur();

    const newCity = SM.cityFromPlace(raw);
    switchToCity(newCity, null);
    rf.setSite(siteAt(newCity.home.center));
    cityInput.value = newCity.label;
    setMapNote('');

    if (SM.isRegionResult(raw)) {
      const regionLabel = String(raw.display_name || '').split(',')[0].trim();
      setMapNote(regionLabel + ' is a large area — showing all of it. Zoom in to a ' +
                 'built-up part, or jump to its largest city.');
      let settlement = null;
      try {
        settlement = await SM.largestSettlementIn(raw.boundingbox);
      } catch (e) { /* Overpass unreachable — the note simply carries no button */ }
      if (myPick !== pickGeneration) return;   // superseded while we were waiting
      if (settlement) {
        setMapNote(regionLabel + ' is a large area — showing all of it.',
                   'Go to ' + settlement.display_name, () => {
                     const c = SM.cityFromPlace(settlement);
                     c.label = settlement.display_name + ', ' + regionLabel;
                     switchToCity(c, null);
                     cityInput.value = c.label;
                     setMapNote('');
                     checkBuildingsPresent();
                   });
      }
      return;   // a region has no buildings to check for
    }

    checkBuildingsPresent();
  }

  /* After landing, say plainly whether there is anything to build on. Overture covers
   * the globe but not uniformly, and plenty of real places are simply open country. */
  function checkBuildingsPresent() {
    let tries = 0;
    const myPick = pickGeneration;
    const poll = setInterval(() => {
      // Abandon quietly if the user has moved on — otherwise a slow "nothing here" verdict
      // lands on top of a place they already left.
      if (myPick !== pickGeneration) { clearInterval(poll); return; }
      tries++;
      const n = api.renderedBuildingCount();
      if (n > 0) {
        clearInterval(poll);
        setMapNote('');
        return;
      }
      if (tries >= 12) {          // ~6 s: tiles have had time to load and render
        clearInterval(poll);
        setMapNote('No buildings here — this looks like open country, or Overture has no ' +
                   'footprints for this spot. Pan or zoom to a built-up area, or search a ' +
                   'city or street address.');
      }
    }, 500);
  }

  /* A transient note under the search box (empty string clears it). An optional action
   * renders as a button — used to OFFER a jump rather than performing it unasked. */
  function setMapNote(text, actionLabel, onAction) {
    const el = document.getElementById('cityNote');
    if (!el) return;
    el.textContent = '';
    if (!text) { el.style.display = 'none'; return; }
    // Place names are remote text -> textContent, never innerHTML.
    const line = document.createElement('div');
    line.textContent = text;
    el.appendChild(line);
    if (actionLabel && onAction) {
      const b = document.createElement('button');
      b.className = 'b';
      b.style.cssText = 'margin-top:7px;width:100%';
      b.textContent = actionLabel;
      b.onclick = onAction;
      el.appendChild(b);
    }
    el.style.display = 'block';
  }

  cityInput.addEventListener('focus', () => {
    // Show the full quick-jump list on focus, not filtered by whatever label happens to
    // already be in the box (the current city's own name) — otherwise focusing a
    // pre-filled input immediately hides every OTHER preset. Select-all so typing
    // replaces it, the usual combobox affordance.
    cityInput.select();
    renderCityRows('', null, []);
  });
  cityInput.addEventListener('input', () => {
    const q = cityInput.value;
    renderCityRows(q, q.trim().length >= 3 ? 'loading' : null, []);
    clearTimeout(cityDebounce);
    if (q.trim().length < 3) return;
    cityDebounce = setTimeout(async () => {
      const token = ++citySearchToken;
      try {
        const matches = await api.searchPlace(q.trim());
        citySearchError = '';
        if (token === citySearchToken) renderCityRows(q, 'done', matches);
      } catch (e) {
        citySearchError = (e && e.message) || '';
        if (token === citySearchToken) renderCityRows(q, 'error', []);
      }
    }, 650);   // Nominatim asks for <= ~1 request/second
  });
  cityInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeCityResults(); cityInput.blur(); return; }
    if (!cityRows.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); highlightRow(Math.min(cityHi + 1, cityRows.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); highlightRow(Math.max(cityHi - 1, 0)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      /* With nothing explicitly highlighted, Enter takes the best SEARCH result rather
       * than the first row. The quick-jump presets are listed first, so typing a real
       * query that merely shares a word with one of them ("Munich Airport") used to jump
       * to the preset instead of the place that was actually typed. */
      const row = cityHi >= 0 ? cityRows[cityHi]
        : (cityRows.filter((r) => r.kind === 'place')[0] || cityRows[0]);
      if (!row) return;
      if (row.kind === 'preset') pickPreset(row.key); else pickSearchResult(row.item);
    }
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.citybox')) closeCityResults();
  });

  // Short enough to be read whole in the control column, with the city on the tooltip.
  setSearchPlaceholder(city.label);

  /* The address field's prompt. The city goes in the title rather than the placeholder:
   * "Search an address in New Delhi" does not fit the control column and was cut off
   * mid-word, which reads as a broken field rather than a hint. */
  function setSearchPlaceholder(label) {
    const el = document.getElementById('searchInput');
    const place = String(label || '').split(' —')[0];
    el.placeholder = 'Search an address';
    el.title = place ? 'Search an address in ' + place : 'Search an address';
  }

  // ---- build map ----
  const { map, api } = SM.mapcore.create(city);
  window.__skMap = map;      // read-only handle for the browser tests (project a lon/lat to a click)
  const rf = SM.sionna(map, api, {
    /* The host's controls follow the tool mode too (Sensing's "Place on map" / "Done placing", the route hint):
     * setMode alone does not emit the state, so report it here - after this tick, as rf is not yet assigned
     * when SM.sionna first sets a mode. */
    onMode: (m) => { renderModes(m); queueMicrotask(reportState); },
    // Why something was refused, in the same strip the map uses for everything else.
    notify: (text) => setMapNote(text),
    // Size for the next building dropped with the Add-building tool, read live from the
    // panel so it can be changed between placements.
    newBuilding: () => ({ width: 20, depth: 20, height: 15 }),
    // Render the panel, then mirror the design state to the Skyline host (no-op standalone),
    // so the host's controls enable/disable in step with what is actually on the map.
    onState: (st) => { renderState(st); reportState(); saveDraft(); }
  });

  /* Measured site models the backend has (GET /api/map/sites), so a place that has one opens
   * on it however it was reached - a preset, a search, or the top bar. Loaded once the token
   * is here; until then nothing matches and the map shows Overture, as before. */
  let siteList = [];
  async function refreshSites() {
    try {
      const r = await fetch('/api/map/sites');
      if (!r.ok) return;
      const j = await r.json();
      siteList = Array.isArray(j.sites) ? j.sites : [];
    } catch (err) { /* offline or standalone: no sites */ }
  }
  function siteAt(lonlat) {
    if (!lonlat) return null;
    const s = siteList.find((q) => q.bbox && lonlat[0] >= q.bbox.min_lon && lonlat[0] <= q.bbox.max_lon
                                   && lonlat[1] >= q.bbox.min_lat && lonlat[1] <= q.bbox.max_lat);
    return s ? { id: s.id, name: s.name } : null;
  }

  // Switch the active place — no page reload. Called from the city combobox (a curated
  // preset, or any searched place). Updates the map, the address-search placeholder, the
  // landmarks panel, and the URL (so reload/sharing a link lands in the same place),
  // then re-reports state to the Skyline host so its panel's city label stays in step.
  function switchToCity(newCity, presetKeyOrNull, opts) {
    city = newCity;
    cityKey = presetKeyOrNull;
    api.setCity(newCity, opts);
    cityInput.value = newCity.label;
    setSearchPlaceholder(newCity.label);
    renderLandmarks();
    const p = new URLSearchParams(location.search);
    if (presetKeyOrNull) {
      p.set('city', presetKeyOrNull); p.delete('place'); p.delete('label');
    } else {
      p.delete('city');
      const c = newCity.home.center;
      p.set('place', [c[0], c[1], newCity.home.zoom].map((v) => Math.round(v * 1e5) / 1e5).join(','));
      p.set('label', newCity.label);
    }
    history.replaceState(null, '', location.pathname + '?' + p.toString());
    reportState();
  }

  /* A scene carries where it is. Opening one moved the camera but left the place alone, so
   * every label — the panel's heading, the dashboard's, the address search — still said
   * Munich while you worked in Delhi, and a reload went back to Munich because that is where
   * the map had been told it was. The scene's own name and centre are adopted instead.
   *
   * The height fallback comes from the manifest too. It decides how a footprint with no
   * height is extruded, it was recorded when the scene was built, and taking a different
   * one would draw a different city under the same nodes. */
  function adoptScenePlace(m, opts) {
    if (!m) return null;
    const bb = m.bbox;
    const centre = bb ? [(bb.min_lon + bb.max_lon) / 2, (bb.min_lat + bb.max_lat) / 2]
      : (m.crs && m.crs.origin_lonlat) || null;
    if (!centre) return null;
    /* A scene built over New Delhi is still in New Delhi, so it keeps that city's landmarks.
     * Found by where the scene is, not by its label: m.city is whatever the geocoder returned
     * when the scene was built - "New Delhi", "Nehru Place, South", "Dubai" - and matching
     * those strings against city keys would fail precisely where it matters. */
    const near = (function nearestCuratedCity(c) {
      const all = (window.SM && SM.CITIES) || {};
      for (const k of Object.keys(all)) {
        const home = all[k].home && all[k].home.center;
        if (!home || !(all[k].landmarks || []).length) continue;
        /* A degree either way, ~100 km: these are metro areas and a scene on the edge of one
         * is still in it. A scene in open country matches nothing and gets no landmarks,
         * which is the honest answer. */
        if (Math.abs(home[0] - c[0]) < 1 && Math.abs(home[1] - c[1]) < 1) return all[k];
      }
      return null;
    })(centre);

    const place = {
      label: m.city || city.label,
      country: '', custom: true,
      home: { center: centre, zoom: 15.4, pitch: 55, bearing: 0 },
      searchBias: null,
      heightFallbackM: (m.buildings && m.buildings.height_fallback_m) || city.heightFallbackM,
      landmarks: near ? near.landmarks : []
    };
    switchToCity(place, null, Object.assign({ flyTo: false }, opts || {}));
    return place;
  }

  // ---- tabs ----
  document.querySelectorAll('.tab').forEach((t) => {
    t.onclick = () => {
      document.querySelectorAll('.tab').forEach((x) => x.classList.remove('active'));
      document.querySelectorAll('.panel').forEach((x) => x.classList.remove('active'));
      t.classList.add('active');
      document.getElementById('panel-' + t.dataset.tab).classList.add('active');
    };
  });

  // ---- explore landmarks ----
  const lm = document.getElementById('landmarks');
  function renderLandmarks() {
    lm.innerHTML = '';
    /* Set before the empty case returns, not after it. Updated only on the non-empty path,
       the header kept the previous city's count - so an empty list sat under "5 · fly there
       in 3D", which is how this looked when it was reported. */
    const hint = document.getElementById('exploreHint');
    if (hint) {
      hint.textContent = city.landmarks.length
        ? city.landmarks.length + ' · fly there in 3D'
        : 'none here';
    }
    if (!city.landmarks.length) {
      const e = document.createElement('div');
      e.className = 'info';
      e.textContent = 'No curated landmarks here yet — this is a searched location. ' +
        'Use the address search (top right) to jump around, or pick a quick-jump city above.';
      lm.appendChild(e);
      return;
    }
    city.landmarks.forEach((l) => {
      const b = document.createElement('button');
      b.className = 'landmark';
      b.title = 'Fly to ' + l.name;
      // Landmark name/desc are locally authored in presets.js (trusted), unlike the
      // remote place names elsewhere on this page — innerHTML here is fine.
      b.innerHTML =
        '<svg class="pin" viewBox="0 0 16 16"><path d="M8 14s4.5-4.2 4.5-7.5A4.5 4.5 0 0 0 3.5 6.5C3.5 9.8 8 14 8 14Z"/>'
        + '<circle cx="8" cy="6.4" r="1.6"/></svg>'
        + '<span class="t"><span class="n">' + l.name + '</span>'
        + '<span class="d">' + l.desc + '</span></span><span class="go"></span>';
      b.onclick = () => api.flyTo(l);
      lm.appendChild(b);
    });
  }
  renderLandmarks();

  // ---- controls ----
  let is3D = true;
  const timeEl = document.getElementById('time');
  const clockEl = document.getElementById('clock');
  // ---- map type: roadmap / satellite / hybrid / terrain ----
  const viewBtns = Array.from(document.querySelectorAll('#viewSwitch .vw'));
  const bopBox = document.getElementById('bopBox');
  const bopRange = document.getElementById('bopRange');
  const bopVal = document.getElementById('bopVal');

  /* Every DOM lookup below is guarded. Switching the map type must not depend on the
   * opacity slider existing: when a browser held a cached index.html without the slider
   * markup but loaded a newer main.js, the unguarded lookup threw inside this handler and
   * took the whole view switcher down with it — every view button silently did nothing,
   * with the real fault three frames up. Optional chrome stays optional. */
  function renderView(mode) {
    viewBtns.forEach((b) => b.classList.toggle('on', b.dataset.view === mode));
    // The building-opacity slider only means something where imagery sits behind them.
    const overImagery = mode === 'satellite' || mode === 'hybrid';
    if (bopBox) bopBox.classList.toggle('show', overImagery);
    if (overImagery) renderOpacity(api.getBuildingOpacity());
  }
  function renderOpacity(v) {
    const pct = Math.round(v * 100);
    if (bopRange) bopRange.value = pct;
    if (bopVal) bopVal.textContent = pct + '%';
  }
  function applyView(mode) {
    renderView(api.setView(mode));
    reportState();          // keep the Skyline host's switcher in step (no-op standalone)
  }
  /* Simulation is about one scene. Past its area and the margin around it there is nothing
   * to operate on, and the rest of the city only invites you to pan away from what you came
   * to watch. Fenced rather than merely framed: the camera cannot leave the box, cannot zoom
   * out past it, and everything outside is washed over — the map's own dark, so it reads as
   * "not part of this scene" on a light basemap and a satellite one alike.
   *
   * The Builder is left alone. There you are choosing where the scene should be, which needs
   * the whole map. */
  const FOCUS_SRC = 'sk-focus', FOCUS_FILL = 'sk-focus-fill', FOCUS_EDGE = 'sk-focus-edge';
  /* Where the scene was framed, kept so Reset view can return to it. Without it, reset flew
   * to the city's home view — a camera chosen for browsing a whole city, which for a fenced
   * scene is a corner of the map at a tilt nobody asked for. */
  let framed = null;
  function frameScene(bbox, km, pitch) {
    if (!bbox) return false;
    framed = { bbox: bbox, km: km, pitch: pitch };
    /* The AREA, not the area plus its context margin.
     *
     * padBounds(bbox, km) inflates by the context distance - 1.2 km a side on Handover - and
     * fitting that put an 894 m scene in the middle of a 3.3 km box: the thing you selected,
     * small, surrounded by city. The mask and the fence still use that margin, which is what
     * it is for; the camera should fill the screen with what was selected.
     *
     * A twelfth of the area's own span is added back so its outline is not flush against the
     * screen edge, which scales with the scene instead of a fixed number of metres. */
    const mLon = (bbox.max_lon - bbox.min_lon) * 0.12;
    const mLat = (bbox.max_lat - bbox.min_lat) * 0.12;
    const w = bbox.min_lon - mLon, e = bbox.max_lon + mLon;
    const s = bbox.min_lat - mLat, n = bbox.max_lat + mLat;
    /* Right padding covers whatever floats over the map, so the scene is framed into the part
       of it you can actually see. 60 everywhere else, as before. */
    /* Capped, or fitBounds quietly gives up. The panel is ~430-490px over a ~640px canvas,
       and asking for all of it as padding leaves under 100px to fit a scene into - MapLibre
       then ignores the request and the scene stays centred, which is how the transmitter end
       of every ray ended up under the panel. Take at most 45% of the width, and always leave
       240px to draw into. */
    const cw = map.getCanvas().clientWidth || 800;
    const want = Math.max(0, Math.min(600, +SM._insetRight || 0));
    const inset = Math.max(0, Math.min(want, cw * 0.45, cw - 240));
    map.fitBounds([[w, s], [e, n]],
                  { padding: { top: 60, bottom: 60, left: 60, right: 60 + inset },
                    pitch: pitch != null ? pitch : 55, duration: 1200 });
    return true;
  }
  function padBounds(bbox, km) {
    const dLat = km / 111.32;
    const mid = (bbox.min_lat + bbox.max_lat) / 2;
    const dLon = km / (111.32 * Math.max(0.05, Math.cos((mid * Math.PI) / 180)));
    return [bbox.min_lon - dLon, bbox.min_lat - dLat, bbox.max_lon + dLon, bbox.max_lat + dLat];
  }
  function applyFocus(bbox, km) {
    if (!bbox) {
      if (map.getLayer(FOCUS_FILL)) map.removeLayer(FOCUS_FILL);
      if (map.getLayer(FOCUS_EDGE)) map.removeLayer(FOCUS_EDGE);
      if (map.getSource(FOCUS_SRC)) map.removeSource(FOCUS_SRC);
      map.setMaxBounds(null); map.setMinZoom(0);
      return;
    }
    const [w, s, e, n] = padBounds(bbox, km);
    // A polygon of the world with the focus box cut out of it: one layer, no tiling seams.
    const data = { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [
      [[-179.9, -85], [179.9, -85], [179.9, 85], [-179.9, 85], [-179.9, -85]],
      [[w, s], [w, n], [e, n], [e, s], [w, s]]
    ] } };
    if (map.getSource(FOCUS_SRC)) map.getSource(FOCUS_SRC).setData(data);
    else {
      map.addSource(FOCUS_SRC, { type: 'geojson', data: data });
      map.addLayer({ id: FOCUS_FILL, type: 'fill', source: FOCUS_SRC,
        paint: { 'fill-color': '#0B141A', 'fill-opacity': 0.88 } });
      map.addLayer({ id: FOCUS_EDGE, type: 'line', source: FOCUS_SRC,
        paint: { 'line-color': '#12A0B5', 'line-width': 1.5, 'line-opacity': 0.7 } });
    }
    /* The fence is drawn wider than the mask, and that is not a mistake.
     *
     * maxBounds keeps the whole viewport inside the box, so along whichever axis the box is
     * no bigger than the viewport there is no slack at all and the map simply will not move
     * that way. A scene wider than it is tall therefore panned up and down and refused to
     * pan sideways, which feels like a broken map rather than a deliberate limit.
     *
     * So the mask still says where the scene ends — a kilometre past the area, as asked —
     * and the fence sits a further margin out, giving both axes room to move. Past the mask
     * there is only the wash, so the limit is still visible; you just are not fighting it. */
    const [fw, fs, fe, fn] = padBounds(bbox, km + Math.max(km, 1));
    map.setMaxBounds([[fw, fs], [fe, fn]]);
    /* The zoom floor is taken once the framing has settled rather than computed: a floor
     * derived flat-on comes out above the zoom a tilted fit actually lands on, and the map
     * then jumps in the moment it is applied. */
    map.once('moveend', () => map.setMinZoom(Math.max(0, map.getZoom() - 0.3)));
  }

  function applyBuildingOpacity(v) {
    renderOpacity(api.setBuildingOpacity(v));
    reportState();
  }
  viewBtns.forEach((b) => { b.onclick = () => applyView(b.dataset.view); });
  // 'input', not 'change': the buildings track the drag live instead of jumping on release.
  if (bopRange) bopRange.addEventListener('input', () => applyBuildingOpacity(+bopRange.value / 100));

  document.getElementById('btnReset').onclick = () => api.reset();
  document.getElementById('btnDim').onclick = () => {
    is3D = !is3D; api.setPitch(is3D ? city.home.pitch : 0);
    document.getElementById('btnDim').classList.toggle('active', !is3D);
    document.getElementById('dimLabel').textContent = is3D ? '2D view' : '3D view';
  };
  document.getElementById('btnSky').onclick = () => {
    const on = api.toggleSky(parseFloat(timeEl.value));
    document.getElementById('btnSky').classList.toggle('active', on);
    document.getElementById('skyLabel').textContent = on ? 'Sky: on' : 'Sky: off';
  };
  document.getElementById('btnLoc').onclick = () => api.triggerGeolocate();
  /* The track fills up to the hour, so the bar shows the time as well as sets it. */
  const paintTime = () => timeEl.style.setProperty('--fill', ((+timeEl.value / 24) * 100).toFixed(1) + '%');
  timeEl.oninput = () => { clockEl.textContent = api.setTime(parseFloat(timeEl.value)); paintTime(); };
  paintTime();

  const msg = document.getElementById('searchMsg');
  async function doSearch() {
    const q = document.getElementById('searchInput').value.trim(); if (!q) return;
    msg.textContent = 'Searching…';
    try { const r = await api.search(q); msg.textContent = r ? r.split(',').slice(0, 3).join(',') : 'No result found.'; }
    catch (e) { msg.textContent = 'Search failed (network / rate limit).'; }
  }
  document.getElementById('searchBtn').onclick = doSearch;
  document.getElementById('searchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });

  // ---- RF tool buttons ----
  // Buildings are edited by clicking them on the map — see the building card — so the
  // panel carries no building tools of its own.
  const modeBtns = { area: 'mArea', gnb: 'mGnb', tower: 'mTower', ue: 'mUe', route: 'mRoute' };
  Object.entries(modeBtns).forEach(([mode, id]) => { document.getElementById(id).onclick = () => rf.setMode(mode); });
  /* Carrier, array and power are not typed here any more: a gNB's radio is what its
   * config file says. The values still travel in the manifest — the ray tracer needs a
   * frequency, an array and a power — they are simply not asked for in two places. */
  /* ---- your models: upload here, then replace any building with one ----
   * Uploads go to the backend so the ray tracer can actually load the mesh at build time;
   * a browser-side file would be invisible to it. Served standalone there is no backend,
   * which is said plainly rather than failing silently. */

  /* The panel no longer lists models — they are uploaded and picked in the building
   * editor — so anything that used to report here writes only if the element exists. */
  const modelHintEl = document.getElementById('modelHint');
  const say = (t) => { if (modelHintEl) modelHintEl.textContent = t; };


  async function refreshModels(note) {
    try {
      const r = await fetch('/api/map/models', { headers: { Accept: 'application/json' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const list = await r.json();
      SM.availableModels = (list || []).map((m) => m.name);
      if (!rf.getState().pendingModel && SM.availableModels.length) rf.setPendingModel(SM.availableModels[0]);
      if (note) say(note);
      toHost({ type: 'sk-models-changed' });   // keep Skyline's own Meshes list in step
    } catch (e) {
      say('Model storage needs the TOSSI ISAC TestBed backend — open the map through '
        + 'the dashboard to upload meshes.');
    }
  }

  /* One upload path, used by the panel button and by the building card alike. Returns
   * {name} or {error} so a caller can report it wherever the user is looking. */
  async function uploadModel(file, relPath) {
    try {
      const fd = new FormData();
      // The name carries the relative path when there is one: a .gltf refers to its
      // buffers as `buffers/x.bin`, and flattening that is what left it unreadable.
      fd.append('file', file, relPath || file.name);
      const r = await fetch('/api/map/models', { method: 'POST', body: fd });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) return { error: body.error || ('Upload failed (HTTP ' + r.status + ').') };
      await refreshModels('Uploaded ' + body.name + '. Click a building → Edit → Add replaced model.');
      rf.setPendingModel(body.name);
      return { name: body.name, warning: body.warning };
    } catch (err) {
      return { error: 'Upload failed — is the TOSSI ISAC TestBed backend running?' };
    }
  }


  /* ---- replacement-building editor ------------------------------------------------
   * Opens as its own window with its own map, so the outline can be reshaped at a
   * comfortable size while the design behind it stays exactly where it was. */
  const fpModal = document.getElementById('fpModal');
  let fpSession = null;   // { ctl, buildingId }

  /* Undo the automatic removal. The building was taken out as a session edit the moment
   * the user chose to replace it, so backing out must put back exactly what was there —
   * including a session edit that was in force beforehand. */
  function restore(id, prior) {
    if (prior) api.setBuildingEdit(id, prior, { mode: 'session' });
    else api.clearSessionEdit(id);
  }

  function closeFootprint() {
    if (fpSession) {
      // Only a replacement removed something; a new building has nothing to put back.
      if (!fpSession.saved && fpSession.replacing) restore(fpSession.buildingId, fpSession.prior);
      fpSession.ctl.destroy();
      fpSession = null;
    }
    fpModal.classList.remove('open');
    // The editor is a window of its own: the host's design column steps back while it is up.
    toHost({ type: 'sk-modal', open: false });
    document.getElementById('fpMap').checked = true;
  }

  function fpShowStep(n) {
    document.getElementById('fpStep1').style.display = n === 1 ? '' : 'none';
    document.getElementById('fpStep2').style.display = n === 2 ? '' : 'none';
    document.getElementById('fpActions1').style.display = n === 1 ? '' : 'none';
    document.getElementById('fpActions2').style.display = n === 2 ? '' : 'none';
    // The head says which step you are on, so the window explains itself.
    document.getElementById('fpStepTab1').classList.toggle('on', n === 1);
    document.getElementById('fpStepTab2').classList.toggle('on', n === 2);
    if (!fpSession) return;
    // The block only stands up once there is a height to stand at.
    fpSession.ctl.showHeight(n === 2);
    if (n === 2) {
      fpSession.ctl.setHeight(+document.getElementById('fpH').value);
      // Say plainly what the height will apply to, and what cannot be built.
      const parts = fpSession.ctl.getRings().length;
      const stray = fpSession.ctl.openCount();
      const model = fpSession.ctl.getModel();
      const note = document.getElementById('fpParts');
      if (note && !parts && model) {
        note.textContent = model.model + ' will be placed where you dragged it, at its own '
          + 'size — the height below is not used for a model.';
      } else if (note) {
        note.textContent = parts === 1
          ? 'This height applies to everything you drew.'
          : 'This height applies to all ' + parts + ' parts you drew — they are built as one building.';
        if (stray) {
          note.textContent += ' ' + stray + (stray === 1 ? ' stray point or line encloses'
            : ' stray points or lines enclose') + ' no area, so nothing can be built from '
            + (stray === 1 ? 'it.' : 'them.');
        }
        if (model) note.textContent += ' ' + model.model + ' is placed here too.';
      }
    }
  }

  /* A brand-new building: the same window, the same map and every one of the same tools,
   * but nothing is being replaced, so the building that was clicked stays where it is.
   * It opens as a small square on the empty plot beside it — the editor's corners,
   * measurements, drawn walls and figures all work on an outline, so starting from one
   * costs a drag and saves needing a second, emptier way to draw. */
  function openNewBuilding(lonlat) {
    startFootprint({
      ring: [], center: lonlat,
      id: 'new-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e4),
      title: 'New building', height: 15, prior: null, replacing: false,
      hint: 'Empty plot. Right-click to place the first corner, right-click for each '
          + 'corner after it, then right-click the first corner again to close the building.'
    });
  }

  function openFootprint(feature, buildingId, priorSession) {
    // The largest part of the building, with sub-metre survey detail dropped — see
    // mapcore.buildingOutline. Editing the raw tile ring meant dozens of handles piled on
    // 1 m edges, which is what made the outline unusable.
    /* Pass every piece of this building. Tiles cut a building at their borders, so it can
     * arrive as several features sharing one id; handing over just the clicked piece drew
     * a fragment of the footprint. */
    const siblings = api.buildingPieces(buildingId);
    const ring = api.buildingOutline(feature, 60, siblings);
    if (!ring || ring.length < 3) {
      setMapNote('That building has no outline to edit.');
      restore(buildingId, priorSession);      // it was already taken out; put it back
      return;
    }

    // Seed the height from whatever the building was, so "a bit taller" is a small edit.
    const cur = SM.buildingHeight(feature.properties, api.city.heightFallbackM);
    startFootprint({
      ring: ring, id: buildingId, prior: priorSession || null, replacing: true,
      title: 'Replacing ' + (SM.buildingName(feature.properties) || 'this building'),
      height: Math.round(cur.m)
    });
  }

  /* Shared by both: replacing a building and adding a new one differ only in what is
   * removed first and what the window is called. */
  function startFootprint(cfg) {
    const ring = cfg.ring, buildingId = cfg.id;
    document.getElementById('fpTitle').textContent = cfg.title;
    document.getElementById('fpH').value = String(cfg.height);

    // Show the window first: the map needs a sized container to lay itself out in.
    fpModal.classList.add('open');
    toHost({ type: 'sk-modal', open: true });

    // Everything currently removed from the scene, so the editor's own map shows the same
    // empty plot the main map does.
    const edits = api.getBuildingEdits();
    const gone = Object.keys(edits).filter((k) => edits[k].op !== 'set_height');
    if (cfg.replacing && gone.indexOf(buildingId) < 0) gone.push(buildingId);

    const status1 = document.getElementById('fpStatus1');
    const ctl = api.createFootprintEditor(document.getElementById('fpMapBox'), ring, null,
      { hideIds: gone, center: cfg.center, extraRings: cfg.extraRings,
        onStatus: (t) => {
          if (!status1) return;
          status1.textContent = t || '';
          status1.classList.toggle('show', !!t);
        },
        /* The drawn chain is deliberately separate from the outline, so the panel says how
         * far along it is and offers the only two ways out: close it, or throw it away. */
        onDraft: (n, kept, closed) => {
          const bar = document.getElementById('fpDraftBar');
          const info = document.getElementById('fpDraftInfo');
          const done = document.getElementById('fpDraftDone');
          const clr = document.getElementById('fpDraftClear');
          if (!bar) return;
          // The bar stays while there is anything drawn, in progress or finished.
          bar.style.display = (n || kept) ? 'flex' : 'none';
          if (info) {
            info.textContent = n
              ? n + (n === 1 ? ' corner drawn' : ' corners drawn')
              : kept + (kept === 1 ? ' line kept' : ' lines kept');
          }
          if (done) done.disabled = n < 3;
          if (clr) clr.style.display = kept ? '' : 'none';
          const use = document.getElementById('fpDraftUse');
          if (use) use.style.display = closed ? '' : 'none';
        } });
    document.getElementById('fpDraftUse').onclick = () => {
      if (fpSession) fpSession.ctl.useAsOutline();
    };
    document.getElementById('fpDraftClear').onclick = () => {
      if (fpSession) fpSession.ctl.clearDrawnLines();
    };
    document.getElementById('fpDraftDone').onclick = () => {
      if (fpSession) fpSession.ctl.finishDraft();   // it reports its own result
    };
    document.getElementById('fpDraftCancel').onclick = () => {
      if (fpSession) fpSession.ctl.clearDraft();
    };
    fpSession = { ctl: ctl, buildingId: buildingId, prior: cfg.prior, saved: false,
                  replacing: cfg.replacing };
    if (status1 && cfg.hint) { status1.textContent = cfg.hint; status1.classList.add('show'); }

    const hIn = document.getElementById('fpH');
    hIn.oninput = () => ctl.setHeight(+hIn.value);
    const t3d = document.getElementById('fp3d');
    t3d.checked = false;
    t3d.onchange = () => ctl.setTilt(t3d.checked);

    /* Turn the finished building to face the way it really faces. It moves the drawing
     * itself, so what is previewed is what gets saved. */
    const rot = document.getElementById('fpRot');
    const rotVal = document.getElementById('fpRotVal');
    rot.value = '0'; rotVal.textContent = '0°';
    const applyRot = (deg) => {
      rot.value = String(deg);
      rotVal.textContent = deg + '°';
      ctl.setRotation(deg);
    };
    rot.oninput = () => applyRot(+rot.value);
    document.getElementById('fpRotZero').onclick = () => applyRot(0);

    /* Upload a building model and drop it on the plot. It is an alternative to drawing,
     * or an addition to it — both are saved, so neither has to be thrown away. */
    const mrow = document.getElementById('fpModelRow');
    const mname = document.getElementById('fpModelName');
    const mhint = document.getElementById('fpModelHint');
    const mhint0 = mhint.textContent;
    const mfix = document.getElementById('fpModelFix');
    const munits = document.getElementById('fpModelUnits');
    const mup = document.getElementById('fpModelUp');
    const msize = document.getElementById('fpModelSize');
    const mheight = document.getElementById('fpModelH');
    const mraw = document.getElementById('fpModelRaw');
    const mfind = document.getElementById('fpModelFind');
    const mfindText = document.getElementById('fpModelFindText');
    const mrotBox = document.getElementById('fpModelRotBox');
    const mrot = document.getElementById('fpModelRot');
    const mrotVal = document.getElementById('fpModelRotVal');
    const turnModel = (deg) => {
      mrot.value = String(deg);
      mrotVal.textContent = deg + '°';
      if (fpSession) fpSession.ctl.setModelRotation(deg);
    };
    mrot.oninput = () => turnModel(+mrot.value);
    document.getElementById('fpModelRotZero').onclick = () => turnModel(0);
    mrow.style.display = 'none';
    mrotBox.style.display = 'none';
    mfix.style.display = 'none';

    /* What the map is showing, in metres, next to the numbers the model was drawn with.
     * A mesh file carries no units and no agreed up-axis, so this is the one place the
     * two can be reconciled — and it is reconciled in the open, not guessed at silently. */
    function showModelSize() {
      const sz = fpSession && fpSession.ctl.modelSize();
      if (!sz) { msize.textContent = ''; mraw.textContent = ''; return; }
      const r = (v) => Math.round(v * 10) / 10;
      msize.textContent = 'On the map: ' + r(sz[0]) + ' × ' + r(sz[1]) + ' × ' + r(sz[2]) + ' m';
      mname.textContent = fpSession.ctl.getModel().model + ' · ' + r(sz[2]) + ' m tall';
      if (document.activeElement !== mheight) mheight.value = String(r(sz[2]));
      /* What the file itself contains, so a size that looks wrong can be checked against
       * the export rather than argued with. A mesh scaled in the modelling tool carries
       * that scale in the file: Blender's default cube is 2 m across, so scale 10 exports
       * as a 20 m cube — the Scale field in Blender is a multiplier, not metres. */
      const raw = fpSession.ctl.modelRaw();
      mraw.textContent = raw
        ? 'The file itself measures ' + r(raw[0]) + ' × ' + r(raw[1]) + ' × ' + r(raw[2])
          + ' in its own units.'
        : '';
    }
    mheight.oninput = () => {
      // Say what it should be and the model is scaled to match, whatever its file says.
      const raw = fpSession && fpSession.ctl.modelRaw();
      const want = parseFloat(mheight.value);
      if (!raw || !(raw[2] > 0) || !(want > 0)) return;
      fpSession.ctl.setModelScale(want / raw[2]);
      const sz = fpSession.ctl.modelSize();
      const r = (v) => Math.round(v * 10) / 10;
      msize.textContent = 'On the map: ' + r(sz[0]) + ' × ' + r(sz[1]) + ' × ' + r(sz[2]) + ' m';
      mname.textContent = fpSession.ctl.getModel().model + ' · ' + r(sz[2]) + ' m tall';
    };
    munits.onchange = () => {
      if (!fpSession) return;
      fpSession.ctl.setModelScale(SM.UNIT_SCALES[munits.value] || 1);
      showModelSize();
    };
    /* Changing the up-axis is a different reading of the same file, so the footprint is
     * re-read rather than rotated here — the server holds the mesh, not the browser. */
    mup.onchange = async () => {
      if (!fpSession) return;
      const cur = fpSession.ctl.getModel();
      if (!cur) return;
      msize.textContent = 'Re-reading the model…';
      const shape = await SM.modelShape(cur.model, mup.value);
      if (!fpSession) return;
      fpSession.ctl.placeModel(cur.model, null, shape,
        { scale: SM.UNIT_SCALES[munits.value] || 1, up: mup.value, rotation_deg: cur.rotation_deg });
      showModelSize();
    };
    /* Where a file sits inside the folder that was picked, with the folder's own name
     * dropped — the .gltf and its buffers must keep their relative arrangement, not the
     * name of whatever directory they happened to be in. */
    const relOf = (f) => {
      const p = f.webkitRelativePath || '';
      if (!p) return f.name;
      const parts = p.split('/');
      return parts.length > 1 ? parts.slice(1).join('/') : f.name;
    };

    /* What a .gltf needs besides itself.
     *
     * A .gltf holds no geometry — it points at .bin files that hold the vertices. Uploading
     * one alone can only ever fail, and failing after the upload, in grey text, reads as
     * "the app is broken". So the file is opened here, before anything is sent, and the
     * exact companions it asks for are named. */
    async function missingCompanions(file, chosen) {
      if (!/\.gltf$/i.test(file.name)) return [];
      let doc;
      try { doc = JSON.parse(await file.text()); } catch (e) { return []; }
      const have = {};
      chosen.forEach((f) => { have[(f.name || '').split('/').pop().toLowerCase()] = 1; });
      const want = [];
      (doc.buffers || []).concat(doc.images || []).forEach((b) => {
        const uri = (b && b.uri) || '';
        if (!uri || uri.indexOf('data:') === 0) return;      // held inside the file itself
        const base = decodeURIComponent(uri.split('/').pop());
        if (!have[base.toLowerCase()] && want.indexOf(base) < 0) want.push(base);
      });
      return want;
    }

    // Files chosen so far while the missing companions are being found.
    let pendingFiles = [];

    const takeFiles = async (ev) => {
      /* Several files at once, because a .gltf is not self-contained: its vertices live in
       * separate .bin files, and one without the others is an index to nothing. They are
       * uploaded together and land side by side, which is how the reader expects to find
       * them. The building is the one file that is not a companion. */
      const picked = Array.from(ev.target.files || []);
      ev.target.value = '';
      if (!picked.length || !fpSession) return;
      // Anything picked in the previous round is still wanted: this may be the second
      // pass, adding the .bin that the first pass asked for.
      const files = pendingFiles.concat(picked);
      pendingFiles = [];
      /* An exported folder holds more than a building: buffers, textures, a licence, a
       * readme. Picking "the first file that is not a .bin" made the readme the building,
       * which the server rightly refused. The model is chosen by what it is, most useful
       * format first; the files it needs ride along; everything else is left behind. */
      const MODEL_ORDER = ['.gltf', '.glb', '.ifc', '.obj', '.ply', '.stl', '.dae', '.zae',
                           '.off', '.3mf', '.step', '.stp'];
      const COMPANION = /\.(bin|png|jpe?g|webp|ktx2)$/i;
      const extOf = (f) => (f.name.match(/\.[^.]+$/) || [''])[0].toLowerCase();
      const models = files.filter((f) => MODEL_ORDER.indexOf(extOf(f)) >= 0)
        .sort((a, b) => MODEL_ORDER.indexOf(extOf(a)) - MODEL_ORDER.indexOf(extOf(b)));
      const model = models[0];
      if (!model) {
        mhint.className = 'fp-note fp-bad';
        mhint.textContent = files.length === 1 && COMPANION.test(files[0].name)
          ? 'That is only a data file. Choose the .gltf itself as well.'
          : 'No building model in that selection — expected one of '
            + MODEL_ORDER.join(' ') + '.';
        return;
      }
      const isCompanion = (f) => f !== model && COMPANION.test(f.name);
      const extras = files.filter(isCompanion);
      const missing = await missingCompanions(model, files);
      if (missing.length) {
        /* Say exactly which files, and let one click go and get them — the marker is
         * cleared, because nothing was placed and a dot on the map would say otherwise. */
        fpSession.ctl.clearModel();
        mrow.style.display = 'none';
        mfix.style.display = 'none';
        mrotBox.style.display = 'none';
        mhint.className = 'fp-note fp-bad';
        mhint.textContent = model.name + ' keeps its geometry in ' + missing.join(', ')
          + '. Choose ' + (missing.length === 1 ? 'that file' : 'those files')
          + ' as well — or pick the whole exported folder, or export as .glb, which is one file.';
        pendingFiles = files;
        mfind.style.display = '';
        // Its own text node — writing to the label itself would delete the file input
        // inside it, and the button would then open nothing.
        mfindText.textContent = 'Add ' + missing.join(', ');
        if (status1) { status1.textContent = 'Waiting for ' + missing.join(', ') + '.'; status1.classList.add('show'); }
        return;
      }
      mfind.style.display = 'none';
      mhint.className = 'fp-note';
      mhint.textContent = extras.length
        ? 'Uploading ' + model.name + ' and ' + extras.length
          + (extras.length === 1 ? ' file it needs…' : ' files it needs…')
        : 'Uploading ' + model.name + '…';
      // Companions first: the model is unreadable until they are in place.
      for (const c of extras) {
        const r = await uploadModel(c, relOf(c));
        if (r.error) { mhint.textContent = c.name + ': ' + r.error; return; }
      }
      const file = model;
      const res = await uploadModel(file, relOf(file));
      if (res.error) { mhint.textContent = res.error; return; }
      // Its real footprint and height, read from the mesh, so what lands on the map is the
      // building itself rather than a pin standing in for it.
      mhint.textContent = 'Reading ' + res.name + '…';
      // Read it the way its format says, then say what was assumed — the controls below
      // exist because no file can be trusted to state its own units.
      const up = SM.guessModelUp(res.name);
      const shape = await SM.modelShape(res.name, up);
      if (!fpSession) return;
      if (!shape) {
        /* Nothing was placed, so nothing is drawn — a lone marker looked like a building
         * that had simply failed to render, which is what made this so confusing. */
        const why = await SM.modelError(res.name, up);
        fpSession.ctl.clearModel();
        mhint.className = 'fp-note fp-bad';
        mhint.textContent = why || 'That file could not be read as a building.';
        mrow.style.display = 'none';
        mfix.style.display = 'none';
        mrotBox.style.display = 'none';
        if (status1) { status1.textContent = 'That model could not be read.'; status1.classList.add('show'); }
        return;
      }
      const units = SM.guessModelUnits(shape);
      mup.value = up;
      munits.value = units;
      fpSession.ctl.placeModel(res.name, null, shape,
        { scale: SM.UNIT_SCALES[units] || 1, up: up });
      mname.textContent = res.name;
      mrow.style.display = 'flex';
      mfix.style.display = shape ? '' : 'none';
      // A model arrives facing whichever way it was modelled; turning it is part of placing it.
      mrotBox.style.display = shape ? '' : 'none';
      turnModel(0);
      showModelSize();
      if (shape && extras.length) {
        mhint.textContent = 'Read ' + res.name + ' with ' + extras.length
          + (extras.length === 1 ? ' companion file.' : ' companion files.');
      }
      if (shape && units !== 'm') {
        mhint.textContent = 'That file measures ' + Math.round(shape.size[0]) + ' × '
          + Math.round(shape.size[1]) + ' × ' + Math.round(shape.size[2])
          + ' in its own units — too large for metres, so it is being read as '
          + units + '. Change it below if that is wrong.';
        if (status1) { status1.textContent = 'Model placed, read as ' + units + '.'; status1.classList.add('show'); }
        return;
      }
      mhint.textContent = res.warning
        || (shape ? 'Drag the model on the map to position it.'
                  : 'Placed, but its shape could not be read — it shows as a marker.');
      if (status1) { status1.textContent = 'Model placed. Drag it where the building goes.'; status1.classList.add('show'); }
    };
    // One handler, two ways in: pick the files, or pick the folder they were exported to.
    document.getElementById('fpModelFile').onchange = takeFiles;
    document.getElementById('fpModelDir').onchange = takeFiles;
    document.getElementById('fpModelFindFile').onchange = takeFiles;

    document.getElementById('fpModelClear').onclick = () => {
      if (fpSession) fpSession.ctl.clearModel();
      mrow.style.display = 'none';
      mrotBox.style.display = 'none';
      mfix.style.display = 'none';
      mfind.style.display = 'none';
      pendingFiles = [];
      mhint.className = 'fp-note';
      mhint.textContent = mhint0;
    };

    fpShowStep(1);
    setTimeout(() => ctl.resize(), 60);
  }

  document.getElementById('fpNext').onclick = () => {
    // A height needs something closed to stand on — on an empty plot there may be nothing yet.
    if (fpSession && !fpSession.ctl.getRings().length && !fpSession.ctl.getModel()) {
      document.getElementById('fpStatus1').textContent =
        'Nothing to build yet — close at least one shape, or upload a model, first.';
      return;
    }
    // Tilt automatically: the height question is much easier to answer looking at the
    // thing standing rather than at a plan.
    const t3d = document.getElementById('fp3d');
    if (!t3d.checked) { t3d.checked = true; if (fpSession) fpSession.ctl.setTilt(true); }
    fpShowStep(2);
  };
  document.getElementById('fpBack').onclick = () => fpShowStep(1);

  document.getElementById('fpMap').onchange = (e) => {
    if (fpSession) fpSession.ctl.setBackdrop(e.target.checked);
  };
  document.getElementById('fpCancel').onclick = () => closeFootprint();
  document.getElementById('fpCancel2').onclick = () => closeFootprint();
  document.getElementById('fpClose').onclick = () => closeFootprint();

  function commitFootprint(mode) {
    if (!fpSession) return;
    // Every closed part goes in — the outline and any figures drawn beside it — so the
    // height applies to the whole building, not just the piece it started as.
    const rings = fpSession.ctl.getRings();
    const model = fpSession.ctl.getModel();
    if (!rings.length && !model) { fpShowStep(1); return; }
    const height = Math.max(0.5, Math.min(1000, +document.getElementById('fpH').value || 20));
    // One edit records both halves: the original comes out, the drawn one goes in. Saved
    // together so a reload can never restore one without the other.
    if (rings.length) {
      api.setBuildingEdit(fpSession.buildingId,
        { op: 'replace_with_building', rings: rings, ring: rings[0], height_m: height },
        { mode: mode });
    }
    /* A model is its own record. Under its own key when something was drawn too, so the
     * two do not overwrite each other — one plot can hold both. */
    if (model) {
      api.setBuildingEdit(rings.length ? fpSession.buildingId + '-m' : fpSession.buildingId,
        { op: 'replace_with_model', model: model.model, anchor_lonlat: model.anchor_lonlat,
          rotation_deg: model.rotation_deg || 0, scale: model.scale || 1,
          up_axis: model.up_axis || 'z' },
        { mode: mode });
    }
    fpSession.saved = true;          // committed: closing must not undo the removal
    closeFootprint();
    setMapNote('');
  }
  document.getElementById('fpFinal').onclick = () => commitFootprint('permanent');
  document.getElementById('fpTemp').onclick = () => commitFootprint('session');

  /* Everything the building card needs that lives outside the map engine. */
  api.setBuildingActions({
    listModels: () => SM.availableModels || [],
    uploadModel: uploadModel,
    createBuilding: (lonlat, dims) => rf.addBuildingAt(lonlat, dims),
    placeModel: (lonlat, model) => rf.addModel(model, lonlat, {}),
    notify: (text) => setMapNote(text),
    designReplacement: (feature, id, prior) => openFootprint(feature, id, prior),
    designNewBuilding: (lonlat) => openNewBuilding(lonlat),
    /* Editing a building the user already drew: same window, seeded with what they drew,
     * saved back over the same id so it stays one building rather than becoming two. */
    editUserBuilding: (id, edit) => {
      const rings = (edit.rings && edit.rings.length ? edit.rings : [edit.ring]).filter(Boolean);
      startFootprint({
        ring: rings[0] || [], extraRings: rings.slice(1),
        center: rings[0] && rings[0][0], id: id, prior: null, replacing: false,
        title: 'Your building', height: Math.round(edit.height_m || 15),
        hint: 'Change any part of it, then set the height again.'
      });
    }
  });

  /* #10 coverage overlay.
   *
   * The last overlay put on the map is kept, so hiding it is not the same as losing it:
   * taking a look underneath and then wanting it back should not mean finding the file
   * again, or reopening the scene. One function does the painting and writes the one status
   * line, whether the overlay arrived from a file or from the host. */
  /* The ray toggle, bound beside the coverage controls it sits with in the panel. Local to
   * the module on purpose: standalone users get it too, and the host driving it over
   * postMessage is an addition rather than the only route to it. */
  const rayShowBind = document.getElementById('rayShow');
  if (rayShowBind) {
    rayShowBind.onchange = () => {
      rf.showRays(rayShowBind.checked);
      const ri = document.getElementById('rayInfo');
      if (ri && !rayShowBind.checked) ri.textContent = 'Ray paths hidden.';
      /* Tell the host. It keeps its own idea of whether rays are wanted and polls for fresh
       * geometry on that basis; without this it re-posts them a second after they are hidden. */
      toHost({ type: 'sk-rays-toggled', on: rayShowBind.checked });
    };
  }

  let lastCoverage = null;
  let covVisible = false;
  /* The Navigation panel's Coverage switch: whether this map holds a coverage map, and whether it shows. */
  function paintCovBtn() {
    const b = document.getElementById('btnCov');
    if (!b) return;
    b.classList.toggle('active', covVisible);
    b.style.opacity = lastCoverage ? '' : '.45';
    b.style.cursor = lastCoverage ? '' : 'default';
    document.getElementById('covLabel').textContent =
      !lastCoverage ? 'Coverage: none' : covVisible ? 'Coverage: shown' : 'Coverage: hidden';
  }
  const covBtn = document.getElementById('btnCov');
  if (covBtn) covBtn.onclick = () => {
    if (!lastCoverage) return;
    applyCoverage(covVisible ? null : lastCoverage);
    toHost({ type: 'sk-coverage-shown', on: covVisible });   // the page's own "on the map" box follows
  };
  /* Which metric is showing. One solve produced all of them, so this only swaps the image. */
  let covMetric = 'path_gain';

  const METRIC_LABEL = { path_gain: 'Path gain', rss: 'RSS', sinr: 'SINR' };

  /* The caption lives in sionna.js so it can be tested without a DOM. */
  function coverageSummary(ov, s) { return SM.coverageSummary(ov, s, covMetric); }

  function renderCoverageControls(ov) {
    const metrics = document.getElementById('covMetrics');
    const have = ov && ov.images ? Object.keys(ov.images) : [];
    if (metrics) {
      metrics.hidden = have.length < 2;
      metrics.querySelectorAll('input[name="covMetric"]').forEach((el) => {
        el.disabled = have.length ? have.indexOf(el.value) < 0 : false;
        // covMetric is null when the overlay has been switched off from here; no box is set.
        el.checked = covMetric != null && el.value === covMetric;
      });
    }
  }

  function applyCoverage(ov) {
    const info = document.getElementById('covInfo');
    if (!ov) {
      api.loadCoverage(null);
      renderCoverageControls(null);
      if (info) info.textContent = lastCoverage ? 'Coverage hidden — Show coverage puts it back.'
                                                : 'Coverage hidden.';
      covVisible = false;
      paintCovBtn();
      return;
    }
    lastCoverage = ov;
    /* A metric that this overlay does not carry falls back to one it does. covMetric is null
       only when the user has just switched the overlay off, and applyCoverage is not reached
       in that state - it is cleared through api.loadCoverage(null) instead. */
    if (covMetric == null || !(ov.images || {})[covMetric]) covMetric = ov.metric || 'path_gain';
    const s = api.loadCoverage(ov, covMetric);
    renderCoverageControls(ov);
    if (info) info.textContent = coverageSummary(ov, s);
    covVisible = true;
    paintCovBtn();
  }
  /** Put back the overlay this map already has; ask for a file only if it has none. */
  function showCoverage() {
    /* Only what this map already holds. The file picker this used to fall back to is gone -
       coverage comes from the Builder's own solve now - so with nothing loaded there is
       nothing to put back, and saying so quietly beats reaching for an element that is not
       there. */
    if (lastCoverage) applyCoverage(lastCoverage);
  }
  function hasCoverage() { return !!lastCoverage; }

  /* How many rays the map is currently holding. Counted rather than read off the layer: a
     source can exist and be empty, so having one is not the same as having rays. */
  let lastRayCount = 0;
  function hasRays() { return lastRayCount > 0; }

  /* The file picker is gone; this stays harmless if anything still points at it. */
  const covFile = document.getElementById('mCoverage');
  if (covFile) covFile.onchange = (e) => {
    const f = e.target.files[0]; if (!f) return;
    const rd = new FileReader();
    rd.onload = () => {
      try { applyCoverage(JSON.parse(rd.result)); }
      catch (err) { alert('Invalid coverage JSON.'); }
    };
    rd.readAsText(f);
    e.target.value = '';
  };
  /* The Hide button is the Builder's now (Coverage step, Show/Hide overlay). Kept reachable
     for anything that still asks the map to drop its overlay. */
  const offBtn = document.getElementById('mCoverageOff');
  if (offBtn) offBtn.onclick = () => applyCoverage(null);

  /* The three metrics are a radio group that can also be emptied: clicking the one already on
     turns the overlay off, clicking any of them turns it back on drawing that metric.

     Bound on click, not change: clicking an already-checked radio fires no change event, so
     that is exactly the case a change handler cannot see. The check is made before the browser
     applies its own selection - hence mousedown recording the prior state. */
  (function wireMetrics() {
    const radios = Array.from(document.querySelectorAll('input[name="covMetric"]'));
    let wasChecked = null;
    radios.forEach((el) => {
      el.addEventListener('mousedown', () => { wasChecked = el.checked; });
      el.addEventListener('keydown', (e) => { if (e.key === ' ') wasChecked = el.checked; });
      el.addEventListener('click', () => {
        if (wasChecked) {
          /* It was on and has been clicked again: clear the group and take the overlay down.
             lastCoverage is kept, so choosing a metric again redraws what is already loaded
             rather than asking for the file a second time. */
          el.checked = false;
          covMetric = null;
          api.loadCoverage(null);
          const info = document.getElementById('covInfo');
          if (info) info.textContent = 'Overlay off — pick a metric to draw it again.';
        } else {
          covMetric = el.value;
          if (lastCoverage) applyCoverage(lastCoverage);
        }
        wasChecked = null;
      });
    });
  })();

  function renderModes(mode) {
    Object.entries(modeBtns).forEach(([m, id]) => document.getElementById(id).classList.toggle('on', m === mode));
    map.getCanvas().style.cursor = mode ? 'crosshair' : '';
  }

  function renderState(st) {
    // area info
    const bb = document.getElementById('bbInfo');
    if (st.bbox) { const s = SM.geo.bboxSizeM(st.bbox); bb.textContent = 'Area: ' + Math.round(s[0]) + ' m × ' + Math.round(s[1]) + ' m  (' + (s[0] * s[1] / 1e6).toFixed(2) + ' km²)'; }
    else bb.textContent = 'No box drawn — Build will use the current map view. Zoom in / draw a box for a smaller, faster scene.';
    // node list
    const nl = document.getElementById('nodeList'); nl.innerHTML = '';
    st.nodes.forEach((n) => {
      const row = document.createElement('div'); row.className = 'nrow';
      const sub = n.route ? 'route' : n.on;
      const rfField = (cls, val, name, unit, title) =>
        '<label title="' + title + '">' + name +
        '<span class="unit"><input class="rfin ' + cls + '" type="number" value="' + val +
        '"><i>' + unit + '</i></span></label>';
      let rfHtml = '';
      if (n.rf) rfHtml = '<div class="rf">' +
        rfField('naz', n.rf.azimuth_deg, 'az', '°', 'which way the antenna faces, clockwise from north') +
        rfField('ntilt', n.rf.downtilt_deg, 'tilt', '°', 'how far the antenna is aimed downward') +
        rfField('npwr', n.rf.tx_power_dbm, 'power', 'dBm', 'transmit power') +
        '</div>';
      row.innerHTML =
        '<span class="dot" style="background:' + rf.NODE_STYLE[n.type].color + '"></span>' +
        '<span class="nm">' + n.name + '<span class="sub">' + sub + '</span></span>' +
        '<span class="unit" title="height above ground">' +
        '<input class="nh" type="number" value="' + n.heightAGL + '"><i>m</i></span>' +
        '<span class="x" title="remove"><svg class="ico" viewBox="0 0 16 16" aria-hidden><path d="M3 4.5h10"/><path d="M6.5 4.5V3.2h3v1.3"/><path d="M4.4 4.5 5 13h6l.6-8.5"/><path d="M6.8 6.8v3.9M9.2 6.8v3.9"/></svg></span>' + rfHtml;
      row.querySelector('.nh').onchange = (e) => rf.setNodeHeight(n.id, e.target.value);
      row.querySelector('.x').onclick = () => rf.removeNode(n.id);
      if (n.rf) {
        row.querySelector('.naz').onchange = (e) => rf.setNodeRF(n.id, 'azimuth_deg', e.target.value);
        row.querySelector('.ntilt').onchange = (e) => rf.setNodeRF(n.id, 'downtilt_deg', e.target.value);
        row.querySelector('.npwr').onchange = (e) => rf.setNodeRF(n.id, 'tx_power_dbm', e.target.value);
      }
      nl.appendChild(row);
    });
    /* Paths drawn on the map. They are not attached to a UE any more, so this is where a
     * mistaken one gets removed — otherwise a stray path would be permanent. */
    const rl = document.getElementById('routeList');
    if (rl) {
      rl.innerHTML = '';
      (st.routes || []).forEach((r, i) => {
        const row = document.createElement('div');
        row.className = 'nrow';
        const dot = document.createElement('span');
        dot.className = 'dot route';
        const nm = document.createElement('span');
        nm.className = 'nm';
        const walking = st.nodes.filter((n) => n.routeId === r.id).length;
        /* The same name-over-detail shape as the node rows above ("gNB-n1 / building"). As one
           line it read "Path 1 7 corners 1 UE" - HTML collapses the double spaces that were
           meant to separate them, so three numbers ran together and the eye read "Path 17". */
        const corners = (r.points || []).length;
        const detail = [corners + (corners === 1 ? ' corner' : ' corners')]
          .concat(walking ? [walking + (walking === 1 ? ' UE walking it' : ' UEs walking it')] : [])
          .join(' · ');
        nm.textContent = 'Path ' + (i + 1);
        const sub = document.createElement('span');
        sub.className = 'sub';
        sub.textContent = detail;
        nm.appendChild(sub);
        const x = document.createElement('span');
        x.className = 'x'; x.title = 'remove this path'; x.innerHTML = '<svg class="ico" viewBox="0 0 16 16" aria-hidden><path d="M3 4.5h10"/><path d="M6.5 4.5V3.2h3v1.3"/><path d="M4.4 4.5 5 13h6l.6-8.5"/><path d="M6.8 6.8v3.9M9.2 6.8v3.9"/></svg>';
        x.onclick = () => rf.removeRoute(r.id);
        row.appendChild(dot); row.appendChild(nm); row.appendChild(x);
        rl.appendChild(row);
      });
    }

    // Buildings the user added, each removable — a misplaced one must be undoable.
    const al = document.getElementById('addedList');
    if (al) {
      al.innerHTML = '';
      st.customBuildings.forEach((f, i) => {
        const p = f.properties || {};
        const row = document.createElement('div');
        row.className = 'nrow';
        const dot = document.createElement('span');
        dot.className = 'dot'; dot.style.background = '#22d3ee';
        const nm = document.createElement('span');
        nm.className = 'nm';
        /* Name over detail, as the node and path rows are. On one line this read
           "Building 1 12×8 m 9 m" - the spaces collapse, the index runs into the footprint,
           and both measurements end in " m" with nothing saying which is which. */
        const bits = [];
        if (p.width_m) bits.push(p.width_m + ' × ' + p.depth_m + ' m');
        bits.push(p.height ? p.height + ' m tall' : 'height unknown');
        nm.textContent = 'Building ' + (i + 1);
        const bsub = document.createElement('span');
        bsub.className = 'sub';
        bsub.textContent = bits.join(' · ');
        nm.appendChild(bsub);
        const x = document.createElement('span');
        x.className = 'x'; x.title = 'remove'; x.innerHTML = '<svg class="ico" viewBox="0 0 16 16" aria-hidden><path d="M3 4.5h10"/><path d="M6.5 4.5V3.2h3v1.3"/><path d="M4.4 4.5 5 13h6l.6-8.5"/><path d="M6.8 6.8v3.9M9.2 6.8v3.9"/></svg>';
        x.onclick = () => rf.removeCustomBuilding(p.id);
        row.appendChild(dot); row.appendChild(nm); row.appendChild(x);
        al.appendChild(row);
      });
    }

    /* A tool that cannot place anything should look like it. */
    const gnbBtn = document.getElementById('mGnb');
    if (gnbBtn) {
      const full = rf.gnbFull();
      gnbBtn.classList.toggle('disabled', full);
      gnbBtn.title = full
        ? rf.MAX_GNB + ' gNBs at most — remove one to place it somewhere else'
        : 'Place a gNB';
    }

    const counts = st.nodes.reduce((a, n) => (a[n.type] = (a[n.type] || 0) + 1, a), {});
    const parts = [];
    if (st.edits.length) parts.push(st.edits.length + ' edit(s)');
    if (st.customBuildings.length) parts.push(st.customBuildings.length + ' added building(s)');
    if (counts.gnb) parts.push(counts.gnb + ' gNB');
    if (counts.tower) parts.push(counts.tower + ' tower');
    if (counts.ue) parts.push(counts.ue + ' UE');
    if (counts.target) parts.push(counts.target + ' target' + (counts.target > 1 ? 's' : ''));
    const hint = document.getElementById('editHint');
    if (hint) hint.textContent = parts.join(' · ');
  }


  // ---- Skyline embed bridge: talk to the host app when running inside its iframe ----
  const embedded = window.parent && window.parent !== window;
  window.addEventListener('sk-sense-pick', function (e) { toHost({ type: 'sk-sense-pick', label: e.detail }); });
  window.addEventListener('sk-az-pick', function (e) { toHost({ type: 'sk-az-pick', gnb: e.detail.gnb, deg: e.detail.deg }); });
  function toHost(msg) {
    if (embedded) window.parent.postMessage(msg, window.location.origin);
  }

  /* Standalone, the module opens on Explore (browse a city). Embedded in Skyline the map
   * IS the RF design surface — the host's panel drives the pipeline — so open that tab
   * instead of making every user find it first. */
  if (embedded) {
    const rfTab = document.querySelector('.tab[data-tab="rf"]');
    if (rfTab) rfTab.click();
  }

  /* Work in progress survives a reload.
   *
   * A design only became permanent when it was built: place a gNB, draw an area, edit a few
   * buildings, hit refresh — and it was all gone, with no warning that it was ever at risk.
   * The scene manifest already round-trips through importManifest (that is how a built scene
   * reopens), so a draft is the same document written to this browser rather than the server.
   *
   * Only where a design is being made. Simulation embeds the same map to look at a scene that
   * is already built, and a draft restored over it would replace the scene with something
   * else — so the host asks for drafts by URL flag, and Simulation does not.
   */
  /* Two chromes over one map. The Builder shows the design panel — that is where a scene is
   * made. Operating one that is already built, the panel offers an area to draw and nodes to
   * place for a scene whose geometry is fixed, so it steps out and the one control that still
   * means something there — the coverage overlay — joins the map's own stack of controls,
   * under My location. */
  if (new URLSearchParams(location.search).get('chrome') === 'operate') {
    document.documentElement.setAttribute('data-chrome', 'operate');
    /* Reset view means "show me the thing again". Browsing a city, that is the city's home
     * view; operating one scene it is that scene — which is also the only place the camera
     * is allowed to be, so the old reset flew somewhere the fence then clamped. */
    const resetBtn = document.getElementById('btnReset');
    if (resetBtn) {
      resetBtn.title = 'Frame the scene again';
      resetBtn.onclick = () => {
        if (!(framed && frameScene(framed.bbox, framed.km, framed.pitch))) api.reset();
      };
    }

    const group = document.querySelector('.ctlgroup');
    if (group) {
      const add = (svg, text, title, onClick) => {
        const row = document.createElement('div');
        row.className = 'ctl';
        row.title = title;
        row.innerHTML = svg + '<span>' + text + '</span>';
        row.onclick = onClick;
        group.appendChild(row);
        return row;
      };
      /* The same pair for the rays. Show rather than Load for the same reason as coverage:
       * the map is already holding the geometry, so what you want after hiding it is those
       * rays back rather than a prompt to find them again. */
      const rayShowRow = add(
        '<svg class="ico" viewBox="0 0 16 16"><path d="M2 13 8 3l6 10"/><path d="M5 9h6"/></svg>',
        'Show rays', 'Put the traced ray paths back on the map',
        () => { rf.showRays(true); markRays(true);
                 toHost({ type: 'sk-rays-toggled', on: true }); });
      const rayHideRow = add(
        '<svg class="ico" viewBox="0 0 16 16"><path d="M2 13 8 3l6 10"/><path d="M5 9h6"/>'
        + '<path d="M3 13 13 3"/></svg>',
        'Hide rays', 'Take the ray paths off the map',
        () => { rf.showRays(false); markRays(false);
                 toHost({ type: 'sk-rays-toggled', on: false }); });
      function markRays(on) {
        rayShowRow.classList.toggle('active', on);
        rayHideRow.classList.toggle('active', !on);
        /* Titled for what it can actually do. A row that looks live and does nothing is worse
         * than one saying there is nothing to show yet. */
        rayShowRow.title = hasRays() ? 'Put the traced ray paths back on the map'
                                     : 'Trace a link first — there are no ray paths yet';
      }
      markRays(false);
      /* Kept in step with the host: it turns rays on when a solve lands or a scene is
       * restored, and these rows would otherwise still read as off. */
      SM._markRays = markRays;

    }
  }

  /* The tab rail drives both panels.
   *
   * One active tab at a time, so the panels are mutually exclusive - clicking the active tab
   * closes it and leaves the map clear, clicking the other switches across. The rail itself
   * never moves or hides, which is the point: a handle that lived inside its own panel
   * disappeared the moment that panel opened.
   *
   * Nothing starts open. The map is what the page is for; a panel is a thing you reach for. */
  (function wireRail() {
    const rail = document.getElementById('rail');
    const panels = {
      design: document.querySelector('.sidebar'),
      nav: document.querySelector('.controls'),
    };
    if (!rail || !panels.design || !panels.nav) return;

    function show(which) {
      Object.entries(panels).forEach(([k, el]) => {
        if (el) el.classList.toggle('folded', k !== which);
      });
      rail.querySelectorAll('.rtab').forEach((t) => {
        t.classList.toggle('on', t.dataset.panel === which);
      });
      /* Other code still asks whether the design panel is up, so the answer stays published
         where it was. */
      document.documentElement.setAttribute(
        'data-sidebar', which === 'design' ? 'open' : 'folded');
    }

    rail.querySelectorAll('.rtab').forEach((tab) => {
      tab.onclick = () => {
        show(tab.classList.contains('on') ? null : tab.dataset.panel);
      };
    });

    /* The host asks for the panels to be put away before it records a frame (sk-fold-controls).
       Exposed as a hook so that handler does not have to know how the rail marks its tabs. */
    window.SK_closePanels = () => show(null);
    window.SK_openPanel = (which) => show(which);

    show(null);
  })();

  const DRAFT_KEY = 'skyline.map.draft';
  const draftsOn = new URLSearchParams(location.search).get('draft') === '1';
  let draftScene = null;          // which built scene this design came from, if any
  let draftWarned = false;

  function saveDraft() {
    if (!draftsOn) return;
    try {
      const st = rf.getState();
      // Nothing placed and no area is not a draft — it is a blank map, and storing it would
      // only overwrite a real draft with emptiness after a clear.
      if (!st.bbox && !st.nodes.length && !st.edits.length && !st.customBuildings.length) {
        localStorage.removeItem(DRAFT_KEY);
        return;
      }
      /* manifest() fills an undrawn area from the current view, which is right for a build
       * — the map view is what gets built — but wrong to store: reloading would turn "no box
       * drawn, Build will use the view" into a box the user never drew, pinned to wherever
       * they happened to be looking. The crs it computed is kept, so the routes it holds
       * still convert back against the origin they were written with. */
      const m = rf.manifest();
      if (!st.bbox) m.bbox = null;
      const body = JSON.stringify({ v: 1, sceneId: draftScene, at: Date.now(), manifest: m });
      // localStorage throws on quota, and a failed write must not take the map down with it.
      if (body.length > 3e6) throw new Error('draft too large');
      localStorage.setItem(DRAFT_KEY, body);
    } catch (err) {
      if (!draftWarned) {
        draftWarned = true;
        console.warn('could not save the design draft:', err && err.message);
      }
    }
  }

  /** Returns the scene id the restored draft belongs to, or undefined if nothing was restored. */
  function restoreDraft() {
    if (!draftsOn) return undefined;
    let d = null;
    try { d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch (e) { d = null; }
    if (!d || d.v !== 1 || !d.manifest) return undefined;
    /* Only a draft with a scene behind it. Edits to a built scene are work with somewhere
       to go back to and should survive a reload; an unbuilt design has nothing behind it,
       so replaying it means a user who reloaded for a clean map gets a half-drawn area and
       markers belonging to no scene. Dropped rather than left, or it would come back on the
       load after this one. */
    if (!d.sceneId) {
      try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* private mode */ }
      return undefined;
    }
    try {
      rf.importManifest(d.manifest);
      draftScene = d.sceneId || null;
      /* And put the camera back where the work was. Restoring the design without the place
       * left the nodes on a map of somewhere else — the reason a reload looked like Munich
       * with a Delhi scene's markers on it. */
      adoptScenePlace(d.manifest);
      const bb = d.manifest.bbox;
      if (bb) frameScene(bb, 0);
      else api.reset();
      /* A draft records the place name that was current when it was saved, and drafts written
       * before scenes carried their place record the wrong one — the name the map had never
       * corrected. When the draft names a scene, the scene is the authority on what that
       * place is called; asked for after the map is up, so a slow answer delays nothing. */
      if (draftScene) {
        /* Kept as a function so it can be run again once the host's token arrives: this first
           attempt is anonymous - the map is told the token only after it reports ready - and
           the API refuses anonymous callers, so on its own it always 401s and the stale label
           survives. Harmless to call twice; it acts only on a difference. */
        const manifest = d.manifest;
        window.__skFixDraftLabel = function fixDraftLabel() {
          if (!draftScene) return;
          fetch('/api/map/scenes').then((r) => (r.ok ? r.json() : null)).then((list) => {
            const s = Array.isArray(list) && list.find((x) => x.scene_id === draftScene);
            if (s && s.city && s.city !== city.label) {
              adoptScenePlace(Object.assign({}, manifest, { city: s.city }));
              saveDraft();          // so the wrong name is corrected on disk, not just on screen
            }
          }).catch(() => { /* offline: the label stays as the draft recorded it */ });
        };
        window.__skFixDraftLabel();
      }
      return draftScene || null;
    } catch (err) {
      localStorage.removeItem(DRAFT_KEY);   // unreadable draft: drop it rather than fail to start
      return undefined;
    }
  }

  /* Report the design state the host needs to decide what it can offer (can it build?
   * is there a gNB and a UE for a live channel?) and to render its own editable node
   * list — sent on every state change. */
  function reportState() {
    const st = rf.getState();
    const counts = st.nodes.reduce((a, n) => ((a[n.type] = (a[n.type] || 0) + 1), a), {});
    const size = st.bbox ? SM.geo.bboxSizeM(st.bbox).map((v) => SM.geo.round(v, 1)) : null;
    toHost({
      type: 'sk-state',
      hasArea: !!st.bbox,
      areaSizeM: size,
      nodes: { gnb: counts.gnb || 0, tower: counts.tower || 0, ue: counts.ue || 0, target: counts.target || 0 },
      nodeList: st.nodes.map((n) => ({
        id: n.id, name: n.name, type: n.type, lonlat: n.lonlat,
        heightAGL: n.heightAGL, on: n.on, hasRoute: !!n.routeId,
        rf: n.rf ? {
          freq_hz: n.rf.freq_hz, tx_power_dbm: n.rf.tx_power_dbm,
          azimuth_deg: n.rf.azimuth_deg, downtilt_deg: n.rf.downtilt_deg,
          cols: n.rf.array ? n.rf.array.cols : null, rows: n.rf.array ? n.rf.array.rows : null
        } : null,
        target: n.target ? Object.assign({}, n.target) : null
      })),
      models: st.models.map((m) => ({ id: m.id, model: m.model, scale: m.scale,
                                      rotation_deg: m.rotation_deg, material: m.material })),
      pendingModel: st.pendingModel,
      hasRoute: (st.routes || []).length > 0,
      routes: (st.routes || []).map((r) => ({ id: r.id, corners: (r.points || []).length })),
      edits: st.edits.length,
      addedBuildings: st.customBuildings.length,
      mode: st.mode,
      rf: { freq_hz: st.rf.freq_hz, cols: st.rf.array.cols, tx_power_dbm: st.rf.tx_power_dbm },
      city: api.city.label,
      view: api.getView(),
      buildingOpacity: api.getBuildingOpacity(),
      site: st.site || null,
      trees: { count: api.treeCount(), visible: api.getTreesVisible() }
    });
  }

  /* Diagnostics for automated tests: how much geometry is actually on screen, and where.
   * Exposed deliberately — "did it fly there" is not the same as "is there anything to
   * build on", and only the second one matters for this tool. */
  SM._diagCount = () => api.renderedBuildingCount();
  SM._diagZoom = () => api.getZoom();

  // ---- go ----
  map.on('load', () => {
    api.addBuildings();
    rf.init();
    if (city.site) rf.setSite(city.site);     // ?city=<preset with a site model>
    refreshSites();
    // Re-apply heights saved in earlier sessions, so opening this place again shows the
    // corrected buildings rather than the raw Overture ones.
    api.loadSavedHeights();
    refreshModels();   // so meshes uploaded earlier are ready to place straight away
    clockEl.textContent = api.setTime(parseFloat(timeEl.value));
    // Tell the host we are ready to answer messages. Until this arrives, a package
    // request would be answered from an unloaded map (no tiles -> no buildings).
    /* Before the host is told we are ready: it opens the last scene on that signal, and a
     * scene loaded over a draft would discard edits made since it was built. Telling it what
     * was restored lets it leave the map alone. */
    const restored = restoreDraft();
    toHost({ type: 'sk-ready', city: api.city.label,
             restored: restored !== undefined, restoredScene: restored || null });
    // 'idle' fires once tiles for the current view have finished rendering, which is
    // exactly when querySourceFeatures can actually see the buildings.
    map.once('idle', () => toHost({ type: 'sk-tiles-ready' }));
    reportState();
  });

  if (embedded) {
    window.addEventListener('message', (e) => {
      if (e.origin !== window.location.origin) return;
      const d = e.data || {};
      if (d.type === 'sk-request-package') {
        // hand the host the current Scene Package (manifest + area buildings)
        const fc = rf.areaBuildings() || { type: 'FeatureCollection', features: [] };
        toHost({
          type: 'sk-package',
          requestId: d.requestId || null,
          package: { manifest: rf.manifest(), buildings: fc }
        });
      } else if (d.type === 'sk-load-coverage' && d.overlay) {
        // paint it, and remember it (and its scene) for Show coverage and the Navigation switch
        applyCoverage(d.sceneId ? Object.assign({}, d.overlay, { sceneId: d.sceneId }) : d.overlay);
      } else if (d.type === 'sk-load-rays' && d.paths) {
        /* A solve, drawn. The origin travels with it: the paths were traced against one
           frame and the selection box may have moved since. */
        const n = rf.setRays(d.paths, d.origin_lonlat || null);
        /* Frame the link itself.
         *
         * Fitting the scene box cannot work here: the transmitter sits at its far edge, so it
         * lands under the panel, and zooming out far enough to clear the panel turns a 250m
         * link into a hairline. The rays' own bounding box is what the viewer came to see, so
         * that is what the camera fits - into the strip the panel leaves free. */
        try {
          const paths = d.paths || [];
          const org = d.origin_lonlat;
          if (paths.length && org) {
            const now = Date.now();
            let lo = 180, la = 90, hi = -180, ha = -90;
            for (const p of paths) {
              for (const q of (p.points || [])) {
                const ll = SM.geo.fromENU(+q[0], +q[1], org[0], org[1]);
                if (ll[0] < lo) lo = ll[0];
                if (ll[0] > hi) hi = ll[0];
                if (ll[1] < la) la = ll[1];
                if (ll[1] > ha) ha = ll[1];
              }
            }
            const key = [lo, la, hi, ha].map((v) => v.toFixed(4)).join(',');
            /* Once per run, not every six seconds.
             *
             * Re-fitting as the receiver walks kept dragging the camera back from wherever it
             * had been put - the same fault as re-framing on the panel fold, only slower and
             * harder to attribute. The first solve places the link where it can be seen; after
             * that the view is the user's. Reset view re-frames if they want it back. */
            const firstFit = !SM._lastLinkFit;
            if (firstFit && key !== SM._lastLinkBox) {
              SM._lastLinkFit = now;
              SM._lastLinkBox = key;
              /* The scene's own area, not the ends of one ray.
               *
               * Fitting the ray geometry was how the rays stopped being drawn under the panel,
               * and on a scene whose cells sit close together it zooms in so far that the area
               * you drew runs off all four edges. frameScene fits that area and already leaves
               * room for the panel, which is what the ray fit was really for. */
              if (framed) frameScene(framed.bbox, framed.km, framed.pitch);
            }
          }
        } catch (e) { /* framing is a convenience; never let it break the draw */ }
        lastRayCount = n;
        rf.showRays(true);
        if (SM._markRays) SM._markRays(true);
        const box = document.getElementById('rayShow');
        if (box) box.checked = true;
        const ri = document.getElementById('rayInfo');
        if (ri) {
          const los = (d.paths || []).filter((q) => q.los).length;
          ri.textContent = n
            ? n + ' path' + (n === 1 ? '' : 's') + ' drawn, ' +
              (los ? los + ' line-of-sight' : 'none line-of-sight') +
              ' - the track is on the ground; bounce heights are in the data, not the line.'
            : 'The solve reported no paths to draw.';
        }
        toHost({ type: 'sk-rays', count: n });
      } else if (d.type === 'sk-show-rays') {
        /* Hiding threw nothing away - the features stayed in the source - so showing is only
           the visibility flag going back the other way. */
        rf.showRays(true);
        if (SM._markRays) SM._markRays(true);
        const box3 = document.getElementById('rayShow');
        if (box3) box3.checked = true;
      } else if (d.type === 'sk-ray-tx') {
        rf.setRayTx(d.tx || '');
      } else if (d.type === 'sk-ray-band') {
        rf.setRayBand(d.band || 'all');
      } else if (d.type === 'sk-serving') {
        /* Which cell the UE is on. pci null clears it, which is what a detached UE should
         * look like - no link rather than a stale one. */
        rf.setServingLink({ pci: d.pci == null ? null : d.pci });
      } else if (d.type === 'sk-handover') {
        /* Draw a handover: an arc from one cell to another with a handset moving along it.
         * from/to are optional - without them the scene's first two transmitters are used,
         * which is the two-cell case this exists for. */
        const ok = rf.setHandover({
          from: d.from || null,
          to: d.to || null,
          bow: d.bow,
          period_ms: d.period_ms,
          loop: d.loop
        });
        toHost({ type: 'sk-handover-shown', ok: !!ok });
      } else if (d.type === 'sk-hide-handover') {
        rf.clearHandover();
      } else if (d.type === 'sk-load-sense-marks') {
        rf.setSenseMarks(d.detections || [], d.tracks || [], d.truths || [], d.trails || []);
      } else if (d.type === 'sk-show-az-picker') {
        rf.setAzPicker(d.gnbs || []);
      } else if (d.type === 'sk-hide-az-picker') {
        rf.setAzPicker([]);
      } else if (d.type === 'sk-hide-sense-marks') {
        rf.setSenseMarks([], []);
      } else if (d.type === 'sk-hide-rays') {
        rf.showRays(false);
        if (SM._markRays) SM._markRays(false);
        const box2 = document.getElementById('rayShow');
        if (box2) box2.checked = false;
      } else if (d.type === 'sk-hide-coverage') {
        /* forget: another scene opened, its predecessor's coverage goes for good - unless what is held is
           already the opened scene's own (except), which its page may have sent before this arrived. */
        if (d.forget && d.except && lastCoverage && lastCoverage.sceneId === d.except) { /* keep it */ }
        else {
          applyCoverage(null);
          if (d.forget) { lastCoverage = null; paintCovBtn(); }
        }
      } else if (d.type === 'sk-load-manifest' && d.manifest) {
        // Reopen a previously built scene: restore its area, nodes and edits, and fly there.
        try {
          draftScene = d.sceneId || null;
          rf.importManifest(d.manifest);
          const b = d.manifest.bbox;
          if (b) {
            /* Framing the area exactly puts its edge at the edge of the screen, which tells
             * you nothing about what the scene sits in — whether the street continues, what
             * is across the park. A margin in metres, not screen pixels, so the amount of
             * surroundings is the same whatever the window size. The area's own outline stays
             * drawn, so scene and surroundings remain distinguishable. */
            /* Drop any previous scene's fence first. It is a hard constraint on the camera,
             * so leaving it up would clamp the flight to the new scene — a second scene in
             * another city would never be reached. */
            applyFocus(null);
            adoptScenePlace(d.manifest);
            const km = Math.max(0, Math.min(20, +d.padKm || 0));
            frameScene(b, km, d.pitch);
            if (d.lock) applyFocus(b, km);
          }
          toHost({ type: 'sk-manifest-loaded' });
        } catch (err) {
          toHost({ type: 'sk-error', error: 'could not load that scene manifest' });
        }
      } else if (d.type === 'sk-clear') {
        draftScene = null;
        try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* private mode */ }
        rf.clearAll();
      } else if (d.type === 'sk-models') {
        // The host owns model storage; remember what is available so the building
        // editor can offer a picker instead of asking the user to type a path.
        SM.availableModels = Array.isArray(d.models) ? d.models : [];
        rf.setPendingModel(SM.availableModels[0] || null);
      } else if (d.type === 'sk-auth') {
        /* The host's bearer token. This document cannot read the parent's localStorage, so
         * without this every /api call from inside the map is anonymous - which worked only
         * while the API accepted anonymous callers. fetch is wrapped once, so the call sites
         * scattered through this module do not each have to remember. */
        SK_TOKEN = typeof d.token === 'string' ? d.token : '';
        /* The draft's place name is corrected from /api/map/scenes, and that call is made
           while restoring - before this token exists - so it 401s and leaves the old name on
           screen. Now that the token is here, ask again. */
        if (typeof window.__skFixDraftLabel === 'function') {
          setTimeout(() => window.__skFixDraftLabel(), 0);
        }
        /* The wrapper is installed at module load, above - by the time this message can
           arrive, calls have already been made and must not have been missed. Setting the
           token is all that is left to do here. */
        /* ...except for a site model: its tiles and trees are /api files, and a site restored
           from a draft or a ?city= link asked for them before there was a token. Ask again. */
        /* ...and the meshes uploaded earlier and the buildings edited permanently, both asked for
           at load - before this token - and refused then. */
        refreshModels();
        api.loadSavedHeights();
        refreshSites().then(() => {
          const s = rf.getSite();
          if (s) rf.setSite(s, { force: true });
          else if (city && city.site) rf.setSite(city.site, { force: true });
        });
      } else if (d.type === 'sk-inset') {
        /* Something floats over the map — the dashboard's design column — so the map's own
         * controls move in by that much rather than sitting underneath it. */
        const px = Math.max(0, Math.min(600, +d.right || 0));
        document.documentElement.style.setProperty('--inset-right', px + 'px');
        /* The camera needs it too, not just the control stack.
         *
         * This arrives whenever the panel folds or unfolds, which is exactly when the room
         * available for the scene changes. Re-framing here is what keeps the whole selected
         * area visible in whatever space is left: the full map when the panel is away, the
         * strip beside it when the panel is out.
         *
         * Only when the number actually changes. The host re-posts this on other renders too,
         * and re-framing on a message that changed nothing would interrupt a pan for no
         * reason. */
        const changed = SM._insetRight !== px;
        SM._insetRight = px;
        if (changed && framed) frameScene(framed.bbox, framed.km, framed.pitch);
      } else if (d.type === 'sk-set-view') {
        applyView(d.view);
      } else if (d.type === 'sk-set-building-opacity') {
        applyBuildingOpacity(d.value);
      } else if (d.type === 'sk-set-mode') {
        rf.setMode(d.mode || null);
      } else if (d.type === 'sk-add-node') {
        rf.addNodeAt(d.nodeType, d.lonlat || null, d);
      } else if (d.type === 'sk-remove-node') {
        rf.removeNode(d.id);
      } else if (d.type === 'sk-set-node-height') {
        rf.setNodeHeight(d.id, d.value);
      } else if (d.type === 'sk-set-node-rf') {
        rf.setNodeRF(d.id, d.key, d.value);
      } else if (d.type === 'sk-target-route' && d.id) {
        rf.startTargetRoute(d.id);
      } else if (d.type === 'sk-set-node-target') {
        rf.setNodeTarget(d.id, d.key, d.value);
      } else if (d.type === 'sk-target-defaults') {
        rf.setTargetDefaults(d);
      } else if (d.type === 'sk-load-targets') {
        rf.importTargets(d.targets || []);
      } else if (d.type === 'sk-set-rf') {
        // The panel has no inputs of its own to keep in step any more.
        rf.setRF(d.key, d.value);
      } else if (d.type === 'sk-set-pending-model') {
        rf.setPendingModel(d.model);
      } else if (d.type === 'sk-place-search' && d.q) {
        /* The host's search found no built scene: run the world search here, in the box a user
           would have typed it into, so the results and the pick work exactly as by hand. */
        if (typeof window.SK_openPanel === 'function') window.SK_openPanel('design');
        cityInput.focus();
        cityInput.value = String(d.q).slice(0, 200);
        cityInput.dispatchEvent(new Event('input'));
      } else if (d.type === 'sk-fold-controls') {
        /* Put the panels away - the Simulation screen sends this before recording a frame, so
           the map is photographed without chrome over it. The rail owns the open/closed state
           now, so this asks the rail rather than toggling a class on a handle of its own. */
        if (typeof window.SK_closePanels === 'function') window.SK_closePanels();
      } else if (d.type === 'sk-capture') {
        /* A frame of the map, for the run's record.
         *
         * Grabbed inside a render pass. MapLibre does not preserve its drawing buffer — the
         * cheaper default — so reading the canvas at any other moment returns a blank image,
         * which is what a recording of a black rectangle is made of. Asking for a repaint and
         * reading synchronously in that frame is the one moment the pixels exist. */
        /* Square, and independent of the window: getCanvas() returns the map at whatever size
         * the pane happens to be, so the same scene photographed in a wide pane and a narrow one
         * yields images that object-fit crops differently. Centre-cropped to a square first, so
         * fitting into the square does not stretch it. */
        const shoot = () => {
          map.once('render', () => {
            let url = null;
            try {
              const cv = map.getCanvas();
              const SIDE = 900;
              const off = document.createElement('canvas');
              off.width = SIDE; off.height = SIDE;
              const ctx = off.getContext('2d');
              const side = Math.min(cv.width, cv.height);
              ctx.drawImage(cv, (cv.width - side) / 2, (cv.height - side) / 2, side, side,
                            0, 0, SIDE, SIDE);
              url = off.toDataURL('image/jpeg', d.quality || 0.72);
            } catch (err) {
              // An offscreen draw can fail on a tainted canvas; the live one is still a picture.
              try { url = map.getCanvas().toDataURL('image/jpeg', d.quality || 0.72); }
              catch (err2) { url = null; }
            }
            toHost({ type: 'sk-frame', requestId: d.requestId || null, image: url });
          });
          map.triggerRepaint();
        };

        /* `frame` asks for a fixed camera instead of the live one. A scene card is a photograph
         * meant to sit beside eight others, and photographing whatever camera the user happened
         * to have gives a row that cannot be compared. Levelled and fitted to the scene's own
         * area, every card is the same overhead view of its own extent. */
        if (d.frame) {
          const was = { center: map.getCenter(), zoom: map.getZoom(),
                        pitch: map.getPitch(), bearing: map.getBearing() };
          let bb = null;
          try { bb = rf.effectiveBbox && rf.effectiveBbox(); } catch (e) { bb = null; }
          map.jumpTo({ pitch: 0, bearing: 0 });
          if (bb && isFinite(bb.minLon) && isFinite(bb.minLat)) {
            try {
              map.fitBounds([[bb.minLon, bb.minLat], [bb.maxLon, bb.maxLat]],
                            { padding: 36, animate: false, duration: 0 });
            } catch (e) { /* keep whatever the jumpTo left */ }
          }
          /* Shoot once the move has settled, then put the camera back on the frame after -
           * restoring inside the same frame would race the read. */
          map.once('idle', () => {
            shoot();
            map.once('render', () => { try { map.jumpTo(was); } catch (e) { /* kept */ } });
          });
          map.triggerRepaint();
        } else {
          shoot();
        }
      } else if (d.type === 'sk-live-ue') {
        /* Guarded: this is the one message that can arrive before the style is
           ready, and an uncaught throw here aborts the whole listener - which is
           how a receiver update used to stop the rays being drawn at all. */
        try {
          // null clears it — the run stopped, and a marker left behind would claim otherwise.
          rf.setLiveUE(d.enu || null, { trail: d.trail, gain_db: d.gain_db,
                                        applied_db: d.applied_db, paths: d.paths });
        } catch (e) { /* style not ready; the next update redraws it */ }
      } else if (d.type === 'sk-remove-model') {
        rf.removeModel(d.id);
      }
    });
  }
})();
