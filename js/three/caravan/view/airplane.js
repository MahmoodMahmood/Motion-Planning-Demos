// A Cessna 208B Grand Caravan built from its dimensions: 15.87 m span, 12.7 m long, strut-braced
// high wing, belly cargo pod, fixed gear. Control surfaces are separate parts so they can move.
// Local axes: x right, y up, -z forward, origin at the centre of gravity.
import * as THREE from 'three'
import { GEAR_HEIGHT } from '../sim/dynamics.js'

const DEG = Math.PI / 180
const PAINT = { white: '#f7f8f6', ink: '#1a2940', magenta: '#b4236e', glass: '#24303d' }

// Fuselage stations: distance ahead of the centre of gravity, half width, top, bottom, squareness
const HULL = [
  [4.62, 0.20, 0.13, -0.27, 2], [4.55, 0.31, 0.24, -0.38, 2], [4.2, 0.43, 0.34, -0.55, 2.2], [3.4, 0.54, 0.43, -0.69, 2.4],
  [2.5, 0.64, 0.51, -0.76, 2.6], [1.95, 0.71, 0.57, -0.79, 2.8], [1.62, 0.76, 0.64, -0.80, 3], [1.2, 0.79, 0.86, -0.80, 3.2],
  [0.82, 0.81, 1.00, -0.80, 3.4], [0, 0.82, 1.03, -0.80, 3.6], [-1.6, 0.82, 1.03, -0.80, 3.6], [-3.1, 0.81, 1.00, -0.79, 3.5],
  [-4.1, 0.70, 0.96, -0.60, 3], [-5.1, 0.52, 0.90, -0.28, 2.6], [-6.2, 0.31, 0.83, 0.08, 2.3], [-7.2, 0.14, 0.76, 0.36, 2], [-7.55, 0.04, 0.68, 0.5, 2],
]
const POD = [
  [2.7, 0.10, -0.74, -0.82, 2], [2.3, 0.42, -0.70, -1.06, 2.4], [1.6, 0.56, -0.70, -1.21, 2.8], [0, 0.60, -0.70, -1.25, 3], [-2.2, 0.58, -0.70, -1.22, 3], [-3.4, 0.40, -0.68, -1.0, 2.4], [-4.0, 0.10, -0.62, -0.74, 2],
]

