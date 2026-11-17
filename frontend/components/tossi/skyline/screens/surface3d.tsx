/**
 * A map drawn as a 3D surface: a grid of values (rows along y, columns along x) as heights, coloured by the same
 * ramp as the 2D map, with axes, tick labels and markers (the truth as a red pin, detections as dark beads).
 * Drag to turn it and wheel to zoom when `interactive`; otherwise a still preview. Renders only when something
 * changes, and frees its WebGL context on unmount. Also the full-screen viewer around it (portalled to the body,
 * the page blurred behind).
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import * as THREE from 'three'
import { T, GLASS } from './panelKit'

export type Marker3D = { x: number; y: number; z: number; color: string; kind: 'pin' | 'bead'; label?: string }

export type View3D = '3d' | 'top' | 'range' | 'speed'

type Props = {
  z: ArrayLike<number>; nx: number; ny: number; xs: number[]; ys: number[]; zMax: number
  xLabel: string; yLabel: string; zLabel: string; ramp: (t: number) => [number, number, number]
  markers?: Marker3D[]; height: number; interactive?: boolean
  /** The hover readout for a cell: its x, y and value. */
  hoverText?: (x: number, y: number, v: number) => string
  /** A level drawn as a see-through plane (the detection threshold). */
  plane?: { z: number; label: string } | null
  /** Where the camera starts: a 3D angle, from above, or side-on along x or along y. */
  view?: View3D
  /** Height stretch, 1 = as is. */
  exaggerate?: number
  /** A square floor (both axes the same kind, as u and v). */
  square?: boolean
  /** Added to the height values for their tick labels (data shifted to start at 0). */
  zOffset?: number
  /** 1 where a cell has data; cells without are left out of the surface. */
  mask?: ArrayLike<number> | null
  /** A line on the surface (x, y, value), drawn as a tube: a cut through it. */
  path?: { pts: [number, number, number][]; color: string } | null
}

const SX = 10, SY0 = 7, SZ = 3.2          // world size: x across, y deep, z up
const ANGLES: Record<View3D, { theta: number; phi: number }> = {
  '3d': { theta: -0.72, phi: 1.0 }, top: { theta: 0, phi: 0.06 }, range: { theta: 0, phi: 1.48 }, speed: { theta: Math.PI / 2, phi: 1.48 },
}

function textSprite(text: string, color = '#5B6E77', px = 30, bold = false, onTop = false) {
  const c = document.createElement('canvas')
  const g = c.getContext('2d')!
  const font = `${bold ? 800 : 650} ${px}px system-ui, sans-serif`
  g.font = font
  c.width = Math.ceil(g.measureText(text).width) + 16; c.height = px + 16
  g.font = font
  g.fillStyle = color; g.textBaseline = 'middle'; g.fillText(text, 8, c.height / 2)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: !onTop, transparent: true }))
  const k = 0.0105
  s.scale.set(c.width * k, c.height * k, 1)
  s.renderOrder = onTop ? 10 : 0
  return s
}

/** Round steps for an axis from 0 to top: 1, 2, 2.5 or 5 x 10^k, at most about five of them. */
function niceTicks(top: number) {
  const raw = Math.max(top, 1e-6) / 4, p = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((q) => q >= raw) ?? 10 * p
  const out: number[] = []
  for (let v = 0; v <= Math.ceil(top / step - 1e-9) * step + 1e-9; v += step) out.push(+v.toFixed(6))
  return out
}

