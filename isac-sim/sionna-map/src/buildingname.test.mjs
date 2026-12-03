// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/* Self-check for SM.buildingName.  Run:  node src/buildingname.test.mjs
 *
 * The fixtures below are real property bags decoded out of the Overture buildings
 * tileset (z14 over Midtown Manhattan), not invented ones — the parser exists because
 * the tiles carry a name two different ways and `names` is a JSON *string*, not an object.
 */
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// presets.js is a classic script that hangs itself off `window`.
globalThis.window = globalThis;
const here = dirname(fileURLToPath(import.meta.url));
new Function(readFileSync(join(here, 'presets.js'), 'utf8'))();

const name = globalThis.SM.buildingName;

// --- real tile features -----------------------------------------------------
assert.equal(name({ '@name': 'Vessel', names: '{"primary":"Vessel"}' }), 'Vessel');
assert.equal(
  name({ '@name': 'Broadway Theatre', names: '{"common":{"ar":"برودواي"},"primary":"Broadway Theatre"}' }),
  'Broadway Theatre',
);
// A name carried only in `names`, with alternates alongside the primary.
assert.equal(
  name({ names: '{"rules":[{"variant":"alternate","value":"Laura Pels Theatre"}],"primary":"Harold and Miriam Steinberg Center for Theatre"}' }),
  'Harold and Miriam Steinberg Center for Theatre',
);
// The common case: an unnamed footprint that still has a height.
assert.equal(name({ height: 366.3, min_height: 0, subtype: 'commercial' }), null);

// --- English is preferred over the local primary name -----------------------
// Real Tokyo features: the English name is in names.common.en while primary is Japanese.
assert.equal(
  name({ '@name': '三菱ビル', names: '{"common":{"ko":"미츠비시 빌딩","en":"Mitsubishi Building","es":"Edificio Mitsubishi"},"primary":"三菱ビル"}' }),
  'Mitsubishi Building',
);
assert.equal(
  name({ '@name': '大手町ビルヂング', names: '{"common":{"en":"Otemachi Building","es":"Edificio Otemachi","ja":"大手町ビルヂング"},"primary":"大手町ビルヂング"}' }),
  'Otemachi Building',
);
// No English anywhere — the building HAS a name, so show it rather than "Building".
assert.equal(
  name({ '@name': '警察総合庁舎', names: '{"common":{"ja":"警察総合庁舎"},"primary":"警察総合庁舎"}' }),
  '警察総合庁舎',
);
// Delhi: primary is already English, the translation is the Hindi one — keep primary.
assert.equal(
  name({ '@name': 'Vigyan Bhavan', names: '{"common":{"hi":"विज्ञान भवन"},"primary":"Vigyan Bhavan"}' }),
  'Vigyan Bhavan',
);
// Regional English tags count as English.
assert.equal(name({ names: '{"common":{"en-GB":"Centre Tower"},"primary":"Zentrum"}' }), 'Centre Tower');
// An English *rule* is used when common has no English; official beats alternate.
assert.equal(
  name({ names: '{"rules":[{"variant":"alternate","language":"en","value":"Old Mill"},{"variant":"official","language":"en","value":"Royal Mill"}],"primary":"Königsmühle"}' }),
  'Royal Mill',
);
assert.equal(
  name({ names: '{"rules":[{"variant":"alternate","language":"en","value":"Only Alt"}],"primary":"Königsmühle"}' }),
  'Only Alt',
);
// A rule with no language is NOT assumed to be English.
assert.equal(
  name({ names: '{"rules":[{"variant":"alternate","value":"Taj Hotels"}],"primary":"The Taj Mahal Hotel"}' }),
  'The Taj Mahal Hotel',
);
// A blank English entry must not win over a real primary.
assert.equal(name({ names: '{"common":{"en":"   "},"primary":"Löwenbräukeller"}' }), 'Löwenbräukeller');
// '@name' is the last resort, used only when `names` is absent or unparseable.
assert.equal(name({ '@name': 'Fallback Hall', names: 'garbage' }), 'Fallback Hall');

// --- degenerate input must fall back to null, never throw --------------------
assert.equal(name(null), null);
assert.equal(name(undefined), null);
assert.equal(name({}), null);
assert.equal(name({ '@name': '   ' }), null);          // blank is not a name
assert.equal(name({ '@name': '  Padded  ' }), 'Padded');
assert.equal(name({ names: 'not json at all' }), null); // never reaches JSON.parse
assert.equal(name({ names: '{"primary":' }), null);     // truncated JSON
assert.equal(name({ names: '{"common":{"ar":"x"}}' }), null); // no primary
assert.equal(name({ names: '{"primary":42}' }), null);  // primary must be a string
// Defensive: a caller handing us an already-parsed object still works.
assert.equal(name({ names: { primary: 'Object form' } }), 'Object form');

// --- buildingHeight ---------------------------------------------------------
// Field availability measured off the live tileset: NYC midtown 97% carry a real
// height, Munich 9% (44% floors-only), New Delhi 0.4% — so the derived paths below
// are the common case in most of the world, not a rarity.
const H = globalThis.SM.buildingHeight;

assert.deepEqual(H({ height: 366.3 }, 9), { m: 366.3, source: 'measured' });
assert.deepEqual(H({ height: 121, num_floors: 40 }, 9), { m: 121, source: 'measured' });
assert.deepEqual(H({ num_floors: 9 }, 9), { m: 27, source: 'floors', floors: 9 });
// The India Gate case: Overture has neither field, so the city fallback is what the
// map extrudes and what the ray tracer must receive.
assert.deepEqual(H({}, 9), { m: 9, source: 'estimated' });
assert.deepEqual(H({ id: 'x', subtype: 'residential' }, 6), { m: 6, source: 'estimated' });
// No fallback supplied -> the generic default, never NaN/undefined.
assert.deepEqual(H({}, undefined), { m: 9, source: 'estimated' });
assert.deepEqual(H(null, null), { m: 9, source: 'estimated' });
// Degenerate heights must not be trusted as measurements.
assert.equal(H({ height: 0 }, 9).source, 'estimated');
assert.equal(H({ height: -5 }, 9).source, 'estimated');
assert.equal(H({ height: 'tall' }, 9).source, 'estimated');
assert.equal(H({ num_floors: 0 }, 9).source, 'estimated');
// Strings arrive from some tile encoders; treat them numerically.
assert.deepEqual(H({ height: '42.5' }, 9), { m: 42.5, source: 'measured' });
assert.deepEqual(H({ num_floors: '4' }, 9), { m: 12, source: 'floors', floors: 4 });
// A popup must never be able to print "?" or "NaN" again.
for (const p of [{}, null, { height: null }, { height: 'x' }, { num_floors: 'y' }]) {
  assert.ok(isFinite(H(p, 9).m) && H(p, 9).m > 0, `non-finite height for ${JSON.stringify(p)}`);
}

console.log('buildingName + buildingHeight: all assertions passed');
