// The world as a sectional chart: elevation tints, contour lines, runways, trees.
import * as THREE from 'three'
import { AIRPORTS, WORLD, runwayPoint, rng } from '../sim/world.js'
import { COLORS, v3 } from './stage.js'

export function buildTerrain(terrain, space) {
  const { nx, ny, cell, data } = terrain
  const position = new Float32Array(nx * ny * 3), floor = new Float32Array(nx * ny), lake = new Float32Array(nx * ny)
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, e = WORLD.e0 + i * cell, n = WORLD.n0 + j * cell, wet = terrain.isLake(n, e)
    position[k * 3] = e
    position[k * 3 + 1] = wet ? Math.max(data[k], terrain.lakeLevel) : data[k]
    position[k * 3 + 2] = -n
    lake[k] = wet && data[k] < terrain.lakeLevel ? 1 : 0
  }
  const index = new Uint32Array((nx - 1) * (ny - 1) * 6)
  let q = 0
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1
    index[q++] = a; index[q++] = b; index[q++] = c; index[q++] = b; index[q++] = d; index[q++] = c
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geometry.setAttribute('aFloor', new THREE.BufferAttribute(floor, 1))
  geometry.setAttribute('aLake', new THREE.BufferAttribute(lake, 1))
  geometry.setIndex(new THREE.BufferAttribute(index, 1))
  geometry.computeVertexNormals()

  const uniforms = {
    uSlice: { value: 0 }, uSliceOn: { value: 0 }, uPaper: { value: new THREE.Color(COLORS.haze) },
    uHalf: { value: new THREE.Vector2(WORLD.e1, WORLD.n1) },
  }
  const material = new THREE.MeshLambertMaterial({ color: 0xffffff })
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aFloor; attribute float aLake; varying vec3 vWorld; varying float vFloor; varying float vLake;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWorld = position; vFloor = aFloor; vLake = aLake;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uSlice, uSliceOn; uniform vec3 uPaper; uniform vec2 uHalf;
        varying vec3 vWorld; varying float vFloor; varying float vLake;
        vec3 srgb(float r, float g, float b){ return pow(vec3(r, g, b) / 255., vec3(2.2)); }
        float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
        vec3 tint(float h){
          vec3 a = srgb(188., 208., 158.), b = srgb(214., 219., 168.), c = srgb(236., 217., 167.), d = srgb(217., 180., 132.), e = srgb(184., 137., 98.), f = srgb(151., 107., 80.), g = srgb(240., 236., 230.);
          vec3 t = mix(a, b, smoothstep(230., 460., h)); t = mix(t, c, smoothstep(460., 800., h)); t = mix(t, d, smoothstep(800., 1250., h));
          t = mix(t, e, smoothstep(1250., 1800., h)); t = mix(t, f, smoothstep(1800., 2400., h)); return mix(t, g, smoothstep(2500., 2900., h)); }
        float contour(float h, float step, float width){ float f = abs(fract(h / step - .5) - .5) * step; float w = fwidth(h) * width; return 1. - smoothstep(w * .5, w * 1.5, f); }`)
      .replace('#include <map_fragment>', `
        float h = vWorld.y;
        vec3 ground = tint(h);
        float far = length(vViewPosition);
        // Fields and woodland, visible only from low level so the ground gives a sense of speed
        float near = 1. - smoothstep(2500., 9000., far);
        vec2 p = vWorld.xz;
        float patch1 = hash(floor(p / 210. + vnoise(p / 900.) * 1.2)), grain = vnoise(p / 26.);
        ground *= 1. + near * ((patch1 - .5) * .13 + (grain - .5) * .10) * (1. - smoothstep(900., 1500., h));
        float woods = smoothstep(.52, .62, vnoise(p / 620. + 7.)) * (1. - smoothstep(1000., 1500., h));
        ground = mix(ground, ground * vec3(.80, .88, .74), woods * .55);
        // Contours: every 50 m, heavier every 250 m; the fine set fades out with distance
        float fine = contour(h, 50., .9) * (1. - smoothstep(7000., 26000., far)) * .30;
        float bold = contour(h, 250., 1.25) * .42;
        ground = mix(ground, srgb(120., 78., 50.), max(fine, bold) * (1. - vLake));
        ground = mix(ground, srgb(165., 205., 226.), smoothstep(.45, .55, vLake));
        ground = mix(ground, srgb(70., 120., 160.), (1. - abs(smoothstep(.35, .65, vLake) * 2. - 1.)) * .6);
        // Configuration-space slice: ground that is too close to fly over at the chosen altitude
        float over = smoothstep(-1., 1., (vFloor - uSlice) / max(fwidth(vFloor), .5)) * uSliceOn;
        float hatch = step(.5, fract((p.x + p.y) / 520.));
        ground = mix(ground, srgb(196., 48., 43.), over * (.34 + .16 * hatch));
        // The sheet fades out at its margins
        vec2 m = (uHalf - abs(vWorld.xz)) / 2600.; float edge = smoothstep(0., 1., min(m.x, m.y));
        diffuseColor.rgb = ground;`)
      .replace('#include <opaque_fragment>', 'outgoingLight = mix(uPaper, outgoingLight, edge);\n#include <opaque_fragment>')
  }
  const mesh = new THREE.Mesh(geometry, material)
  mesh.receiveShadow = true
  mesh.userData.uniforms = uniforms
  mesh.updateFloor = () => {
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) floor[j * nx + i] = space.minAltitude(WORLD.n0 + j * cell, WORLD.e0 + i * cell)
    geometry.attributes.aFloor.needsUpdate = true
  }
  mesh.slice = (altitude) => { uniforms.uSliceOn.value = altitude === null ? 0 : 1; if (altitude !== null) uniforms.uSlice.value = altitude }
  mesh.updateFloor()

  // Beyond the sheet: flat haze-coloured ground so the horizon stays closed
  const beyond = new THREE.Mesh(new THREE.RingGeometry(10, 200000, 64), new THREE.MeshBasicMaterial({ color: COLORS.haze, fog: false }))
  beyond.rotation.x = -Math.PI / 2; beyond.position.y = 60
  mesh.add(beyond)
  return mesh
}

function runwayTexture(ap) {
  const c = document.createElement('canvas')
  c.width = 256; c.height = 4096
  const g = c.getContext('2d'), L = c.height / ap.length, W = c.width / ap.width
  const paved = ap.surface === 'paved'
  g.fillStyle = paved ? '#4c5259' : '#b9a988'; g.fillRect(0, 0, c.width, c.height)
  const random = rng(4)
  for (let i = 0; i < 2600; i++) { g.fillStyle = `rgba(${random() < 0.5 ? '0,0,0' : '255,255,255'},${random() * 0.05})`; g.fillRect(random() * c.width, random() * c.height, 2 + random() * 10, 10 + random() * 90) }
  if (paved) {
    g.fillStyle = '#f4f5f2'
    const rect = (x, y, w, l) => g.fillRect(x * W, c.height - (y + l) * L, w * W, l * L)
    for (const x of [0.7, ap.width - 1.3]) rect(x, 0, 0.6, ap.length)
    for (let y = 130; y < ap.length - 130; y += 60) rect(ap.width / 2 - 0.3, y, 0.6, 32)
    const number = (heading) => String(Math.round((((heading * 180 / Math.PI) % 360) + 360) % 360 / 10) || 36).padStart(2, '0')
    for (const [end, heading] of [[0, ap.heading], [1, ap.heading + Math.PI]]) {
      const y = (d, l) => (end ? ap.length - d - l : d)
      for (let i = 0; i < 8; i++) rect(3 + i * 2.9, y(8, 30), 1.7, 30)
      for (const x of [5.4, ap.width - 9.4]) rect(x, y(235, 42), 4, 42)
      for (const x of [6.4, ap.width - 8.4]) rect(x, y(150, 22), 2, 22)
      g.save()
      g.translate(c.width / 2, c.height - y(66, 0) * L); if (end) g.rotate(Math.PI)
      g.scale(1, L / W); g.font = '700 98px "B612", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(number(heading), 0, 0)
      g.restore()
    }
  }
  const t = new THREE.CanvasTexture(c)
  t.anisotropy = 16; t.colorSpace = THREE.SRGBColorSpace
  return t
}

export function buildAirports(stage) {
  const group = new THREE.Group(), socks = [], papis = []
  const solid = (color) => new THREE.MeshLambertMaterial({ color })
  const slab = (ap, along, right, length, width, color, lift = 0.05) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(width, length), solid(color)), p = runwayPoint(ap, along, right)
    m.rotation.set(-Math.PI / 2, 0, -ap.heading, 'YXZ'); m.rotation.y = -ap.heading; m.rotation.z = 0
    v3(p.n, p.e, ap.elev + lift, m.position); m.receiveShadow = true
    return m
  }
  for (const ap of Object.values(AIRPORTS)) {
    const runway = slab(ap, ap.length / 2, 0, ap.length, ap.width, 0xffffff, 0.10)
    runway.material.map = runwayTexture(ap)
    group.add(runway)
    if (ap.surface === 'paved') {
      group.add(slab(ap, ap.length / 2, 75, ap.length - 60, 11, 0x6a7077, 0.06))
      for (const a of [40, ap.length * 0.5, ap.length - 40]) group.add(slab(ap, a, 42, 13, 70, 0x6a7077, 0.07))
      group.add(slab(ap, ap.length * 0.5, 132, 190, 100, 0x757b82, 0.05))
      for (let i = 0; i < 4; i++) {
        const w = 26, d = 22, h = 8, hangar = new THREE.Group()
        const shape = new THREE.Shape([new THREE.Vector2(-w / 2, 0), new THREE.Vector2(w / 2, 0), new THREE.Vector2(w / 2, h), new THREE.Vector2(0, h + 3.4), new THREE.Vector2(-w / 2, h)])
        const box = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: d, bevelEnabled: false }), solid([0xdfe5e8, 0xb8c7d2, 0xe6e2d6, 0xc9d3d6][i]))
        const door = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.72, h * 0.8), solid(0x8b98a3)); door.position.set(0, h * 0.4, -0.05); door.rotation.y = Math.PI
        hangar.add(box, door)
        const p = runwayPoint(ap, ap.length * 0.5 - 75 + i * 46, 196)
        v3(p.n, p.e, ap.elev, hangar.position); hangar.rotation.y = -ap.heading + Math.PI / 2
        group.add(hangar)
      }
      // Precision approach path lights: the real thing changes colour with your angle, so this does too
      const row = []
      for (let i = 0; i < 4; i++) {
        const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.9, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false }))
        const p = runwayPoint(ap, 250, -(ap.width / 2 + 14 + i * 9)); v3(p.n, p.e, ap.elev + 1, lamp.position)
        group.add(lamp); row.push(lamp)
      }
      papis.push({ ap, row, at: runwayPoint(ap, 250) })
    }
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 7), solid(0xffffff)), at = runwayPoint(ap, 210, 52)
    v3(at.n, at.e, ap.elev + 3.5, pole.position); group.add(pole)
    const sock = new THREE.Mesh(new THREE.ConeGeometry(0.75, 4.6, 12, 1, true).translate(0, -2.3, 0), new THREE.MeshLambertMaterial({ color: 0xe0701a, side: THREE.DoubleSide }))
    v3(at.n, at.e, ap.elev + 6.9, sock.position); sock.rotation.order = 'YXZ'
    group.add(sock); socks.push(sock)

    const tag = stage.label(ap.name, 'airport')
    v3(ap.n, ap.e, ap.elev + 180, tag.position); group.add(tag)
  }
  group.setWind = (wind) => {
    const speed = Math.hypot(wind.north, wind.east), towards = Math.atan2(wind.east, wind.north)
    for (const s of socks) { s.rotation.y = -towards + Math.PI; s.rotation.x = -Math.min(1.5, 0.25 + speed / 7.7 * 1.25); s.scale.setScalar(1) }
  }
  group.updateLights = (camera, eye) => {
    for (const { ap, row, at } of papis) {
      const dn = at.n - eye.n, de = at.e - eye.e, along = dn * Math.cos(ap.heading) + de * Math.sin(ap.heading)
      const angle = Math.atan2(eye.h - ap.elev, Math.max(1, along)) * 180 / Math.PI
      const p = row[0].position, far = Math.max(1, camera.position.distanceTo(p) / 420)
      row.forEach((lamp, i) => { lamp.material.color.set(along > 0 && angle > [3.5, 3.17, 2.83, 2.5][3 - i] ? 0xffffff : 0xff2a1c); lamp.scale.setScalar(Math.min(far, 5)) })
    }
  }
  return group
}

/** Trees and a few farms, concentrated where the airplane flies low. */
export function buildTrees(terrain, count = 11000) {
  const random = rng(77), spots = []
  const focus = Object.values(AIRPORTS)
  let guard = 0
  while (spots.length < count && guard++ < count * 12) {
    let e, n
    if (random() < 0.7) {
      const ap = focus[Math.floor(random() * 3)], r = 350 + 6500 * random() ** 1.6, a = random() * 2 * Math.PI
      e = ap.e + r * Math.cos(a); n = ap.n + r * Math.sin(a)
    } else { e = WORLD.e0 + random() * (WORLD.e1 - WORLD.e0); n = WORLD.n0 + random() * (WORLD.n1 - WORLD.n0) }
    if (Math.abs(e) > WORLD.e1 - 1200 || Math.abs(n) > WORLD.n1 - 1200 || terrain.isLake(n, e)) continue
    const h = terrain.height(n, e)
    if (h > 1500) continue
    // Grow in clumps, and keep approach lanes clear
    if (Math.sin(e / 410) * Math.cos(n / 370) + Math.sin(e / 97 + n / 141) * 0.6 < 0.15) continue
    let clear = false
    for (const ap of focus) {
      const dn = n - ap.n, de = e - ap.e, along = Math.abs(dn * Math.cos(ap.heading) + de * Math.sin(ap.heading)), side = Math.abs(-dn * Math.sin(ap.heading) + de * Math.cos(ap.heading))
      if (along < ap.length / 2 + 900 && side < 290) clear = true
    }
    if (!clear) spots.push([n, e, h, random()])
  }
  const cone = new THREE.ConeGeometry(3.4, 11, 6).translate(0, 5.5, 0)
  const mesh = new THREE.InstancedMesh(cone, new THREE.MeshLambertMaterial({ color: 0xffffff }), spots.length)
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), c = new THREE.Color()
  spots.forEach(([n, e, h, r], i) => {
    const s = 0.7 + r * 0.9
    m.compose(v3(n, e, h - 0.6), q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, r * 40), new THREE.Vector3(s, s * (0.85 + r * 0.4), s))
    mesh.setMatrixAt(i, m)
    mesh.setColorAt(i, c.setHSL(0.27 + r * 0.05, 0.24, 0.30 + ((r * 7) % 1) * 0.1))
  })
  mesh.instanceMatrix.needsUpdate = true
  mesh.frustumCulled = false
  return mesh
}