export function Surface3D({ z, nx, ny, xs, ys, zMax, xLabel, yLabel, zLabel, ramp, markers = [], height, interactive = false, hoverText,
                            plane = null, view = '3d', exaggerate = 1, square = false, zOffset = 0, mask = null, path = null }: Props) {
  const host = useRef<HTMLDivElement | null>(null)
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null)
  const textRef = useRef(hoverText)
  textRef.current = hoverText
  useEffect(() => {
    const el = host.current
    if (!el) return
    const SY = square ? SX : SY0
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    el.appendChild(renderer.domElement)
    renderer.domElement.style.display = 'block'
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 200)
    scene.add(new THREE.AmbientLight(0xffffff, 1.5))
    const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(-6, 12, 8); scene.add(sun)
    const fill = new THREE.DirectionalLight(0xdfeaf5, 0.5); fill.position.set(8, 4, -6); scene.add(fill)
    const own: { dispose: () => void }[] = []
    const keep = <M extends { dispose: () => void }>(m: M) => { own.push(m); return m }

    // Data -> world: x in [-SX/2, SX/2], y (three's -z) in [-SY/2, SY/2], value -> height on round ticks.
    const zt = niceTicks(zMax), zTop = zt[zt.length - 1], H3 = SZ * exaggerate
    const x0 = Math.min(xs[0], xs[xs.length - 1]), x1 = Math.max(xs[0], xs[xs.length - 1])
    const y0 = Math.min(ys[0], ys[ys.length - 1]), y1 = Math.max(ys[0], ys[ys.length - 1])
    const wx = (x: number) => ((x - x0) / (x1 - x0 || 1) - 0.5) * SX
    const wy = (y: number) => -((y - y0) / (y1 - y0 || 1) - 0.5) * SY
    const wz = (v: number) => (Math.max(0, Math.min(zTop, v)) / (zTop || 1)) * H3

    // The surface.
    const pos = new Float32Array(nx * ny * 3), col = new Float32Array(nx * ny * 3)
    const base: [number, number, number] = [0.9, 0.93, 0.95]
    for (let i = 0; i < ny; i++) for (let j = 0; j < nx; j++) {
      const k = i * nx + j, v = z[k]
      pos[3 * k] = wx(xs[j]); pos[3 * k + 1] = wz(v); pos[3 * k + 2] = wy(ys[i])
      const c = v > 0 ? ramp(v / zMax).map((q) => q / 255) : base
      col[3 * k] = c[0]; col[3 * k + 1] = c[1]; col[3 * k + 2] = c[2]
    }
    const idx: number[] = []
    for (let i = 0; i < ny - 1; i++) for (let j = 0; j < nx - 1; j++) {
      const a = i * nx + j, b = a + 1, c = a + nx, d = c + 1
      if (mask && !(mask[a] && mask[b] && mask[c] && mask[d])) continue
      idx.push(a, c, b, b, c, d)
    }
    const geo = keep(new THREE.BufferGeometry())
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
    geo.setIndex(idx)
    geo.computeVertexNormals()
    const mesh = new THREE.Mesh(geo, keep(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })))
    scene.add(mesh)
    // The same map flat on the floor, faint: where things are, whatever the angle.
    const flat = keep(geo.clone())
    const fp = flat.getAttribute('position') as THREE.BufferAttribute
    for (let k = 0; k < fp.count; k++) fp.setY(k, 0.004)
    scene.add(new THREE.Mesh(flat, keep(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.35, depthWrite: false }))))

    // The box: floor and two walls on the far sides from the camera (as a printed 3D plot), each with its grid.
    const xt = [0, 1, 2, 3, 4].map((k) => x0 + (k / 4) * (x1 - x0)), yt = [0, 1, 2, 3, 4].map((k) => y0 + (k / 4) * (y1 - y0))
    const wallMat = keep(new THREE.MeshBasicMaterial({ color: 0xf2f6f8, side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthWrite: false }))
    const gridMat = keep(new THREE.LineBasicMaterial({ color: 0xc9d3d7 }))
    const panel = (w: number, h: number, place: (g: THREE.Object3D) => void, gx: number[], gy: number[]) => {
      const g = new THREE.Group()
      g.add(new THREE.Mesh(keep(new THREE.PlaneGeometry(w, h)), wallMat))
      const pts: number[] = []
      gx.forEach((u) => pts.push(u, -h / 2, 0.002, u, h / 2, 0.002))
      gy.forEach((v) => pts.push(-w / 2, v, 0.002, w / 2, v, 0.002))
      const lg = keep(new THREE.BufferGeometry()); lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
      g.add(new THREE.LineSegments(lg, gridMat))
      place(g); scene.add(g); return g
    }
    const gxs = xt.map((x) => wx(x)), gzs = zt.map((v) => wz(v) - H3 / 2), gys = yt.map((y) => -wy(y))
    panel(SX, SY, (g) => { g.rotation.x = -Math.PI / 2; g.position.y = -0.002 }, gxs, gys)
    const backA = panel(SX, H3, (g) => { g.position.set(0, H3 / 2, -SY / 2) }, gxs, gzs)
    const backB = panel(SX, H3, (g) => { g.position.set(0, H3 / 2, SY / 2) }, gxs, gzs)
    const sideA = panel(SY, H3, (g) => { g.rotation.y = Math.PI / 2; g.position.set(-SX / 2, H3 / 2, 0) }, gys, gzs)
    const sideB = panel(SY, H3, (g) => { g.rotation.y = Math.PI / 2; g.position.set(SX / 2, H3 / 2, 0) }, gys, gzs)

    // Tick labels and axis names; the height labels follow the wall the camera sees.
    const sprites: THREE.Sprite[] = []
    const add = (sp: THREE.Sprite, x: number, y: number, zz: number) => { sp.position.set(x, y, zz); scene.add(sp); sprites.push(sp); return sp }
    const fmt = (v: number) => (Math.abs(v) < 10 && v % 1 ? v.toFixed(1) : v.toFixed(0))
    const xLabels = xt.map((x) => add(textSprite(fmt(x)), wx(x), 0, SY / 2 + 0.55))
    const yLabels = yt.map((y) => add(textSprite(fmt(y)), -SX / 2 - 0.85, 0, wy(y)))
    const zLabels = zt.slice(1).map((v) => add(textSprite(fmt(v + zOffset), '#5B6E77', 30, false, true), -SX / 2 - 0.55, wz(v), -SY / 2 - 0.35))
    xLabels.push(add(textSprite(xLabel, '#14232B', 32, true), 0, 0, SY / 2 + 1.3))
    yLabels.push(add(textSprite(yLabel, '#14232B', 32, true), -SX / 2 - 2.4, 0, 0))
    const zName = add(textSprite(zLabel, '#14232B', 32, true, true), -SX / 2 - 0.4, H3 + 0.55, -SY / 2 - 0.35)
    zLabels.push(zName)

    // The threshold plane: what rises through it is what the detector can call a target.
    if (plane && plane.z > 0 && plane.z < zTop) {
      const pz = wz(plane.z)
      const pm = new THREE.Mesh(keep(new THREE.PlaneGeometry(SX, SY)),
        keep(new THREE.MeshBasicMaterial({ color: 0xeb6834, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false })))
      pm.rotation.x = -Math.PI / 2; pm.position.y = pz; pm.renderOrder = 2; scene.add(pm)
      const eg = keep(new THREE.BufferGeometry())
      eg.setAttribute('position', new THREE.Float32BufferAttribute([-SX / 2, pz, -SY / 2, SX / 2, pz, -SY / 2, SX / 2, pz, -SY / 2, SX / 2, pz, SY / 2,
        SX / 2, pz, SY / 2, -SX / 2, pz, SY / 2, -SX / 2, pz, SY / 2, -SX / 2, pz, -SY / 2], 3))
      scene.add(new THREE.LineSegments(eg, keep(new THREE.LineBasicMaterial({ color: 0xeb6834, transparent: true, opacity: 0.8 }))))
      add(textSprite(plane.label, '#C2501F', 28, true, true), SX / 2 - 1.8, pz + 0.3, SY / 2 - 0.3)
    }

    // Markers: a pin (stem, head, a ring on the floor) for the truth, a bead for a detection.
    markers.forEach((mk) => {
      const px = wx(mk.x), py = wz(mk.z), pz = wy(mk.y)
      if (px < -SX / 2 - 1e-6 || px > SX / 2 + 1e-6 || pz < -SY / 2 - 1e-6 || pz > SY / 2 + 1e-6) return
      const m = keep(new THREE.MeshBasicMaterial({ color: mk.color, depthTest: mk.kind !== 'pin' }))
      if (mk.kind === 'pin') {
        const top = Math.max(py, 0) + 0.9
        const sg = keep(new THREE.BufferGeometry()); sg.setAttribute('position', new THREE.Float32BufferAttribute([px, 0, pz, px, top, pz], 3))
        const stem = new THREE.LineSegments(sg, keep(new THREE.LineBasicMaterial({ color: mk.color, depthTest: false }))); stem.renderOrder = 5; scene.add(stem)
        const head = new THREE.Mesh(keep(new THREE.SphereGeometry(0.15, 16, 12)), m); head.position.set(px, top, pz); head.renderOrder = 6; scene.add(head)
        const ring = new THREE.Mesh(keep(new THREE.RingGeometry(0.22, 0.3, 32)), keep(new THREE.MeshBasicMaterial({ color: mk.color, side: THREE.DoubleSide })))
        ring.rotation.x = -Math.PI / 2; ring.position.set(px, 0.01, pz); scene.add(ring)
        if (mk.label) add(textSprite(mk.label, mk.color, 30, true, true), px, top + 0.38, pz)
      } else {
        const bead = new THREE.Mesh(keep(new THREE.SphereGeometry(0.1, 12, 10)), m); bead.position.set(px, py + 0.11, pz); scene.add(bead)
      }
    })

    // The path (a cut through the surface): a tube, drawn over the surface so all of it reads.
    if (path && path.pts.length > 1) {
      const curve = new THREE.CatmullRomCurve3(path.pts.map(([x, y, v]) => new THREE.Vector3(wx(x), wz(v) + 0.04, wy(y))))
      const tube = new THREE.Mesh(keep(new THREE.TubeGeometry(curve, Math.min(720, path.pts.length * 2), 0.06, 8, false)),
        keep(new THREE.MeshBasicMaterial({ color: path.color, depthTest: false, transparent: true, opacity: 0.95 })))
      tube.renderOrder = 7; scene.add(tube)
    }

    // The hover: a ray from the pointer to the surface, the cell under it, a dot on it.
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2()
    const dot = new THREE.Mesh(keep(new THREE.SphereGeometry(0.09, 12, 10)), keep(new THREE.MeshBasicMaterial({ color: 0xeda100, depthTest: false })))
    dot.visible = false; dot.renderOrder = 8; scene.add(dot)

    // The camera on a sphere around the middle; drag turns, wheel zooms. The walls follow to the far sides.
    const a0 = ANGLES[view]
    const orbit = { theta: a0.theta, phi: a0.phi, r: view === '3d' ? (square ? 21 : 19.5) : (square ? 19.5 : 15) }
    const target = new THREE.Vector3(0, view === 'top' ? 0 : H3 * 0.2, 0)
    const place = () => {
      camera.position.set(target.x + orbit.r * Math.sin(orbit.phi) * Math.sin(orbit.theta), target.y + orbit.r * Math.cos(orbit.phi),
                          target.z + orbit.r * Math.sin(orbit.phi) * Math.cos(orbit.theta))
      if (orbit.phi < 0.1) camera.up.set(-Math.sin(orbit.theta), 0, -Math.cos(orbit.theta))   // from straight above: keep "up" steady
      else camera.up.set(0, 1, 0)
      camera.lookAt(target)
      const cx = camera.position.x, cz = camera.position.z
      const walls = orbit.phi > 0.2
      backA.visible = walls && cz >= 0; backB.visible = walls && cz < 0
      sideA.visible = walls && cx >= 0; sideB.visible = walls && cx < 0
      const zx = cx >= 0 ? -SX / 2 - 0.55 : SX / 2 + 0.55, zz = cz >= 0 ? -SY / 2 - 0.35 : SY / 2 + 0.35
      zLabels.forEach((sp) => { sp.position.x = zx; sp.position.z = zz })
      zName.position.y = H3 + 0.55
      // The range and speed labels sit on the edges nearest the camera, so the surface never hides them.
      const sz = cz >= 0 ? 1 : -1, sx = cx >= 0 ? 1 : -1
      xLabels.forEach((sp, k) => { sp.position.z = sz * (k < xLabels.length - 1 ? SY / 2 + 0.55 : SY / 2 + 1.3) })
      yLabels.forEach((sp, k) => { sp.position.x = sx * (k < yLabels.length - 1 ? SX / 2 + 0.85 : SX / 2 + 2.4) })
      // An axis seen end-on piles its labels onto one spot: hide them while looking along it.
      const d = camera.position.clone().sub(target).normalize()
      xLabels.forEach((sp) => { sp.visible = Math.abs(d.x) < 0.93 })
      yLabels.forEach((sp) => { sp.visible = Math.abs(d.z) < 0.93 })
      zLabels.forEach((sp) => { sp.visible = Math.abs(d.y) < 0.93 })
    }
    const render = () => { place(); renderer.render(scene, camera) }
    const size = () => {
      const w = el.clientWidth || 300
      renderer.setSize(w, height, true)
      camera.aspect = w / height; camera.updateProjectionMatrix()
      render()
    }
    const ro = new ResizeObserver(size); ro.observe(el)
    size()

    let drag: { x: number; y: number; t: number; p: number } | null = null
    const cvs = renderer.domElement
    const down = (e: PointerEvent) => { drag = { x: e.clientX, y: e.clientY, t: orbit.theta, p: orbit.phi }; cvs.setPointerCapture(e.pointerId) }
    const hover = (e: PointerEvent) => {
      const b = cvs.getBoundingClientRect()
      ndc.set(((e.clientX - b.left) / b.width) * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1)
      ray.setFromCamera(ndc, camera)
      const hit = ray.intersectObject(mesh, false)[0]
      if (!hit) { if (dot.visible) { dot.visible = false; render() } setTip(null); return }
      const xv = x0 + (hit.point.x / SX + 0.5) * (x1 - x0), yv = y0 + (0.5 - hit.point.z / SY) * (y1 - y0)
      const j = Math.max(0, Math.min(nx - 1, Math.round((xv - xs[0]) / (xs[nx - 1] - xs[0] || 1) * (nx - 1))))
      const i = Math.max(0, Math.min(ny - 1, Math.round((yv - ys[0]) / (ys[ny - 1] - ys[0] || 1) * (ny - 1))))
      const v = z[i * nx + j]
      dot.position.set(wx(xs[j]), wz(v), wy(ys[i])); dot.visible = true; render()
      const fn = textRef.current
      setTip({ x: e.clientX - b.left, y: e.clientY - b.top,
               text: fn ? fn(xs[j], ys[i], v) : `${xs[j].toFixed(1)} · ${ys[i].toFixed(1)} · ${v.toFixed(1)}` })
    }
    const leave = () => { if (dot.visible) { dot.visible = false; render() } setTip(null) }
    const move = (e: PointerEvent) => {
      if (!drag) { hover(e); return }
      setTip(null)
      orbit.theta = drag.t - (e.clientX - drag.x) * 0.008
      orbit.phi = Math.max(0.06, Math.min(1.52, drag.p - (e.clientY - drag.y) * 0.008))
      render()
    }
    const up = () => { drag = null }
    const wheel = (e: WheelEvent) => { e.preventDefault(); orbit.r = Math.max(7, Math.min(40, orbit.r * (e.deltaY > 0 ? 1.1 : 0.9))); render() }
    cvs.addEventListener('pointermove', move); cvs.addEventListener('pointerleave', leave)
    if (interactive) {
      cvs.style.cursor = 'grab'
      cvs.addEventListener('pointerdown', down)
      cvs.addEventListener('pointerup', up); cvs.addEventListener('pointercancel', up)
      cvs.addEventListener('wheel', wheel, { passive: false })
    }
    return () => {
      ro.disconnect()
      cvs.removeEventListener('pointerdown', down); cvs.removeEventListener('pointermove', move); cvs.removeEventListener('pointerleave', leave)
      cvs.removeEventListener('pointerup', up); cvs.removeEventListener('pointercancel', up); cvs.removeEventListener('wheel', wheel)
      own.forEach((o) => o.dispose())
      sprites.forEach((sp) => { sp.material.map?.dispose(); sp.material.dispose() })
      renderer.dispose(); renderer.forceContextLoss()
      cvs.remove()
    }
  }, [z, nx, ny, xs, ys, zMax, xLabel, yLabel, zLabel, ramp, markers, height, interactive, plane, view, exaggerate, square, zOffset, mask, path])
  return (
    <div style={{ position: 'relative' }}>
      <div ref={host} data-surface3d style={{ width: '100%', height }} />
      {tip && (
        <div data-surface3d-tip style={{ position: 'absolute', left: tip.x + 14, top: tip.y + 14, background: '#14232B', color: '#fff', fontSize: 11.5,
                                         fontWeight: 650, padding: '4px 8px', borderRadius: 6, pointerEvents: 'none', whiteSpace: 'nowrap',
                                         transform: tip.x > (host.current?.clientWidth ?? 0) * 0.65 ? 'translateX(calc(-100% - 28px))' : undefined }}>{tip.text}</div>
      )}
    </div>
  )
}

