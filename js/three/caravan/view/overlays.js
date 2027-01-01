// Drawing on the 3D chart: routes with curtains, trails, storms, handles, arrows.
import * as THREE from 'three'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js'
import { COLORS, v3 } from './stage.js'

const flat = (points) => { const a = []; for (const p of points) a.push(p.e, p.h, -p.n); return a }

/** A line with constant width in pixels. */
export class Line {
  constructor(color, width = 3, { dashed = false, opacity = 1, through = false } = {}) {
    this.material = new LineMaterial({ color, linewidth: width, dashed, dashSize: 260, gapSize: 180, transparent: opacity < 1 || through, opacity, depthTest: !through })
    this.object = new Line2(new LineGeometry(), this.material)
    this.object.frustumCulled = false; this.object.visible = false
    if (through) this.object.renderOrder = 5
  }
  set(points) {
    this.object.visible = points.length > 1
    if (points.length < 2) return this
    this.object.geometry.dispose()
    this.object.geometry = new LineGeometry().setPositions(flat(points))
    if (this.material.dashed) this.object.computeLineDistances()
    return this
  }
}

/** Many separate segments: search trees and roadmaps. Pass pairs of points. */
export class Segments {
  constructor(color, width = 1.4, opacity = 0.8) {
    this.material = new LineMaterial({ color, linewidth: width, transparent: true, opacity })
    this.object = new LineSegments2(new LineSegmentsGeometry(), this.material)
    this.object.frustumCulled = false; this.object.visible = false
  }
  set(pairs) {
    this.object.visible = pairs.length > 1
    if (pairs.length < 2) return this
    this.object.geometry.dispose()
    this.object.geometry = new LineSegmentsGeometry().setPositions(flat(pairs))
    return this
  }
}

/** Translucent wall from a route down to the terrain. It makes height readable from any angle. */
export class Curtain {
  constructor(color, opacity = 0.16) {
    this.material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false })
    this.object = new THREE.Mesh(new THREE.BufferGeometry(), this.material)
    this.object.frustumCulled = false
  }
  set(points, terrain) {
    const pos = new Float32Array(points.length * 6), idx = []
    points.forEach((p, i) => {
      const g = terrain ? terrain.height(p.n, p.e) : 0
      pos.set([p.e, p.h, -p.n, p.e, Math.min(p.h, g), -p.n], i * 6)
      if (i) idx.push(2 * i - 2, 2 * i - 1, 2 * i, 2 * i, 2 * i - 1, 2 * i + 1)
    })
    this.object.geometry.dispose()
    const g = this.object.geometry = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(idx)
    return this
  }
}

/** Points {n, e, h} along a path object, thinned for drawing. */
export function pathPoints(path, every = 2, lift = 0) {
  const out = []
  for (let i = 0; i < path.count; i += every) out.push({ n: path.n[i], e: path.e[i], h: path.h[i] + lift })
  const k = path.count - 1
  out.push({ n: path.n[k], e: path.e[k], h: path.h[k] + lift })
  return out
}

export class RouteView {
  constructor(color = COLORS.magenta, width = 4) {
    this.line = new Line(color, width); this.curtain = new Curtain(color)
    this.object = new THREE.Group(); this.object.add(this.curtain.object, this.line.object)
  }
  set(path, terrain) {
    const p = pathPoints(path, 2, 1.5)
    this.line.set(p); this.curtain.set(p, terrain)
    this.object.visible = true
    return this
  }
}

/** A coloured grid of cells laid flat at one altitude, for flood-style searches. */
export class CellLayer {
  constructor(bounds, cell) {
    this.nx = Math.floor((bounds.e1 - bounds.e0) / cell) + 1; this.ny = Math.floor((bounds.n1 - bounds.n0) / cell) + 1
    this.data = new Uint8Array(this.nx * this.ny * 4)
    this.texture = new THREE.DataTexture(this.data, this.nx, this.ny); this.texture.colorSpace = THREE.SRGBColorSpace
    this.object = new THREE.Mesh(new THREE.PlaneGeometry(this.nx * cell, this.ny * cell), new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false }))
    this.object.rotation.x = -Math.PI / 2
    this.object.position.set((bounds.e0 + bounds.e1) / 2, 0, -(bounds.n0 + bounds.n1) / 2)
  }
  paint(k, r, g, b, a = 150) { this.data.set([r, g, b, a], k * 4); this.dirty = true }
  clear() { this.data.fill(0); this.dirty = true }
  flush() { if (this.dirty) { this.texture.needsUpdate = true; this.dirty = false } }
}

