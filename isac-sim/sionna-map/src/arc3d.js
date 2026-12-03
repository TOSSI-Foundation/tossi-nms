// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

/* A link drawn as an arc that leaves the ground.
 *
 * A MapLibre line layer is flat by construction: it takes lon/lat and draws on the terrain, so
 * "curved" can only mean bowed sideways across the map. Tilt the camera and the bow lies down
 * with the ground, which reads as a road rather than a radio link.
 *
 * This is a custom 3D layer instead, same approach as meshlayer.js: build the arc in metres,
 * lift it on a parabola, and hand MapLibre triangles it draws with the rest of the scene - so
 * it stands up when the map is tilted and is occluded by buildings the way the meshes are.
 *
 * The thing this has to get right, learned by getting it wrong:
 *
 *  - The ribbon is widened in clip space, in the vertex shader, not in world space. Widening
 *    it along the ground plane meant that from anything close to a top-down view the quads
 *    were edge-on, and the arc came out as a row of broken chevrons a pixel or two thick.
 *
 * Triangles rather than gl.LINES because line width is capped at 1px on most drivers.
 */
(function (SM) {
  'use strict';

  /* Each vertex carries its own point, the next point along, and which edge of the ribbon it
   * is, so the shader can project both and take the perpendicular on screen. */
  const VERT = [
    'attribute vec3 a_pos;',
    'attribute vec3 a_next;',
    'attribute float a_side;',
    'attribute float a_t;',
    'uniform mat4 u_matrix;',
    'uniform vec2 u_viewport;',
    'uniform float u_width_px;',
    'varying float v_side;',
    'void main() {',
    '  v_side = a_side;',
    '  vec4 cur = u_matrix * vec4(a_pos, 1.0);',
    '  vec4 nxt = u_matrix * vec4(a_next, 1.0);',
    '  vec2 curPx = (cur.xy / max(cur.w, 1e-6)) * u_viewport;',
    '  vec2 nxtPx = (nxt.xy / max(nxt.w, 1e-6)) * u_viewport;',
    '  vec2 dir = nxtPx - curPx;',
    '  float len = length(dir);',
    '  dir = len > 1e-6 ? dir / len : vec2(1.0, 0.0);',
    '  vec2 normal = vec2(-dir.y, dir.x);',
    '  vec2 offset = normal * (u_width_px * a_side) / u_viewport;',
    '  gl_Position = vec4(cur.xy + offset * cur.w, cur.zw);',
    '}'
  ].join('\n');

  /* A solid stroke along the arc. The across-ribbon coordinate still drives the alpha, so the
   * edge is smoothed rather than aliased - solid here means unbroken, not hard-edged. */
  const FRAG = [
    'precision mediump float;',
    'uniform vec3 u_color;',
    'uniform float u_opacity;',
    'varying float v_side;',
    'void main() {',
    '  float d = abs(v_side);',
    '  if (d > 1.0) discard;',
    '  gl_FragColor = vec4(u_color, u_opacity * smoothstep(1.0, 0.6, d));',
    '}'
  ].join('\n');

  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    return sh;
  }

  /** A 3D arc layer between two lon/lat points. */
  SM.makeArc3D = function makeArc3D(id) {
    let gl = null, program = null, count = 0;
    let theMap = null;                // for SM.liftView
    let posBuf = null, nextBuf = null, sideBuf = null, tBuf = null;
    let aPos = 0, aNext = 0, aSide = 0, aT = 0;
    let uMat = null, uColor = null, uOpacity = null, uViewport = null, uWidth = null;
    let color = [0.710, 0.514, 0.573];      // #b58392
    let opacity = 0.95;
    let widthPx = 5.5;
    let pending = null;
    let ends = null;

    /* Build the arc in Mercator units.
     *
     * Everything is in the projected space MapLibre draws in, so no model matrix is needed -
     * the map's own matrix places it. The vertical unit is scaled by
     * meterInMercatorCoordinateUnits() at the start point, which is what makes "40 metres up"
     * mean the same as 40 metres along the ground.
     */
    function build(a, b, opts) {
      const o = opts || {};
      const steps = o.steps || 128;

      // both ends on the ground under them (the map's terrain is always on)
      const A = maplibregl.MercatorCoordinate.fromLngLat(a, (SM.groundAt && SM.groundAt(a)) || 0);
      const B = maplibregl.MercatorCoordinate.fromLngLat(b, (SM.groundAt && SM.groundAt(b)) || 0);
      const mpu = A.meterInMercatorCoordinateUnits();

      /* 45% of the span, floored at 60 m. Earlier attempts used 16% with a 45 m floor, which
       * over a 250 m link is 45 m of lift - on a tilted city view that is indistinguishable
       * from a straight line, which is exactly how it looked. */
      const spanM = Math.hypot(B.x - A.x, B.y - A.y) / mpu;
      const peak = (o.height_m == null ? Math.max(60, spanM * 0.45) : o.height_m) * mpu;

      const pts = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        pts.push([
          A.x + (B.x - A.x) * t,
          A.y + (B.y - A.y) * t,
          // A parabola: zero at both ends, peak in the middle.
          A.z + (B.z - A.z) * t + peak * 4 * t * (1 - t)
        ]);
      }

      const pos = [], nxt = [], side = [], tt = [];
      const push = (p, q, sd, t) => {
        pos.push(p[0], p[1], p[2]);
        nxt.push(q[0], q[1], q[2]);
        side.push(sd);
        tt.push(t);
      };
      for (let i = 0; i < pts.length - 1; i++) {
        const p = pts[i], q = pts[i + 1];
        const t0 = i / (pts.length - 1), t1 = (i + 1) / (pts.length - 1);
        push(p, q, -1, t0); push(q, p, +1, t1); push(p, q, +1, t0);
        push(p, q, -1, t0); push(q, p, -1, t1); push(q, p, +1, t1);
      }
      return {
        pos: new Float32Array(pos), next: new Float32Array(nxt),
        side: new Float32Array(side), t: new Float32Array(tt),
        ends: [pts[0], pts[pts.length - 1]]
      };
    }

    const layer = {
      id: id,
      type: 'custom',
      renderingMode: '3d',

      onAdd(map, ctx) {
        theMap = map;
        gl = ctx;
        program = gl.createProgram();
        gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT));
        gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAG));
        gl.linkProgram(program);
        aPos = gl.getAttribLocation(program, 'a_pos');
        aNext = gl.getAttribLocation(program, 'a_next');
        aSide = gl.getAttribLocation(program, 'a_side');
        aT = gl.getAttribLocation(program, 'a_t');
        uMat = gl.getUniformLocation(program, 'u_matrix');
        uColor = gl.getUniformLocation(program, 'u_color');
        uOpacity = gl.getUniformLocation(program, 'u_opacity');
        uViewport = gl.getUniformLocation(program, 'u_viewport');
        uWidth = gl.getUniformLocation(program, 'u_width_px');
        posBuf = gl.createBuffer(); nextBuf = gl.createBuffer();
        sideBuf = gl.createBuffer(); tBuf = gl.createBuffer();
        if (pending) { layer.setArc(pending.a, pending.b, pending.o); pending = null; }
      },

      onRemove() {
        if (!gl) return;
        [posBuf, nextBuf, sideBuf, tBuf].forEach((b) => gl.deleteBuffer(b));
        gl.deleteProgram(program);
        gl = null; program = null; count = 0;
      },

      /** Span the arc between two [lon, lat] points. Null clears it. */
      setArc(a, b, opts) {
        if (!a || !b) { count = 0; pending = null; ends = null; return; }
        if (!gl) { pending = { a: a, b: b, o: opts }; return; }
        if (opts && opts.width_px) widthPx = opts.width_px;
        const m = build(a, b, opts);
        const put = (buf, arr) => {
          gl.bindBuffer(gl.ARRAY_BUFFER, buf);
          gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW);
        };
        put(posBuf, m.pos); put(nextBuf, m.next); put(sideBuf, m.side); put(tBuf, m.t);
        ends = m.ends;
        count = m.pos.length / 3;
      },

      clear() { count = 0; pending = null; ends = null; },

      setColor(rgb, alpha) {
        if (rgb) color = rgb;
        if (alpha != null) opacity = alpha;
      },

      render(ctx, args) {
        if (!count || !program) return;
        // MapLibre passes the view matrix directly in 4.x and inside an object in 5.x.
        const view = (args && args.defaultProjectionData && args.defaultProjectionData.mainMatrix)
          || (args && args.length === 16 ? args : null);
        if (!view) return;

        gl.useProgram(program);
        gl.uniformMatrix4fv(uMat, false, new Float32Array(SM.liftView(theMap, view)));   // ends at sea-level altitude
        gl.uniform3fv(uColor, color);
        gl.uniform1f(uOpacity, opacity);
        gl.uniform2f(uViewport, gl.drawingBufferWidth * 0.5, gl.drawingBufferHeight * 0.5);
        gl.uniform1f(uWidth, widthPx);

        const bind = (buf, loc, size) => {
          gl.bindBuffer(gl.ARRAY_BUFFER, buf);
          gl.enableVertexAttribArray(loc);
          gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
        };
        bind(posBuf, aPos, 3); bind(nextBuf, aNext, 3);
        bind(sideBuf, aSide, 1); bind(tBuf, aT, 1);

        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        /* Depth-tested but not depth-written: buildings in front occlude the arc, and it does
         * not punch a hole in whatever is drawn after it. */
        gl.enable(gl.DEPTH_TEST);
        gl.depthMask(false);
        gl.drawArrays(gl.TRIANGLES, 0, count);
        gl.depthMask(true);
      }
    };

    return layer;
  };
}(window.SM = window.SM || {}));