/** The full-screen viewer: the 3D chart in front, the page blurred behind. Esc, the button or a click outside closes. */
export function Viewer3D({ title, sub, legend, toolbar, onClose, children, hint = 'drag to turn · wheel to zoom · Esc to close' }: {
  title: string; sub?: string; legend?: React.ReactNode; toolbar?: React.ReactNode; onClose: () => void; children: (h: number) => React.ReactNode; hint?: string
}) {
  const [h, setH] = useState(() => Math.max(320, Math.round(window.innerHeight * 0.64)))
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    const rs = () => setH(Math.max(320, Math.round(window.innerHeight * 0.64)))
    window.addEventListener('keydown', key); window.addEventListener('resize', rs)
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('resize', rs) }
  }, [onClose])
  return createPortal((
    <div data-viewer3d role="dialog" aria-label={title} onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24,
               background: 'rgba(14,26,32,.25)', backdropFilter: 'blur(10px) saturate(120%)', WebkitBackdropFilter: 'blur(10px) saturate(120%)' }}>
      <div onClick={(e) => e.stopPropagation()}
        style={{ ...GLASS, width: 'min(1400px, 100%)', maxHeight: '94vh', overflowY: 'auto', borderRadius: 16, padding: '16px 20px 14px',
                 boxShadow: 'inset 0 1px 0 rgba(255,255,255,.9), 0 24px 70px rgba(14,26,32,.3)' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 8 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 850, color: '#14232B' }}>{title}</div>
            {sub && <div style={{ fontSize: 12, fontWeight: 600, color: T.mut, marginTop: 2 }}>{sub}</div>}
          </div>
          <button aria-label="Close" onClick={onClose}
            style={{ marginLeft: 'auto', border: '1px solid ' + T.bd, background: '#fff', borderRadius: 8, padding: '6px 12px', fontSize: 13, fontWeight: 750, cursor: 'pointer' }}>
            Close ✕</button>
        </div>
        {toolbar && <div data-viewer3d-tools style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', margin: '2px 0 6px' }}>{toolbar}</div>}
        {children(h)}
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', fontSize: 11.5, fontWeight: 650, color: T.mut, marginTop: 8 }}>
          {legend}
          <span style={{ marginLeft: 'auto' }}>{hint}</span>
        </div>
      </div>
    </div>
  ), document.body)
}