function loft(stations, around = 40) {
  const pos = [], uv = [], index = [], x0 = stations[0][0], x1 = stations[stations.length - 1][0]
  stations.forEach(([x, w, top, bottom, k]) => {
    const c = (top + bottom) / 2, h = (top - bottom) / 2
    for (let i = 0; i <= around; i++) {
      const t = i / around * 2 * Math.PI, s = Math.sin(t), o = Math.cos(t)
      pos.push(w * Math.sign(s) * Math.abs(s) ** (2 / k), c + h * Math.sign(o) * Math.abs(o) ** (2 / k), -x)
      uv.push((x0 - x) / (x0 - x1), i / around)
    }
  })
  const n = around + 1
  for (let j = 0; j < stations.length - 1; j++) for (let i = 0; i < around; i++) {
    const a = j * n + i, b = a + 1, c = a + n, d = c + 1
    index.push(a, c, b, b, c, d)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  g.setIndex(index); g.computeVertexNormals()
  // Close the seam at the top so the paint does not show a crease
  const N = g.attributes.normal
  for (let j = 0; j < stations.length; j++) {
    const a = j * n, b = a + around, v = new THREE.Vector3(N.getX(a) + N.getX(b), N.getY(a) + N.getY(b), N.getZ(a) + N.getZ(b)).normalize()
    N.setXYZ(a, v.x, v.y, v.z); N.setXYZ(b, v.x, v.y, v.z)
  }
  return g
}

/** Paint scheme, windows and doors, drawn onto the fuselage's unrolled skin. */
function hullTexture() {
  const W = 4096, H = 1024, c = document.createElement('canvas')
  c.width = W; c.height = H
  const g = c.getContext('2d'), x0 = HULL[0][0], x1 = HULL[HULL.length - 1][0]
  const U = (x) => (x0 - x) / (x0 - x1) * W
  const section = (x) => {
    let i = 0
    while (i < HULL.length - 2 && HULL[i + 1][0] > x) i++
    const a = HULL[i], b = HULL[i + 1], u = Math.min(1, Math.max(0, (a[0] - x) / (a[0] - b[0])))
    return a.map((v, k) => v + (b[k] - v) * u)
  }
  // Height on the skin to texture row, for the right side (row 0 = top, H/2 = keel)
  const V = (x, y) => {
    const [, , top, bottom, k] = section(x), q = Math.max(-1, Math.min(1, (y - (top + bottom) / 2) / ((top - bottom) / 2)))
    return Math.acos(Math.sign(q) * Math.abs(q) ** (k / 2)) / (2 * Math.PI) * H
  }
  g.fillStyle = PAINT.white; g.fillRect(0, 0, W, H)
  const both = (draw) => { for (const m of [1, -1]) { g.save(); if (m < 0) { g.translate(0, H); g.scale(1, -1) } draw(m); g.restore() } }
  const area = (points, color) => {
    g.fillStyle = color; g.beginPath()
    points.forEach(([x, y], i) => (i ? g.lineTo(U(x), V(x, y)) : g.moveTo(U(x), V(x, y))))
    g.closePath(); g.fill()
  }
  const curve = (f, from, to) => Array.from({ length: 60 }, (_, i) => { const x = from + (to - from) * i / 59; return [x, f(x)] })
  both(() => {
    // Ink belly rising to the tail, with the magenta line above it
    const line = (x) => -0.34 + 0.10 * Math.max(0, (x - 1.5) / 3) + 1.05 * Math.max(0, (-2.6 - x) / 5) ** 1.5
    area([...curve(line, x0, x1), [x1, -2], [x0, -2]], PAINT.ink)
    area([...curve((x) => line(x) + 0.10, x0, x1), ...curve((x) => line(x) + 0.025, x1, x0)], PAINT.magenta)
    // Windscreen, side windows, doors
    area([[1.60, 0.62], [1.50, 0.33], [0.88, 0.30], [0.88, 0.80], [1.12, 0.84]], PAINT.glass)
    const pane = (a, b, lo, hi) => {
      const r = 12
      g.fillStyle = PAINT.glass; g.beginPath(); g.roundRect(U(a), V((a + b) / 2, hi), U(b) - U(a), V((a + b) / 2, lo) - V((a + b) / 2, hi), r); g.fill()
      g.strokeStyle = 'rgba(26,41,64,.35)'; g.lineWidth = 3; g.stroke()
    }
    pane(0.76, 0.18, 0.28, 0.76)
    for (const a of [-0.12, -0.86, -1.60, -2.34]) pane(a, a - 0.50, 0.28, 0.74)
    pane(-3.08, -3.42, 0.32, 0.70)
    g.strokeStyle = 'rgba(26,41,64,.28)'; g.lineWidth = 2.5
    const door = (a, b) => g.strokeRect(U(a), V(a, 0.82), U(b) - U(a), V(a, -0.66) - V(a, 0.82))
    door(0.84, 0.06); door(-1.52, -2.92)
    for (const x of [3.9, 2.9, 1.98]) { g.beginPath(); g.moveTo(U(x), 0); g.lineTo(U(x), H / 2); g.stroke() }
  })
  // Windscreen wraps over the top of the nose
  g.fillStyle = PAINT.glass
  for (const y of [0, 1]) { const h = V(1.35, 0.60); g.fillRect(U(1.60), y ? H - h : 0, U(0.90) - U(1.60), h) }
  g.fillStyle = PAINT.white
  for (const y of [0, H - 7]) g.fillRect(U(1.62), y, U(0.88) - U(1.62), 7)
  // Registration on both sides, upright on each
  const text = (row, flip) => {
    g.save(); g.translate(U(-4.55), row); if (flip) g.scale(-1, -1)
    g.fillStyle = PAINT.ink; g.font = '700 74px "B612", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('GNC-208', 0, 0); g.restore()
  }
  text(V(-4.55, 0.60), true); text(H - V(-4.55, 0.60), false)
  const t = new THREE.CanvasTexture(c)
  t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 16
  return t
}

/** Airfoil section points from chord fraction a to b (0 leading edge, 1 trailing edge). */
function section(chord, thickness, a = 0, b = 1, steps = 12) {
  const y = (x, s) => s * 5 * thickness * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4) * chord + 0.02 * chord * 4 * x * (1 - x)
  const pts = []
  for (let i = 0; i <= steps; i++) { const x = b + (a - b) * (i / steps) ** 1.0; pts.push([x * chord, y(x, 1)]) }
  for (let i = 1; i <= steps; i++) { const x = a + (b - a) * (i / steps); pts.push([x * chord, y(x, -1)]) }
  return pts
}