export function stormCell(radius) {
  const g = new THREE.Group(), base = 900, top = 4200
  const wall = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, top, 64, 1, true), new THREE.MeshBasicMaterial({ color: COLORS.red, transparent: true, opacity: 0.13, side: THREE.DoubleSide, depthWrite: false }))
  wall.position.y = top / 2
  const puff = new THREE.IcosahedronGeometry(1, 2), count = 46
  const cloud = new THREE.InstancedMesh(puff, new THREE.MeshLambertMaterial({ color: 0x8b95a3, transparent: true, opacity: 0.93 }), count)
  const m = new THREE.Matrix4(), c = new THREE.Color()
  for (let i = 0; i < count; i++) {
    const u = i / count, a = i * 2.4, r = radius * 0.62 * Math.sqrt((i * 0.618) % 1), s = radius * (0.24 + 0.2 * ((i * 0.37) % 1))
    m.makeScale(s, s * 0.8, s); m.setPosition(r * Math.cos(a), base + u * 2600 + s * 0.4, r * Math.sin(a))
    cloud.setMatrixAt(i, m); cloud.setColorAt(i, c.setScalar(0.62 + 0.45 * u))
  }
  g.add(wall, cloud)
  return g
}

/** Draws whatever storms a configuration space holds, and keeps up when they change. */
export class StormView {
  constructor(space, terrain) { this.space = space; this.terrain = terrain; this.object = new THREE.Group(); this.key = '' }
  update() {
    const key = this.space.storms.map((s) => [s.n | 0, s.e | 0, s.radius | 0]).join(';')
    if (key === this.key) return
    this.key = key
    while (this.object.children.length) { const o = this.object.children[0]; o.traverse((q) => { q.geometry?.dispose(); q.material?.dispose() }); o.removeFromParent() }
    for (const s of this.space.storms) { const c = stormCell(s.radius); c.position.set(s.e, 0, -s.n); this.object.add(c) }
  }
}

export class Arrow {
  constructor(color, width = 0.06) {
    const m = this.material = new THREE.MeshBasicMaterial({ color, fog: false })
    this.shaft = new THREE.Mesh(new THREE.CylinderGeometry(width, width, 1, 12).translate(0, 0.5, 0), m)
    this.head = new THREE.Mesh(new THREE.ConeGeometry(width * 3.4, width * 9, 16).translate(0, -width * 4.5, 0), m)
    this.object = new THREE.Group(); this.object.add(this.shaft, this.head); this.width = width
  }
  set(from, vector) {
    const L = vector.length()
    this.object.visible = L > 0.05
    if (L <= 0.05) return this
    this.object.position.copy(from)
    this.object.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), vector.clone().normalize())
    this.shaft.scale.y = Math.max(0.01, L - this.width * 8); this.head.position.y = L
    return this
  }
}

/** A handle the user can drag over the map. Blue always means "you can move this". */
export class Handle {
  constructor(stage, { color = COLORS.blue, size = 520, height = 0, label = '' }) {
    this.stage = stage; this.height = height
    this.object = new THREE.Group()
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(size, 24, 16), new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.35 }))
    this.halo = new THREE.Mesh(new THREE.SphereGeometry(size * 2.1, 12, 8), new THREE.MeshBasicMaterial({ visible: false }))
    this.object.add(this.ball, this.halo)
    if (label) { this.tag = stage.label(label, 'handle'); this.tag.position.y = size * 2.1; this.object.add(this.tag) }
  }
  place(n, e, h) { this.n = n; this.e = e; this.h = h; v3(n, e, h, this.object.position); return this }
}

/** Pointer dragging for a set of handles, on a horizontal plane at each handle's height. */
export function dragHandles(stage, handles, onMove, onEnd = () => {}) {
  const el = stage.renderer.domElement, plane = new THREE.Plane(), hit = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0)
  let active = null
  const find = (ev) => { for (const h of handles()) { if (h.object.visible && stage.pick(ev, h.halo)) return h } return null }
  const down = (ev) => {
    active = find(ev)
    if (!active) return
    stage.controls.enabled = false; el.setPointerCapture(ev.pointerId); ev.stopPropagation()
    plane.setFromNormalAndCoplanarPoint(up, active.object.position)
  }
  const move = (ev) => {
    if (!active) { el.style.cursor = find(ev) ? 'grab' : ''; return }
    el.style.cursor = 'grabbing'
    stage.pick(ev, active.halo)
    if (stage.raycaster.ray.intersectPlane(plane, hit)) onMove(active, -hit.z, hit.x)
  }
  const end = () => { if (active) { stage.controls.enabled = true; const h = active; active = null; el.style.cursor = ''; onEnd(h) } }
  el.addEventListener('pointerdown', down, true); el.addEventListener('pointermove', move); el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end)
  return () => { el.removeEventListener('pointerdown', down, true); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', end); el.removeEventListener('pointercancel', end); stage.controls.enabled = true; el.style.cursor = '' }
}