/**
 * A value along a path as a 3D "curtain": the path on the floor (metres, north up from above), and above each point a
 * strip as tall as the value, shaded from light to the series colour. An optional second series as a line on top, a
 * reference level as a plane, start and end marks, and a hover readout per point. A path that does not move (a fixed
 * UE) is laid out along x by position instead.
 */
export function Curtain3D({ pts, values, second, vMin, vMax, color, zLabel, unit, digits, label, height, interactive = false, refPlane, noPath, view = '3d' }: {
  pts: [number, number][]; values: number[]; second?: { name: string; ys: number[] }; vMin: number; vMax: number; color: string
  zLabel: string; unit: string; digits: number; label: (i: number) => string; height: number; interactive?: boolean
  refPlane?: { z: number; label: string } | null; noPath?: number[]; view?: '3d' | 'top'
}) {
  const host = useRef<HTMLDivElement | null>(null)
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null)
  const labelRef = useRef(label)
  labelRef.current = label
  useEffect(() => {
    const el = host.current
    if (!el || values.length < 2) return
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    el.appendChild(renderer.domElement)
    renderer.domElement.style.display = 'block'
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 200)
    scene.add(new THREE.AmbientLight(0xffffff, 1.7))
    const sun = new THREE.DirectionalLight(0xffffff, 1.2); sun.position.set(-6, 12, 8); scene.add(sun)
    const own: { dispose: () => void }[] = []
    const keep = <M extends { dispose: () => void }>(m: M) => { own.push(m); return m }
    const sprites: THREE.Sprite[] = []
    const add = (sp: THREE.Sprite, x: number, y: number, zz: number) => { sp.position.set(x, y, zz); scene.add(sp); sprites.push(sp); return sp }

    // The path in metres; a path that stays put is spread along x by position.
    const n = values.length
    const span = Math.max(...pts.map((p) => Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1])))
    const moving = span > 1
    const P: [number, number][] = moving ? pts : values.map((_, i) => [i, 0])
    const xs = P.map((p) => p[0]), ys = P.map((p) => p[1])
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2
    const ext = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1e-6)
    const k = 10 / ext                                         // the longer side of the path is 10 units
    const W = moving ? (Math.max(...xs) - Math.min(...xs)) * k : 10, D = moving ? (Math.max(...ys) - Math.min(...ys)) * k : 2
    const fx = (x: number) => (x - cx) * k, fz = (y: number) => moving ? -(y - cy) * k : 0
    const H = 3.6
    const zt = (() => { const raw = (vMax - vMin) / 4, p = 10 ** Math.floor(Math.log10(raw || 1)); const st = [1, 2, 2.5, 5, 10].map((m) => m * p).find((q) => q >= raw) ?? 10 * p
      const o: number[] = []; for (let v = Math.ceil(vMin / st - 1e-9) * st; v <= vMax + 1e-9; v += st) o.push(+v.toFixed(6)); return o })()
    const fh = (v: number) => (Math.max(vMin, Math.min(vMax, v)) - vMin) / (vMax - vMin || 1) * H

    // The curtain: two vertices per point (floor, value), shaded light -> colour by value.
    const c1 = new THREE.Color(color), c0 = new THREE.Color('#e8eef1')
    const tint = c0.clone().lerp(c1, 0.3), dark = c1.clone().multiplyScalar(0.55)
    const shade = (t: number) => { const q = Math.max(0, Math.min(1, t)); return q <= 0.6 ? tint.clone().lerp(c1, q / 0.6) : c1.clone().lerp(dark, (q - 0.6) / 0.4) }
    const pos = new Float32Array(n * 2 * 3), col = new Float32Array(n * 2 * 3)
    for (let i = 0; i < n; i++) {
      const x = fx(P[i][0]), z = fz(P[i][1]), h = fh(values[i]), t = (values[i] - vMin) / (vMax - vMin || 1)
      const top = shade(t), bot = tint.clone()
      if (noPath && noPath[i]) { top.set('#c9d1d6'); bot.set('#c9d1d6') }
      pos.set([x, 0, z, x, h, z], i * 6); col.set([bot.r, bot.g, bot.b, top.r, top.g, top.b], i * 6)
    }
    const idx: number[] = []
    for (let i = 0; i < n - 1; i++) { const a = 2 * i; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3) }
    const geo = keep(new THREE.BufferGeometry())
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.setIndex(idx)
    const mesh = new THREE.Mesh(geo, keep(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: 0.96 })))
    scene.add(mesh)
    const line = (ys: number[], c: string, dashed = false) => {
      const g = keep(new THREE.BufferGeometry())
      g.setAttribute('position', new THREE.Float32BufferAttribute(ys.flatMap((v, i) => [fx(P[i][0]), fh(v), fz(P[i][1])]), 3))
      const m = keep(dashed ? new THREE.LineDashedMaterial({ color: c, dashSize: 0.18, gapSize: 0.12 }) : new THREE.LineBasicMaterial({ color: c }))
      const l = new THREE.Line(g, m); if (dashed) l.computeLineDistances(); scene.add(l)
    }
    line(values, color)
    if (second) line(second.ys, '#5C6B73', true)
    // The trail on the ground, coloured by the value: from above it reads as a map of the metric along the route.
    const tw = 0.16, tpos = new Float32Array(n * 2 * 3), tcol = new Float32Array(n * 2 * 3)
    for (let i = 0; i < n; i++) {
      const a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)]
      let dx = fx(b[0]) - fx(a[0]), dz = fz(b[1]) - fz(a[1])
      const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L
      const x = fx(P[i][0]), z = fz(P[i][1])
      tpos.set([x - dz * tw, 0.012, z + dx * tw, x + dz * tw, 0.012, z - dx * tw], i * 6)
      const t = (values[i] - vMin) / (vMax - vMin || 1)
      const c = noPath && noPath[i] ? new THREE.Color('#9aa7ad') : shade(t)
      tcol.set([c.r, c.g, c.b, c.r, c.g, c.b], i * 6)
    }
    const tg = keep(new THREE.BufferGeometry())
    tg.setAttribute('position', new THREE.BufferAttribute(tpos, 3)); tg.setAttribute('color', new THREE.BufferAttribute(tcol, 3)); tg.setIndex(idx)
    scene.add(new THREE.Mesh(tg, keep(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }))))

    // Floor with a grid, a height scale at the back-left corner, start and end marks.
    const pad = 0.8, FW = W + 2 * pad, FD = D + 2 * pad
    const floor = new THREE.Mesh(keep(new THREE.PlaneGeometry(FW, FD)), keep(new THREE.MeshBasicMaterial({ color: 0xf2f6f8, side: THREE.DoubleSide })))
    floor.rotation.x = -Math.PI / 2; floor.position.y = -0.003; scene.add(floor)
    const gl: number[] = []
    const step = (() => { const raw = (moving ? ext : n) / 5, p = 10 ** Math.floor(Math.log10(raw || 1)); return ([1, 2, 5, 10].map((m) => m * p).find((q) => q >= raw) ?? 10 * p) * k })()
    for (let x = -FW / 2; x <= FW / 2 + 1e-6; x += step) gl.push(x, 0, -FD / 2, x, 0, FD / 2)
    for (let z = -FD / 2; z <= FD / 2 + 1e-6; z += step) gl.push(-FW / 2, 0, z, FW / 2, 0, z)
    const gg = keep(new THREE.BufferGeometry()); gg.setAttribute('position', new THREE.Float32BufferAttribute(gl, 3))
    const gridMat = keep(new THREE.LineBasicMaterial({ color: 0xd3dcdf }))
    scene.add(new THREE.LineSegments(gg, gridMat))
    const wallMat = keep(new THREE.MeshBasicMaterial({ color: 0xf2f6f8, side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthWrite: false }))
    const wall = (w: number, place: (g: THREE.Object3D) => void) => {
      const g = new THREE.Group()
      g.add(new THREE.Mesh(keep(new THREE.PlaneGeometry(w, H)), wallMat))
      const pts: number[] = []
      zt.forEach((v) => pts.push(-w / 2, fh(v) - H / 2, 0.002, w / 2, fh(v) - H / 2, 0.002))
      pts.push(-w / 2, -H / 2, 0.002, -w / 2, H / 2, 0.002, w / 2, -H / 2, 0.002, w / 2, H / 2, 0.002)
      const lg = keep(new THREE.BufferGeometry()); lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
      g.add(new THREE.LineSegments(lg, gridMat)); place(g); scene.add(g); return g
    }
    const backA = wall(FW, (g) => g.position.set(0, H / 2, -FD / 2)), backB = wall(FW, (g) => g.position.set(0, H / 2, FD / 2))
    const sideA = wall(FD, (g) => { g.rotation.y = Math.PI / 2; g.position.set(-FW / 2, H / 2, 0) })
    const sideB = wall(FD, (g) => { g.rotation.y = Math.PI / 2; g.position.set(FW / 2, H / 2, 0) })
    const hLabels = zt.map((v) => add(textSprite(Math.abs(v) < 10 && v % 1 ? v.toFixed(1) : v.toFixed(0), '#5B6E77', 30, false, true), -FW / 2 - 0.5, fh(v), -FD / 2))
    const hName = add(textSprite(zLabel, '#14232B', 30, true, true), -FW / 2, H + 0.5, -FD / 2)
    add(textSprite(moving ? 'start' : 'first', '#0B6B4A', 28, true, true), fx(P[0][0]), -0.35, fz(P[0][1]))
    add(textSprite(moving ? 'end' : 'last', '#B3272C', 28, true, true), fx(P[n - 1][0]), -0.35, fz(P[n - 1][1]))
    if (moving) add(textSprite(`grid ${(step / k).toFixed(0)} m · north up`, '#5B6E77', 26, false, true), FW / 2 - 1.6, 0, FD / 2 + 0.45)
    else add(textSprite('positions in order (the UE stays at one spot)', '#5B6E77', 26, false, true), 0, 0, FD / 2 + 0.45)
    if (refPlane && refPlane.z > vMin && refPlane.z < vMax) {
      const rp = new THREE.Mesh(keep(new THREE.PlaneGeometry(FW, FD)), keep(new THREE.MeshBasicMaterial({ color: 0x14232b, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false })))
      rp.rotation.x = -Math.PI / 2; rp.position.y = fh(refPlane.z); scene.add(rp)
      add(textSprite(refPlane.label, '#14232B', 28, true, true), FW / 2 - 1.2, fh(refPlane.z) + 0.25, -FD / 2)
    }

    // Hover: the strip under the pointer, a dot at its top.
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2()
    const dot = new THREE.Mesh(keep(new THREE.SphereGeometry(0.1, 12, 10)), keep(new THREE.MeshBasicMaterial({ color: 0xeda100, depthTest: false })))
    dot.visible = false; dot.renderOrder = 8; scene.add(dot)
    const orbit = view === 'top' ? { theta: 0, phi: 0.06, r: 19 } : { theta: -0.6, phi: 0.95, r: 22 }
    const target = new THREE.Vector3(0, H * 0.3, 0)
    const place = () => {
      camera.position.set(orbit.r * Math.sin(orbit.phi) * Math.sin(orbit.theta), target.y + orbit.r * Math.cos(orbit.phi), orbit.r * Math.sin(orbit.phi) * Math.cos(orbit.theta))
      if (orbit.phi < 0.1) camera.up.set(-Math.sin(orbit.theta), 0, -Math.cos(orbit.theta))   // from above: north up
      else camera.up.set(0, 1, 0)
      camera.lookAt(target)
      const cx = camera.position.x, cz = camera.position.z
      const walls = orbit.phi > 0.2
      backA.visible = walls && cz >= 0; backB.visible = walls && cz < 0; sideA.visible = walls && cx >= 0; sideB.visible = walls && cx < 0
      const lx = cx >= 0 ? -FW / 2 - 0.5 : FW / 2 + 0.5, lz = cz >= 0 ? -FD / 2 : FD / 2
      hLabels.forEach((sp) => { sp.position.x = lx; sp.position.z = lz; sp.visible = orbit.phi > 0.2 })
      hName.position.x = lx; hName.position.z = lz; hName.visible = orbit.phi > 0.2
    }
    const render = () => { place(); renderer.render(scene, camera) }
    const size = () => { const w = el.clientWidth || 300; renderer.setSize(w, height, true); camera.aspect = w / height; camera.updateProjectionMatrix(); render() }
    const ro = new ResizeObserver(size); ro.observe(el); size()
    let drag: { x: number; y: number; t: number; p: number } | null = null
    const cvs = renderer.domElement
    const move = (e: PointerEvent) => {
      if (drag) {
        setTip(null)
        orbit.theta = drag.t - (e.clientX - drag.x) * 0.008
        orbit.phi = Math.max(0.08, Math.min(1.5, drag.p - (e.clientY - drag.y) * 0.008)); render(); return
      }
      const b = cvs.getBoundingClientRect()
      ndc.set(((e.clientX - b.left) / b.width) * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1)
      ray.setFromCamera(ndc, camera)
      const hit = ray.intersectObject(mesh, false)[0]
      if (!hit || !hit.face) { if (dot.visible) { dot.visible = false; render() } setTip(null); return }
      // The nearer of the strip's two ends.
      const a = Math.min(hit.face.a, hit.face.b, hit.face.c) >> 1
      const j = a + 1 < n && Math.hypot(hit.point.x - fx(P[a + 1][0]), hit.point.z - fz(P[a + 1][1])) < Math.hypot(hit.point.x - fx(P[a][0]), hit.point.z - fz(P[a][1])) ? a + 1 : a
      dot.position.set(fx(P[j][0]), fh(values[j]), fz(P[j][1])); dot.visible = true; render()
      setTip({ x: e.clientX - b.left, y: e.clientY - b.top,
               text: `${labelRef.current(j)}: ${values[j].toFixed(digits)}${unit}${second ? ` · ${second.name} ${second.ys[j].toFixed(digits)}${unit}` : ''}${noPath && noPath[j] ? ' · no signal path' : ''}` })
    }
    const leave = () => { if (dot.visible) { dot.visible = false; render() } setTip(null) }
    const down = (e: PointerEvent) => { drag = { x: e.clientX, y: e.clientY, t: orbit.theta, p: orbit.phi }; cvs.setPointerCapture(e.pointerId) }
    const up = () => { drag = null }
    const wheel = (e: WheelEvent) => { e.preventDefault(); orbit.r = Math.max(6, Math.min(40, orbit.r * (e.deltaY > 0 ? 1.1 : 0.9))); render() }
    cvs.addEventListener('pointermove', move); cvs.addEventListener('pointerleave', leave)
    if (interactive) {
      cvs.style.cursor = 'grab'
      cvs.addEventListener('pointerdown', down); cvs.addEventListener('pointerup', up); cvs.addEventListener('pointercancel', up)
      cvs.addEventListener('wheel', wheel, { passive: false })
    }
    return () => {
      ro.disconnect()
      cvs.removeEventListener('pointermove', move); cvs.removeEventListener('pointerleave', leave); cvs.removeEventListener('pointerdown', down)
      cvs.removeEventListener('pointerup', up); cvs.removeEventListener('pointercancel', up); cvs.removeEventListener('wheel', wheel)
      own.forEach((o) => o.dispose())
      sprites.forEach((sp) => { sp.material.map?.dispose(); sp.material.dispose() })
      renderer.dispose(); renderer.forceContextLoss(); cvs.remove()
    }
  }, [pts, values, second, vMin, vMax, color, zLabel, unit, digits, height, interactive, refPlane, noPath, view])
  return (
    <div style={{ position: 'relative' }}>
      <div ref={host} data-curtain3d style={{ width: '100%', height }} />
      {tip && (
        <div data-surface3d-tip style={{ position: 'absolute', left: tip.x + 14, top: tip.y + 14, background: '#14232B', color: '#fff', fontSize: 11.5,
                                         fontWeight: 650, padding: '4px 8px', borderRadius: 6, pointerEvents: 'none', whiteSpace: 'nowrap',
                                         transform: tip.x > (host.current?.clientWidth ?? 0) * 0.6 ? 'translateX(calc(-100% - 28px))' : undefined }}>{tip.text}</div>
      )}
    </div>
  )
}

/** A 2D chart that opens large in the same viewer on a double-click; children(true) is the large rendering. */
export function Enlargeable({ title, sub, aspect, children }: {
  title: string; sub?: string; aspect?: number; children: (big: boolean) => React.ReactNode
}) {
  const [big, setBig] = useState(false)
  return (
    <>
      <div data-enlarge onDoubleClick={() => setBig(true)} title="Double-click to open it large">{children(false)}</div>
      {big && (
        <Viewer3D title={title} sub={sub} hint="Esc or a click outside to close" onClose={() => setBig(false)}>
          {(h) => <div data-enlarged style={{ maxWidth: aspect ? Math.round(h * aspect) : undefined, margin: '0 auto' }}>{children(true)}</div>}
        </Viewer3D>
      )}
    </>
  )
}