/**
 * A lifting surface between two span stations. Each station: { y (span), z (leading edge, aft
 * positive), chord, up }. `axis` picks horizontal ('x') or vertical ('y') surfaces.
 */
function surface(stations, { thickness = 0.12, from = 0, to = 1, axis = 'x' }) {
  const pos = [], index = [], rings = stations.map((s) => section(s.chord, s.thickness ?? thickness, from, to).map(([x, y]) => (axis === 'x' ? [s.y, s.up + y, s.z + x] : [y, s.y, s.z + x])))
  const n = rings[0].length
  rings.forEach((r) => r.forEach((p) => pos.push(...p)))
  for (let j = 0; j < rings.length - 1; j++) for (let i = 0; i < n; i++) {
    const a = j * n + i, b = j * n + (i + 1) % n, c = a + n, d = b + n
    index.push(a, b, c, b, d, c)
  }
  for (const [ring, flip] of [[0, false], [rings.length - 1, true]]) for (let i = 1; i < n - 1; i++) index.push(ring * n, ring * n + (flip ? i : i + 1), ring * n + (flip ? i + 1 : i))
  let g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(index)
  g = g.toNonIndexed(); g.computeVertexNormals()
  return g
}

let shared = null
function parts() {
  if (shared) return shared
  const std = (o) => new THREE.MeshStandardMaterial({ roughness: 0.38, metalness: 0.05, side: THREE.DoubleSide, ...o })
  shared = {
    hull: loft(HULL), pod: loft(POD, 28),
    paint: std({ map: hullTexture() }), white: std({ color: 0xf4f5f3 }), ink: std({ color: 0x1a2940 }), magenta: std({ color: 0xb4236e }),
    metal: std({ color: 0xaab2b8, metalness: 0.8, roughness: 0.32 }), rubber: std({ color: 0x23262a, roughness: 0.9 }), dark: std({ color: 0x2b2f34, roughness: 0.6 }),
  }
  return shared
}

const mix = (a, b, u) => a + (b - a) * u
/** Wing geometry at span station y. */
function wingAt(y) {
  const u = Math.max(0, (y - 0.8) / (7.93 - 0.8))
  return { y, chord: mix(1.98, 1.22, u), z: mix(-0.62, -0.30, u), up: 0.98 + Math.tan(3 * DEG) * Math.max(0, y - 0.6), thickness: mix(0.17, 0.12, u) }
}
const mirror = (g) => { const m = g.clone().scale(-1, 1, 1); const p = m.attributes.position; for (let i = 0; i < p.count; i += 3) { for (const k of ['position', 'normal']) { const a = m.attributes[k], x = [a.getX(i + 1), a.getY(i + 1), a.getZ(i + 1)]; a.setXYZ(i + 1, a.getX(i + 2), a.getY(i + 2), a.getZ(i + 2)); a.setXYZ(i + 2, ...x) } } return m }

/** A moving panel: geometry shifted so its hinge line passes through the group's origin. */
function hinged(geometry, material, a, b) {
  const pivot = new THREE.Group(), mid = a.clone().add(b).multiplyScalar(0.5)
  geometry.translate(-mid.x, -mid.y, -mid.z)
  const mesh = new THREE.Mesh(geometry, material)
  mesh.castShadow = true
  pivot.add(mesh); pivot.position.copy(mid)
  pivot.userData.axis = b.clone().sub(a).normalize()
  pivot.deflect = (angle) => pivot.quaternion.setFromAxisAngle(pivot.userData.axis, angle)
  return pivot
}

export function buildAirplane({ tint = null } = {}) {
  const P = parts(), root = new THREE.Group(), body = new THREE.Group()
  root.add(body)
  const add = (geometry, material, parent = body) => { const m = new THREE.Mesh(geometry, material); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m }
  const tail = tint ? new THREE.MeshStandardMaterial({ color: tint, roughness: 0.4, side: THREE.DoubleSide }) : P.ink
  const accent = tint ? tail : P.magenta
  add(P.hull, P.paint); add(P.pod, P.ink)

  // Wing: fixed box to 72 % chord, then flap inboard and aileron outboard
  const flaps = [], ailerons = []
  for (const side of [1, -1]) {
    const orient = (g) => (side > 0 ? g : mirror(g))
    add(orient(surface([wingAt(0), wingAt(0.8), wingAt(4.9), wingAt(7.72)], { to: 0.73 })), P.white)
    const tip = [wingAt(7.72), { ...wingAt(7.93), chord: 1.05, z: -0.2, thickness: 0.05 }]
    add(orient(surface(tip, {})), accent)
    const hinge = (y, f) => { const s = wingAt(y); return new THREE.Vector3(side * s.y, s.up + 0.01, s.z + s.chord * f) }
    const flap = hinged(orient(surface([wingAt(0.86), wingAt(4.86)], { from: 0.735 })), P.white, hinge(0.86, 0.74), hinge(4.86, 0.74))
    const aileron = hinged(orient(surface([wingAt(4.92), wingAt(7.68)], { from: 0.735 })), P.white, hinge(4.92, 0.74), hinge(7.68, 0.74))
    flap.userData.home = flap.position.clone()
    body.add(flap, aileron); flaps.push(flap); ailerons.push(aileron)
    // Strut
    const a = new THREE.Vector3(side * 0.78, -0.62, -0.25), s = wingAt(4.35), b = new THREE.Vector3(side * 4.35, s.up - 0.09, s.z + 0.62)
    const strut = add(new THREE.CylinderGeometry(0.055, 0.075, a.distanceTo(b), 10), P.white)
    strut.scale.x = 1; strut.position.copy(a).add(b).multiplyScalar(0.5)
    strut.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()); strut.scale.z = 2.1
    // Navigation lights: red left, green right
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), new THREE.MeshBasicMaterial({ color: side > 0 ? 0x18d26b : 0xff3b30 }))
    const w = wingAt(7.9); lamp.position.set(side * 7.92, w.up, -0.02); body.add(lamp)
  }

  // Tail
  const stab = (y) => ({ y, chord: mix(1.35, 0.92, Math.abs(y) / 3.12), z: mix(6.05, 6.32, Math.abs(y) / 3.12), up: 0.70 })
  const elevators = []
  for (const side of [1, -1]) {
    const orient = (g) => (side > 0 ? g : mirror(g))
    add(orient(surface([stab(0), stab(3.12)], { thickness: 0.10, to: 0.6 })), P.white)
    const h = (y) => { const s = stab(y); return new THREE.Vector3(side * y, s.up, s.z + s.chord * 0.61) }
    const e = hinged(orient(surface([stab(0.16), stab(3.12)], { thickness: 0.10, from: 0.61 })), P.white, h(0.16), h(3.12))
    body.add(e); elevators.push(e)
  }
  const fin = (y) => { const u = (y - 0.62) / 2.36; return { y, chord: mix(1.95, 0.98, u), z: mix(5.35, 6.62, u) } }
  add(surface([fin(0.62), fin(2.98)], { axis: 'y', thickness: 0.09, to: 0.62 }), tail)
  const r0 = fin(0.80), r1 = fin(2.98), rudder = hinged(surface([r0, r1], { axis: 'y', thickness: 0.09, from: 0.63 }), accent, new THREE.Vector3(0, 0.80, r0.z + r0.chord * 0.63), new THREE.Vector3(0, 2.98, r1.z + r1.chord * 0.63))
  body.add(rudder)
  add(surface([{ y: 0.78, z: 3.9, chord: 2.6 }, { y: 1.42, z: 5.78, chord: 0.7 }], { axis: 'y', thickness: 0.05 }), tail)

  // Engine: exhaust on the right, chin intake, propeller
  const exhaust = add(new THREE.CylinderGeometry(0.15, 0.17, 0.85, 16, 1, true), P.metal); exhaust.rotation.set(1.05, 0, -0.35); exhaust.position.set(0.55, -0.46, -3.35)
  const intake = add(new THREE.CylinderGeometry(0.17, 0.15, 0.25, 20), P.dark); intake.rotation.x = Math.PI / 2; intake.scale.x = 1.5; intake.position.set(0, -0.36, -4.42)
  const prop = new THREE.Group(); prop.position.set(0, -0.07, -4.72); body.add(prop)
  const spinner = add(new THREE.SphereGeometry(0.23, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2), P.metal, prop); spinner.rotation.x = -Math.PI / 2; spinner.scale.y = 2.0
  const blades = new THREE.Group(); prop.add(blades)
  for (let i = 0; i < 3; i++) {
    const shape = new THREE.Shape(); shape.moveTo(-0.06, 0.15); shape.quadraticCurveTo(-0.17, 0.7, -0.10, 1.34); shape.lineTo(0.08, 1.34); shape.quadraticCurveTo(0.13, 0.7, 0.06, 0.15)
    const b = add(new THREE.ExtrudeGeometry(shape, { depth: 0.025, bevelEnabled: false }), P.dark, blades), h = new THREE.Group()
    b.rotation.y = 0.5; h.add(b); h.rotation.z = i * 2 * Math.PI / 3; blades.add(h)
  }
  const disc = new THREE.Mesh(new THREE.RingGeometry(0.22, 1.345, 48), new THREE.MeshBasicMaterial({ color: 0x59636c, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false })); prop.add(disc)

  // Gear
  const wheels = []
  const wheel = (x, z, r, w) => { const g = new THREE.Group(), tyre = add(new THREE.CylinderGeometry(r, r, w, 28), P.rubber, g), hub = add(new THREE.CylinderGeometry(r * 0.5, r * 0.5, w + 0.02, 16), P.metal, g); tyre.rotation.z = hub.rotation.z = Math.PI / 2; g.position.set(x, -GEAR_HEIGHT + r, z); body.add(g); wheels.push(g); return g }
  for (const side of [1, -1]) {
    wheel(side * 1.78, 0.5, 0.37, 0.26)
    const a = new THREE.Vector3(side * 0.5, -0.78, 0.42), b = new THREE.Vector3(side * 1.62, -1.33, 0.5), leg = add(new THREE.BoxGeometry(0.07, a.distanceTo(b), 0.24), P.white)
    leg.position.copy(a).add(b).multiplyScalar(0.5); leg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize())
  }
  const noseGear = new THREE.Group(); body.add(noseGear)
  const nose = wheel(0, 0, 0.3, 0.2); noseGear.position.set(0, 0, -3.05); noseGear.add(nose)
  const fork = add(new THREE.CylinderGeometry(0.055, 0.055, 0.78, 10), P.metal, noseGear); fork.position.set(0, -1.0, 0.02)
  for (const x of [0.13, -0.13]) { const f = add(new THREE.BoxGeometry(0.03, 0.34, 0.09), P.metal, noseGear); f.position.set(x, -1.31, 0) }

  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.08, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff3b30 })); beacon.position.set(0, 3.04, 7.1); body.add(beacon)
  if (tint) root.userData.tint = tint

  const basis = new THREE.Matrix4(), X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3()
  let roll = 0
  // Parts every airplane shares must survive when one of them is taken away
  const common = Object.values(P)
  root.traverse((o) => { o.userData.sharedGeometry = common.includes(o.geometry); o.userData.sharedMaterial = common.includes(o.material) })

  /** Pose the model from a flight state. `scale` enlarges it so it stays visible on the map. */
  root.pose = (s, scale = 1) => {
    const [w, x, y, z] = s.q
    // Rotation matrix columns are the body axes in north-east-down; convert each to scene axes
    const col = (n, e, d, v) => v.set(e, -d, -n)
    col(1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y), Z).negate() // back
    col(2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x), X) // right
    col(2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y), Y).negate() // up
    root.quaternion.setFromRotationMatrix(basis.makeBasis(X, Y, Z))
    root.position.set(s.e, s.h, -s.n)
    root.scale.setScalar(scale)
  }
  /** Move the parts: surfaces from their deflections, propeller and wheels from their speeds. */
  root.animate = (s, dt, steer = 0) => {
    ailerons[0].deflect(-s.da); ailerons[1].deflect(-s.da) // right up, left down for a right roll
    elevators[0].deflect(s.de); elevators[1].deflect(-s.de)
    rudder.deflect(s.dr)
    flaps.forEach((f, i) => { const a = s.flap * DEG; f.deflect((i ? -1 : 1) * a); f.position.copy(f.userData.home).add(new THREE.Vector3(0, -0.05 * a, 0.36 * a)) })
    const spin = s.engineOn || s.power > 0.05 ? Math.min(1, 0.35 + s.power) : Math.min(0.12, s.tas / 500)
    prop.rotation.z -= Math.min(spin * 38, 25) * dt
    disc.material.opacity = 0.22 * Math.max(0, spin - 0.2) / 0.8; blades.visible = spin < 0.62 || true
    noseGear.rotation.y = -steer
    if (s.wheelsDown) roll = s.gs / 0.37
    else roll *= 0.985
    wheels.forEach((g) => { g.rotation.x -= roll * dt })
    beacon.visible = (s.t % 1.1) < 0.12
  }
  return root
}
